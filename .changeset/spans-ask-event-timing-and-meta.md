---
"@ai-patterns/spans": minor
---

Add deterministic clock support, lifecycle timestamps, machine-readable cancellation causes, and non-secret settlement metadata to `createAskChannel()` and `AskEvent`:

- Add `options.now?: () => number` (defaulting to `Date.now`) to `CreateAskChannelOptions`, matching `CreateSpansOptions.now`.
- Stamp `openedAt: number` on `OpenAsk` / `ask_open` (captured before invoking `onEvent("ask_open")`) and emit `kind`, `openedAt`, and `closedAt` on `ask_closed` so stateless exporters can compute human wait latency (`closedAt - openedAt`) without a side map.
- Export `AskCancelCause` (`"timeout" | "abort" | "cancel" | "span_closed" | "cancel_all"`) and encode `ask_closed` as a discriminated union on `cancelled` (`{ cancelled: false; cancelCause?: never } | { cancelled: true; cancelCause: AskCancelCause }`), using portable `name === "TimeoutError"` detection for `AbortSignal.timeout()` without leaking raw rejection messages.
- Add defaulted generic `Meta = unknown` to `AskEvent`, `AskChannel`, and `createAskChannel()`, with optional settlement-only `meta?: Meta` on `respond()`, `cancel()`, `cancelBySpan()`, and `cancelAll()` while keeping raw `res` off `ask_closed`.
- **Type-level note:** Runtime and call-site compatible for existing `createAskChannel()` / `askSchema()` callers, while adding required `openedAt`, `closedAt`, `kind` (on `ask_closed`), and `cancelCause` (when `cancelled: true`) to `OpenAsk` and `AskEvent` may require updates in downstream tests/mocks that construct `OpenAsk` or `AskEvent` object literals directly or cast legacy persisted logs.
