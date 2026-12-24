# @ai-patterns/endpoint-vercel-ui

## 0.1.0

### Minor Changes

- b89c326: Add `@ai-patterns/endpoint-vercel-ui`: expose any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as a stateless Vercel AI SDK `useChat` (UI Message Stream v1, `x-vercel-ai-ui-message-stream: v1`) Web Fetch handler with zero runtime dependencies beyond `@ai-patterns/conversation`.
  
  Exports:
  
  - `vercelUiEndpoint(provider, options?)`: stateless Web Fetch handler for default `useChat` POST requests, with `AbortSignal` cancellation and HTTP/SSE error handling.
  - `toUIMessageStreamResponse(stream, options?)`: direct `Response` helper for routes owning canonical `@ai-patterns/conversation` history.
  - `decode(body, options?)` & `fromUIMessages(uiMessages, options?)`: converts Vercel `UIMessage[]` (including multi-step tool calls/outputs and `data-native`) into `@ai-patterns/conversation` messages.
  - `encodeChunks(stream, options?)` & `sse(chunks, options?)`: translates conversation streams (including multi-turn agents and unanswered client tools) into UI Message Stream v1 SSE chunks.
  - `UI_MESSAGE_STREAM_HEADERS` & `VercelUiEndpointError`.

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
