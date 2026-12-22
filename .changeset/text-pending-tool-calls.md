---
"@ai-patterns/conversation": patch
---

Make `text()` throw when the final model turn leaves pending tool calls (`pendingToolCalls(reply).length > 0`) instead of returning empty or preamble text as a final answer (#86).
