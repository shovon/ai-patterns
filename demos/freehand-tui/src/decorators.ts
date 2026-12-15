// Generic Provider decorators: `retryEmpty`, `retryTransient` (429/5xx), and `withTurnNotice`.

import {
  isEnd,
  isText,
  isToolCall,
  type End,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";

const isTransientError = (err: unknown): boolean => {
  const e = err as { status?: number; statusCode?: number; code?: string; message?: string } | null;
  const status = e?.status ?? e?.statusCode;
  if (status === 429 || (typeof status === "number" && status >= 500 && status < 600)) {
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
  <R extends { signal?: AbortSignal }, Out extends Part>(
    model: Takes<R, Out>,
    maxRetries = 2,
    baseDelayMs = 1000,
    onRetry?: (attempt: number, maxRetries: number, err: unknown) => void,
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
        onRetry?.(attempt + 1, maxRetries, err);
        await sleep(baseDelayMs * 2 ** attempt, request.signal);
      }
    }
  };

/** Retries silent empty replies (`output === 0` & no tool calls, e.g. Gemini flakes). */
export const retryEmpty =
  <R, Out extends Part>(
    model: Takes<R, Out>,
    maxRetries = 2,
    onRetry?: (attempt: number, maxRetries: number) => void,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      const buffered: (Out | End)[] = [];
      let hasContent = false;
      let keepEmpty = false;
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
        if (hasContent) {
          if (buffered.length > 0) {
            yield* buffered;
            buffered.length = 0;
          }
          yield chunk;
        } else {
          buffered.push(chunk);
        }
      }
      if (hasContent || keepEmpty || attempt >= maxRetries) {
        yield* buffered;
        return;
      }
      onRetry?.(attempt + 1, maxRetries);
    }
  };

export const withTurnNotice =
  <R, Out extends Part>(
    model: Takes<R, Out>,
    onTurnStart: (turn: number) => void,
  ): Takes<R, Out> => {
    let turn = 0;
    return async function* (request) {
      onTurnStart(++turn);
      yield* model(request);
    };
  };
