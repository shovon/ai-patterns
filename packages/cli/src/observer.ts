// Persistent local stdio observer seam (`--observer <cmd>`, `AIP_OBSERVER`, `--no-observer`).
// Mirrors `--tool-server <cmd>` for read-only observability monitors:
// - Quote-aware argv tokenization, direct `spawn` (no shell wrapper)
// - Inherits pre-`./.env` host `baseEnv` with `AIP_*` stripped (preventing recursion)
// - Streams LF-delimited NDJSON events to each monitor's `stdin` (non-blocking, bounded queue, fail-soft)
// - Propagates active observer(s) to `--tool-server` and `--post-turn` via `AIP_OBSERVER`
//   (plain string for 1 observer, JSON string array when >1 or when a single command starts with `[`)
// - On `dispose()`, flushes pending lines, closes `stdin` for EOF flush, waits up to `2s` grace,
//   then escalates `SIGTERM` -> `SIGKILL` (`taskkill /t /f` on Windows).

import { spawn, type ChildProcess } from "node:child_process";
import { stripAipEnv } from "./meter.ts";
import { terminateProcessTree } from "./process.ts";
import {
  parseToolCommand,
  RollingByteBuffer,
} from "./tool-server.ts";

export const DEFAULT_OBSERVER_MAX_QUEUE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_OBSERVER_DISPOSE_GRACE_MS = 2_000;
const MAX_OBSERVER_STDERR_BYTES = 16 * 1024;
const MAX_OBSERVER_DIAGNOSTIC_CHARS = 400;

export type ObserverSink = {
  /** Non-blocking best-effort NDJSON emit to all active observer monitors. */
  readonly emit: (record: unknown) => void;
  /** Flushes queued lines, closes observer `stdin` for EOF flush, and awaits clean shutdown. */
  readonly dispose: () => Promise<void>;
};

export type ResolveObserversOptions = {
  readonly cliObservers?: readonly string[];
  readonly noObserver?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
};

export type StartObserversOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly quiet?: boolean;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
  readonly maxQueueBytes?: number;
  readonly disposeGraceMs?: number;
  readonly platform?: NodeJS.Platform;
};

/** Validates a single `--observer <cmd>` string using quote-aware argv tokenization. */
export const parseObserverCommand = (
  raw: string,
  platform: NodeJS.Platform = process.platform,
): string[] => parseToolCommand(raw, platform, "--observer");

/**
 * Parses `AIP_OBSERVER` from the environment:
 * - Missing or blank -> `[]`
 * - Leading `[` -> JSON array of non-empty command strings
 * - Otherwise -> single command string
 */
export function parseObserverEnv(
  raw: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (raw === undefined) return [];
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `Invalid AIP_OBSERVER JSON array: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (
      !Array.isArray(parsed) ||
      !parsed.every((item): item is string => typeof item === "string")
    ) {
      throw new Error(
        "Invalid AIP_OBSERVER: JSON value must be an array of command strings.",
      );
    }
    return parsed.map((cmd) => {
      parseToolCommand(cmd, platform, "AIP_OBSERVER");
      return cmd;
    });
  }
  parseToolCommand(trimmed, platform, "AIP_OBSERVER");
  return [trimmed];
}

/**
 * Encodes active observer command(s) for propagation via `AIP_OBSERVER` into
 * `--tool-server` and `--post-turn` subprocesses:
 * - 0 observers -> `undefined`
 * - 1 observer (not starting with `[`) -> plain command string
 * - >1 observers (or a single command starting with `[`) -> JSON string array
 */
export function encodeObserverEnv(
  commands: readonly string[],
): string | undefined {
  if (commands.length === 0) return undefined;
  if (commands.length === 1) {
    const single = commands[0]!.trim();
    return single.startsWith("[") ? JSON.stringify([single]) : single;
  }
  return JSON.stringify(commands.map((c) => c.trim()));
}

/**
 * Resolves effective observer commands with precedence:
 * `--no-observer` > explicit `--observer <cmd>` > `AIP_OBSERVER` env var.
 */
export function resolveObserverCommands(
  options: ResolveObserversOptions,
): string[] {
  const platform = options.platform ?? process.platform;
  if (options.noObserver) return [];
  if (options.cliObservers && options.cliObservers.length > 0) {
    return options.cliObservers.map((cmd) => {
      parseObserverCommand(cmd, platform);
      return cmd;
    });
  }
  return parseObserverEnv(options.env?.AIP_OBSERVER, platform);
}

const clipDiag = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.length > MAX_OBSERVER_DIAGNOSTIC_CHARS
    ? `${trimmed.slice(0, MAX_OBSERVER_DIAGNOSTIC_CHARS)}…`
    : trimmed;
};

type SingleObserver = {
  readonly writeLine: (line: string) => void;
  readonly dispose: () => Promise<void>;
};

function spawnObserver(
  command: string,
  options: StartObserversOptions,
): SingleObserver {
  const platform = options.platform ?? process.platform;
  const isWin = platform === "win32";
  const quiet = options.quiet ?? false;
  const stderr = options.stderr ?? process.stderr;
  const maxQueueBytes =
    options.maxQueueBytes ?? DEFAULT_OBSERVER_MAX_QUEUE_BYTES;
  const disposeGraceMs =
    options.disposeGraceMs ?? DEFAULT_OBSERVER_DISPOSE_GRACE_MS;

  const argv = parseObserverCommand(command, platform);
  const label = argv[0]!;
  const stderrRing = new RollingByteBuffer(MAX_OBSERVER_STDERR_BYTES);

  const warn = (msg: string) => {
    if (!quiet) stderr.write(`[observer] warning: ${msg}\n`);
  };

  let closed = false;
  let disposing = false;
  let killedByDispose = false;
  let warnedExit = false;
  let warnedDrop = false;
  let paused = false;
  const queue: string[] = [];
  let queuedBytes = 0;
  let resolveClose!: () => void;
  const closePromise = new Promise<void>((r) => {
    resolveClose = r;
  });
  let drainWaiters: (() => void)[] = [];

  const notifyDrained = () => {
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const w of waiters) w();
  };

  // Strip ALL `AIP_*` vars (including `AIP_OBSERVER`) so an observer subprocess
  // can never recursively spawn itself while retaining `OTEL_*` / `PATH` / etc.
  const childEnv = stripAipEnv(options.env ?? process.env);

  let child: ChildProcess;
  try {
    child = spawn(argv[0]!, argv.slice(1), {
      cwd: options.cwd,
      env: childEnv,
      detached: !isWin,
      windowsHide: true,
      stdio: ["pipe", "ignore", "pipe"],
    });
  } catch (err) {
    closed = true;
    resolveClose();
    warn(
      `${label} failed to start: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      writeLine: () => {},
      dispose: async () => {},
    };
  }

  const stdin = child.stdin!;
  stdin.on("error", () => {
    // Ignore EPIPE/ERR_STREAM_DESTROYED when observer exits early.
  });

  child.stderr?.on("data", (buf: Buffer) => {
    stderrRing.push(buf);
  });

  const flushQueue = () => {
    if (closed || stdin.writableEnded || stdin.destroyed) {
      queue.length = 0;
      queuedBytes = 0;
      paused = false;
      notifyDrained();
      return;
    }
    while (queue.length > 0) {
      const next = queue.shift()!;
      queuedBytes -= Buffer.byteLength(next, "utf8");
      const ok = stdin.write(next);
      if (!ok) {
        paused = true;
        return;
      }
    }
    paused = false;
    notifyDrained();
  };

  stdin.on("drain", () => {
    flushQueue();
  });

  child.on("error", (err) => {
    if (!closed) {
      closed = true;
      queue.length = 0;
      queuedBytes = 0;
      paused = false;
      notifyDrained();
      if (!warnedExit) {
        warnedExit = true;
        warn(`${label} failed: ${err.message}`);
      }
      resolveClose();
    }
  });

  child.on("close", (code, sig) => {
    if (!closed) {
      closed = true;
      queue.length = 0;
      queuedBytes = 0;
      paused = false;
      notifyDrained();
      const expectedCleanClose = killedByDispose || (disposing && code === 0);
      if (!expectedCleanClose && !warnedExit) {
        warnedExit = true;
        const reason =
          code !== null
            ? `exited ${code}`
            : `terminated by ${sig ?? "signal"}`;
        const diag = clipDiag(stderrRing.text());
        warn(
          diag
            ? `${label} ${reason} unexpectedly: ${diag}`
            : `${label} ${reason} unexpectedly`,
        );
      }
      resolveClose();
    }
  });

  const writeLine = (line: string) => {
    if (closed || disposing || stdin.writableEnded || stdin.destroyed) return;
    if (!paused && queue.length === 0) {
      const ok = stdin.write(line);
      if (!ok) {
        paused = true;
      }
      return;
    }
    const bytes = Buffer.byteLength(line, "utf8");
    if (queuedBytes + bytes > maxQueueBytes) {
      if (!warnedDrop) {
        warnedDrop = true;
        warn(`${label} stdin stalled; dropping observer events`);
      }
      return;
    }
    queue.push(line);
    queuedBytes += bytes;
  };

  let disposePromise: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    disposing = true;
    disposePromise = (async () => {
      if (closed) return;

      // Give queued events a brief window to drain before closing stdin,
      // bounded by half the dispose grace timeout so a stalled monitor never hangs exit.
      const drainBudgetMs = Math.max(50, Math.floor(disposeGraceMs / 2));
      if (!closed && (paused || queue.length > 0)) {
        await new Promise<void>((resolveDrain) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(t);
            resolveDrain();
          };
          const t = setTimeout(finish, drainBudgetMs);
          t.unref();
          drainWaiters.push(finish);
          void closePromise.then(finish);
        });
      }

      if (!closed && !stdin.writableEnded && !stdin.destroyed) {
        try {
          stdin.end();
        } catch {
          // ignore
        }
      }

      const waitForClose = (ms: number): Promise<boolean> => {
        if (closed) return Promise.resolve(true);
        return new Promise<boolean>((resolveWait) => {
          let settled = false;
          const finish = (exited: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(t);
            resolveWait(exited);
          };
          const t = setTimeout(() => finish(false), ms);
          t.unref();
          void closePromise.then(() => finish(true));
        });
      };

      // Wait up to `disposeGraceMs` for EOF flush, then escalate SIGTERM -> SIGKILL.
      const exited = await waitForClose(disposeGraceMs);

      if (!exited && !closed) {
        killedByDispose = true;
        if (isWin) {
          terminateProcessTree(child.pid, "SIGKILL", platform);
        } else {
          terminateProcessTree(child.pid, "SIGTERM", platform);
          const termExited = await waitForClose(250);
          if (!termExited && !closed) {
            terminateProcessTree(child.pid, "SIGKILL", platform);
          }
        }
        await waitForClose(250);
      }
    })();
    return disposePromise;
  };

  return { writeLine, dispose };
}

export const NOOP_OBSERVER: ObserverSink = {
  emit: () => {},
  dispose: async () => {},
};

/**
 * Spawns persistent stdio observer monitor processes for `commands`.
 * Returns `NOOP_OBSERVER` when `commands` is empty.
 */
export function startObservers(
  commands: readonly string[],
  options: StartObserversOptions,
): ObserverSink {
  if (commands.length === 0) return NOOP_OBSERVER;
  const monitors = commands.map((cmd) => spawnObserver(cmd, options));
  return {
    emit(record) {
      let line: string;
      try {
        line = `${JSON.stringify(record)}\n`;
      } catch {
        return;
      }
      for (const m of monitors) {
        m.writeLine(line);
      }
    },
    async dispose() {
      await Promise.all(monitors.map((m) => m.dispose()));
    },
  };
}
