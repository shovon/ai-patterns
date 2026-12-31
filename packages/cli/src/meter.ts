// CLI-facing meter status line, `AIP_*` metadata env vars, and the `--post-turn`
// Unix hook runner. Pure pricing & usage tracking live in `@ai-patterns/catalog`.

import { spawn } from "node:child_process";
import type { MeterStats } from "@ai-patterns/catalog";
import { terminateProcessTree } from "./process.ts";

export {
  EMPTY_SPENT,
  ZERO_PRICE,
  addUsage,
  createMeter,
  type Meter,
  type MeterStats,
  type Price,
  type Spent,
} from "@ai-patterns/catalog";

export const defaultLine = (s: MeterStats) =>
  `[harness] turn ${s.turn} | context ${s.context} tokens | ` +
  `total in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min elapsed`;

export type MeterContext = MeterStats & {
  /** 1-indexed turn count within the current user prompt (bounded by `maxTurns`). */
  readonly promptTurn: number;
  readonly maxTurns: number;
  readonly maxDollars: number;
  readonly contextWindow?: number;
  readonly modelId?: string;
  readonly sessionFile: string;
  readonly cwd: string;
  readonly traceparent?: string;
};

/** JSON payload piped to `--post-turn <cmd>` on `stdin`. */
export type PostTurnContext = {
  /** 1-indexed turn count within the current user prompt (bounded by `maxTurns`). */
  readonly turn: number;
  /** Cumulative 1-indexed model turn count across the session. */
  readonly sessionTurn: number;
  readonly maxTurns: number;
  readonly willContinue: boolean;
  readonly endReason?: string;
  readonly toolCount: number;
  readonly context: number;
  readonly contextWindow?: number;
  readonly in: number;
  readonly cached: number;
  readonly out: number;
  readonly dollars: number;
  readonly maxDollars: number;
  readonly elapsedMs: number;
  readonly modelId?: string;
  readonly sessionFile: string;
  readonly cwd: string;
  readonly traceparent?: string;
};

export const toPostTurnContext = (
  ctx: MeterContext,
  outcome: {
    readonly willContinue: boolean;
    readonly endReason?: string;
    readonly toolCount: number;
  },
): PostTurnContext => ({
  turn: ctx.promptTurn,
  sessionTurn: ctx.turn,
  maxTurns: ctx.maxTurns,
  willContinue: outcome.willContinue,
  ...(outcome.endReason !== undefined && { endReason: outcome.endReason }),
  toolCount: outcome.toolCount,
  context: ctx.context,
  ...(ctx.contextWindow !== undefined && { contextWindow: ctx.contextWindow }),
  in: ctx.in,
  cached: ctx.cached,
  out: ctx.out,
  dollars: ctx.dollars,
  maxDollars: ctx.maxDollars,
  elapsedMs: ctx.elapsedMs,
  ...(ctx.modelId !== undefined && { modelId: ctx.modelId }),
  sessionFile: ctx.sessionFile,
  cwd: ctx.cwd,
  ...(ctx.traceparent !== undefined && { traceparent: ctx.traceparent }),
});

/**
 * Copies `sourceEnv` while omitting inherited `AIP_*` metadata variables from
 * any parent `aip` process so nested runs never leak stale session/turn state
 * (such as `AIP_WILL_CONTINUE` or an unset optional `AIP_MODEL`) into child
 * `--tool-server` or `--post-turn` subprocesses.
 */
export const stripAipEnv = (
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && !key.startsWith("AIP_")) {
      env[key] = value;
    }
  }
  return env;
};

/** Read-only `AIP_*` metadata env vars shared with `--post-turn` subprocesses and `--tool-server` `_meta.aip`. */
export const meterEnvVars = (ctx: MeterContext): Record<string, string> => ({
  AIP_SESSION_FILE: ctx.sessionFile,
  AIP_TURN: String(ctx.promptTurn),
  AIP_SESSION_TURN: String(ctx.turn),
  AIP_MAX_TURNS: String(ctx.maxTurns),
  AIP_CONTEXT_TOKENS: String(ctx.context),
  ...(ctx.contextWindow !== undefined && {
    AIP_CONTEXT_WINDOW: String(ctx.contextWindow),
  }),
  AIP_IN_TOKENS: String(ctx.in),
  AIP_CACHED_TOKENS: String(ctx.cached),
  AIP_OUT_TOKENS: String(ctx.out),
  AIP_DOLLARS: ctx.dollars.toFixed(4),
  AIP_MAX_DOLLARS: String(ctx.maxDollars),
  AIP_ELAPSED_MS: String(ctx.elapsedMs),
  ...(ctx.modelId !== undefined && { AIP_MODEL: ctx.modelId }),
});

/** `AIP_*` metadata env vars for `--post-turn` hooks, including turn-outcome fields. */
export const postTurnEnvVars = (
  ctx: PostTurnContext,
): Record<string, string> => ({
  ...meterEnvVars({
    turn: ctx.sessionTurn,
    promptTurn: ctx.turn,
    maxTurns: ctx.maxTurns,
    context: ctx.context,
    ...(ctx.contextWindow !== undefined && {
      contextWindow: ctx.contextWindow,
    }),
    in: ctx.in,
    cached: ctx.cached,
    out: ctx.out,
    dollars: ctx.dollars,
    maxDollars: ctx.maxDollars,
    elapsedMs: ctx.elapsedMs,
    ...(ctx.modelId !== undefined && { modelId: ctx.modelId }),
    sessionFile: ctx.sessionFile,
    cwd: ctx.cwd,
  }),
  AIP_WILL_CONTINUE: ctx.willContinue ? "1" : "0",
  ...(ctx.endReason !== undefined && { AIP_END_REASON: ctx.endReason }),
  AIP_TOOL_COUNT: String(ctx.toolCount),
  ...(ctx.traceparent !== undefined && { TRACEPARENT: ctx.traceparent }),
});

export const MAX_POST_TURN_STDOUT_BYTES = 16 * 1024;
export const MAX_POST_TURN_STDERR_BYTES = 4 * 1024;
export const MAX_POST_TURN_FOOTER_CHARS = 4_096;
const MAX_POST_TURN_ERROR_STDERR_CHARS = 400;
export const DEFAULT_POST_TURN_TIMEOUT_MS = 5_000;

export type PostTurnHookOutcome =
  | { readonly kind: "ok"; readonly footer?: string }
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "aborted" };

export type RunPostTurnHookOptions = {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Propagated `AIP_OBSERVER` value when observers are active. */
  readonly observerEnv?: string;
};

const clipStderr = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.length > MAX_POST_TURN_ERROR_STDERR_CHARS
    ? `${trimmed.slice(0, MAX_POST_TURN_ERROR_STDERR_CHARS)}…`
    : trimmed;
};

/**
 * Runs an external `--post-turn <cmd>` hook with `PostTurnContext` JSON on `stdin`
 * and `postTurnEnvVars(ctx)` in env.
 *
 * - Exit `0`: `{ kind: "ok", footer? }` (trimmed `stdout`, capped at 4096 chars).
 * - Exit `2`: `{ kind: "stop", reason }` (trimmed `stderr` or default message).
 * - Abort via `signal`: immediately tears down the process tree and returns `{ kind: "aborted" }`.
 * - Any other non-zero exit, timeout, stdout overflow, or spawn error: `{ kind: "error", message }`.
 */
export const runPostTurnHook = (
  command: string,
  ctx: PostTurnContext,
  baseEnv: NodeJS.ProcessEnv,
  options: RunPostTurnHookOptions = {},
): Promise<PostTurnHookOutcome> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_POST_TURN_TIMEOUT_MS;
  const signal = options.signal;

  if (signal?.aborted) {
    return Promise.resolve({ kind: "aborted" });
  }

  return new Promise((resolveHook) => {
    const isWin = process.platform === "win32";
    const child = spawn(command, {
      cwd: ctx.cwd,
      env: {
        ...stripAipEnv(baseEnv),
        ...(options.observerEnv !== undefined && {
          AIP_OBSERVER: options.observerEnv,
        }),
        ...postTurnEnvVars(ctx),
      },
      shell: true,
      detached: !isWin,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let overflowed = false;
    let aborted = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      if (isWin) {
        terminateProcessTree(child.pid, "SIGKILL");
        return;
      }
      terminateProcessTree(child.pid, "SIGTERM");
      killEscalation ??= setTimeout(
        () => terminateProcessTree(child.pid, "SIGKILL"),
        250,
      );
      killEscalation.unref();
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (outcome: PostTurnHookOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
      resolveHook(outcome);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (buf: Buffer) => {
      if (overflowed) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_POST_TURN_STDOUT_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on("data", (buf: Buffer) => {
      if (stderrBytes >= MAX_POST_TURN_STDERR_BYTES) return;
      const remaining = MAX_POST_TURN_STDERR_BYTES - stderrBytes;
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when the hook exits before reading stdin.
    });
    child.stdin.end(`${JSON.stringify(ctx)}\n`);

    child.on("error", (err) => {
      if (aborted || signal?.aborted) {
        finish({ kind: "aborted" });
        return;
      }
      finish({
        kind: "error",
        message: `post-turn hook failed to start: ${err.message}`,
      });
    });

    child.on("close", (code, sig) => {
      if (aborted || signal?.aborted) {
        finish({ kind: "aborted" });
        return;
      }
      const stderrRaw = Buffer.concat(stderrChunks).toString("utf8");
      const stderrSnippet = clipStderr(stderrRaw);

      if (timedOut) {
        finish({
          kind: "error",
          message: stderrSnippet
            ? `post-turn hook timed out after ${timeoutMs}ms: ${stderrSnippet}`
            : `post-turn hook timed out after ${timeoutMs}ms`,
        });
        return;
      }
      if (overflowed) {
        finish({
          kind: "error",
          message: stderrSnippet
            ? `post-turn hook stdout exceeded 16 KiB: ${stderrSnippet}`
            : "post-turn hook stdout exceeded 16 KiB",
        });
        return;
      }
      if (code === 2) {
        finish({
          kind: "stop",
          reason: stderrRaw.trim() || "stopped by --post-turn hook",
        });
        return;
      }
      if (code !== 0) {
        const detail =
          code !== null
            ? `exited ${code}`
            : `terminated by ${sig ?? "signal"}`;
        finish({
          kind: "error",
          message: stderrSnippet
            ? `post-turn hook ${detail}: ${stderrSnippet}`
            : `post-turn hook ${detail}`,
        });
        return;
      }

      const trimmed = Buffer.concat(stdoutChunks).toString("utf8").trim();
      if (!trimmed) {
        finish({ kind: "ok" });
        return;
      }
      finish({
        kind: "ok",
        footer:
          trimmed.length > MAX_POST_TURN_FOOTER_CHARS
            ? trimmed.slice(0, MAX_POST_TURN_FOOTER_CHARS)
            : trimmed,
      });
    });
  });
};
