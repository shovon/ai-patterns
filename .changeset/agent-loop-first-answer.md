---
"@ai-patterns/agent-loop": minor
---

Export `firstAnswer(...answers)` to compose multiple `Answer` callbacks left-to-right into a single `Answer` handler.

- Returns the first defined `ToolResult` (including `toolFailure()`), returns `undefined` when no handler owns the call (leaving unhandled calls pending), propagates thrown errors immediately, and forwards `signal` unchanged.
- Forms an associative monoid over `Answer` with `firstAnswer()` as identity, avoiding nested-loop caveats around resumed pending calls, tool-result ordering, and staged concurrency.
