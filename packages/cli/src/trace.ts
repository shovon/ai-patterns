// W3C Trace Context (`TRACEPARENT`), span ID generation, monotonic event
// timestamps (`ts`), and sanitized `run_start.input` helpers for `@ai-patterns/cli`.

import { randomBytes } from "node:crypto";
import type { FilePart, TextPart } from "@ai-patterns/conversation";

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export type ParsedTraceparent = {
  readonly traceId: string;
  readonly parentSpanId: string;
  readonly flags: string;
};

/**
 * Parses a W3C Trace Context `TRACEPARENT` value (`00-<traceId>-<parentSpanId>-<flags>`).
 * Returns `undefined` for missing or malformed inputs (including all-zero IDs).
 */
export function parseTraceparent(
  raw: string | undefined,
): ParsedTraceparent | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  const match = TRACEPARENT_RE.exec(trimmed);
  if (!match) return undefined;
  const traceId = match[1]!;
  const parentSpanId = match[2]!;
  const flags = match[3]!;
  if (traceId === ZERO_TRACE_ID || parentSpanId === ZERO_SPAN_ID) {
    return undefined;
  }
  return { traceId, parentSpanId, flags };
}

/** Formats a W3C `TRACEPARENT` header/env value. */
export const formatTraceparent = (
  traceId: string,
  spanId: string,
  flags = "01",
): string => `00-${traceId}-${spanId}-${flags}`;

const randomNonZeroHex = (bytes: number): string => {
  const zero = "0".repeat(bytes * 2);
  for (;;) {
    const hex = randomBytes(bytes).toString("hex");
    if (hex !== zero) return hex;
  }
};

export const generateTraceId = (): string => randomNonZeroHex(16);
export const generateSpanId = (): string => randomNonZeroHex(8);

export type TraceFields = {
  readonly ts: number;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const hasValidOpenFields = (v: Record<string, unknown>): boolean =>
  (v.settings === undefined || isPlainObject(v.settings)) &&
  (v.details === undefined || isPlainObject(v.details));

/** Validates a single `(TextPart | FilePart)` prompt part. */
export const isPromptPart = (v: unknown): v is TextPart | FilePart =>
  isPlainObject(v) &&
  hasValidOpenFields(v) &&
  ((v.type === "text" && typeof v.text === "string") ||
    (v.type === "file" &&
      typeof v.mediaType === "string" &&
      v.mediaType.trim().length > 0 &&
      (v.data === undefined || typeof v.data === "string") &&
      (v.url === undefined || typeof v.url === "string") &&
      (typeof v.data === "string" || typeof v.url === "string")));

/** Parses a prompt input accepted by `--mode rpc`, `--parts`, and `Runner.steer()`. */
export const parsePromptInput = (
  v: unknown,
): string | readonly (TextPart | FilePart)[] | undefined => {
  if (typeof v === "string") return v.trim().length > 0 ? v : undefined;
  if (Array.isArray(v) && v.length > 0 && v.every(isPromptPart)) {
    return v.some((p) => p.type === "file" || p.text.trim().length > 0)
      ? v
      : undefined;
  }
  return undefined;
};

export type SanitizedPromptPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "file";
      readonly mediaType: string;
      readonly url?: string;
      readonly bytes?: number;
    };

export type SanitizedPromptInput = string | readonly SanitizedPromptPart[];

/**
 * Sanitizes prompt input for `run_start.input`, omitting raw inline base64
 * `FilePart.data` while preserving `mediaType`, `url`, and decoded byte size.
 */
export function sanitizePromptInput(
  input: string | readonly (TextPart | FilePart)[],
): SanitizedPromptInput {
  if (typeof input === "string") return input;
  return input.map((part): SanitizedPromptPart => {
    if (part.type === "text") {
      return { type: "text", text: part.text };
    }
    const url = "url" in part ? part.url : undefined;
    const data = "data" in part ? part.data : undefined;
    return {
      type: "file",
      mediaType: part.mediaType,
      ...(url !== undefined && { url }),
      ...(data !== undefined && {
        bytes: Buffer.byteLength(data, "base64"),
      }),
    };
  });
}

export type RunTraceOptions = {
  readonly traceparent?: string;
  readonly now?: () => number;
  readonly makeTraceId?: () => string;
  readonly makeSpanId?: () => string;
};

export type TraceableEventShape =
  | { readonly type: "turn_start" }
  | { readonly type: "reasoning_delta" }
  | { readonly type: "text_delta" }
  | { readonly type: "tool_call" }
  | { readonly type: "tool_start"; readonly call: { readonly id: string } }
  | { readonly type: "tool_output"; readonly callId: string }
  | { readonly type: "tool_done"; readonly call: { readonly id: string } }
  | { readonly type: "approval_needed" }
  | { readonly type: "steer_applied" }
  | { readonly type: "notice" }
  | { readonly type: "turn_end" };

export type RunTrace = {
  readonly traceId: string;
  readonly runSpanId: string;
  readonly parentSpanId?: string;
  readonly flags: string;
  /** W3C `TRACEPARENT` for the enclosing run (used by `--post-turn`). */
  readonly runTraceparent: () => string;
  /** W3C `TRACEPARENT` for the currently executing tool call, falling back to the run. */
  readonly activeToolTraceparent: () => string;
  /** W3C `TRACEPARENT` for a specific `callId` (concurrent-safe), falling back to the run. */
  readonly toolTraceparent: (callId?: string) => string;
  /** Stamps `ts` + trace IDs for `run_start` (monotonically clamped; reuses `traceId`/`runSpanId` on RPC resume). */
  readonly startRun: () => TraceFields;
  /** Stamps `ts` + trace IDs for `run_end` (monotonically >= run start timestamp). */
  readonly endRun: () => TraceFields;
  /** Opens a tool span before `answer(call)` so `_meta.aip.traceparent` carries the exact `toolSpanId`. */
  readonly beginTool: (callId: string) => string;
  /** Clears the active tool pointer after `answer(call)` completes, optionally discarding its span on abort/error. */
  readonly endTool: (
    callId: string,
    options?: { readonly discard?: boolean },
  ) => void;
  /** Stamps `ts` + trace/span IDs for a `RunnerEvent` and updates turn/tool span state. */
  readonly stampEvent: (ev: TraceableEventShape) => TraceFields;
};

/**
 * Tracks W3C trace/span correlation and monotonically clamped epoch-ms
 * timestamps across one logical run (including RPC `approval_needed` -> `resume`).
 */
export function createRunTrace(options: RunTraceOptions = {}): RunTrace {
  const now = options.now ?? Date.now;
  const makeTraceId = options.makeTraceId ?? generateTraceId;
  const makeSpanId = options.makeSpanId ?? generateSpanId;

  const parsed = parseTraceparent(options.traceparent);
  const traceId = parsed?.traceId ?? makeTraceId();
  const parentSpanId = parsed?.parentSpanId;
  const flags = parsed?.flags ?? "01";
  const runSpanId = makeSpanId();

  let lastTs: number | undefined;
  let activeTurnSpanId: string | undefined;
  let activeToolSpanId: string | undefined;
  const toolSpans = new Map<string, string>();

  const nextTs = (): number => {
    const t = now();
    lastTs = lastTs !== undefined && t < lastTs ? lastTs : t;
    return lastTs;
  };

  const runFields = (ts: number): TraceFields => ({
    ts,
    traceId,
    spanId: runSpanId,
    ...(parentSpanId !== undefined && { parentSpanId }),
  });

  const childFields = (ts: number, spanId: string): TraceFields => ({
    ts,
    traceId,
    spanId,
    parentSpanId: runSpanId,
  });

  const ensureToolSpan = (callId: string): string => {
    let spanId = toolSpans.get(callId);
    if (!spanId) {
      spanId = makeSpanId();
      toolSpans.set(callId, spanId);
    }
    return spanId;
  };

  return {
    traceId,
    runSpanId,
    ...(parentSpanId !== undefined && { parentSpanId }),
    flags,

    runTraceparent: () => formatTraceparent(traceId, runSpanId, flags),

    activeToolTraceparent: () =>
      formatTraceparent(traceId, activeToolSpanId ?? runSpanId, flags),

    toolTraceparent: (callId) => {
      if (callId && callId.length > 0) {
        const spanId = toolSpans.get(callId);
        if (spanId) return formatTraceparent(traceId, spanId, flags);
      }
      return formatTraceparent(traceId, runSpanId, flags);
    },

    startRun() {
      return runFields(nextTs());
    },

    endRun() {
      activeTurnSpanId = undefined;
      activeToolSpanId = undefined;
      toolSpans.clear();
      return runFields(nextTs());
    },

    beginTool(callId) {
      const spanId = ensureToolSpan(callId);
      activeToolSpanId = spanId;
      return spanId;
    },

    endTool(callId, endOptions) {
      const spanId = toolSpans.get(callId);
      if (spanId && activeToolSpanId === spanId) {
        activeToolSpanId = undefined;
      }
      if (endOptions?.discard) {
        toolSpans.delete(callId);
      }
    },

    stampEvent(ev) {
      switch (ev.type) {
        case "turn_start": {
          const spanId = makeSpanId();
          activeTurnSpanId = spanId;
          return childFields(nextTs(), spanId);
        }
        case "reasoning_delta":
        case "text_delta":
        case "tool_call": {
          if (activeTurnSpanId) {
            return childFields(nextTs(), activeTurnSpanId);
          }
          return runFields(nextTs());
        }
        case "turn_end": {
          if (activeTurnSpanId) {
            const spanId = activeTurnSpanId;
            activeTurnSpanId = undefined;
            return childFields(nextTs(), spanId);
          }
          return runFields(nextTs());
        }
        case "tool_start": {
          const spanId = ensureToolSpan(ev.call.id);
          return childFields(nextTs(), spanId);
        }
        case "tool_output": {
          const spanId = toolSpans.get(ev.callId);
          if (spanId) {
            return childFields(nextTs(), spanId);
          }
          return runFields(nextTs());
        }
        case "tool_done": {
          const spanId = ensureToolSpan(ev.call.id);
          toolSpans.delete(ev.call.id);
          if (activeToolSpanId === spanId) {
            activeToolSpanId = undefined;
          }
          return childFields(nextTs(), spanId);
        }
        case "notice": {
          if (activeTurnSpanId) {
            return childFields(nextTs(), activeTurnSpanId);
          }
          return runFields(nextTs());
        }
        case "approval_needed":
        case "steer_applied":
          return runFields(nextTs());
      }
    },
  };
}
