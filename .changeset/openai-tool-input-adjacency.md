---
"@ai-patterns/provider-openai": patch
---

Preserve `tool_input` → `tool_call` adjacency and `output_index` order in `read()` when an OpenAI-compatible Responses endpoint (such as Mistral's `/v1/responses`) starts a `function_call` before closing an earlier `reasoning` item, or interleaves parallel function call deltas (#287).
