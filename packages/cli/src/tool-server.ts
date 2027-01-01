// Zero-dependency persistent local stdio MCP tool server client (`--tool-server <cmd>`).
// Speaks newline-delimited JSON-RPC 2.0 over a child process's stdin/stdout:
// - Argv parsing: quote-aware splitting, direct `spawn` (no shell wrapper).
// - Startup (`30s` timeout, AbortSignal-wired): forwards startup `stderr` to host stderr,
//   tolerates stray non-JSON `stdout` noise, runs `initialize` -> `notifications/initialized`
//   -> `tools/list` (paginated), validates specs, and fails fast on errors or duplicate names.
// - Post-startup `stderr`: retained strictly in a bounded rolling `16 KiB` ring buffer for
//   crash/error diagnostics; live `tool_output` comes exclusively from MCP `notifications/progress`
//   and `notifications/message`.
// - Execution (`tools/call`): forwards `params._meta.aip` and `progressToken`, maps MCP content
//   blocks (`text`, `image`, `audio`, `resource`, `resource_link`) to `(TextPart | FilePart)[]`
//   (clipping `TextPart`s only to a shared 250k-char budget), sends `notifications/cancelled` on
//   abort/timeout without killing the server, and supports `notifications/tools/list_changed`.
// - Assessment: static MCP annotations fail safe to `"confirm"` (including `readOnlyHint: true`)
//   with `destructiveHint: true` -> `"danger"`; opt-in `capabilities.experimental.aipAssess`
//   invokes `aip/assess` (`2s` timeout, fail-safe fallback).
// - Lifecycle: process-scoped across RPC `new_session` and `load_session`, no silent auto-respawn on crash,
//   and clean `dispose()` teardown (`stdin` EOF -> `1s` grace -> `SIGTERM` -> `SIGKILL` / Windows `taskkill /t /f`).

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
import {
  clipOutput,
  MAX_OUTPUT_CHARS,
  terminateProcessTree,
} from "./process.ts";
import { isRunTimeoutError } from "./decorators.ts";
import { stripAipEnv } from "./meter.ts";
import type {
  ConcernLevel,
  HarnessTool,
  HarnessToolRuntime,
  ToolAssessContext,
  ToolAssessment,
  ToolConcern,
  ToolOutputChunk,
  ToolPresentation,
  ToolScope,
} from "./tools.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const DEFAULT_SERVER_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_SERVER_CALL_TIMEOUT_SEC = 120;
export const DEFAULT_SERVER_ASSESS_TIMEOUT_MS = 2_000;
export const DEFAULT_SERVER_DISPOSE_GRACE_MS = 1_000;
export const MAX_MCP_MESSAGE_BYTES = 16 * 1024 * 1024;
export const MAX_STDERR_RING_BYTES = 16 * 1024;
const MAX_TOOLS_LIST_PAGES = 100;
const MAX_STDERR_DIAGNOSTIC_CHARS = 800;

export type McpToolAnnotations = {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
};

export type McpToolDefinition = {
  readonly spec: ToolSpec;
  readonly annotations?: McpToolAnnotations;
};

export type LoadToolServersOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Propagated `AIP_OBSERVER` value when observers are active. */
  readonly observerEnv?: string;
  readonly clientVersion?: string;
  readonly startupTimeoutMs?: number;
  readonly callTimeoutSec?: number;
  readonly assessTimeoutMs?: number;
  readonly disposeGraceMs?: number;
  readonly signal?: AbortSignal;
  readonly quiet?: boolean;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
  readonly platform?: NodeJS.Platform;
};

export type LoadedToolServers = {
  /** Initial snapshot of discovered tools. */
  readonly tools: readonly HarnessTool[];
  /** Live tool list reflecting any `notifications/tools/list_changed` updates. */
  readonly getTools: () => readonly HarnessTool[];
  /** Awaits any in-flight `notifications/tools/list_changed` refresh across servers. */
  readonly waitForRefresh: (signal?: AbortSignal) => Promise<void>;
  /** Gracefully closes all spawned servers (`stdin` EOF -> `SIGTERM` -> `SIGKILL`). */
  readonly dispose: () => Promise<void>;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const VALID_CONCERN_LEVELS = new Set<ConcernLevel>([
  "none",
  "confirm",
  "danger",
]);

/**
 * Splits a `--tool-server <cmd>` string into `[binary, ...args]` using quote-aware
 * tokenization without invoking a shell.
 */
export function parseToolCommand(
  raw: string,
  platform: NodeJS.Platform = process.platform,
  flagName = "--tool-server",
): string[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${flagName} requires a non-empty command.`);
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
          `Invalid ${flagName} command "${raw}": trailing backslash escape.`,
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
      `Invalid ${flagName} command "${raw}": unterminated ${quote} quote.`,
    );
  }
  if (inToken) {
    tokens.push(cur);
  }
  if (tokens.length === 0 || tokens[0]!.length === 0) {
    throw new Error(
      `Invalid ${flagName} command "${raw}": missing executable.`,
    );
  }
  return tokens;
}

/**
 * Bounded rolling byte buffer keeping the newest `maxBytes` written to it.
 * Used to retain post-startup server `stderr` for crash/error diagnostics.
 */
export class RollingByteBuffer {
  private chunks: Buffer[] = [];
  private total = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = MAX_STDERR_RING_BYTES) {
    this.maxBytes = maxBytes;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0 || this.maxBytes <= 0) return;
    if (chunk.length >= this.maxBytes) {
      this.chunks = [Buffer.from(chunk.subarray(chunk.length - this.maxBytes))];
      this.total = this.maxBytes;
      return;
    }
    this.chunks.push(Buffer.from(chunk));
    this.total += chunk.length;
    while (this.total > this.maxBytes && this.chunks.length > 0) {
      const overflow = this.total - this.maxBytes;
      const first = this.chunks[0]!;
      if (first.length <= overflow) {
        this.chunks.shift();
        this.total -= first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.total -= overflow;
      }
    }
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8").trim();
  }

  get size(): number {
    return this.total;
  }
}

/**
 * Validates and normalizes a `ToolAssessment` JSON payload (e.g. from `aip/assess`).
 * Missing or invalid `concern` falls back to `fallbackConcern` (default `"confirm"`).
 */
export function parseToolAssessmentResponse(
  raw: unknown,
  fallbackConcern: ToolConcern = { level: "confirm" },
): ToolAssessment {
  if (!isPlainObject(raw)) {
    return { concern: fallbackConcern };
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

  let concern: ToolConcern = fallbackConcern;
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

  const parallel = typeof raw.parallel === "boolean" ? raw.parallel : undefined;

  return {
    ...(presentation !== undefined && { presentation }),
    concern,
    ...(scope !== undefined && { scope }),
    ...(parallel !== undefined && { parallel }),
  };
}

/**
 * Maps static MCP tool `annotations` to a fail-safe `ToolAssessment`.
 * `destructiveHint: true` -> `"danger"`; all other tools (including `readOnlyHint: true`)
 * fail safe to `"confirm"`.
 */
export function staticAssessmentForMcpTool(
  annotations?: McpToolAnnotations,
): ToolAssessment {
  if (annotations?.destructiveHint === true) {
    return {
      concern: {
        level: "danger",
        reason: "marked destructive by tool server",
      },
    };
  }
  return { concern: { level: "confirm" } };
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
    result.push(
      textPart(`... [truncated ${droppedChars} additional text chars] ...`),
    );
  }
  return result;
}

/**
 * Converts MCP `tools/call` `content` blocks (`text`, `image`, `audio`, `resource`,
 * `resource_link`) into `@ai-patterns/conversation` `(TextPart | FilePart)[]`,
 * clipping `TextPart`s to a shared budget while keeping `FilePart`s intact.
 */
export function mapMcpContentBlocks(
  rawContent: unknown,
  maxTextChars = MAX_OUTPUT_CHARS,
): (TextPart | FilePart)[] {
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    return [textPart("(no output)")];
  }

  const parts: (TextPart | FilePart)[] = [];
  for (const block of rawContent) {
    if (!isPlainObject(block) || typeof block.type !== "string") {
      parts.push(textPart(JSON.stringify(block)));
      continue;
    }
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(textPart(block.text));
      continue;
    }
    if (
      (block.type === "image" || block.type === "audio") &&
      typeof block.mimeType === "string" &&
      block.mimeType.trim().length > 0 &&
      typeof block.data === "string"
    ) {
      parts.push({
        type: "file",
        mediaType: block.mimeType,
        data: block.data,
      });
      continue;
    }
    if (block.type === "resource" && isPlainObject(block.resource)) {
      const res = block.resource;
      if (typeof res.text === "string") {
        parts.push(textPart(res.text));
        continue;
      }
      if (typeof res.blob === "string") {
        const mediaType =
          typeof res.mimeType === "string" && res.mimeType.trim().length > 0
            ? res.mimeType
            : "application/octet-stream";
        parts.push({ type: "file", mediaType, data: res.blob });
        continue;
      }
    }
    if (block.type === "resource_link" && typeof block.uri === "string") {
      const label =
        typeof block.name === "string" && block.name.trim().length > 0
          ? `${block.name} (${block.uri})`
          : block.uri;
      const desc =
        typeof block.description === "string" &&
        block.description.trim().length > 0
          ? `: ${block.description}`
          : "";
      parts.push(textPart(`${label}${desc}`));
      continue;
    }
    parts.push(textPart(JSON.stringify(block)));
  }

  if (parts.every((p) => p.type === "text" && p.text.trim().length === 0)) {
    return [textPart("(no output)")];
  }
  return clipTextParts(parts, maxTextChars);
}

const parseMcpToolItem = (
  raw: unknown,
  label: string,
  index: number,
): McpToolDefinition => {
  if (!isPlainObject(raw)) {
    throw new Error(
      `${label}: tools/list item at index ${index} must be a JSON object.`,
    );
  }
  if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
    throw new Error(
      `${label}: tools/list item at index ${index} must have a non-empty string "name".`,
    );
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    throw new Error(
      `${label}: tool "${raw.name}" must have a string "description" when provided.`,
    );
  }
  const schema =
    raw.inputSchema !== undefined ? raw.inputSchema : { type: "object" };
  if (!isPlainObject(schema)) {
    throw new Error(
      `${label}: tool "${raw.name}" must have a JSON object "inputSchema".`,
    );
  }
  if (schema.type !== undefined && schema.type !== "object") {
    throw new Error(
      `${label}: tool "${raw.name}" root inputSchema.type must be "object" when specified (got ${JSON.stringify(schema.type)}).`,
    );
  }

  let annotations: McpToolAnnotations | undefined;
  if (isPlainObject(raw.annotations)) {
    const a = raw.annotations;
    annotations = {
      ...(typeof a.readOnlyHint === "boolean" && {
        readOnlyHint: a.readOnlyHint,
      }),
      ...(typeof a.destructiveHint === "boolean" && {
        destructiveHint: a.destructiveHint,
      }),
      ...(typeof a.idempotentHint === "boolean" && {
        idempotentHint: a.idempotentHint,
      }),
      ...(typeof a.openWorldHint === "boolean" && {
        openWorldHint: a.openWorldHint,
      }),
    };
  }

  const spec: ToolSpec = {
    name: raw.name,
    description: typeof raw.description === "string" ? raw.description : "",
    schema,
  };
  return {
    spec,
    ...(annotations !== undefined && { annotations }),
  };
};

type JsonRpcId = number | string;

type PendingRpc = {
  readonly resolve: (result: unknown) => void;
  readonly reject: (err: Error) => void;
};

type JsonRpcErrorObj = {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
};

class McpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(err: JsonRpcErrorObj) {
    super(`MCP error (${err.code}): ${err.message}`);
    this.name = "McpRpcError";
    this.code = err.code;
    this.data = err.data;
  }
}

const formatProgressNotification = (params: unknown): string | undefined => {
  if (!isPlainObject(params)) return undefined;
  if (typeof params.message === "string" && params.message.trim().length > 0) {
    return params.message.endsWith("\n") ? params.message : `${params.message}\n`;
  }
  if (typeof params.progress === "number") {
    if (typeof params.total === "number" && params.total > 0) {
      const pct = Math.min(100, Math.round((params.progress / params.total) * 100));
      return `[progress ${params.progress}/${params.total} (${pct}%)]\n`;
    }
    return `[progress ${params.progress}]\n`;
  }
  return undefined;
};

const formatLogNotification = (params: unknown): string | undefined => {
  if (!isPlainObject(params) || params.data === undefined) return undefined;
  const raw =
    typeof params.data === "string" ? params.data : JSON.stringify(params.data);
  if (!raw) return undefined;
  const level = typeof params.level === "string" ? params.level : undefined;
  const logger = typeof params.logger === "string" ? params.logger : undefined;
  const warnLevels = new Set([
    "warning",
    "error",
    "critical",
    "alert",
    "emergency",
  ]);
  const prefix =
    logger
      ? `[${logger}] `
      : level && warnLevels.has(level)
        ? `[${level}] `
        : "";
  const text = `${prefix}${raw}`;
  return text.endsWith("\n") ? text : `${text}\n`;
};

type McpServerHandle = {
  readonly rawCmd: string;
  readonly getHarnessTools: () => readonly HarnessTool[];
  readonly waitForRefresh: (signal?: AbortSignal) => Promise<void>;
  readonly dispose: () => Promise<void>;
};

const startSingleToolServer = async (
  rawCmd: string,
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly observerEnv?: string;
    readonly clientVersion: string;
    readonly startupTimeoutMs: number;
    readonly callTimeoutSec: number;
    readonly assessTimeoutMs: number;
    readonly disposeGraceMs: number;
    readonly signal?: AbortSignal;
    readonly quiet: boolean;
    readonly stderr: Pick<NodeJS.WriteStream, "write">;
    readonly platform: NodeJS.Platform;
    readonly isNameClaimedByOther: (name: string) => boolean;
  },
): Promise<McpServerHandle> => {
  const {
    cwd,
    baseEnv,
    observerEnv,
    clientVersion,
    startupTimeoutMs,
    callTimeoutSec,
    assessTimeoutMs,
    disposeGraceMs,
    signal: startupSignal,
    quiet,
    stderr,
    platform,
    isNameClaimedByOther,
  } = options;
  const label = `--tool-server "${rawCmd}"`;

  if (startupSignal?.aborted) {
    throw startupSignal.reason ?? new DOMException("Aborted", "AbortError");
  }

  let child: ChildProcess;
  try {
    child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      env: {
        ...stripAipEnv(baseEnv),
        ...(observerEnv !== undefined && { AIP_OBSERVER: observerEnv }),
      },
      detached: platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    throw new Error(
      `${label}: failed to spawn: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const stderrRing = new RollingByteBuffer(MAX_STDERR_RING_BYTES);
  const stderrDec = new StringDecoder("utf8");
  let initializing = true;
  let closed = false;
  let disposing = false;
  let crashReason: string | undefined;
  let supportsAipAssess = false;
  let nextId = 1;

  const pending = new Map<JsonRpcId, PendingRpc>();
  const progressSinks = new Map<string, (chunk: ToolOutputChunk) => void>();
  const activeCallSinks = new Set<(chunk: ToolOutputChunk) => void>();
  let definitions: McpToolDefinition[] = [];
  let harnessTools: HarnessTool[] = [];
  let refreshInFlight: Promise<void> | undefined;
  let refreshQueued = false;

  let resolveExit!: () => void;
  const exited = new Promise<void>((r) => {
    resolveExit = r;
  });

  const formatStderrSnippet = (): string => {
    const raw = stderrRing.text();
    if (!raw) return "";
    return raw.length > MAX_STDERR_DIAGNOSTIC_CHARS
      ? `…${raw.slice(-MAX_STDERR_DIAGNOSTIC_CHARS)}`
      : raw;
  };

  const failAllPending = (err: Error) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(err);
    }
    progressSinks.clear();
    activeCallSinks.clear();
  };

  const markDead = (reason: string) => {
    if (closed) return;
    closed = true;
    const snippet = formatStderrSnippet();
    crashReason = snippet ? `${reason}\nstderr:\n${snippet}` : reason;
    failAllPending(new Error(`${label}: ${crashReason}`));
    resolveExit();
  };

  const writeFrame = (payload: object): void => {
    if (closed || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error(
        `${label}: ${crashReason ?? "tool server is no longer running"}`,
      );
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  const sendNotification = (method: string, params?: unknown): void => {
    if (closed || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      return;
    }
    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          method,
          ...(params !== undefined && { params }),
        })}\n`,
      );
    } catch {
      // Ignore write failures on shutting-down pipe.
    }
  };

  const sendRequest = (
    method: string,
    params: unknown,
    opts: {
      readonly timeoutMs: number;
      readonly signal?: AbortSignal;
      readonly sendCancelOnAbort?: boolean;
      readonly requestId?: number;
    },
  ): Promise<unknown> => {
    if (opts.signal?.aborted) {
      return Promise.reject(
        opts.signal.reason ?? new DOMException("Aborted", "AbortError"),
      );
    }
    if (closed) {
      return Promise.reject(
        new Error(
          `${label}: ${crashReason ?? "tool server is no longer running"}`,
        ),
      );
    }

    const id = opts.requestId ?? nextId++;
    return new Promise((resolveReq, rejectReq) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        pending.delete(id);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (opts.sendCancelOnAbort) {
          sendNotification("notifications/cancelled", {
            requestId: id,
            reason: isRunTimeoutError(opts.signal?.reason)
              ? "timed out"
              : "aborted",
          });
        }
        rejectReq(
          opts.signal?.reason ?? new DOMException("Aborted", "AbortError"),
        );
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        if (opts.sendCancelOnAbort) {
          sendNotification("notifications/cancelled", {
            requestId: id,
            reason: "timed out",
          });
        }
        rejectReq(
          new Error(
            `${label}: ${method} timed out after ${opts.timeoutMs}ms`,
          ),
        );
      }, opts.timeoutMs);
      timer.unref();

      opts.signal?.addEventListener("abort", onAbort, { once: true });

      pending.set(id, {
        resolve: (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolveReq(value);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          rejectReq(err);
        },
      });

      try {
        writeFrame({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined && { params }),
        });
      } catch (err) {
        if (settled) return;
        settled = true;
        cleanup();
        rejectReq(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const fetchAllTools = async (
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<McpToolDefinition[]> => {
    const collected: McpToolDefinition[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOLS_LIST_PAGES; page++) {
      const result = await sendRequest(
        "tools/list",
        cursor !== undefined ? { cursor } : {},
        { timeoutMs, ...(signal !== undefined && { signal }) },
      );
      if (!isPlainObject(result) || !Array.isArray(result.tools)) {
        throw new Error(
          `${label}: tools/list response must contain a "tools" array.`,
        );
      }
      for (let i = 0; i < result.tools.length; i++) {
        collected.push(parseMcpToolItem(result.tools[i], label, i));
      }
      if (
        typeof result.nextCursor === "string" &&
        result.nextCursor.length > 0
      ) {
        if (seenCursors.has(result.nextCursor)) {
          throw new Error(
            `${label}: tools/list returned duplicate pagination cursor "${result.nextCursor}".`,
          );
        }
        seenCursors.add(result.nextCursor);
        cursor = result.nextCursor;
      } else {
        break;
      }
    }
    return collected;
  };

  const buildHarnessToolsFor = (
    defs: readonly McpToolDefinition[],
  ): HarnessTool[] =>
    defs.map((def) => {
      const fallbackAssessment = staticAssessmentForMcpTool(def.annotations);
      const executeMcpCall = async (
        call: ToolCall,
        runtime: HarnessToolRuntime,
        callSignal?: AbortSignal,
      ): Promise<ToolResult> => {
        if (closed) {
          return toolResult(
            call,
            [
              textPart(
                `${label}: ${crashReason ?? "tool server is no longer running"}`,
              ),
            ],
            { error: true },
          );
        }

        const reqId = nextId++;
        const progressToken = `aip-${reqId}`;
        const emitChunk = (chunk: ToolOutputChunk) =>
          runtime.emitOutput(call.id, chunk);
        progressSinks.set(progressToken, emitChunk);
        activeCallSinks.add(emitChunk);

        const ctx = runtime.meterContext(call.id || undefined);
        const aipMeta = {
          sessionFile: ctx.sessionFile,
          cwd: ctx.cwd,
          ...(call.id !== "" && { callId: call.id }),
          turn: ctx.promptTurn,
          sessionTurn: ctx.turn,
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
          ...(ctx.traceparent !== undefined && {
            traceparent: ctx.traceparent,
          }),
        };

        try {
          const rawResult = await sendRequest(
            "tools/call",
            {
              name: def.spec.name,
              arguments: isPlainObject(call.input) ? call.input : {},
              _meta: {
                progressToken,
                aip: aipMeta,
              },
            },
            {
              requestId: reqId,
              timeoutMs: callTimeoutSec * 1000,
              ...(callSignal !== undefined && { signal: callSignal }),
              sendCancelOnAbort: true,
            },
          );

          if (!isPlainObject(rawResult)) {
            return toolResult(
              call,
              [textPart(`${label}: tools/call returned non-object result.`)],
              { error: true },
            );
          }

          const content = mapMcpContentBlocks(rawResult.content);
          return toolResult(call, content, {
            ...(rawResult.isError === true && { error: true }),
          });
        } catch (err) {
          if (callSignal?.aborted) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          return toolResult(call, [textPart(msg)], { error: true });
        } finally {
          progressSinks.delete(progressToken);
          activeCallSinks.delete(emitChunk);
        }
      };

      const entry: HarnessTool = {
        name: def.spec.name,
        spec: def.spec,
        build: (runtime) =>
          resultTool(def.spec, async (input, { call, signal: callSignal }) => {
            const syntheticCall: ToolCall = call ?? {
              type: "tool_call",
              id: "",
              name: def.spec.name,
              input,
            };
            const res = await executeMcpCall(syntheticCall, runtime, callSignal);
            return {
              content: res.content,
              ...(res.error !== undefined && { error: res.error }),
            };
          }),
        // Permissive Answer path: bypasses `@ai-patterns/conversation`'s strict
        // `parse()` so MCP schemas with `format`, `pattern`, `oneOf`, `$ref`, etc.
        // never throw `SchemaError` mid-run.
        answer: (runtime) => async (call, callSignal) => {
          if (call.name !== def.spec.name) return null;
          return executeMcpCall(call, runtime, callSignal);
        },
        ...(supportsAipAssess
          ? {
              assessAsync: true,
              assess: async (
                call: ToolCall,
                ctx?: ToolAssessContext,
              ): Promise<ToolAssessment> => {
                if (ctx?.signal?.aborted) {
                  throw (
                    ctx.signal.reason ??
                    new DOMException("Aborted", "AbortError")
                  );
                }
                if (closed) return fallbackAssessment;
                try {
                  const res = await sendRequest(
                    "aip/assess",
                    {
                      call: {
                        id: call.id,
                        name: call.name,
                        input: call.input,
                      },
                      _meta: {
                        aip: {
                          cwd,
                          ...(ctx?.sessionFile !== undefined && {
                            sessionFile: ctx.sessionFile,
                          }),
                        },
                      },
                    },
                    {
                      timeoutMs: assessTimeoutMs,
                      ...(ctx?.signal !== undefined && { signal: ctx.signal }),
                      sendCancelOnAbort: true,
                    },
                  );
                  return parseToolAssessmentResponse(
                    res,
                    fallbackAssessment.concern ?? { level: "confirm" },
                  );
                } catch (err) {
                  if (ctx?.signal?.aborted) throw err;
                  return fallbackAssessment;
                }
              },
            }
          : {
              assess: () => fallbackAssessment,
            }),
      };

      return entry;
    });

  const refreshTools = (): void => {
    if (closed || disposing) return;
    if (refreshInFlight) {
      refreshQueued = true;
      return;
    }
    refreshInFlight = (async () => {
      try {
        do {
          refreshQueued = false;
          const nextDefs = await fetchAllTools(startupTimeoutMs);
          const localSeen = new Set<string>();
          const filtered: McpToolDefinition[] = [];
          for (const d of nextDefs) {
            if (localSeen.has(d.spec.name) || isNameClaimedByOther(d.spec.name)) {
              continue;
            }
            localSeen.add(d.spec.name);
            filtered.push(d);
          }
          definitions = filtered;
          harnessTools = buildHarnessToolsFor(definitions);
        } while (refreshQueued && !closed && !disposing);
      } catch {
        // Keep existing tool definitions if a background refresh fails.
      } finally {
        refreshInFlight = undefined;
      }
    })();
  };

  const waitForRefresh = async (signal?: AbortSignal): Promise<void> => {
    while (refreshInFlight) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      const current = refreshInFlight;
      if (!signal) {
        await current;
        continue;
      }
      await new Promise<void>((resolveWait, rejectWait) => {
        const onAbort = () => {
          rejectWait(
            signal.reason ?? new DOMException("Aborted", "AbortError"),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void current.finally(() => {
          signal.removeEventListener("abort", onAbort);
          resolveWait();
        });
      });
    }
  };

  const handleJsonLine = (rawLine: string): void => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Tolerate stray non-JSON stdout startup banners / debug lines.
      return;
    }
    if (!isPlainObject(parsed) || parsed.jsonrpc !== "2.0") {
      // Tolerate stray non-JSON-RPC JSON lines on stdout.
      return;
    }

    const hasId =
      typeof parsed.id === "number" || typeof parsed.id === "string";
    const hasMethod = typeof parsed.method === "string";

    // JSON-RPC response
    if (hasId && !hasMethod && ("result" in parsed || "error" in parsed)) {
      const entry = pending.get(parsed.id as JsonRpcId);
      if (!entry) return;
      if (
        "error" in parsed &&
        parsed.error !== undefined &&
        parsed.error !== null
      ) {
        if (isPlainObject(parsed.error)) {
          const code =
            typeof parsed.error.code === "number" ? parsed.error.code : -32000;
          const message =
            typeof parsed.error.message === "string"
              ? parsed.error.message
              : JSON.stringify(parsed.error);
          entry.reject(
            new McpRpcError({ code, message, data: parsed.error.data }),
          );
        } else {
          entry.reject(
            new McpRpcError({
              code: -32000,
              message:
                typeof parsed.error === "string"
                  ? parsed.error
                  : JSON.stringify(parsed.error),
            }),
          );
        }
      } else {
        entry.resolve(parsed.result);
      }
      return;
    }

    // Server-initiated JSON-RPC request
    if (hasId && hasMethod) {
      if (parsed.method === "ping") {
        try {
          writeFrame({ jsonrpc: "2.0", id: parsed.id, result: {} });
        } catch {
          // ignore
        }
      } else {
        try {
          writeFrame({
            jsonrpc: "2.0",
            id: parsed.id,
            error: {
              code: -32601,
              message: `Client does not support method "${parsed.method}"`,
            },
          });
        } catch {
          // ignore
        }
      }
      return;
    }

    // JSON-RPC notification
    if (!hasId && hasMethod) {
      if (parsed.method === "notifications/progress" && isPlainObject(parsed.params)) {
        const token = parsed.params.progressToken;
        const key =
          typeof token === "string" || typeof token === "number"
            ? String(token)
            : undefined;
        const text = formatProgressNotification(parsed.params);
        if (key && text) {
          progressSinks.get(key)?.({ stream: "stderr", text });
        }
      } else if (parsed.method === "notifications/message") {
        const text = formatLogNotification(parsed.params);
        if (text) {
          if (activeCallSinks.size === 1) {
            const [sink] = activeCallSinks;
            sink!({ stream: "stderr", text });
          } else if (activeCallSinks.size > 1) {
            stderrRing.push(Buffer.from(text, "utf8"));
            if (!quiet) {
              stderr.write(text);
            }
          }
        }
      } else if (parsed.method === "notifications/tools/list_changed") {
        refreshTools();
      }
    }
  };

  // Bounded byte-accurate LF-only stdout frame reader
  let lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let lineOverflowed = false;

  const consumeStdout = (chunk: Buffer): void => {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      if (chunk[i] === 0x0a) {
        const slice = chunk.subarray(start, i);
        if (!lineOverflowed) {
          lineBytes += slice.length;
          if (lineBytes > MAX_MCP_MESSAGE_BYTES) {
            lineOverflowed = true;
            failAllPending(
              new Error(`${label}: MCP message exceeded 16 MiB frame limit`),
            );
          } else {
            lineChunks.push(slice);
            const line = Buffer.concat(lineChunks).toString("utf8");
            handleJsonLine(line);
          }
        }
        lineChunks = [];
        lineBytes = 0;
        lineOverflowed = false;
        start = i + 1;
      }
    }

    if (start < chunk.length) {
      const tail = chunk.subarray(start);
      if (!lineOverflowed) {
        lineBytes += tail.length;
        if (lineBytes > MAX_MCP_MESSAGE_BYTES) {
          lineOverflowed = true;
          lineChunks = [];
          failAllPending(
            new Error(`${label}: MCP message exceeded 16 MiB frame limit`),
          );
        } else {
          lineChunks.push(tail);
        }
      }
    }
  };

  child.stdin?.on("error", () => {
    // Ignore EPIPE when server closes early.
  });

  child.stdout?.on("data", consumeStdout);
  child.stdout?.on("end", () => {
    if (!lineOverflowed && lineChunks.length > 0) {
      handleJsonLine(Buffer.concat(lineChunks).toString("utf8"));
      lineChunks = [];
      lineBytes = 0;
    }
  });

  child.stderr?.on("data", (buf: Buffer) => {
    stderrRing.push(buf);
    if (initializing) {
      const decoded = stderrDec.write(buf);
      if (decoded) stderr.write(decoded);
    }
  });

  child.on("error", (err) => {
    markDead(`process error: ${err.message}`);
  });

  child.on("close", (code, sig) => {
    const tail = stderrDec.end();
    if (initializing && tail) stderr.write(tail);
    const status =
      code !== null ? `exited with code ${code}` : `terminated by ${sig ?? "signal"}`;
    markDead(`tool server ${status}`);
  });

  let disposePromise: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    disposing = true;
    disposePromise = (async () => {
      if (closed) return;
      try {
        if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
          child.stdin.end();
        }
      } catch {
        // ignore
      }

      const waitWithTimeout = (ms: number): Promise<boolean> =>
        new Promise((resolveWait) => {
          if (closed) {
            resolveWait(true);
            return;
          }
          const t = setTimeout(() => resolveWait(false), ms);
          t.unref();
          void exited.then(() => {
            clearTimeout(t);
            resolveWait(true);
          });
        });

      if (await waitWithTimeout(disposeGraceMs)) return;

      if (platform === "win32") {
        terminateProcessTree(child.pid, "SIGKILL", platform);
        await waitWithTimeout(1000);
        return;
      }

      terminateProcessTree(child.pid, "SIGTERM", platform);
      if (await waitWithTimeout(500)) return;
      terminateProcessTree(child.pid, "SIGKILL", platform);
      await waitWithTimeout(500);
    })();
    return disposePromise;
  };

  // Startup handshake under one shared deadline + AbortSignal
  const startupAc = new AbortController();
  let startupTimedOut = false;
  const startupTimer = setTimeout(() => {
    startupTimedOut = true;
    startupAc.abort(
      new Error(`${label}: startup timed out after ${startupTimeoutMs}ms`),
    );
  }, startupTimeoutMs);
  startupTimer.unref();

  const onExternalAbort = () => {
    startupAc.abort(
      startupSignal?.reason ?? new DOMException("Aborted", "AbortError"),
    );
  };
  startupSignal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const initResult = await sendRequest(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "aip", version: clientVersion },
      },
      { timeoutMs: startupTimeoutMs, signal: startupAc.signal },
    );

    if (!isPlainObject(initResult)) {
      throw new Error(
        `${label}: initialize response must be a JSON object.`,
      );
    }

    if (
      isPlainObject(initResult.capabilities) &&
      isPlainObject(initResult.capabilities.experimental) &&
      Boolean(initResult.capabilities.experimental.aipAssess)
    ) {
      supportsAipAssess = true;
    }

    sendNotification("notifications/initialized");

    const listed = await fetchAllTools(startupTimeoutMs, startupAc.signal);
    if (listed.length === 0) {
      throw new Error(`${label}: tools/list returned zero tools.`);
    }

    const localSeen = new Set<string>();
    for (const def of listed) {
      if (localSeen.has(def.spec.name)) {
        throw new Error(
          `${label}: duplicate tool name "${def.spec.name}" declared in tools/list.`,
        );
      }
      localSeen.add(def.spec.name);
    }

    definitions = listed;
    harnessTools = buildHarnessToolsFor(definitions);
    const startupTail = stderrDec.end();
    if (startupTail) stderr.write(startupTail);
    initializing = false;
    return {
      rawCmd,
      getHarnessTools: () => harnessTools,
      waitForRefresh,
      dispose,
    };
  } catch (err) {
    initializing = false;
    await dispose();
    if (startupSignal?.aborted) {
      throw startupSignal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (startupTimedOut) {
      const snippet = formatStderrSnippet();
      throw new Error(
        `${label}: startup timed out after ${startupTimeoutMs}ms${snippet ? `\nstderr:\n${snippet}` : ""}`,
      );
    }
    throw err;
  } finally {
    clearTimeout(startupTimer);
    startupSignal?.removeEventListener("abort", onExternalAbort);
  }
};

/**
 * Spawns and initializes one or more persistent local stdio MCP servers from
 * repeatable `--tool-server <cmd>` flags. Fails fast on startup errors or
 * duplicate tool names, tearing down any already-started servers cleanly.
 */
export async function loadToolServers(
  commands: readonly string[],
  options: LoadToolServersOptions,
): Promise<LoadedToolServers> {
  const {
    cwd,
    env: baseEnv = process.env,
    observerEnv,
    clientVersion = "0.0.0",
    startupTimeoutMs = DEFAULT_SERVER_STARTUP_TIMEOUT_MS,
    callTimeoutSec = DEFAULT_SERVER_CALL_TIMEOUT_SEC,
    assessTimeoutMs = DEFAULT_SERVER_ASSESS_TIMEOUT_MS,
    disposeGraceMs = DEFAULT_SERVER_DISPOSE_GRACE_MS,
    signal,
    quiet = false,
    stderr = process.stderr,
    platform = process.platform,
  } = options;

  const handles: McpServerHandle[] = [];
  const disposeAll = async (): Promise<void> => {
    await Promise.allSettled(handles.map((h) => h.dispose()));
  };

  try {
    for (const rawCmd of commands) {
      const argv = parseToolCommand(rawCmd, platform);
      const serverIndex = handles.length;
      const handle = await startSingleToolServer(rawCmd, argv, {
        cwd,
        baseEnv,
        ...(observerEnv !== undefined && { observerEnv }),
        clientVersion,
        startupTimeoutMs,
        callTimeoutSec,
        assessTimeoutMs,
        disposeGraceMs,
        ...(signal !== undefined && { signal }),
        quiet,
        stderr,
        platform,
        isNameClaimedByOther: (name) =>
          handles.some(
            (other, idx) =>
              idx !== serverIndex &&
              other.getHarnessTools().some((t) => t.name === name),
          ),
      });

      // Check against live tool sets of previously started servers (covering any
      // tools added via `notifications/tools/list_changed` during startup).
      for (const tool of handle.getHarnessTools()) {
        const collision = handles.some((other) =>
          other.getHarnessTools().some((t) => t.name === tool.name),
        );
        if (collision) {
          handles.push(handle);
          throw new Error(
            `Duplicate tool name "${tool.name}" declared by --tool-server "${rawCmd}". Each tool must have a unique name.`,
          );
        }
      }

      handles.push(handle);
    }

    const getTools = (): readonly HarnessTool[] =>
      handles.flatMap((h) => h.getHarnessTools());

    const waitForRefresh = async (waitSignal?: AbortSignal): Promise<void> => {
      await Promise.all(handles.map((h) => h.waitForRefresh(waitSignal)));
    };

    return {
      tools: getTools(),
      getTools,
      waitForRefresh,
      dispose: disposeAll,
    };
  } catch (err) {
    await disposeAll();
    throw err;
  }
}
