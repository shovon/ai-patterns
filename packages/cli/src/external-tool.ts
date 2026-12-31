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

import { spawn, type ChildProcess } from "node:child_process";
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

/**
 * Terminates a spawned subprocess and its descendants.
 * - On POSIX: sends `sig` to the detached process group (`-pid`), falling back to `pid`.
 * - On Windows: invokes `taskkill /pid <pid> /t /f` directly (with async `error` listener
 *   falling back to `process.kill(pid)`) so descendant trees are never orphaned.
 */
export const terminateProcessTree = (
  pid: number | undefined,
  sig: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
): void => {
  if (!pid) return;
  if (platform === "win32") {
    const fallbackKill = () => {
      try {
        process.kill(pid);
      } catch {
        // Process already exited.
      }
    };
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", fallbackKill);
      killer.unref();
    } catch {
      fallbackKill();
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
    const trimmedKey = typeof s.key === "string" ? s.key.trim() : "";
    if (
      trimmedKey.length > 0 &&
      (s.label === undefined || typeof s.label === "string")
    ) {
      scope = {
        key: trimmedKey,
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
    } else if (remaining >= 2) {
      result.push({ ...part, text: clipOutput(part.text, remaining) });
      remaining = 0;
    } else {
      remaining = 0;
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

type SubprocessOptions = {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdinText?: string;
  readonly captureStderr: "none" | "snippet" | "full";
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly escalationMs: number;
  readonly signal?: AbortSignal;
  readonly streamStdout?: boolean;
  readonly onOutput?: (chunk: ToolOutputChunk) => void;
  readonly platform: NodeJS.Platform;
};

type SubprocessResult =
  | { readonly kind: "aborted"; readonly reason: unknown }
  | { readonly kind: "spawn_error"; readonly error: Error }
  | {
      readonly kind: "closed";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
      readonly timedOut: boolean;
      readonly overflowed: boolean;
      readonly stdout: Buffer;
      readonly stderr: Buffer;
      readonly combined: Buffer;
    };

/**
 * Shared bounded subprocess runner for `--spec`, `--assess`, and execution:
 * - Catches synchronous and asynchronous `spawn()` errors uniformly.
 * - Enforces a single shared byte cap (clearing the timeout timer on overflow so
 *   `timedOut` and `overflowed` never race).
 * - Cleans up process trees on POSIX (PGID SIGTERM -> SIGKILL) and Windows (`taskkill /t /f`).
 */
const runSubprocess = (opts: SubprocessOptions): Promise<SubprocessResult> => {
  const {
    bin,
    args,
    cwd,
    env,
    stdinText,
    captureStderr,
    maxBytes,
    timeoutMs,
    escalationMs,
    signal,
    streamStdout = false,
    onOutput,
    platform,
  } = opts;

  if (signal?.aborted) {
    return Promise.resolve({
      kind: "aborted",
      reason: signal.reason ?? new DOMException("Aborted", "AbortError"),
    });
  }

  return new Promise((resolveProc) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, [...args], {
        cwd,
        env,
        detached: platform !== "win32",
        windowsHide: true,
        stdio: [
          stdinText !== undefined ? "pipe" : "ignore",
          "pipe",
          captureStderr === "none" ? "ignore" : "pipe",
        ],
      });
    } catch (err) {
      resolveProc({
        kind: "spawn_error",
        error: err instanceof Error ? err : new Error(String(err)),
      });
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const combinedChunks: Buffer[] = [];
    let totalBytes = 0;
    let snippetStderrBytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;
    const outDec = streamStdout ? new StringDecoder("utf8") : undefined;
    const errDec =
      captureStderr === "full" && onOutput
        ? new StringDecoder("utf8")
        : undefined;

    const terminate = () => {
      if (platform === "win32") {
        terminateProcessTree(child.pid, "SIGKILL", platform);
        return;
      }
      terminateProcessTree(child.pid, "SIGTERM", platform);
      killEscalation ??= setTimeout(
        () => terminateProcessTree(child.pid, "SIGKILL", platform),
        escalationMs,
      );
      killEscalation.unref();
    };

    const onAbort = () => {
      clearTimeout(timer);
      terminate();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (res: SubprocessResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveProc(res);
    };

    const timer = setTimeout(() => {
      if (overflowed || signal?.aborted) return;
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (buf: Buffer) => {
      if (overflowed) return;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        overflowed = true;
        clearTimeout(timer);
        terminate();
        return;
      }
      stdoutChunks.push(buf);
      if (captureStderr === "full") combinedChunks.push(buf);
      if (outDec) {
        const decoded = outDec.write(buf);
        if (decoded) onOutput?.({ stream: "stdout", text: decoded });
      }
    });

    child.stderr?.on("data", (buf: Buffer) => {
      if (captureStderr === "snippet") {
        if (snippetStderrBytes >= 8 * 1024) return;
        const remaining = 8 * 1024 - snippetStderrBytes;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        snippetStderrBytes += slice.length;
        stderrChunks.push(slice);
        return;
      }
      if (overflowed) return;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        overflowed = true;
        clearTimeout(timer);
        terminate();
        return;
      }
      stderrChunks.push(buf);
      combinedChunks.push(buf);
      if (errDec) {
        const decoded = errDec.write(buf);
        if (decoded) onOutput?.({ stream: "stderr", text: decoded });
      }
    });

    if (stdinText !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when the child exits before reading stdin.
      });
      child.stdin.end(stdinText);
    }

    child.on("error", (err) => {
      if (signal?.aborted) {
        finish({
          kind: "aborted",
          reason: signal.reason ?? new DOMException("Aborted", "AbortError"),
        });
        return;
      }
      finish({ kind: "spawn_error", error: err });
    });

    child.on("close", (code, sig) => {
      if (outDec) {
        const tailOut = outDec.end();
        if (tailOut) onOutput?.({ stream: "stdout", text: tailOut });
      }
      if (errDec) {
        const tailErr = errDec.end();
        if (tailErr) onOutput?.({ stream: "stderr", text: tailErr });
      }
      if (signal?.aborted) {
        finish({
          kind: "aborted",
          reason: signal.reason ?? new DOMException("Aborted", "AbortError"),
        });
        return;
      }
      finish({
        kind: "closed",
        code,
        signal: sig,
        timedOut,
        overflowed,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        combined: Buffer.concat(combinedChunks),
      });
    });
  });
};

const runSpecCommand = async (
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
  const res = await runSubprocess({
    bin: argv[0]!,
    args: [...argv.slice(1), "--spec"],
    cwd,
    env: stripAipEnv(baseEnv),
    captureStderr: "snippet",
    maxBytes: MAX_SPEC_STDOUT_BYTES,
    timeoutMs,
    escalationMs: 250,
    ...(signal !== undefined && { signal }),
    platform,
  });

  if (res.kind === "aborted") throw res.reason;
  if (res.kind === "spawn_error") {
    throw new Error(`${label}: failed to run --spec: ${res.error.message}`);
  }

  const stderrText = res.stderr.toString("utf8").trim();
  const stderrClip =
    stderrText.length > MAX_STDERR_ERROR_CHARS
      ? `${stderrText.slice(0, MAX_STDERR_ERROR_CHARS)}…`
      : stderrText;

  if (res.overflowed) {
    throw new Error(`${label}: --spec stdout exceeded 2 MiB.`);
  }
  if (res.timedOut) {
    throw new Error(
      `${label}: --spec timed out after ${timeoutMs}ms${stderrClip ? `: ${stderrClip}` : ""}`,
    );
  }
  if (res.code !== 0) {
    const status =
      res.code !== null
        ? `exit ${res.code}`
        : `signal ${res.signal ?? "unknown"}`;
    throw new Error(
      `${label}: --spec failed (${status})${stderrClip ? `: ${stderrClip}` : ""}`,
    );
  }

  const rawStdout = res.stdout.toString("utf8").trim();
  if (!rawStdout) {
    throw new Error(`${label}: --spec produced empty stdout.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdout);
  } catch (err) {
    throw new Error(
      `${label}: --spec returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return parseToolSpecResponse(parsed, label);
};

const runAssessCommand = async (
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
  const res = await runSubprocess({
    bin: argv[0]!,
    args: [...argv.slice(1), "--assess"],
    cwd,
    env: {
      ...stripAipEnv(baseEnv),
      ...(sessionFile !== undefined && { AIP_SESSION_FILE: sessionFile }),
    },
    stdinText: `${JSON.stringify({ id: call.id, name: call.name, input: call.input })}\n`,
    captureStderr: "none",
    maxBytes: MAX_ASSESS_STDOUT_BYTES,
    timeoutMs,
    escalationMs: 250,
    ...(signal !== undefined && { signal }),
    platform,
  });

  if (res.kind === "aborted") throw res.reason;
  if (res.kind === "spawn_error") {
    return { concern: { level: "confirm" } };
  }
  if (res.code !== 0 || res.timedOut || res.overflowed) {
    return { concern: { level: "confirm" } };
  }

  const rawStdout = res.stdout.toString("utf8").trim();
  if (!rawStdout) {
    return { concern: { level: "confirm" } };
  }
  try {
    return parseToolAssessmentResponse(JSON.parse(rawStdout));
  } catch {
    return { concern: { level: "confirm" } };
  }
};

const runExternalCall = async (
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

  const res = await runSubprocess({
    bin: argv[0]!,
    args: argv.slice(1),
    cwd,
    env,
    stdinText: `${JSON.stringify({ id: call.id, name: call.name, input: call.input })}\n`,
    captureStderr: "full",
    maxBytes: MAX_EXTERNAL_BUFFER_BYTES,
    timeoutMs: timeoutSec * 1000,
    escalationMs: 1000,
    ...(signal !== undefined && { signal }),
    streamStdout: outputMode === "text",
    ...(onOutput !== undefined && { onOutput }),
    platform,
  });

  if (res.kind === "aborted") throw res.reason;
  if (res.kind === "spawn_error") {
    return toolResult(call, [textPart(res.error.message)], { error: true });
  }

  if (res.overflowed || res.timedOut || res.code !== 0) {
    const errorBuf =
      outputMode === "parts" && res.overflowed ? res.stderr : res.combined;
    const combined = clipOutput(errorBuf.toString("utf8"));
    const status = res.overflowed
      ? "output exceeded 16 MiB"
      : res.timedOut
        ? `stopped after ${timeoutSec}s`
        : res.code !== null
          ? `exit ${res.code}`
          : `signal ${res.signal ?? "unknown"}`;
    return toolResult(call, [textPart(`${combined}\n(${status})`.trim())], {
      error: true,
    });
  }

  if (outputMode === "parts") {
    const parsed = parseToolPartsStdout(res.stdout.toString("utf8"));
    if (!parsed.ok) {
      return toolResult(call, [textPart(parsed.error)], { error: true });
    }
    return toolResult(call, parsed.content);
  }

  const out = clipOutput(res.stdout.toString("utf8"));
  return toolResult(call, [textPart(out.trim() || "(no output)")]);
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
