// Pure `Provider -> Provider` resilience combinators for `@ai-patterns/conversation`.
// Zero filesystem, Node-specific, or provider SDK dependencies.

import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  type AnyMessage,
  type End,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";

/**
 * Endomorphic left-to-right unary composition (`T -> T`).
 * Enforces closure at compile time across `Provider -> Provider` or `Session -> Session` chains.
 */
export const pipe = <T>(
  initial: T,
  ...fns: ReadonlyArray<(value: T) => T>
): T => fns.reduce((acc, fn) => fn(acc), initial);

/** True when `err` looks like a transient HTTP 429 / 5xx / network error. */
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
  return /rate.?limit|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT|fetch failed|502|503|504/i.test(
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

export type RetryTransientOptions = {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly isTransient?: (err: unknown) => boolean;
  readonly onRetry?: (info: {
    readonly attempt: number;
    readonly max: number;
    readonly error: unknown;
  }) => void;
};

/** Retries pre-stream transient HTTP 429 / 5xx / network errors with exponential backoff. */
export const retryTransient =
  (options: RetryTransientOptions = {}) =>
  <R extends { signal?: AbortSignal }, Out extends Part>(
    model: Takes<R, Out>,
  ): Takes<R, Out> => {
    const maxRetries = options.maxRetries ?? 2;
    const baseDelayMs = options.baseDelayMs ?? 1_000;
    const checkTransient = options.isTransient ?? isTransientError;
    return async function* (request) {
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
            !checkTransient(err)
          ) {
            throw err;
          }
          options.onRetry?.({
            attempt: attempt + 1,
            max: maxRetries,
            error: err,
          });
          await sleep(baseDelayMs * 2 ** attempt, request.signal);
        }
      }
    };
  };

export type RetryEmptyOptions = {
  readonly maxRetries?: number;
  readonly onDiscard?: (end: End) => void;
  readonly onRetry?: (info: {
    readonly attempt: number;
    readonly max: number;
  }) => void;
};

/**
 * Retries silent empty replies (zero non-whitespace text and zero tool calls).
 * Display-only `reasoning` chunks stream live while `native` blocks, leading
 * whitespace, and `End` stay buffered until real content arrives so discarded
 * attempts never leak into wire history or close the turn early.
 */
export const retryEmpty =
  (options: RetryEmptyOptions = {}) =>
  <R, Out extends Part>(model: Takes<R, Out>): Takes<R, Out> => {
    const maxRetries = options.maxRetries ?? 2;
    return async function* (request) {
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

        if (lastEnd) options.onDiscard?.(lastEnd);
        options.onRetry?.({ attempt: attempt + 1, max: maxRetries });
      }
    };
  };

const NON_REVERTABLE_400 =
  /prohibited.?content|context.?length|prompt is too long|too many tokens|maximum context|token limit|exceeds the maximum/i;

/**
 * True when an API error looks like a history/schema rejection (HTTP 400 or
 * local `TypeError`) that rolling back a recent history rewrite could fix.
 * Excludes policy rejections (`prohibited_content`) and context-length overflow
 * errors so an insufficient compaction is not reverted to a larger history.
 */
export const isRevertable = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    message?: string;
  } | null;
  const msg = String(e?.message ?? "");
  if (NON_REVERTABLE_400.test(msg)) return false;
  return (
    e?.status === 400 ||
    e?.statusCode === 400 ||
    err instanceof TypeError ||
    /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg)
  );
};

export type RollbackHandle = {
  readonly accept: () => void | Promise<void>;
  readonly rollback: (
    err: unknown,
  ) => readonly AnyMessage[] | undefined | Promise<readonly AnyMessage[] | undefined>;
};

/**
 * Recovers once from a pre-stream revertable error caused by a recent history
 * rewrite (such as disk editing or compaction), rolling back via `handle` and
 * retrying the request with the recovered messages.
 */
export const withRollback =
  (handle: RollbackHandle, shouldRevert: (err: unknown) => boolean = isRevertable) =>
  <R extends { messages: readonly AnyMessage[]; signal?: AbortSignal }, Out extends Part>(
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
            await handle.accept();
          }
          yield chunk;
        }
        return;
      } catch (err) {
        if (
          !accepted &&
          !rollbackUsed &&
          !request.signal?.aborted &&
          shouldRevert(err)
        ) {
          const recovered = await handle.rollback(err);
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
