---
"@ai-patterns/agent-loop": minor
---

Export `AnyTool`, `LoopRequest`, and `AgentLoopRequest` from `@ai-patterns/agent-loop` so callers can write generically typed custom `loop()`, `agentLoop()`, `agentWith()`, and `answerWith()` wrappers using only public exports under `tsc --strict`.
