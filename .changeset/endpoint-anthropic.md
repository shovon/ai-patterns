---
"@ai-patterns/endpoint-anthropic": minor
---

Add `@ai-patterns/endpoint-anthropic`: expose any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler (`(request: Request) => Promise<Response>`), with zero runtime dependencies beyond `@ai-patterns/conversation`.

Exports:

- `anthropicEndpoint(provider, options?)`: stateless Fetch handler supporting both streaming SSE (`stream: true`) and non-streaming JSON (`stream: false`), `anthropic-beta` header forwarding, structured Anthropic error responses, custom `onError` mapping, and `AbortSignal` cancellation.
- `decode(body, options?)`: validates and translates `/v1/messages` request bodies (`system`, `messages`, `tools`, `output_config`, and pass-through `settings`) into `@ai-patterns/conversation` requests.
- `encodeMessage(stream, options?)`: folds a stream into an Anthropic `Message` JSON object.
- `encodeEvents(stream, options?)` and `sse(events, options?)`: zero-buffer streaming translation to Anthropic SSE events and UTF-8 `ReadableStream<Uint8Array>`.
