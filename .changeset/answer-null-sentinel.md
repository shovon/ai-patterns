---
"@ai-patterns/agent-loop": minor
"@ai-patterns/spans": minor
---

Use `null` instead of `undefined` as the sentinel for unhandled/deferred tool calls in `Answer` (`SpanAnswer`).

- `Answer` (and `SpanAnswer`) now returns `Promise<ToolResult | null> | ToolResult | null`, so forgetting a `return` branch under `tsc --strict` is caught at compile time instead of silently leaving a pending `tool_call`.
- `answerWith()`, `firstAnswer()`, `loop()`, `parallel()`, `sequential()`, and `spans.answer()` now use `null` (`!== null` / `=== null`) for unowned calls, with `firstAnswer()` returning `null` as its monoid identity.
