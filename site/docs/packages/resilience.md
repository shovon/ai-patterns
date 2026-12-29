# @ai-patterns/resilience

## Overview & Install

`@ai-patterns/resilience` provides pure `Provider -> Provider` error-recovery combinators for [`@ai-patterns/conversation`](/guide/): exponential backoff on transient HTTP/network failures, silent empty-reply retries, one-shot HTTP `400` rollback around history rewrites, and endomorphic left-to-right composition (`pipe`).

```sh
npm install @ai-patterns/conversation @ai-patterns/resilience
```

Core design properties:

- **Zero dependencies beyond `@ai-patterns/conversation`:** Pure TypeScript/ES2022 with no Node-only, filesystem, or vendor SDK imports.
- **Closure-preserving:** Every combinator accepts a `Takes<R, Out>` provider and returns a `Takes<R, Out>` provider, so composed models plug directly into `agentLoop()`, `agentWith()`, `fallback()`, `traced()`, and `endpoint-*`.
- **Pre-stream recovery only:** Neither `retryTransient()` nor `withRollback()` ever retries after a chunk has already been yielded downstream, and `retryTransient()` stops immediately when `request.signal` is aborted.

## Composing Combinators (`pipe`)

`pipe(initial, ...fns)` composes unary endomorphisms (`T -> T`) left-to-right so decorator chains read top-to-bottom while enforcing `Provider` (or `Session`) closure at compile time:

```ts
export const pipe: <T>(
  initial: T,
  ...fns: ReadonlyArray<(value: T) => T>
) => T;
```

```ts
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
  type RollbackHandle,
} from "@ai-patterns/resilience";

const resilientModel = pipe(
  baseModel,
  retryTransient({ maxRetries: 2, baseDelayMs: 1_000 }),
  retryEmpty({
    maxRetries: 2,
    onDiscard: (end) => {
      if (end.usage) meter.record(end.usage, false);
    },
  }),
  withRollback(sessionHandle),
);
```

## Transient Error Backoff (`retryTransient` & `isTransientError`)

`retryTransient(options?)` retries pre-stream transient errors with exponential backoff (`baseDelayMs * 2 ** attempt`), respecting `request.signal` during sleep.

```ts
export type RetryTransientOptions = {
  readonly maxRetries?: number; // default: 2
  readonly baseDelayMs?: number; // default: 1_000
  readonly isTransient?: (err: unknown) => boolean; // default: isTransientError
  readonly onRetry?: (info: {
    readonly attempt: number;
    readonly max: number;
    readonly error: unknown;
  }) => void;
};

export const isTransientError: (err: unknown) => boolean;
export const retryTransient: (
  options?: RetryTransientOptions,
) => <R extends { signal?: AbortSignal }, Out extends Part>(
  model: Takes<R, Out>,
) => Takes<R, Out>;
```

`isTransientError(err)` returns `true` for HTTP `429`, HTTP `5xx` (`500`–`599`), and common transient error messages (`rate limit`, `overloaded`, `UNAVAILABLE`, `RESOURCE_EXHAUSTED`, `ECONNRESET`, `ETIMEDOUT`, `fetch failed`, `502`, `503`, `504`).

Key rules:

- **Never retries after yielding:** Once the wrapped provider yields its first chunk, any subsequent error is rethrown immediately.
- **Respects abort signals:** Aborting `request.signal` either before a failure or during the backoff sleep rejects immediately with `signal.reason`.

## Silent Empty-Reply Retry (`retryEmpty`)

`retryEmpty(options?)` retries turns that complete with neither non-whitespace `text` nor a `tool_call`.

```ts
export type RetryEmptyOptions = {
  readonly maxRetries?: number; // default: 2
  readonly onDiscard?: (end: End) => void;
  readonly onRetry?: (info: {
    readonly attempt: number;
    readonly max: number;
  }) => void;
};

export const retryEmpty: (
  options?: RetryEmptyOptions,
) => <R, Out extends Part>(model: Takes<R, Out>) => Takes<R, Out>;
```

Key rules:

- **Streams `reasoning` live without polluting history:** Display-only `reasoning` chunks stream immediately while `native` blocks, leading whitespace, and `End` stay buffered until real content arrives. If the attempt turns out empty and is retried, buffered `native`/whitespace/`End` chunks are discarded so they never leak into wire history or close the turn early.
- **Preserves intentional stops:** Empty turns ending with `reason === "pause"` or `reason === "length"` are yielded as-is without retrying.
- **Accounts for discarded usage:** Before each retry, `onDiscard(end)` receives the discarded attempt's `End` chunk so callers can bill token usage without incrementing their logical turn counter.

## History-Rewrite Rollback (`withRollback` & `isRevertable`)

`withRollback(handle, shouldRevert?)` recovers once from a pre-stream HTTP `400` or `TypeError` caused by a recent history rewrite (such as disk editing or compaction), rolling back via `handle.rollback(err)` and retrying with the recovered messages.

```ts
export type RollbackHandle = {
  readonly accept: () => void | Promise<void>;
  readonly rollback: (
    err: unknown,
  ) =>
    | readonly AnyMessage[]
    | undefined
    | Promise<readonly AnyMessage[] | undefined>;
};

export const isRevertable: (err: unknown) => boolean;
export const withRollback: (
  handle: RollbackHandle,
  shouldRevert?: (err: unknown) => boolean,
) => <R extends { messages: readonly AnyMessage[] }, Out extends Part>(
  model: Takes<R, Out>,
) => Takes<R, Out>;
```

- **`accept()` on first chunk:** As soon as the wrapped provider yields its first chunk, `handle.accept()` is awaited so the handle can drop its fallback snapshot.
- **At most one rollback per request:** If the retried request also fails, the error is rethrown without looping.
- **Smart `isRevertable(err)` defaults:** Matches HTTP `400`, `TypeError`, `invalid_request_error`, and `INVALID_ARGUMENT`, while explicitly excluding policy blocks (`prohibited_content`) and context-length overflow errors (`context_length`, `prompt is too long`, `too many tokens`, `maximum context`, `token limit`, `exceeds the maximum`) so an insufficient compaction is not reverted back to a larger history.

For a full walkthrough of combining `withRollback()` with disk-backed transcripts and `restoreNative()`, see [Hardening the Transcript](/patterns/freehand/hardening).
