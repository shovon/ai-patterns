# Using `@ai-patterns/endpoint-chat-completions`

You are writing HTTP server/edge code with `@ai-patterns/endpoint-chat-completions` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` invariants.

## Key Exports

- `chatCompletionsEndpoint(provider, opts?)` — turns any `Provider<PortableMessage, Out>` into a stateless Web Fetch handler `(request: Request) => Promise<Response>` speaking the OpenAI-compatible Chat Completions API (`/v1/chat/completions`, SSE streaming and JSON).
- Low-level codecs: `decode`, `encodeCompletion`, `encodeChunks`, `sse`, `ChatCompletionsEndpointError`, `MultiTurnMode`.

## Canonical Pattern

```ts
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { chatCompletionsEndpoint } from "@ai-patterns/endpoint-chat-completions";

export const handleCompletions = chatCompletionsEndpoint(
  (request: Request<PortableMessage>) => boundAgent(request),
);
```

## Package-Specific Guardrails

- **Bind provider `settings` and `cleaned()` inside the wrapped provider** rather than trusting client-supplied model settings.
- **Works with any `Provider`:** Expose Anthropic, Gemini, Cohere, `fallback()`, or `agentLoop()` behind a standard `/v1/chat/completions` endpoint.
- **Multi-turn agent streams (`multiTurn`):** Configure `MultiTurnMode` (`"stream" | "final" | "all"`) when exposing an `agentLoop()`.
- **Cancellation is automatic:** Incoming `request.signal` forwards to the `Provider`'s `signal`.
