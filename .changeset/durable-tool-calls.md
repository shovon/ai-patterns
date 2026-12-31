---
"@ai-patterns/agent-loop": patch
"@ai-patterns/cli": patch
---

Add per-tool WAL checkpointing and `params._meta.aip.callId` for durable tool calls:

- **`@ai-patterns/agent-loop`:** Add opt-in `options?: { checkpoint?: "batch" | "tool" }` (`LoopWithOptions`, defaulting to `"batch"`) to `loopWith()`. Under `checkpoint: "tool"`, `loopWith()` persists the model's `tool_call` turn before `execute()` and commits each `ToolResult` via `session.commitTurn([], [result])` before yielding it.
- **`@ai-patterns/cli`:** Enable `checkpoint: "tool"` in `createRunner()`, forward `callId` under `params._meta.aip` on MCP `tools/call` requests (omitting empty synthetic IDs), and harden `diskSession.commit()` for partial tool turns (immediate trailing-call-completed `makeCheck` validation on disk edits, preserved HTTP 400 `fallback` across multi-tool commits, and lazy batch-completion gating for `DiskSessionHooks.footer`).
