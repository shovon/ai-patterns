// External Unix stdio `--tool <cmd>` adapter into `HarnessTool[]`.
// Contract:
// - Argv parsing: quote-aware splitting, direct `spawn` (no shell wrapper).
// - Discovery (`--spec`, 5s timeout): `ToolSpec[] | { tools: ToolSpec[], assess?, output?, timeoutSec? }`.
// - Assessment (`--assess`, 2s timeout, when `assess: true`): full `ToolCall` JSON on stdin + `AIP_SESSION_FILE`,
//   returns `ToolAssessment` JSON (fails safe to `confirm` on error/timeout/invalid JSON).
// - Execution (default 120s or `timeoutSec`, AbortSignal always wins): full `ToolCall` JSON on stdin +
//   pre-`.env` `baseEnv` (inherited `AIP_*` stripped) + fresh `AIP_*` meter env vars.
//   `stderr` always streams live to `tool_output` and is excluded from exit-0 `ToolResult` (included on error).
//   `stdout` on exit 0: `"text"` streams live and clips at 250k chars; `"parts"` buffers up to 16 MiB,
//   parses/validates `(TextPart | FilePart)[]`, and clips only `TextPart`s while leaving `FilePart`s intact.

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  textPart,
  toolResult,
  type FilePart,
  type TextPart,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { resultTool } from "@ai-patterns/agent-loop";
import { clipOutput, killProcessGroup, MAX_OUTPUT_CHARS } from "./bash.ts";
import { isPromptPart } from "./io.ts";
import { meterEnvVars, stripAipEnv } from "./meter.ts";
import type {
  ConcernLevel,
  HarnessTool,
  ToolAssessContext,
  ToolAssessment,
  ToolConcern,
  ToolOutputChunk,
  ToolPresentation,
  ToolScope,
} from "./tools.ts";

export const DEFAULT_SPEC_TIMEOUT_MS = 5_000;
export const DEFAULT_ASSESS_TIMEOUT_MS = 2_000;
export const DEFAULT_TOOL_TIMEOUT_SEC = 120;
export const MAX_TOOL_TIMEOUT_SEC = 86_400;
export const MAX_EXTERNAL_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_SPEC_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_ASSESS_STDOUT_BYTES = 256 * 1024;
const MAX_STDERR_ERROR_CHARS = 400;

export type ExternalToolOutputMode = "text" | "parts";

export type ExternalToolEnvelope = {
  readonly tools: readonly ToolSpec[];
  readonly assess: boolean;
  readonly output: ExternalToolOutputMode;
  readonly timeoutSec: number;
};

export type LoadExternalToolsOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly specTimeoutMs?: number;
  readonly assessTimeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly platform?: NodeJS.Platform;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const VALID_CONCERN_LEVELS = new Set<ConcernLevel>([
  "none",
  "confirm",
  "danger",
]);

/**
 * Splits a `--tool <cmd>` string into `[binary, ...args]` using quote-aware
 * tokenization without invoking a shell.
 */
export function parseToolCommand(
  raw: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("--tool requires a non-empty command.");
  }

  const tokens: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | undefined;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined;
      } else {
        cur += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
      } else if (ch === "\\" && i + 1 < trimmed.length) {
        const next = trimmed[i + 1]!;
        if (next === '"' || next === "\\") {
          cur += next;
          i++;
        } else {
          cur += ch;
        }
      } else {
        cur += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (platform !== "win32" && ch === "\\") {
      if (i + 1 >= trimmed.length) {
        throw new Error(
          `Invalid --tool command "${raw}": trailing backslash escape.`,
        );
      }
      cur += trimmed[++i]!;
      inToken = true;
      continue;
    }

    cur += ch;
    inToken = true;
  }

  if (quote) {
    throw new Error(
      `Invalid --tool command "${raw}": unterminated ${quote} quote.`,
    );
  }
  if (inToken) {
    tokens.push(cur);
  }
  if (tokens.length === 0 || tokens[0]!.length === 0) {
    throw new Error(`Invalid --tool command "${raw}": missing executable.`);
  }
  return tokens;
}

const terminateProcessTree = (
  pid: number | undefined,
  sig: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
): void => {
  if (!pid) return;
  if (platform === "win32") {
    if (sig === "SIGKILL") {
      try {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.unref();
      } catch {
        try {
          process.kill(pid);
        } catch {
          // Process already exited.
        }
      }
    } else {
      try {
        process.kill(pid, sig);
      } catch {
        // Process already exited.
      }
    }
    return;
  }
  killProcessGroup(pid, sig);
};

const validateToolSpec = (raw: unknown, label: string, index: number): ToolSpec => {
  if (!isPlainObject(raw)) {
    throw new Error(
      `${label}: tool spec at index ${index} must be a JSON object.`,
    );
  }
  if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
    throw new Error(
      `${label}: tool spec at index ${index} must have a non-empty string "name".`,
    );
  }
  if (typeof raw.description !== "string") {
    throw new Error(
      `${label}: tool "${raw.name}" must have a string "description".`,
    );
  }
  if (!isPlainObject(raw.schema)) {
    throw new Error(
      `${label}: tool "${raw.name}" must have a JSON object "schema".`,
    );
  }
  if (raw.schema.type !== undefined && raw.schema.type !== "object") {
    throw new Error(
      `${label}: tool "${raw.name}" root schema.type must be "object" when specified (got ${JSON.stringify(raw.schema.type)}).`,
    );
  }
  return raw as ToolSpec;
};

/**
 * Validates and normalizes the JSON output of `<cmd> --spec`:
 * `ToolSpec[] | { tools: ToolSpec[], assess?: boolean, output?: "text" | "parts", timeoutSec?: number }`.
 */
export function parseToolSpecResponse(
  raw: unknown,
  label = "--tool",
): ExternalToolEnvelope {
  let rawTools: unknown;
  let assess = false;
  let output: ExternalToolOutputMode = "text";
  let timeoutSec = DEFAULT_TOOL_TIMEOUT_SEC;

  if (Array.isArray(raw)) {
    rawTools = raw;
  } else if (isPlainObject(raw)) {
    if (!Array.isArray(raw.tools)) {
      throw new Error(
        `${label}: --spec envelope must contain a "tools" array (or return a ToolSpec[] array directly).`,
      );
    }
    rawTools = raw.tools;
    if (raw.assess !== undefined) {
      if (typeof raw.assess !== "boolean") {
        throw new Error(`${label}: --spec "assess" must be a boolean.`);
      }
      assess = raw.assess;
    }
    if (raw.output !== undefined) {
      if (raw.output !== "text" && raw.output !== "parts") {
        throw new Error(
          `${label}: --spec "output" must be "text" or "parts" (got ${JSON.stringify(raw.output)}).`,
        );
      }
      output = raw.output;
    }
    if (raw.timeoutSec !== undefined) {
      if (
        typeof raw.timeoutSec !== "number" ||
        !Number.isFinite(raw.timeoutSec) ||
        raw.timeoutSec < 1 ||
        raw.timeoutSec > MAX_TOOL_TIMEOUT_SEC
      ) {
        throw new Error(
          `${label}: --spec "timeoutSec" must be a finite number between 1 and ${MAX_TOOL_TIMEOUT_SEC}.`,
        );
      }
      timeoutSec = raw.timeoutSec;
    }
  } else {
    throw new Error(
      `${label}: --spec must return a JSON array of ToolSpec or a { tools: ToolSpec[], ... } envelope.`,
    );
  }

  const list = rawTools as readonly unknown[];
  if (list.length === 0) {
    throw new Error(`${label}: --spec must declare at least one tool.`);
  }

  const tools = list.map((item, idx) => validateToolSpec(item, label, idx));
  return { tools, assess, output, timeoutSec };
}

/**
 * Validates and normalizes a `ToolAssessment` JSON payload from `<cmd> --assess`.
 * Missing or invalid `concern` fails safe to `{ level: "confirm" }`.
 */
export function parseToolAssessmentResponse(raw: unknown): ToolAssessment {
  if (!isPlainObject(raw)) {
    return { concern: { level: "confirm" } };
  }

  let presentation: ToolPresentation | undefined;
  if (isPlainObject(raw.presentation)) {
    const p = raw.presentation;
    if (
      typeof p.prefix === "string" &&
      typeof p.detail === "string" &&
      typeof p.label === "string" &&
      (p.preview === undefined || typeof p.preview === "string")
    ) {
      presentation = {
        prefix: p.prefix,
        detail: p.detail,
        label: p.label,
        ...(p.preview !== undefined && { preview: p.preview }),
      };
    }
  }

  let concern: ToolConcern = { level: "confirm" };
  if (isPlainObject(raw.concern)) {
    const c = raw.concern;
    if (
      typeof c.level === "string" &&
      VALID_CONCERN_LEVELS.has(c.level as ConcernLevel) &&
      (c.reason === undefined || typeof c.reason === "string")
    ) {
      concern = {
        level: c.level as ConcernLevel,
        ...(c.reason !== undefined && { reason: c.reason }),
      };
    }
  }

  let scope: ToolScope | undefined;
  if (isPlainObject(raw.scope)) {
    const s = raw.scope;
    if (
      typeof s.key === "string" &&
      s.key.trim().length > 0 &&
      (s.label === undefined || typeof s.label === "string")
    ) {
      scope = {
        key: s.key,
        ...(s.label !== undefined && { label: s.label }),
      };
    }
  }

  return {
    ...(presentation !== undefined && { presentation }),
    concern,
    ...(scope !== undefined && { scope }),
  };
}

/**
 * Clips only `TextPart` entries across `parts` to a shared character budget
 * (`maxChars`), leaving all `FilePart` entries (`data` / `url`) completely untouched.
 */
export function clipTextParts(
  parts: readonly (TextPart | FilePart)[],
  maxChars = MAX_OUTPUT_CHARS,
): (TextPart | FilePart)[] {
  let totalText = 0;
  for (const part of parts) {
    if (part.type === "text") totalText += part.text.length;
  }
  if (totalText <= maxChars) return [...parts];

  let remaining = maxChars;
  let droppedChars = 0;
  const result: (TextPart | FilePart)[] = [];

  for (const part of parts) {
    if (part.type !== "text") {
      result.push(part);
      continue;
    }
    if (part.text.length <= remaining) {
      result.push(part);
      remaining -= part.text.length;
    } else if (remaining > 0) {
      result.push({ ...part, text: clipOutput(part.text, remaining) });
      remaining = 0;
    } else {
      droppedChars += part.text.length;
    }
  }

  if (droppedChars > 0) {
    result.push(textPart(`... [truncated ${droppedChars} additional text chars] ...`));
  }
  return result;
}

/**
 * Implements steps 2–4 of the `output: "parts"` exit-0 pipeline:
 * empty stdout -> `(no output)`, JSON parse + `(TextPart | FilePart)[]` validation,
 * empty array -> `(no output)`, and shared-budget `TextPart`-only clipping.
 */
export function parseToolPartsStdout(
  rawStdout: string,
  maxTextChars = MAX_OUTPUT_CHARS,
):
  | { readonly ok: true; readonly content: (TextPart | FilePart)[] }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawStdout.trim();
  if (trimmed.length === 0) {
    return { ok: true, content: [textPart("(no output)")] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: `invalid JSON for output="parts": ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!Array.isArray(parsed) || !parsed.every(isPromptPart)) {
    return {
      ok: false,
      error:
        'output="parts" requires a JSON array of valid parts ({ type: "text", text } or { type: "file", mediaType, data | url }).',
    };
  }

  if (parsed.length === 0) {
    return { ok: true, content: [textPart("(no output)")] };
  }

  return { ok: true, content: clipTextParts(parsed, maxTextChars) };
}

const runSpecCommand = (
  argv: readonly string[],
  rawCmd: string,
  options: {
    readonly cwd: string;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly platform: NodeJS.Platform;
  },
): Promise<ExternalToolEnvelope> => {
  const { cwd, baseEnv, timeoutMs, signal, platform } = options;
  const label = `--tool "${rawCmd}"`;
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }

  return new Promise((resolveSpec, rejectSpec) => {
    const child = spawn(argv[0]!, [...argv.slice(1), "--spec"], {
      cwd,
      env: stripAipEnv(baseEnv),
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      terminateProcessTree(child.pid, "SIGTERM", platform);
      killEscalation ??= setTimeout(
        () => terminateProcessTree(child.pid, "SIGKILL", platform),
        250,
      );
      killEscalation.unref();
    };

    const onAbort = () => terminate();
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectSpec(err);
    };

    const succeed = (envlp: ExternalToolEnvelope) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveSpec(envlp);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (buf: Buffer) => {
      if (overflowed) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_SPEC_STDOUT_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on("data", (buf: Buffer) => {
      if (stderrBytes >= 8 * 1024) return;
      const remaining = 8 * 1024 - stderrBytes;
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    child.on("error", (err) => {
      if (signal?.aborted) {
        fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      fail(new Error(`${label}: failed to run --spec: ${err.message}`));
    });

    child.on("close", (code, sig) => {
      if (signal?.aborted) {
        fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      const stderrClip =
        stderrText.length > MAX_STDERR_ERROR_CHARS
          ? `${stderrText.slice(0, MAX_STDERR_ERROR_CHARS)}…`
          : stderrText;

      if (timedOut) {
        fail(
          new Error(
            `${label}: --spec timed out after ${timeoutMs}ms${stderrClip ? `: ${stderrClip}` : ""}`,
          ),
        );
        return;
      }
      if (overflowed) {
        fail(new Error(`${label}: --spec stdout exceeded 2 MiB.`));
        return;
      }
      if (code !== 0) {
        const status =
          code !== null ? `exit ${code}` : `signal ${sig ?? "unknown"}`;
        fail(
          new Error(
            `${label}: --spec failed (${status})${stderrClip ? `: ${stderrClip}` : ""}`,
          ),
        );
        return;
      }

      const rawStdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      if (!rawStdout) {
        fail(new Error(`${label}: --spec produced empty stdout.`));
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawStdout);
      } catch (err) {
        fail(
          new Error(
            `${label}: --spec returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        return;
      }

      try {
        succeed(parseToolSpecResponse(parsed, label));
      } catch (err) {
        fail(err);
      }
    });
  });
};

const runAssessCommand = (
  argv: readonly string[],
  call: ToolCall,
  options: {
    readonly cwd: string;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly sessionFile?: string;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly platform: NodeJS.Platform;
  },
): Promise<ToolAssessment> => {
  const { cwd, baseEnv, sessionFile, timeoutMs, signal, platform } = options;
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }

  return new Promise((resolveAssess, rejectAssess) => {
    const child = spawn(argv[0]!, [...argv.slice(1), "--assess"], {
      cwd,
      env: {
        ...stripAipEnv(baseEnv),
        ...(sessionFile !== undefined && { AIP_SESSION_FILE: sessionFile }),
      },
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      terminateProcessTree(child.pid, "SIGTERM", platform);
      killEscalation ??= setTimeout(
        () => terminateProcessTree(child.pid, "SIGKILL", platform),
        250,
      );
      killEscalation.unref();
    };

    const onAbort = () => terminate();
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
    };

    const failSafe = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveAssess({ concern: { level: "confirm" } });
    };

    const abortReject = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectAssess(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.stdout.on("data", (buf: Buffer) => {
      if (overflowed) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_ASSESS_STDOUT_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when --assess exits before reading stdin.
    });
    child.stdin.end(
      `${JSON.stringify({ id: call.id, name: call.name, input: call.input })}\n`,
    );

    child.on("error", () => {
      if (signal?.aborted) {
        abortReject();
        return;
      }
      failSafe();
    });

    child.on("close", (code) => {
      if (signal?.aborted) {
        abortReject();
        return;
      }
      if (code !== 0 || timedOut || overflowed) {
        failSafe();
        return;
      }
      const rawStdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      if (!rawStdout) {
        failSafe();
        return;
      }
      try {
        const parsed = JSON.parse(rawStdout);
        const assessment = parseToolAssessmentResponse(parsed);
        if (settled) return;
        settled = true;
        cleanup();
        resolveAssess(assessment);
      } catch {
        failSafe();
      }
    });
  });
};

const runExternalCall = (
  argv: readonly string[],
  call: ToolCall,
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly outputMode: ExternalToolOutputMode;
    readonly timeoutSec: number;
    readonly signal?: AbortSignal;
    readonly onOutput?: (chunk: ToolOutputChunk) => void;
    readonly platform: NodeJS.Platform;
  },
): Promise<ToolResult> => {
  const { cwd, env, outputMode, timeoutSec, signal, onOutput, platform } =
    options;

  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }

  return new Promise((resolveCall, rejectCall) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      env,
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const combinedChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let stdoutOverflowed = false;
    let stderrOverflowed = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");

    const terminate = () => {
      terminateProcessTree(child.pid, "SIGTERM", platform);
      killEscalation ??= setTimeout(
        () => terminateProcessTree(child.pid, "SIGKILL", platform),
        1000,
      );
      killEscalation.unref();
    };

    const onAbort = () => terminate();
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
    };

    const done = (res: ToolResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveCall(res);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectCall(err);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutSec * 1000);
    timer.unref();

    child.stdout.on("data", (buf: Buffer) => {
      if (stdoutOverflowed || stderrOverflowed) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_EXTERNAL_BUFFER_BYTES) {
        stdoutOverflowed = true;
        terminate();
        return;
      }
      stdoutChunks.push(buf);
      combinedChunks.push(buf);
      if (outputMode === "text") {
        const decoded = outDec.write(buf);
        if (decoded) onOutput?.({ stream: "stdout", text: decoded });
      }
    });

    child.stderr.on("data", (buf: Buffer) => {
      if (stdoutOverflowed || stderrOverflowed) return;
      stderrBytes += buf.length;
      if (stderrBytes > MAX_EXTERNAL_BUFFER_BYTES) {
        stderrOverflowed = true;
        terminate();
        return;
      }
      stderrChunks.push(buf);
      combinedChunks.push(buf);
      const decoded = errDec.write(buf);
      if (decoded) onOutput?.({ stream: "stderr", text: decoded });
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when the tool exits before reading stdin.
    });
    child.stdin.end(
      `${JSON.stringify({ id: call.id, name: call.name, input: call.input })}\n`,
    );

    child.on("error", (err) => {
      if (signal?.aborted) {
        fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      done(toolResult(call, [textPart(err.message)], { error: true }));
    });

    child.on("close", (code, sig) => {
      if (outputMode === "text") {
        const tailOut = outDec.end();
        if (tailOut) onOutput?.({ stream: "stdout", text: tailOut });
      }
      const tailErr = errDec.end();
      if (tailErr) onOutput?.({ stream: "stderr", text: tailErr });

      if (signal?.aborted) {
        fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }

      if (timedOut || stdoutOverflowed || stderrOverflowed || code !== 0) {
        const errorBuf =
          outputMode === "parts" && stdoutOverflowed
            ? Buffer.concat(stderrChunks)
            : Buffer.concat(combinedChunks);
        const combined = clipOutput(errorBuf.toString("utf8"));
        const status = timedOut
          ? `stopped after ${timeoutSec}s`
          : stdoutOverflowed || stderrOverflowed
            ? "output exceeded 16 MiB"
            : code !== null
              ? `exit ${code}`
              : `signal ${sig ?? "unknown"}`;
        done(
          toolResult(call, [textPart(`${combined}\n(${status})`.trim())], {
            error: true,
          }),
        );
        return;
      }

      if (outputMode === "parts") {
        const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
        const parsed = parseToolPartsStdout(rawStdout);
        if (!parsed.ok) {
          done(toolResult(call, [textPart(parsed.error)], { error: true }));
          return;
        }
        done(toolResult(call, parsed.content));
        return;
      }

      const out = clipOutput(Buffer.concat(stdoutChunks).toString("utf8"));
      done(toolResult(call, [textPart(out.trim() || "(no output)")]));
    });
  });
};

/**
 * Discovers and builds `HarnessTool[]` from one or more repeatable `--tool <cmd>`
 * CLI strings. Fails fast at startup on invalid commands, `--spec` errors,
 * malformed tool specs, or duplicate tool names.
 */
export async function loadExternalTools(
  commands: readonly string[],
  options: LoadExternalToolsOptions,
): Promise<HarnessTool[]> {
  const {
    cwd,
    env: baseEnv = process.env,
    specTimeoutMs = DEFAULT_SPEC_TIMEOUT_MS,
    assessTimeoutMs = DEFAULT_ASSESS_TIMEOUT_MS,
    signal,
    platform = process.platform,
  } = options;

  const seenNames = new Set<string>();
  const harnessTools: HarnessTool[] = [];

  for (const rawCmd of commands) {
    const argv = parseToolCommand(rawCmd, platform);
    const envelope = await runSpecCommand(argv, rawCmd, {
      cwd,
      baseEnv,
      timeoutMs: specTimeoutMs,
      ...(signal !== undefined && { signal }),
      platform,
    });

    for (const spec of envelope.tools) {
      if (seenNames.has(spec.name)) {
        throw new Error(
          `Duplicate tool name "${spec.name}" declared by --tool "${rawCmd}". Each tool must have a unique name.`,
        );
      }
      seenNames.add(spec.name);

      const executeTool = (
        call: ToolCall,
        runtime: Parameters<HarnessTool["build"]>[0],
        callSignal?: AbortSignal,
      ): Promise<ToolResult> =>
        runExternalCall(argv, call, {
          cwd,
          env: {
            ...stripAipEnv(baseEnv),
            ...meterEnvVars(runtime.meterContext()),
          },
          outputMode: envelope.output,
          timeoutSec: envelope.timeoutSec,
          ...(callSignal !== undefined && { signal: callSignal }),
          onOutput: (chunk) => runtime.emitOutput(call.id, chunk),
          platform,
        });

      const entry: HarnessTool = {
        name: spec.name,
        spec,
        build: (runtime) =>
          resultTool(spec, async (input, { call, signal: callSignal }) => {
            const syntheticCall: ToolCall = call ?? {
              type: "tool_call",
              id: "",
              name: spec.name,
              input,
            };
            const res = await executeTool(syntheticCall, runtime, callSignal);
            return {
              content: res.content,
              ...(res.error !== undefined && { error: res.error }),
            };
          }),
        // Permissive `Answer` path: skips `@ai-patterns/conversation`'s `parse()`
        // so third-party JSON Schema keywords (`format`, `pattern`, `oneOf`,
        // `$ref`/`$defs`) never throw `SchemaError` mid-run.
        answer: (runtime) => async (call, callSignal) => {
          if (call.name !== spec.name) return null;
          return executeTool(call, runtime, callSignal);
        },
        ...(envelope.assess && {
          assessAsync: true,
          assess: (call: ToolCall, ctx?: ToolAssessContext) =>
            runAssessCommand(argv, call, {
              cwd,
              baseEnv,
              ...(ctx?.sessionFile !== undefined && {
                sessionFile: ctx.sessionFile,
              }),
              timeoutMs: assessTimeoutMs,
              ...(ctx?.signal !== undefined && { signal: ctx.signal }),
              platform,
            }),
        }),
      };

      harnessTools.push(entry);
    }
  }

  return harnessTools;
}
