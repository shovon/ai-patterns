# @ai-patterns/agent-loop

## 0.5.1

### Patch Changes

- e787c06: Add per-tool WAL checkpointing and `params._meta.aip.callId` for durable tool calls:
  
  - **`@ai-patterns/agent-loop`:** Add opt-in `options?: { checkpoint?: "batch" | "tool" }` (`LoopWithOptions`, defaulting to `"batch"`) to `loopWith()`. Under `checkpoint: "tool"`, `loopWith()` persists the model's `tool_call` turn before `execute()` and commits each `ToolResult` via `session.commitTurn([], [result])` before yielding it.
  - **`@ai-patterns/cli`:** Enable `checkpoint: "tool"` in `createRunner()`, forward `callId` under `params._meta.aip` on MCP `tools/call` requests (omitting empty synthetic IDs), and harden `diskSession.commit()` for partial tool turns (immediate trailing-call-completed `makeCheck` validation on disk edits, preserved HTTP 400 `fallback` across multi-tool commits, and lazy batch-completion gating for `DiskSessionHooks.footer`).

## 0.5.0

### Minor Changes

- 09da703: Extract resilience & catalog, decouple Freehand, and add conversation/agent-loop helpers

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/conversation@0.3.0

## 0.4.0

### Minor Changes

- 6c0a57e: Add the minimal `Thread` primitive (`createThread(agent, session)`) and backwards-compatible `Execute<R>` request forwarding to `@ai-patterns/agent-loop`, and dogfood `createThread` inside `@ai-patterns/freehand`:
  
  - **`@ai-patterns/agent-loop`:**
    - Export `createThread(agent, session)` and `Thread` / `ThreadInput` / `ThreadOptions` (`send`, `resume`, `cancel`, `messages`) for interactive conversation transaction safety (`beforePrompt` rollback, teardown-awaiting `cancel()`, durable stop-and-resume, read-only `messages()`) over any stateful `(Provider, Session)`.
    - Extend `Execute<R extends LoopRequest = LoopRequest>` with an optional 3rd `request?: R` parameter and forward `request` from `loop()` and `loopWith()`, allowing per-call approval data (`Extra`) to flow into `execute` without mutable closure slots.
  - **`@ai-patterns/freehand`:**
    - Refactor `createFreehandRunner()` (`src/runner.ts`) onto `createThread(agent, boundSession)`, removing duplicated `beforePrompt` rollback plumbing and the mutable `pendingDecision` closure slot.

## 0.3.0

### Minor Changes

- e307434: Add optional `rethrow` predicate to `answerWith()` and export `withTools()` (#326):
  
  - **`answerWith(tools, rethrow?)`:** Accepts an optional `rethrow?: (error: unknown) => boolean` predicate to propagate fatal harness errors (such as `BudgetExceededError`), retryable workflow activity errors, or programmer errors instead of converting them into `toolFailure()`. Input validation via `parse()` runs in its own `try/catch` so invalid model arguments still become `toolFailure()` even when `rethrow` returns `true`, while `SchemaError` and aborted `signal`s continue to rethrow.
  - **`withTools(provider, tools)`:** Extracts the duplicate-name check, `request.tools` collision check, and tool-spec prepending shared by `agentLoop()` and `agentWith()` into an exported `Provider -> Provider` combinator accepting `readonly (AnyTool | ToolSpec)[]`. Pair with `loop()` or `loopWith()` when customizing `answerWith(tools, rethrow)`, `spans.answer()`, `firstAnswer()`, or `durableAnswer()`.
  - **`agentLoop()` & `agentWith()`:** Implemented directly over `withTools()` with unchanged signatures and behavior.
- 885111c: Make `parallel()` fail-fast by default, add optional `dispatch` to `loop()` / `agentLoop()`, and export `memorySession()` (#329):
  
  - **Fail-fast `parallel()`:** Multi-call batches now link a per-batch `AbortController` to the parent `signal`, abort sibling calls immediately on the first thrown error, and await `Promise.allSettled()` teardown before rethrowing—preventing leaked spans, locks, fetches, and parked `ask()` prompts while remaining ES2022-compatible (no `AbortSignal.any` required). Single-call turns skip `AbortController` allocation and forward `signal` directly; normal runs and `toolFailure` results preserve deterministic call order.
  - **Stateless `dispatch` on `loop()` & `agentLoop()`:** Both now accept an optional third parameter `dispatch: (answer: Answer) => Execute = parallel`, allowing `sequential` or custom `Execute` dispatchers without needing a `Session` (staying safely re-entrant across concurrent sub-agent runs). `loop()` also skips calling `execute` when `calls.length === 0` on entry and checks `pendingToolCalls(messages)` for single-source-of-truth validation of mismatched or duplicate `ToolResult.id`s.
  - **`memorySession(initial?)`:** Exported minimal in-memory `Session` factory backed by `attachTurn()` with defensive array cloning on `initial` and `set()`.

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

- 3e4f73b: Export `AnyTool`, `LoopRequest`, and `AgentLoopRequest` from `@ai-patterns/agent-loop` so callers can write generically typed custom `loop()`, `agentLoop()`, `agentWith()`, and `answerWith()` wrappers using only public exports under `tsc --strict`.
- 538d2bd: Export `firstAnswer(...answers)` to compose multiple `Answer` callbacks left-to-right into a single `Answer` handler.
  
  - Returns the first defined `ToolResult` (including `toolFailure()`), returns `undefined` when no handler owns the call (leaving unhandled calls pending), propagates thrown errors immediately, and forwards `signal` unchanged.
  - Forms an associative monoid over `Answer` with `firstAnswer()` as identity, avoiding nested-loop caveats around resumed pending calls, tool-result ordering, and staged concurrency.
- 9c301ba: Export `resultTool(spec, answer)` (alongside `ResultTool` and `ToolOutcome`) for `ToolSpec`-backed tools that need rich `ToolResult` outcomes or conditional deferral inside `agentLoop()`, `agentWith()`, and `answerWith()`.
  
  - Supports `error: true` with arbitrary `Output` parts (such as `FilePart` screenshots or multiple text blocks), outbound per-result provider `settings` (such as Anthropic `cache_control`), and returning `null` to defer calls for conditional human approval or `firstAnswer()` fallthrough.
  - Preserves the inferred `Out extends ToolOutcome | null` return type so non-deferring tools return `Promise<ToolOutcome>` on direct `t.answer(input)` calls, while `tsc --strict` catches missing `return` branches at compile time.
  - Keeps `Tool<S>.run` strictly `Promise<Output>` without breaking existing `tool()` callers or middleware.
- f9c6913: Pass `ToolContext` (`{ readonly signal?: AbortSignal; readonly call?: ToolCall }`) as the second parameter to `Tool.run` instead of a bare `AbortSignal`.
  
  - `answerWith()` now invokes tool runners with `signal ? { call, signal } : { call }`, giving runners access to `call.id`, provider `details`/`settings` on `call`, and request cancellation without needing Node-only `AsyncLocalStorage` or custom `Answer` rewrites.
  - `tool(spec, run)` defaults `context = {}` on the returned `Tool.run`, so authors can destructure `async ({ command }, { signal, call }) => ...` directly while callers can still invoke `tool.run(input)` with one argument in unit tests.
  - `Tool -> Tool` middleware forwards `(input, context)` as one opaque parameter without dropping call metadata.
- ee1d561: `@ai-patterns/agent-loop` is new: a stateless tool-execution loop (`agentLoop` and `loop`) plus typed `tool()` and `answerWith()` for `@ai-patterns/conversation`.
  
  ```ts
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { agentLoop, tool } from "@ai-patterns/agent-loop";
  
  const lookUp = tool(
    {
      name: "look_up",
      description: "The capital of a country.",
      schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );
  
  const researcher = agentLoop(model, [lookUp]);
  
  await text(
    researcher({
      system: [textPart("You are a researcher.")],
      messages: [user(textPart("What is the capital of Peru?"))],
    }),
  );
  ```
  
  - What `agentLoop` gives back is a provider, so it is called, streamed, and composed like any model, including nesting inside another `agentLoop`. It keeps no state between calls: the history is yours.
  - A tool is written whole with `tool(spec, run)`. Pass a list of tools to `answerWith(tools)` (and `tools.map((t) => t.spec)` for `request.tools`) when writing a loop of your own.
  - Caller-supplied `request.tools` are appended after the loop's own tools, and calls to those tools remain pending for the caller. All other request fields (`system`, `settings`, `shape`, `signal`, etc.) pass through to `model` untouched.
  - Every tool must have a unique name: duplicate names in `tools` throw when the loop is created, and a collision with `request.tools` throws on the first stream read.
  - `loop` and `answerWith` are exported too. They are everything `agentLoop` is built on, so a different rule is a copy of its few lines with one changed.
  
  `@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.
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
