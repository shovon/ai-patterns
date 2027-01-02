# @ai-patterns/spans

## 0.3.0

### Minor Changes

- 0bd69e2: Add deterministic clock support, lifecycle timestamps, machine-readable cancellation causes, and non-secret settlement metadata to `createAskChannel()` and `AskEvent`:
  
  - Add `options.now?: () => number` (defaulting to `Date.now`) to `CreateAskChannelOptions`, matching `CreateSpansOptions.now`.
  - Stamp `openedAt: number` on `OpenAsk` / `ask_open` (captured before invoking `onEvent("ask_open")`) and emit `kind`, `openedAt`, and `closedAt` on `ask_closed` so stateless exporters can compute human wait latency (`closedAt - openedAt`) without a side map.
  - Export `AskCancelCause` (`"timeout" | "abort" | "cancel" | "span_closed" | "cancel_all"`) and encode `ask_closed` as a discriminated union on `cancelled` (`{ cancelled: false; cancelCause?: never } | { cancelled: true; cancelCause: AskCancelCause }`), using portable `name === "TimeoutError"` detection for `AbortSignal.timeout()` without leaking raw rejection messages.
  - Add defaulted generic `Meta = unknown` to `AskEvent`, `AskChannel`, and `createAskChannel()`, with optional settlement-only `meta?: Meta` on `respond()`, `cancel()`, `cancelBySpan()`, and `cancelAll()` while keeping raw `res` off `ask_closed`.
  - **Type-level note:** Runtime and call-site compatible for existing `createAskChannel()` / `askSchema()` callers, while adding required `openedAt`, `closedAt`, `kind` (on `ask_closed`), and `cancelCause` (when `cancelled: true`) to `OpenAsk` and `AskEvent` may require updates in downstream tests/mocks that construct `OpenAsk` or `AskEvent` object literals directly or cast legacy persisted logs.

## 0.2.1

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/conversation@0.3.0

## 0.2.0

### Minor Changes

- 3e37240: Add coding-agent guidance and zero-discovery guardrails across all packages:
  
  - Ship version-locked `AGENTS.md` files inside every npm package tarball (`packages/*/package.json` `"files"`), including the canonical guide and focused `agents/` slices in `@ai-patterns/conversation`, plus 1-line discovery pointers in every package `README.md`.
  - Upgrade JSDoc with `@example` blocks and explicit anti-pattern warnings on core `@ai-patterns/conversation` and `@ai-patterns/agent-loop` exports so compiled `.d.ts` files guide agents automatically.
  - Make `SchemaError` messages in `@ai-patterns/conversation` self-correcting by listing the enforced JSON Schema keyword subset and recommending runner-side validation for extra constraints.

### Patch Changes

- Updated dependencies [3e37240]
  - @ai-patterns/conversation@0.2.0

## 0.1.0

### Minor Changes

- 41d29d1: Use `null` instead of `undefined` as the sentinel for unhandled/deferred tool calls in `Answer` (`SpanAnswer`).
  
  - `Answer` (and `SpanAnswer`) now returns `Promise<ToolResult | null> | ToolResult | null`, so forgetting a `return` branch under `tsc --strict` is caught at compile time instead of silently leaving a pending `tool_call`.
  - `answerWith()`, `firstAnswer()`, `loop()`, `parallel()`, `sequential()`, and `spans.answer()` now use `null` (`!== null` / `=== null`) for unowned calls, with `firstAnswer()` returning `null` as its monoid identity.
- df1590e: Preserve typed `End` details on turns built by `collect()`, `collectWith()`, `append()`, and `appendWith()` (type-only change; no runtime behavior changes):
  
  - **`@ai-patterns/conversation`:** `End<D = ByProvider>`, `ModelMessage<P, D = ByProvider>`, `Reply<Out, D = ByProvider>`, `Takes<R, Out, E = End>`, and `Provider<In, Out, E = End>` now carry typed `End` details. `collect()`, `collectWith()`, `append()`, and `appendWith()` propagate the stream's `End` details onto returned `ModelMessage` turns while leaving plain providers and turns from storage typed as `ByProvider`.
  - **`@ai-patterns/provider-anthropic`, `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, `@ai-patterns/provider-chat-completions`:** Define each `*End` via `End<Under<Name, ...>>` and type `provider()` to yield its own `End`, matching `read()`. Paths such as `turn.details?.anthropic?.usage`, `turn.details?.openai?.usage`, `turn.details?.gemini?.status`, and `turn.details?.ollama?.unread` now typecheck directly on turns returned by `collect()`.
  - **`@ai-patterns/agent-loop`, `@ai-patterns/fallback`, `@ai-patterns/observer`, `@ai-patterns/spans`:** Preserve the wrapped provider's full chunk union (including typed `End`s) through `agentLoop()`, `agentWith()`, `loop()`, `loopWith()`, `fallback()`, `traced()`, `spans.provider()`, and `spans.scope()`.

### Patch Changes

- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [a0610fb]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
- Updated dependencies [642e8e4]
- Updated dependencies [a4f6213]
- Updated dependencies [df1590e]
  - @ai-patterns/conversation@0.1.0
