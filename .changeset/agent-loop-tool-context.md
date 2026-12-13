---
"@ai-patterns/agent-loop": minor
---

Pass `ToolContext` (`{ readonly signal?: AbortSignal; readonly call?: ToolCall }`) as the second parameter to `Tool.run` instead of a bare `AbortSignal`.

- `answerWith()` now invokes tool runners with `signal ? { call, signal } : { call }`, giving runners access to `call.id`, provider `details`/`settings` on `call`, and request cancellation without needing Node-only `AsyncLocalStorage` or custom `Answer` rewrites.
- `tool(spec, run)` defaults `context = {}` on the returned `Tool.run`, so authors can destructure `async ({ command }, { signal, call }) => ...` directly while callers can still invoke `tool.run(input)` with one argument in unit tests.
- `Tool -> Tool` middleware forwards `(input, context)` as one opaque parameter without dropping call metadata.
