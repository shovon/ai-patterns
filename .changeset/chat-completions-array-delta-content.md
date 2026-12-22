---
"@ai-patterns/provider-chat-completions": patch
---

Handle array-shaped `choice.delta.content` chunks in `read()` so OpenAI-compatible vendors (such as Mistral with `reasoning_effort`) do not lose `{ type: "text" }` items riding inside mixed content arrays, while preserving non-text items (such as `{ type: "thinking" }`) in `details[name].unread.content` (#286).
