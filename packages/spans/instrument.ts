// Runtime-agnostic ambient span instrumentor for `Provider` and `Answer` seams.
// Zero Node-specific imports: pass `nodeAmbient()` from `@ai-patterns/spans/node`
// in Node/Bun/Deno/Workers, or supply any custom `Ambient<string>`.

import type { Part, ToolCall, ToolResult } from "@ai-patterns/conversation";
import type { SpanEvent, SpanKind, SpanStatus } from "./tree.ts";

/** Two-method dynamic scope contract (implemented by `nodeAmbient()` over `AsyncLocalStorage`). */
export type Ambient<T> = {
  readonly current: () => T | undefined;
  readonly run: <R>(value: T, fn: () => R) => R;
};

/** Tool-answering callback shape compatible with `@ai-patterns/agent-loop`'s `Answer`. */
export type SpanAnswer = (
  call: ToolCall,
  signal?: AbortSignal,
) => Promise<ToolResult | undefined> | ToolResult | undefined;

/** Instrumentor returned by `createSpans()`. */
export type SpanScope<Detail = unknown> = {
  /** Wraps a composite agent `Provider` for grouping/lifecycle without duplicating child chunks. */
  readonly scope: <R, C extends Part>(
    name: string,
    inner: (request: R) => AsyncIterable<C>,
  ) => (request: R) => AsyncIterable<C>;
  /** Wraps a leaf model `Provider`, recording every streamed `Part | End` chunk under its span. */
  readonly provider: <R, C extends Part>(
    name: string,
    inner: (request: R) => AsyncIterable<C>,
  ) => (request: R) => AsyncIterable<C>;
  /** Wraps a tool `Answer` callback, minting a unique `spanId` with `toolCallId` and `input` metadata. */
  readonly answer: (inner: SpanAnswer) => SpanAnswer;
  /** Emits a structured detail event on the active span (or an explicitly captured `spanId`). */
  readonly emit: (detail: Detail, spanId?: string) => void;
  /** Returns the currently active `spanId`, if any. */
  readonly currentId: () => string | undefined;
};

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Optional customization hooks for `createSpans()`. */
export type CreateSpansOptions = {
  /**
   * Custom span ID generator (defaults to `span-1`, `span-2`, ...).
   * Useful for deterministic path-derived IDs or sharing one counter across
   * multiple branch-scoped `createSpans()` instances in workflow sandboxes.
   */
  readonly makeId?: (info: {
    readonly kind: SpanKind;
    readonly name: string;
    readonly parentId?: string;
    readonly toolCallId?: string;
  }) => string;
  /** Custom clock returning epoch milliseconds (defaults to `Date.now`). */
  readonly now?: () => number;
};

/**
 * Creates a span instrumentor backed by `ambient`. Emits plain-JSON `SpanEvent`s
 * to `onEvent` and optionally notifies `onSpanClose` when any span terminates
 * (useful for wiring `askChannel.cancelBySpan`).
 */
export function createSpans<Detail = unknown>(
  ambient: Ambient<string>,
  onEvent: (event: SpanEvent<Detail>) => void,
  onSpanClose?: (spanId: string, status: Exclude<SpanStatus, "running">) => void,
  options?: CreateSpansOptions,
): SpanScope<Detail> {
  let seq = 0;
  const now = options?.now ?? Date.now;
  const makeId = options?.makeId ?? (() => `span-${++seq}`);

  const open = (
    kind: SpanKind,
    name: string,
    meta?: { toolCallId?: string; input?: unknown },
  ) => {
    const parentId = ambient.current();
    const id = makeId({
      kind,
      name,
      ...(parentId !== undefined && { parentId }),
      ...(meta?.toolCallId !== undefined && { toolCallId: meta.toolCallId }),
    });
    let closed = false;

    onEvent({
      type: "span_open",
      id,
      ...(parentId !== undefined && { parentId }),
      kind,
      name,
      ...(meta?.toolCallId !== undefined && { toolCallId: meta.toolCallId }),
      ...(meta?.input !== undefined && { input: meta.input }),
      startedAt: now(),
    });

    const close = (
      status: Exclude<SpanStatus, "running">,
      error?: unknown,
    ) => {
      if (closed) return;
      closed = true;
      onEvent({
        type: "span_close",
        id,
        status,
        endedAt: now(),
        ...(error !== undefined && { error: errorMessage(error) }),
      });
      onSpanClose?.(id, status);
    };

    const discard = () => {
      if (closed) return;
      closed = true;
      onEvent({ type: "span_discard", id });
      onSpanClose?.(id, "cancelled");
    };

    return { id, close, discard };
  };

  const wrapStream = <R, C extends Part>(
    kind: "scope" | "provider",
    name: string,
    inner: (request: R) => AsyncIterable<C>,
    recordChunks: boolean,
  ): ((request: R) => AsyncIterable<C>) =>
    async function* (request) {
      const { id, close } = open(kind, name);
      // Bind iterator creation, `.next()`, and `.return()` so ambient context
      // stays attached across lazy `AsyncGenerator` pulls and early `break`.
      const iter = ambient.run(id, () => inner(request)[Symbol.asyncIterator]());
      try {
        for (;;) {
          const step = await ambient.run(id, () => iter.next());
          if (step.done) break;
          if (recordChunks) {
            onEvent({ type: "span_chunk", id, chunk: step.value });
          }
          yield step.value;
        }
        close("done");
      } catch (err) {
        close("error", err);
        throw err;
      } finally {
        try {
          await ambient.run(id, () => iter.return?.());
        } finally {
          close("cancelled");
        }
      }
    };

  const scope = <R, C extends Part>(
    name: string,
    inner: (request: R) => AsyncIterable<C>,
  ): ((request: R) => AsyncIterable<C>) => wrapStream("scope", name, inner, false);

  const provider = <R, C extends Part>(
    name: string,
    inner: (request: R) => AsyncIterable<C>,
  ): ((request: R) => AsyncIterable<C>) => wrapStream("provider", name, inner, true);

  const answer =
    (inner: SpanAnswer): SpanAnswer =>
    async (call, signal) => {
      const { id, close, discard } = open("tool", call.name, {
        toolCallId: call.id,
        input: call.input,
      });
      try {
        const res = await ambient.run(id, () => inner(call, signal));
        if (res === undefined) {
          discard();
          return undefined;
        }
        onEvent({ type: "span_chunk", id, chunk: res });
        close(res.error ? "error" : "done");
        return res;
      } catch (err) {
        close(signal?.aborted ? "cancelled" : "error", err);
        throw err;
      }
    };

  const emit = (
    detail: Detail,
    spanId: string | undefined = ambient.current(),
  ) => {
    if (!spanId) return;
    onEvent({ type: "span_detail", id: spanId, detail });
  };

  return {
    scope,
    provider,
    answer,
    emit,
    currentId: () => ambient.current(),
  };
}
