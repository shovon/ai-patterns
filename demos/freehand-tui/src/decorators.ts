// Pure `Provider -> Provider` combinators composed via `pipe()`.
// Preserves full `Provider<AnyMessage, Part>` closure so the composed Freehand
// agent plugs cleanly into `createThread()`, `traced()`, `fallback()`, and `endpoint-*`.

import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  pendingToolCalls,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Takes,
} from "@ai-patterns/conversation";
import type { Session } from "@ai-patterns/agent-loop";
import type { Meter } from "./meter.ts";
import { isRevertable, type FreehandSession } from "./session.ts";

export type HarnessNotice =
  | { readonly type: "turn_start"; readonly turn: number }
  | {
      readonly type: "retry_transient";
      readonly attempt: number;
      readonly max: number;
      readonly error: unknown;
    }
  | { readonly type: "retry_empty"; readonly attempt: number; readonly max: number }
  | {
      readonly type: "transcript_edited";
      readonly before: number;
      readonly after: number;
    }
  | { readonly type: "transcript_reverted"; readonly error: unknown };

/** Single typed telemetry callback for non-tool harness events (mirrors `traced()`). */
export type NoticeSink = (notice: HarnessNotice) => void;

export const DEFAULT_MAX_TURNS = 40;
export const DEFAULT_MAX_DOLLARS = 20;
export const DEFAULT_MAX_TRANSIENT_RETRIES = 2;
export const DEFAULT_TRANSIENT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_EMPTY_RETRIES = 2;

export class TurnLimitError extends Error {
  constructor(limit: number) {
    super(`maxTurns (${limit}) reached`);
    this.name = "TurnLimitError";
  }
}

/** Left-to-right unary function composition so combinator pipelines read top-to-bottom. */
export const pipe = <T>(
  initial: T,
  ...fns: ReadonlyArray<(value: T) => T>
): T => fns.reduce((acc, fn) => fn(acc), initial);

/** Combines a local abort signal with an optional external signal without leaking listeners. */
export const combineSignals = (
  local: AbortSignal,
  external?: AbortSignal,
): { signal: AbortSignal; unlink: () => void } => {
  if (!external) return { signal: local, unlink: () => {} };
  const combined = new AbortController();
  const onLocal = () => combined.abort(local.reason);
  const onExternal = () => combined.abort(external.reason);
  if (local.aborted) {
    onLocal();
    return { signal: combined.signal, unlink: () => {} };
  }
  if (external.aborted) {
    onExternal();
    return { signal: combined.signal, unlink: () => {} };
  }
  local.addEventListener("abort", onLocal, { once: true });
  external.addEventListener("abort", onExternal, { once: true });
  return {
    signal: combined.signal,
    unlink: () => {
      local.removeEventListener("abort", onLocal);
      external.removeEventListener("abort", onExternal);
    },
  };
};

export const isTransientError = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  } | null;
  const status = e?.status ?? e?.statusCode;
  if (
    status === 429 ||
    (typeof status === "number" && status >= 500 && status < 600)
  ) {
    return true;
  }
  const msg = String(e?.message ?? "");
  return /rate.?limit|overloaded|ECONNRESET|ETIMEDOUT|fetch failed|502|503|504/i.test(
    msg,
  );
};

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Retries pre-stream transient HTTP 429 / 5xx / network errors with exponential backoff. */
export const retryTransient =
  (
    maxRetries = DEFAULT_MAX_TRANSIENT_RETRIES,
    baseDelayMs = DEFAULT_TRANSIENT_BASE_DELAY_MS,
    onNotice?: NoticeSink,
  ) =>
  <R extends { signal?: AbortSignal }, Out extends Part>(
    model: Takes<R, Out>,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      let yielded = false;
      try {
        for await (const chunk of model(request)) {
          yielded = true;
          yield chunk;
        }
        return;
      } catch (err) {
        if (
          yielded ||
          request.signal?.aborted ||
          attempt >= maxRetries ||
          !isTransientError(err)
        ) {
          throw err;
        }
        onNotice?.({
          type: "retry_transient",
          attempt: attempt + 1,
          max: maxRetries,
          error: err,
        });
        await sleep(baseDelayMs * 2 ** attempt, request.signal);
      }
    }
  };

/**
 * Retries silent empty replies (zero non-whitespace text and zero tool calls).
 * Display-only `reasoning` chunks stream live to the UI while `native` blocks,
 * leading whitespace, and `End` stay buffered until real content arrives so
 * discarded attempts never leak into wire history or close the turn early.
 * Calls `onDiscard` with any billed `End` before retrying so usage is metered
 * without advancing the logical turn counter.
 */
export const retryEmpty =
  (
    maxRetries = DEFAULT_MAX_EMPTY_RETRIES,
    opts: {
      onDiscard?: (end: End) => void;
      onNotice?: NoticeSink;
    } = {},
  ) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      const buffered: (Out | End)[] = [];
      let hasContent = false;
      let keepEmpty = false;
      let lastEnd: End | undefined;

      for await (const chunk of model(request)) {
        if (
          (isText(chunk) && chunk.text.trim() !== "") ||
          isToolCall(chunk)
        ) {
          hasContent = true;
        }
        if (
          isEnd(chunk) &&
          (chunk.reason === "pause" || chunk.reason === "length")
        ) {
          keepEmpty = true;
        }
        if (isEnd(chunk)) {
          lastEnd = chunk;
        }
        if (hasContent) {
          if (buffered.length > 0) {
            yield* buffered;
            buffered.length = 0;
          }
          yield chunk;
        } else if (isReasoning(chunk)) {
          yield chunk;
        } else {
          buffered.push(chunk);
        }
      }

      if (hasContent || keepEmpty || attempt >= maxRetries) {
        yield* buffered;
        return;
      }

      if (lastEnd) opts.onDiscard?.(lastEnd);
      opts.onNotice?.({
        type: "retry_empty",
        attempt: attempt + 1,
        max: maxRetries,
      });
    }
  };

/**
 * Recovers once from a pre-stream HTTP 400 caused by a model's disk edit to
 * `transcript.json`, rolling `session` back to the pre-edit snapshot and retrying.
 */
export const withRollback =
  (session: FreehandSession) =>
  <R extends { messages: readonly AnyMessage[] }, Out extends Part>(
    model: Takes<R, Out>,
  ): Takes<R, Out> =>
  async function* (request) {
    let messages = request.messages;
    let rollbackUsed = false;

    for (;;) {
      let accepted = false;
      try {
        for await (const chunk of model({ ...request, messages })) {
          if (!accepted) {
            accepted = true;
            session.accept();
          }
          yield chunk;
        }
        return;
      } catch (err) {
        if (!accepted && !rollbackUsed && isRevertable(err)) {
          const recovered = session.rollback(err);
          if (recovered) {
            messages = recovered;
            rollbackUsed = true;
            continue;
          }
        }
        throw err;
      }
    }
  };

/**
 * Emits one `turn_start` notice per logical model turn (outside retries/rollbacks)
 * and records accepted `End.usage` on `meter`.
 */
export const withMeter =
  (meter: Meter, onNotice?: NoticeSink) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    onNotice?.({ type: "turn_start", turn: meter.stats().turn + 1 });
    for await (const chunk of model(request)) {
      if (isEnd(chunk)) {
        meter.record(chunk.usage, true);
      }
      yield chunk;
    }
  };

export type ResilientOptions = {
  readonly maxTransientRetries?: number;
  readonly transientBaseDelayMs?: number;
  readonly maxEmptyRetries?: number;
};

/**
 * Composes Freehand's standard resilient model pipeline (`Provider -> Provider`):
 * transient backoff -> empty-reply retry (with discarded-token billing) ->
 * HTTP 400 transcript rollback -> logical turn metering & `turn_start` notice.
 */
export const resilient = (
  model: Provider<AnyMessage, Part>,
  session: FreehandSession,
  meter: Meter,
  onNotice?: NoticeSink,
  opts: ResilientOptions = {},
): Provider<AnyMessage, Part> =>
  pipe(
    model,
    retryTransient(
      opts.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES,
      opts.transientBaseDelayMs ?? DEFAULT_TRANSIENT_BASE_DELAY_MS,
      onNotice,
    ),
    retryEmpty(opts.maxEmptyRetries ?? DEFAULT_MAX_EMPTY_RETRIES, {
      onDiscard: (end) => {
        if (end.usage) meter.record(end.usage, false);
      },
      ...(onNotice !== undefined && { onNotice }),
    }),
    withRollback(session),
    withMeter(meter, onNotice),
  );

/**
 * Enforces per-prompt `maxTurns` and cumulative session `maxDollars` on an agent `Provider`.
 * A final answer on turn `maxTurns` without tool calls (or `pause`) succeeds cleanly;
 * attempting to continue into tools or another paused turn throws before tool execution.
 */
export const capped =
  (
    meter: Meter,
    limits: { readonly maxTurns?: number; readonly maxDollars?: number } = {},
  ) =>
  <R, Out extends Part>(agent: Takes<R, Out>): Takes<R, Out> => {
    const maxTurns = limits.maxTurns ?? DEFAULT_MAX_TURNS;
    const maxDollars = limits.maxDollars ?? DEFAULT_MAX_DOLLARS;
    return async function* (request) {
      let promptTurns = 0;
      let turnHadToolCalls = false;

      for await (const chunk of agent(request)) {
        if (isToolCall(chunk)) {
          turnHadToolCalls = true;
        }
        yield chunk;
        if (isEnd(chunk)) {
          promptTurns++;
          const willContinue = turnHadToolCalls || chunk.reason === "pause";
          turnHadToolCalls = false;
          if (willContinue) {
            if (promptTurns >= maxTurns) {
              throw new TurnLimitError(maxTurns);
            }
            if (meter.stats().dollars >= maxDollars) {
              throw new Error(`maxDollars ($${maxDollars}) reached`);
            }
          }
        }
      }
    };
  };

/**
 * Safety invariant around an agent `Provider`: snapshots `session.messages()` on
 * entry, and if an error or abort occurs before any model turn is persisted — or
 * would leave an orphaned `tool_call` or trailing unanswered `user` message in
 * `session` — rolls `session` back cleanly to `beforePrompt`.
 */
export const withPromptGuard =
  (session: Session) =>
  <R, Out extends Part>(agent: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    const beforePrompt = [...(await session.messages())];
    let progressed = false;
    try {
      for await (const chunk of agent(request)) {
        if (isText(chunk) || isEnd(chunk)) {
          progressed = true;
        }
        yield chunk;
      }
    } catch (err) {
      const current = await session.messages();
      const hasTrailingUnansweredUser =
        current.length > beforePrompt.length &&
        current.at(-1)?.from === "user";
      if (
        !progressed ||
        pendingToolCalls(current).length > 0 ||
        hasTrailingUnansweredUser
      ) {
        await session.set(beforePrompt);
      }
      throw err;
    }
  };
