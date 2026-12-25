---
"@ai-patterns/agent-loop": minor
---

Add optional `rethrow` predicate to `answerWith()` and export `withTools()` (#326):

- **`answerWith(tools, rethrow?)`:** Accepts an optional `rethrow?: (error: unknown) => boolean` predicate to propagate fatal harness errors (such as `BudgetExceededError`), retryable workflow activity errors, or programmer errors instead of converting them into `toolFailure()`. Input validation via `parse()` runs in its own `try/catch` so invalid model arguments still become `toolFailure()` even when `rethrow` returns `true`, while `SchemaError` and aborted `signal`s continue to rethrow.
- **`withTools(provider, tools)`:** Extracts the duplicate-name check, `request.tools` collision check, and tool-spec prepending shared by `agentLoop()` and `agentWith()` into an exported `Provider -> Provider` combinator accepting `readonly (AnyTool | ToolSpec)[]`. Pair with `loop()` or `loopWith()` when customizing `answerWith(tools, rethrow)`, `spans.answer()`, `firstAnswer()`, or `durableAnswer()`.
- **`agentLoop()` & `agentWith()`:** Implemented directly over `withTools()` with unchanged signatures and behavior.
