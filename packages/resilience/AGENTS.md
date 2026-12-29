# Using `@ai-patterns/resilience`

`@ai-patterns/resilience` provides pure `Provider -> Provider` error-recovery combinators for `@ai-patterns/conversation`:

- `pipe(initial, ...fns)` — endomorphic left-to-right composition (`T -> T`) that enforces closure at compile time.
- `retryTransient(options?)` + `isTransientError(err)` — pre-stream exponential backoff for HTTP 429 / 5xx / transient network errors.
- `retryEmpty(options?)` — retries silent empty turns while streaming `reasoning` live and buffering `native` / whitespace / `End` until real content arrives.
- `withRollback(handle, shouldRevert?)` + `isRevertable(err)` — one-shot pre-stream rollback for history-rewrite HTTP 400 rejections (excluding `prohibited_content` and context-length overflow errors).

## Core Guide

Read `node_modules/@ai-patterns/conversation/AGENTS.md` first for the core `Provider` and message/stream contracts.
