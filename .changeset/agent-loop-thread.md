---
"@ai-patterns/agent-loop": minor
"@ai-patterns/freehand": patch
---

Add the minimal `Thread` primitive (`createThread(agent, session)`) and backwards-compatible `Execute<R>` request forwarding to `@ai-patterns/agent-loop`, and dogfood `createThread` inside `@ai-patterns/freehand`:

- **`@ai-patterns/agent-loop`:**
  - Export `createThread(agent, session)` and `Thread` / `ThreadInput` / `ThreadOptions` (`send`, `resume`, `cancel`, `messages`) for interactive conversation transaction safety (`beforePrompt` rollback, teardown-awaiting `cancel()`, durable stop-and-resume, read-only `messages()`) over any stateful `(Provider, Session)`.
  - Extend `Execute<R extends LoopRequest = LoopRequest>` with an optional 3rd `request?: R` parameter and forward `request` from `loop()` and `loopWith()`, allowing per-call approval data (`Extra`) to flow into `execute` without mutable closure slots.
- **`@ai-patterns/freehand`:**
  - Refactor `createFreehandRunner()` (`src/runner.ts`) onto `createThread(agent, boundSession)`, removing duplicated `beforePrompt` rollback plumbing and the mutable `pendingDecision` closure slot.
