---
"@ai-patterns/gemini-provider": patch
---

Update the Gemini provider's README with findings from live API checks on 2026-12-07.

- Corrects Google's own tools: `computer_use` emits regular `tool_call` parts (answered with regular `tool_result` parts), unlike Google's server-run tools which arrive as `native` parts.
- Documents live results for `store: false` paused-turn resume via `resumed()`, safety blocks (`error` event with `code: "safety"` or pre-stream 400) and soft refusals, File Search, Google Maps, MCP server, retrieval, generated audio (`lyria-3-clip-preview`) and video (`gemini-omni-flash-preview`), Antigravity agent budget (`incomplete`), and Deep Research follow-up turns, collaborative planning, and Vertex AI.
