# Using `@ai-patterns/agent-loop`

You are writing application or agent code with `@ai-patterns/agent-loop` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, schema, and harness invariants.

## Key Exports

- **Tools:** `tool(spec, run)`, `resultTool(spec, answer)`, `ToolContext`, `ToolOutcome`, `AnyTool`.
- **Dispatch & composition:** `answerWith(tools, rethrow?)`, `firstAnswer(...answers)`, `withTools(provider, tools)`, `parallel`, `sequential`, `Execute<R>` (`(calls, signal?, request?)`), `Answer`.
- **Loops:** `loop(model, answer, dispatch?)`, `agentLoop(model, tools, dispatch?)`, `loopWith(model, execute, session, options?)` (`LoopWithOptions`: `{ checkpoint?: "batch" | "tool" }`), `agentWith(model, tools, session, dispatch?)`.
- **Session history & threads:** `Session`, `attachTurn(base, reply, results)`, `memorySession(initial?)`, `createThread(agent, session)`, `Thread`, `ThreadInput`, `ThreadOptions`.
- **Loop & session guards:** `capped(checkBudget)`, `withPromptGuard(session)`.

## Canonical Patterns

```ts
import { text, textPart, user, type AnyMessage } from "@ai-patterns/conversation";
import { agentWith, attachTurn, sequential, tool, type Session } from "@ai-patterns/agent-loop";

const lookup = tool(
  {
    name: "lookup",
    description: "Look up a capital city.",
    schema: {
      type: "object",
      properties: { country: { type: "string" } },
      required: ["country"],
    },
  },
  async ({ country }) => [textPart(country === "Peru" ? "Lima" : "unknown")],
);

let history: AnyMessage[] = [];
const session: Session = {
  messages: () => history,
  set: (next) => { history = [...next]; },
  commitTurn: (reply, results) => {
    history = attachTurn(history, reply, results);
  },
};

const agent = agentWith(model, [lookup], session, sequential);
const answer = await text(agent({ messages: [user(textPart("Capital of Peru?"))] }));
```

## Package-Specific Guardrails

- **Do not stack `Execute` decorators:** Higher-order `(answer: Answer) => Execute` wrappers are contravariant—syntactic outer runs *after* syntactic inner (`withLifecycle(withApproval(sequential))` runs `withApproval` first). Keep `Execute` decorators to at most one wrapper, or use keyed `context.call?.id` handles / an imperative turn loop.
- **Always use `attachTurn()` inside `Session.commitTurn`:** It handles both fresh turns and resumed partial `ToolMessage`s without duplicating messages.
- **Use `memorySession()` or stateless `dispatch`:** Use `loop(model, answer, sequential)` / `agentLoop(model, tools, sequential)` when you need custom `Execute` dispatch without a `Session` (stays safely re-entrant across concurrent sub-agent runs). Use `memorySession()` when you need an in-memory `Session` for `loopWith()` / `agentWith()` or wrappers like `compactingSession()`.
- **`parallel()` is fail-fast by default:** Multi-call batches abort sibling calls via a linked `AbortSignal` and await `Promise.allSettled()` teardown on fatal throw (single-call turns forward `signal` directly).
- **No concurrent runs on one `Session`:** `loopWith()` / `agentWith()` throws immediately if two active runs share a `Session`. Use one `Session` per concurrent run, a single-flight registry, or stateless `loop()` / `agentLoop()`.
- **Use `resultTool()` when a tool needs to pause for approval or return outbound `settings`:** Returning `null` leaves the call pending and stops the loop cleanly for caller-driven resume.
- **Use `answerWith(tools, rethrow)` + `withTools()` for custom error classification or `Answer` wrappers:** Pass a `rethrow` predicate to propagate fatal harness errors or retryable workflow errors past `toolFailure` conversion (invalid model input from `parse()` still becomes `toolFailure`). Pair with `withTools(loop(model, answer), tools)` or `withTools(loopWith(model, execute, session), tools)` when composing `spans.answer()`, `firstAnswer()`, or `rethrow` without losing duplicate-name checks or `request.tools` merging.
- **Duplicate tool names throw:** Keep names unique across `tools` and `request.tools` (sub-agents invoked inside a `tool()` runner have isolated namespaces and may reuse names).
- **Never write to `process.stdout` inside `run()`:** Inject an out-of-band sink or keyed `context.call?.id` handle via closure.
- **Use `loopWith(..., { checkpoint: "tool" })` for per-tool WAL durability:** Persists `model([tool_1, ...])` before `execute()` and commits each `ToolResult` via `commitTurn([], [result])` before yielding. Pair with `createThread(agent, session)` (which tracks `promptHadToolResult` and preserves `tool_1` on `tool_2` abort) rather than standalone `withPromptGuard()` (which rolls back to `beforePrompt` whenever `pendingToolCalls(current).length > 0`).
- **Use `createThread(agent, session)` for long-lived interactive conversations:** Wraps a stateful `(Provider, Session)` pair into a 4-method `Thread` (`send`, `resume`, `cancel`, `messages`) with single-flight enforcement, `beforePrompt` rollback, teardown-awaiting `cancel()`, and pure-data `resume(results?, extra?)` (pass per-call approval data through `Extra` into `Execute`'s optional 3rd `request` argument instead of mutable closure slots). Derive pending approvals via `pendingToolCalls(await thread.messages())`.
