---
"@ai-patterns/conversation": minor
---

Add `parseMessages(value: unknown): AnyMessage[]` for pure, zero-dependency boundary validation of untrusted conversation histories (loaded from disk, databases, HTTP requests, or compaction/editing steps).

`parseMessages()` checks message envelopes, built-in `Part` shapes (while preserving `Open` custom part types and `settings`/`details`), non-empty `ToolResult`-only `"tool"` messages, and bidirectional `tool_call` / `tool_result` pairing—returning the validated `AnyMessage[]` or throwing a descriptive `Error`.
