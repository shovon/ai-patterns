# Sub-Agents

An agent delegates work to another agent by exposing a tool whose runner invokes a child `Provider`. Because every composed workflow is a `Provider`, the child can be a base model, a [custom agent loop](/patterns/agent-loop), an `agentLoop()` instance, or a multi-stage pipeline.

## Delegating Through a Tool (`leadWith`)

`leadWith()` exposes a single `research` tool that runs `researcher` on an isolated prompt and returns its final text as the `ToolResult`:

<<< ./sub-agents.test.ts#lead

- **Isolated context:** Each `researcher` invocation receives only the `task` string as its `user` message and never sees the lead's conversation history.
- **Run to completion:** `text(researcher(asked))` consumes the child stream to completion and passes the final text answer back as the tool result.
- **Failure recovery:** If `researcher` throws or ends without a final text answer (for example, due to an unhandled tool call or token limit), `text()` rejects. The `catch` block returns `toolFailure()`, allowing the lead's model to observe the failure and continue.

## Parallel Sub-Agent Execution

When the lead's model emits multiple `research` calls in one turn, `loop()` runs all child sub-agents concurrently via `Promise.all()`:

<<< ./sub-agents.test.ts#ask

- Both `researcher` runs execute in parallel during the lead's tool-execution phase.
- The lead's `history` records only the lead's tool calls and each researcher's final `ToolResult`, keeping intermediate sub-agent turns out of the lead's context window.

## Visibility & Usage Accounting

The lead's stream contains only the lead's turns and `ToolResult` chunks—not the tool calls, reasoning, or token usage produced inside each sub-agent:

- **Live sub-agent streaming:** To surface sub-agent turns and tool calls inline on the parent stream without modifying either agent, see [Observing Sub-Agents](/patterns/observing-sub-agents).
- **External logging:** To record sub-agent requests and chunks to a log or telemetry backend, wrap the child provider with [`traced()`](/patterns/tracing) before passing it into `leadWith()`.
- **Token usage:** `totalUsage()` over the lead's `history` counts only the lead's own model requests. To track sub-agent token usage and persist sub-agent transcripts, fold each child run into its own history (demonstrated in [Observing Sub-Agents](/patterns/observing-sub-agents)).
