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
  /** Stamps `ts` + trace IDs for `run_start` (idempotent on start timestamp for RPC resume). */
  readonly startRun: () => TraceFields;
  /** Stamps `ts` + trace IDs for `run_end` (monotonically >= run start timestamp). */
  readonly endRun: () => TraceFields;
  /** Opens a tool span before `answer(call)` so `_meta.aip.traceparent` carries the exact `toolSpanId`. */
  readonly beginTool: (callId: string) => string;
  /** Clears the active tool pointer after `answer(call)` completes. */
  readonly endTool: (callId: string) => void;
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

  let runStartTs: number | undefined;
  let activeTurnSpanId: string | undefined;
  let activeTurnStartTs: number | undefined;
  let activeToolSpanId: string | undefined;
  const toolSpans = new Map<string, { readonly spanId: string; startTs?: number }>();

  const clampTs = (floor?: number): number => {
    const t = now();
    return floor !== undefined && t < floor ? floor : t;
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

  const ensureToolSpan = (callId: string): { readonly spanId: string; startTs?: number } => {
    let entry = toolSpans.get(callId);
    if (!entry) {
      entry = { spanId: makeSpanId() };
      toolSpans.set(callId, entry);
    }
    return entry;
  };

  return {
    traceId,
    runSpanId,
    ...(parentSpanId !== undefined && { parentSpanId }),
    flags,

    runTraceparent: () => formatTraceparent(traceId, runSpanId, flags),

    activeToolTraceparent: () =>
      formatTraceparent(traceId, activeToolSpanId ?? runSpanId, flags),

    startRun() {
      const ts = clampTs(runStartTs);
      runStartTs ??= ts;
      return runFields(ts);
    },

    endRun() {
      const ts = clampTs(runStartTs);
      activeTurnSpanId = undefined;
      activeTurnStartTs = undefined;
      activeToolSpanId = undefined;
      return runFields(ts);
    },

    beginTool(callId) {
      const entry = ensureToolSpan(callId);
      activeToolSpanId = entry.spanId;
      return entry.spanId;
    },

    endTool(callId) {
      const entry = toolSpans.get(callId);
      if (entry && activeToolSpanId === entry.spanId) {
        activeToolSpanId = undefined;
      }
    },

    stampEvent(ev) {
      switch (ev.type) {
        case "turn_start": {
          const ts = clampTs(runStartTs);
          const spanId = makeSpanId();
          activeTurnSpanId = spanId;
          activeTurnStartTs = ts;
          return childFields(ts, spanId);
        }
        case "reasoning_delta":
        case "text_delta":
        case "tool_call": {
          if (activeTurnSpanId) {
            return childFields(clampTs(activeTurnStartTs), activeTurnSpanId);
          }
          return runFields(clampTs(runStartTs));
        }
        case "turn_end": {
          if (activeTurnSpanId) {
            const spanId = activeTurnSpanId;
            const ts = clampTs(activeTurnStartTs);
            activeTurnSpanId = undefined;
            activeTurnStartTs = undefined;
            return childFields(ts, spanId);
          }
          return runFields(clampTs(runStartTs));
        }
        case "tool_start": {
          const entry = ensureToolSpan(ev.call.id);
          const ts = clampTs(runStartTs);
          entry.startTs = ts;
          return childFields(ts, entry.spanId);
        }
        case "tool_output": {
          const entry = toolSpans.get(ev.callId);
          if (entry) {
            return childFields(clampTs(entry.startTs ?? runStartTs), entry.spanId);
          }
          return runFields(clampTs(runStartTs));
        }
        case "tool_done": {
          const entry = ensureToolSpan(ev.call.id);
          const ts = clampTs(entry.startTs ?? runStartTs);
          toolSpans.delete(ev.call.id);
          if (activeToolSpanId === entry.spanId) {
            activeToolSpanId = undefined;
          }
          return childFields(ts, entry.spanId);
        }
        case "notice": {
          if (activeTurnSpanId) {
            return childFields(clampTs(activeTurnStartTs), activeTurnSpanId);
          }
          return runFields(clampTs(runStartTs));
        }
        case "approval_needed":
          return runFields(clampTs(runStartTs));
      }
    },
  };
}
