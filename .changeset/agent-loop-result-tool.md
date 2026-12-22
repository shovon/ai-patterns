---
"@ai-patterns/agent-loop": minor
---

Export `resultTool(spec, answer)` (alongside `ResultTool` and `ToolOutcome`) for `ToolSpec`-backed tools that need rich `ToolResult` outcomes or conditional deferral inside `agentLoop()`, `agentWith()`, and `answerWith()`.

- Supports `error: true` with arbitrary `Output` parts (such as `FilePart` screenshots or multiple text blocks), outbound per-result provider `settings` (such as Anthropic `cache_control`), and returning `null` to defer calls for conditional human approval or `firstAnswer()` fallthrough.
- Preserves the inferred `Out extends ToolOutcome | null` return type so non-deferring tools return `Promise<ToolOutcome>` on direct `t.answer(input)` calls, while `tsc --strict` catches missing `return` branches at compile time.
- Keeps `Tool<S>.run` strictly `Promise<Output>` without breaking existing `tool()` callers or middleware.
