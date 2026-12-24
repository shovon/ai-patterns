# @ai-patterns/endpoint-openai

## 0.1.0

### Minor Changes

- 99b7bd4: Add `@ai-patterns/endpoint-openai` and `@ai-patterns/endpoint-chat-completions`: expose any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as stateless Web Fetch handlers (`(request: Request) => Promise<Response>`) with zero runtime dependencies beyond `@ai-patterns/conversation`:
  
  - **`@ai-patterns/endpoint-openai`** (`/v1/responses`): exports `openaiEndpoint`, `decode`, `encodeResponse`, `encodeEvents`, `sse`, and `OpenAIEndpointError`.
  - **`@ai-patterns/endpoint-chat-completions`** (`/v1/chat/completions`): exports `chatCompletionsEndpoint`, `decode`, `encodeCompletion`, `encodeChunks`, `sse`, and `ChatCompletionsEndpointError`.
- 642e8e4: Add optional `inset` to `SourcePart` for citations whose passage ends before trailing text already streamed (#292):
  
  - **`@ai-patterns/conversation`:** Added optional `inset?: number` (UTF-16 code units after the cited passage) to `SourcePart`, updated `supported()` to slice `[end - span, end)` where `end = Math.max(0, text.length - Math.max(0, inset))`, and validated `source.inset` in `parseMessages()`.
  - **`@ai-patterns/provider-openai` & `@ai-patterns/provider-gemini`:** Emit exact passage `span` plus `inset` (when non-zero) from vendor `(start, end)` annotation offsets so trailing punctuation, newlines, whole-message annotations, and held overlapping citations extract only their cited passage.
  - **`@ai-patterns/provider-anthropic`:** Updated `cite()` to split text blocks around `[start, end)` intervals with `inset`, preserving `cache_control` on the trailing slice and maintaining exact parity with `supported()`.
  - **`@ai-patterns/endpoint-openai`:** Account for `source.inset` when computing `start_index` and `end_index` on outbound `url_citation` annotations.

### Patch Changes

- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [a0610fb]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
- Updated dependencies [642e8e4]
- Updated dependencies [a4f6213]
- Updated dependencies [df1590e]
  - @ai-patterns/conversation@0.1.0
