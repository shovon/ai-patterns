---
"@ai-patterns/conversation": minor
"@ai-patterns/provider-anthropic": minor
"@ai-patterns/provider-openai": minor
"@ai-patterns/provider-gemini": minor
"@ai-patterns/endpoint-openai": minor
---

Add optional `inset` to `SourcePart` for citations whose passage ends before trailing text already streamed (#292):

- **`@ai-patterns/conversation`:** Added optional `inset?: number` (UTF-16 code units after the cited passage) to `SourcePart`, updated `supported()` to slice `[end - span, end)` where `end = Math.max(0, text.length - Math.max(0, inset))`, and validated `source.inset` in `parseMessages()`.
- **`@ai-patterns/provider-openai` & `@ai-patterns/provider-gemini`:** Emit exact passage `span` plus `inset` (when non-zero) from vendor `(start, end)` annotation offsets so trailing punctuation, newlines, whole-message annotations, and held overlapping citations extract only their cited passage.
- **`@ai-patterns/provider-anthropic`:** Updated `cite()` to split text blocks around `[start, end)` intervals with `inset`, preserving `cache_control` on the trailing slice and maintaining exact parity with `supported()`.
- **`@ai-patterns/endpoint-openai`:** Account for `source.inset` when computing `start_index` and `end_index` on outbound `url_citation` annotations.
