---
"@ai-patterns/anthropic-provider": patch
"@ai-patterns/openai-provider": patch
"@ai-patterns/gemini-provider": patch
"@ai-patterns/chat-completions-provider": patch
---

Reject non-`tool_result` parts and malformed `content` entries in `"tool"` (and other) messages with named `${name}: ...` errors before sending, instead of crashing with raw `TypeError`s on edited or deserialized histories.
