---
"@ai-patterns/provider-anthropic": patch
"@ai-patterns/provider-openai": patch
"@ai-patterns/provider-gemini": patch
"@ai-patterns/provider-chat-completions": patch
---

Reject non-`tool_result` parts and malformed `content` entries in `"tool"` (and other) messages with named `${name}: ...` errors before sending, instead of crashing with raw `TypeError`s on edited or deserialized histories.
