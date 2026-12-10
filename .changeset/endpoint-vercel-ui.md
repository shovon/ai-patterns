---
"@ai-patterns/endpoint-vercel-ui": minor
---

Add `@ai-patterns/endpoint-vercel-ui`: expose any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent` as a stateless Vercel AI SDK `useChat` (UI Message Stream v1, `x-vercel-ai-ui-message-stream: v1`) Web Fetch handler with zero runtime dependencies beyond `@ai-patterns/conversation`.

Exports:

- `vercelUiEndpoint(provider, options?)`: stateless Web Fetch handler for default `useChat` POST requests, with `AbortSignal` cancellation and HTTP/SSE error handling.
- `toUIMessageStreamResponse(stream, options?)`: direct `Response` helper for routes owning canonical `@ai-patterns/conversation` history.
- `decode(body, options?)` & `fromUIMessages(uiMessages, options?)`: converts Vercel `UIMessage[]` (including multi-step tool calls/outputs and `data-native`) into `@ai-patterns/conversation` messages.
- `encodeChunks(stream, options?)` & `sse(chunks, options?)`: translates conversation streams (including multi-turn agents, unanswered client tools, and `@ai-patterns/observer` `Work` parts) into UI Message Stream v1 SSE chunks.
- `UI_MESSAGE_STREAM_HEADERS` & `VercelUiEndpointError`.
