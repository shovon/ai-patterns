---
"@ai-patterns/gemini-provider": patch
---

A tool result can name its function in its `settings` under `gemini`, for going on from a kept interaction with `previous_interaction_id`, and the README reflects what the small live checks found.

Google takes a function result only with its function's name. Where the call is in the history, the provider reads the name from it. Where only the result is sent, with `previous_interaction_id`, the call is at Google and the result had no way to say its name.

- **`GeminiResultHints` adds `settings: { gemini: { name } }` to a tool result.** `params` reads it when the result's call is not in the history; when the call is in the history, the call's own name stands. Every other provider ignores the entry.
- **The README says how a cancelled run ends** (`unknown` with a key, a thrown `error` event on Vertex AI), documents URL context, and moves what was tried on 2026-12-06 off "Not tried".
