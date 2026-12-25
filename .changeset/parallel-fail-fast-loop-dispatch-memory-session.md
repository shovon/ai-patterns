---
"@ai-patterns/agent-loop": minor
---

Make `parallel()` fail-fast by default, add optional `dispatch` to `loop()` / `agentLoop()`, and export `memorySession()` (#329):

- **Fail-fast `parallel()`:** Multi-call batches now link a per-batch `AbortController` to the parent `signal`, abort sibling calls immediately on the first thrown error, and await `Promise.allSettled()` teardown before rethrowing—preventing leaked spans, locks, fetches, and parked `ask()` prompts while remaining ES2022-compatible (no `AbortSignal.any` required). Single-call turns skip `AbortController` allocation and forward `signal` directly; normal runs and `toolFailure` results preserve deterministic call order.
- **Stateless `dispatch` on `loop()` & `agentLoop()`:** Both now accept an optional third parameter `dispatch: (answer: Answer) => Execute = parallel`, allowing `sequential` or custom `Execute` dispatchers without needing a `Session` (staying safely re-entrant across concurrent sub-agent runs). `loop()` also skips calling `execute` when `calls.length === 0` on entry and checks `pendingToolCalls(messages)` for single-source-of-truth validation of mismatched or duplicate `ToolResult.id`s.
- **`memorySession(initial?)`:** Exported minimal in-memory `Session` factory backed by `attachTurn()` with defensive array cloning on `initial` and `set()`.
