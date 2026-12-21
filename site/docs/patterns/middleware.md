# Middleware Around an Agent

`agentLoop()` takes plain functions and plain data and returns a `Provider`, with no options object. Instead of configuration flags, customize behavior by wrapping one of three seams with standard higher-order functions:

| Seam | Intercepts | Placement |
|---|---|---|
| Inner model (`Provider`) | Every per-turn `Request` sent to the model | Before passing `model` to `agentLoop()` |
| Tool (`Tool<S>`) | Every tool invocation: parsed input, return value, or thrown error | Before passing `tools` to `agentLoop()` |
| Outer loop (`Provider`) | Every yielded `Part` and `End` across all turns and tool results | Around the `Provider` returned by `agentLoop()` |

None of these wrappers requires library support from `@ai-patterns/agent-loop`. Because the first two seams wrap inputs before `agentLoop()` closes over them, export agent definitions as plain data when callers need these hooks—see [Sharing Agents as Plain Data](/patterns/sharing-an-agent).

## Baseline Agent

Each middleware example below wraps this baseline researcher and compares its output against an unmodified run:

<<< ./around-an-agent.test.ts#agent

## Model Middleware: Inspecting Requests (`askedWith`)

`agentLoop()` merges request-level `tools` with its own, forwards `system` and other fields unchanged, and calls `model` repeatedly with a growing `messages` array. Callers of `agentLoop()` never see those intermediate requests, but a wrapper around `model` intercepts every turn:

<<< ./around-an-agent.test.ts#sent

- `askedWith(model, change)` invokes `model(change(request))` on every turn.
- Return `request` unchanged to inspect without modifying behavior.
- This inner seam is the only place that sees the combined `tools` list and per-turn `messages` sent on each turn.

## Model Middleware: Transforming Requests

Passing a transforming `change` callback to `askedWith()` modifies what the model receives without altering the caller's folded history. This example removes `tools` after the first model turn so the second turn must produce a final answer:

<<< ./around-an-agent.test.ts#change

- Because the transform inspects `request.messages` directly, it stays stateless across turns.
- The caller's folded `history` matches the baseline run even though the model received modified requests. Use this seam for context window pruning, prompt-cache breakpoints, or wrapping `model` in a [fallback](/patterns/fallbacks).

> [!NOTE]
> **Prompt-caching caveat for injected feedback:** Do not use `askedWith()` to inject ephemeral per-turn text (such as resource meters, reminders, or budget warnings) onto only the latest turn without re-injecting prior turns' feedback in the same positions. When the prior turn's injected text disappears from `request.messages` on the next turn, the cached prefix changes and prompt caching misses on every turn. See [In-Band Harness Feedback and UI Display](/patterns/freehand/complete-and-deploy#in-band-harness-feedback-and-ui-display) for the two cache-safe options.

## Tool Middleware: Observing Runs & Raw Errors (`reported`)

A `Tool<S>` is a plain `{ spec, run }` object, so wrapping `run` returns a valid `Tool<S>`:

<<< ./around-an-agent.test.ts#reported

- **Raw error inspection:** `agentLoop()` converts thrown errors into `toolFailure()` messages, so conversation history contains only the error message string. `reported()` passes the original `Error` instance (including its class and stack trace) to `see`.
- **Batch wrapping:** Wrap an array of tools with `tools.map((known) => reported(known, see))` when you do not need to preserve distinct per-tool `ToolSpec` types.
- **Latency tracking & call correlation:** Record `performance.now()` before and after `await known.run(input, context)` to measure tool execution time, and read `context?.call?.id` to correlate tool runs with `ToolCall` and `ToolResult` stream chunks.

## Tool Middleware: Authorization Guards (`guarded`)

Use the same tool-wrapping seam to enforce pre-execution checks before running a tool:

<<< ./around-an-agent.test.ts#guarded

- Throwing inside `guarded()` produces a `toolFailure()` result so the model sees the rejection and continues the turn.
- Unlike an unbacked `ToolSpec` passed on `request.tools`—where the loop pauses and yields control to the caller (see [Pending Tool Calls](/guide/pending-tool-calls) and [`@ai-patterns/agent-loop`](/packages/agent-loop))—the tool stays owned by the loop.
- **Sequential execution:** To serialize parallel tool calls within a turn without copying `loop()`, wrap each tool's `run` in a promise queue that awaits the previous invocation before starting the next.

## Agent Middleware: Token & Turn Budgets (`capped`)

Because an agent returns an async iterable stream, an outer wrapper can stop consuming the stream as soon as a budget is reached:

<<< ./around-an-agent.test.ts#capped

- `capped()` stops immediately after an `End` chunk, which is a clean turn boundary. Passing the folded `history` back to `researcher` resumes from the pending tool calls and reaches the same final state.
- **Turn limits:** Enforce a maximum turn count with the same wrapper by incrementing a counter on each `isEnd(chunk)` instead of summing `chunk.usage?.output`.
- For read-only stream observation, use [`traced()`](/patterns/tracing). To surface nested sub-agent activity inside a parent stream, see [Observing Sub-Agents](/patterns/observing-sub-agents).

## Coordinating Two Seams: Resource Meter (`createMeter`)

A factory can return paired wrappers for both the inner `Provider` seam and the `Tool<S>` seam so the two seams coordinate through closure state—requiring zero changes to `agentLoop()` or a manual `for` loop. A **Resource Meter** uses `counting(provider)` to fold each turn's `End.usage` into cumulative stats and `wrap(tool)` to append a factual status line onto every tool result (the in-band self-management feedback loop used in Freehand-style harnesses).

Copy and adapt `createMeter()` directly in application code rather than expecting a library package: token pricing tables, cache multipliers, multi-model fallbacks, and budget formatting are application-specific.

<<< ./around-an-agent.test.ts#meter

### Normalized `Usage` Math & Prompt-Cache Stability

- **Inclusive `Usage.input` math:** Every `@ai-patterns/provider-*` adapter normalizes `Usage.input` to *total* input tokens, already including `cacheRead` and `cacheWrite`. Compute uncached fresh input tokens as `Math.max(0, input - cacheRead - cacheWrite)` so cached tokens are never double-counted. (`Usage.output` is similarly inclusive of `reasoning` tokens—see [Files, Sources & Usage](/guide/files-sources-usage).)
- **Why tool results instead of `system`:** Writing live turn, token, cost, or elapsed-time counters into `request.system` mutates the prompt prefix on every turn and invalidates prompt caching. Appending the `[harness]` line onto each new `tool_result` leaves all prior messages byte-for-byte cacheable and lets older meter lines be pruned naturally alongside old tool outputs during context compaction.
- **Per-run scoping:** `createMeter()` holds mutable spend and start-time state for one run. Instantiate a fresh meter per run rather than sharing one closure across concurrent requests.

### Error Handling, Wrapper Ordering & Outgrowing `wrap()`

| Consideration | Behavior & Guidance |
|---|---|
| **Abort pass-through** | `meter.wrap()` calls `context?.signal?.throwIfAborted()` before invoking `known.run()` and again in `catch`, so cancelled tool calls rethrow their original abort reason cleanly instead of being wrapped into a metered `Error`. |
| **Wrapper order with `reported()`** | Because `meter.wrap()` wraps thrown tool errors in ``new Error(`${msg}\n${line()}`, { cause: err })`` so `agentLoop()` surfaces the meter line inside `toolFailure()`, place `reported()` **inside** `meter.wrap()` (`meter.wrap(reported(tool, see))`) when telemetry needs raw error classes and stack traces. |
| **Fatal harness errors** | When combining `meter.wrap()` with `answerFatalAware()` and `withGlobalBudget()` from [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents), rethrow fatal error classes (such as `BudgetExceededError`) untouched before wrapping so `instanceof` checks stay intact. |
| **Parallel tool calls & clean UI streams** | `meter.wrap()` runs once per tool call, so a turn with three parallel tool calls appends `[harness]` to all three results, and live stream consumers (and [`@ai-patterns/spans`](/packages/spans) `spanResult()` nodes) see the footer inside each `ToolResult`. When you need one footer per turn and pure live/span `ToolResult`s, move footer attachment to `Session.commitTurn()` as shown in [Resource Meter & Budgets](/patterns/freehand/meter-and-budgets) and [In-Band Harness Feedback and UI Display](/patterns/freehand/complete-and-deploy#in-band-harness-feedback-and-ui-display). |
| **Nested sub-agent trees** | Resource metering is **in-band** model feedback, separate from [`@ai-patterns/spans`](/packages/spans)'s out-of-band execution tree. In nested agent trees, place `meter.counting()` on the shared leaf `model` (the same generator-level invariant as `withGlobalBudget()`), or feed `addUsage()` directly from `span_chunk` `End` events in `createSpans()`'s `onEvent` callback for global or per-subtree spend tracking. |

## Seam Limitations

Three requirements fall outside these three middleware seams:

| Requirement | Reason | Workaround |
|---|---|---|
| Streaming intermediate events during a tool run | `run` resolves to a single `Output` array upon completion and cannot yield chunks mid-execution. This is also why sub-agent turns do not appear in a parent stream. | Use [Observing Sub-Agents](/patterns/observing-sub-agents) for nested providers, or emit out-of-band events tagged with `context.call?.id`. |
| Returning tool failures with files or vendor settings | `tool()` converts thrown values to text-only `toolFailure()` results. | Write a custom `Answer` callback for [`loop()`](/patterns/agent-loop). |
| Disabling duplicate tool-name checks | Duplicate-name validation runs inside `agentLoop()` itself. | Compose `loop()` and `answerWith()` directly (see [`@ai-patterns/agent-loop`](/packages/agent-loop)). |

The first two limitations share one cause: a tool runner communicates with the loop through a single resolved return value.

For the underlying decorator pattern, onion middleware, wrapper ordering with `pipe()`, and guidelines on when to stop wrapping, see [Decorators & Middleware](/foundations/decorators-and-middleware).
