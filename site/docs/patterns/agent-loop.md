# Custom Agent Loop

An agent wraps a `Provider` in a tool-execution loop, repeatedly calling the model and executing its tool calls until the model produces a final turn or an unhandled tool call pauses execution. Because the loop returns a `Provider`, callers consume it with `text()`, `collect()`, or `append()` and compose it like any base model.

[Tools & Loop](/guide/tools-and-loop) writes this loop imperatively at the call site. This page packages the same loop as a reusable `Provider` wrapper (`loop()` from [`@ai-patterns/agent-loop`](/packages/agent-loop)), and shows how `agentLoop()` builds on it. See [`@ai-patterns/agent-loop`](/packages/agent-loop) for the complete package API reference.

## Loop Implementation (`loop`)

`loop(model, answer)` is the core generator function from `@ai-patterns/agent-loop`:

<<< ../../../packages/agent-loop/loop.ts#loop

Key properties of `loop()`:

- **Live streaming:** Yields every chunk of every model turn and every `ToolResult` as soon as it becomes available.
- **Resumable from pending calls:** Inspects `pendingToolCalls(request.messages)` before calling `model`, so a persisted history with unanswered tool calls resumes cleanly.
- **Fail-fast parallel or custom tool dispatch:** Defaults to fail-fast `parallel()` (cancelling sibling calls and awaiting teardown on fatal throw), or accepts `sequential` / any custom `(answer: Answer) => Execute` dispatcher as a third argument without needing a `Session`.
- **Automatic pause continuation:** Re-invokes `model` automatically when a turn ends with `end: "pause"`.
- **Stateless:** Retains no internal conversation state between calls; all context comes from `request.messages`.

## Building a Custom Agent (`researcherWith`)

To build a custom agent on top of `loop()`, supply an `Answer` callback, system instructions, and `ToolSpec` definitions:

<<< ./researcher.ts#tool

<<< ./researcher.ts#researcher

This `researcherWith()` factory replaces `request.system` and `request.tools` with its own values, while forwarding all other fields (`messages`, `signal`, `settings`, `shape`) to `model` unchanged.

## Single-Turn Invocation (`text`)

Because `researcher` is a `Provider`, `text()` runs the full tool loop and returns the final text response:

<<< ./an-agent.test.ts#ask

## Streaming & Folding (`append`)

Iterate over the `researcher` stream directly and fold each chunk into `history` with `append()` to preserve the full sequence of turns and tool results:

<<< ./an-agent.test.ts#stream

## Multi-Turn Conversations

Because `researcher` is stateless, multi-turn conversation state lives in your `history` array. Append the next `user` message and invoke `researcher` again:

<<< ./an-agent.test.ts#again

## Unhandled Tool Calls (`pendingToolCalls`)

When `answer` returns `null` for a tool call, `loop()` stops after yielding any local tool results and leaves the unhandled call in `history`. The caller inspects `pendingToolCalls()`, supplies the `ToolResult` (for example, after prompting a user or checking permissions), and invokes the agent again to resume. See [Pending Tool Calls](/guide/pending-tool-calls) for full details.

<<< ./an-agent.test.ts#waiting

## Package Helper (`agentLoop` & `tool`)

`@ai-patterns/agent-loop` provides `agentLoop()` and `tool()` to combine a model and schema-validated tool runners without writing `Answer` dispatch manually:

<<< ./an-agent.test.ts#package

Unlike `researcherWith()` above—which replaces `request.system` and `request.tools`—`agentLoop()` appends `request.tools` after its own tools and forwards `request.system` (and all other fields) unchanged. See [`@ai-patterns/agent-loop`](/packages/agent-loop) for the full list of rules, invariants, and exports.

## Rich Tool Results & Conditional Deferral (`resultTool`)

When a `ToolSpec`-backed tool needs more than bare `Output`—such as `error: true` with a `FilePart` screenshot, outbound provider `settings` (like Anthropic `cache_control`), or returning `null` to defer specific inputs for human approval—define it with `resultTool()` and pass it right alongside plain `tool()` values in `agentLoop()` or `agentWith()`:

<<< ./an-agent.test.ts#result-tool

## Composing Multiple `Answer` Handlers (`firstAnswer`)

When every tool is a `Tool<S>` value, combine tool arrays directly (`agentLoop(model, [...toolsA, ...toolsB])`). When dropping down to `loop()` or `loopWith()` with multiple `Answer` sources—such as `answerWith(localTools)` alongside an MCP/RPC dispatcher or a custom handler returning rich `toolFailure()` parts—compose them with `firstAnswer()` from `@ai-patterns/agent-loop`:

<<< ../../../packages/agent-loop/agent-loop.ts#first-answer

<<< ./an-agent.test.ts#first-answer

Prefer flattening with `loop(model, firstAnswer(a, b))` over nesting `loop(loop(model, a), b)`:

- **Resumed pending calls:** On a history that already ends with an unanswered call owned by `a`, an outer `loop(inner, b)` sees that `b` cannot answer it and returns immediately without calling `inner`. `firstAnswer(a, b)` resolves resumed calls from every handler.
- **Call-order preservation & single batch:** `firstAnswer()` preserves the model's original `ToolCall` order and runs calls across all handlers in one `Promise.all` (or one `Execute` dispatcher such as `sequential()`), instead of staging layers sequentially.
- **`ToolSpec` merging:** `firstAnswer()` handles execution dispatch only; continue merging the `ToolSpec`s from each source onto `request.tools` sent to `model`.

## Session-Backed Loops & Custom Dispatch (`loopWith` & `agentWith`)

When history must change mid-run—such as Freehand's editable `transcript.json`, auto-compaction, database-backed sessions, or mid-run user steering—or when you want custom tool-batch dispatch (`sequential`, bounded concurrency, fail-fast) without copying `loop()`, use `loopWith(model, execute, session)` or `agentWith(model, tools, session, dispatch?)` from [`@ai-patterns/agent-loop`](/packages/agent-loop):

<<< ../../../packages/agent-loop/session.ts#loop-with

- **`Session` owns history:** `messages()` supplies the history for each model hit, `set()` updates history on entry and non-tool replies, and `commitTurn(reply, results)` commits completed tool turns (using `attachTurn()` to support both fresh and resumed partial turns). Keep one `Session` per active run—overlapping calls sharing the same `Session` throw immediately.
- **`Execute` owns batch dispatch:** Pass `parallel(answer)` (default in `agentWith()`), `sequential(answer)` for stateful tools like `bash`, or any custom `(calls, signal) => AsyncIterable<ToolResult>` dispatcher.
- **Zero-API-surface escape hatches:** Keep HTTP `400` rollback on the inner `model` seam, turn/dollar budgets (`capped`) and `end === "length"` continuation on the outer `Provider` seam, live command/sub-agent progress out-of-band (`traced()` / callbacks), and mid-run user steering queued inside `Session.commitTurn()`.

## Customizing Loop Behavior

Copy `loop()` into your codebase when you need custom loop-level control flow:

- **Turn limits:** Count model requests inside the `for (;;)` loop and return when the limit is reached.
- **Sequential tool execution:** Replace `Promise.all()` with a `for ... of` loop that awaits each `answer(call, signal)` call in order.
- **Inline approval checks:** Gate tool execution inside `answer` before invoking the underlying runner.

[Tools & Loop](/guide/tools-and-loop) demonstrates these modifications on the imperative loop, and they apply directly here. When using `agentLoop()`, however, most of these policies do not require copying `loop()`—see [Middleware Around an Agent](/patterns/middleware) for composable wrappers around the model, tools, and outer stream, or [Inversion of Control with Functions](/foundations/inversion-of-control) and [Combinators](/foundations/combinators) for the underlying function patterns.
