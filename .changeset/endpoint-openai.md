---
"@ai-patterns/endpoint-openai": minor
"@ai-patterns/endpoint-chat-completions": minor
---

Add `@ai-patterns/endpoint-openai` and `@ai-patterns/endpoint-chat-completions`: expose any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as stateless Web Fetch handlers (`(request: Request) => Promise<Response>`) with zero runtime dependencies beyond `@ai-patterns/conversation`:

- **`@ai-patterns/endpoint-openai`** (`/v1/responses`): exports `openaiEndpoint`, `decode`, `encodeResponse`, `encodeEvents`, `sse`, and `OpenAIEndpointError`.
- **`@ai-patterns/endpoint-chat-completions`** (`/v1/chat/completions`): exports `chatCompletionsEndpoint`, `decode`, `encodeCompletion`, `encodeChunks`, `sse`, and `ChatCompletionsEndpointError`.
