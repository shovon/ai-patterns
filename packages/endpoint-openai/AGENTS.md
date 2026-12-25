# Using `@ai-patterns/endpoint-openai`

You are writing HTTP server/edge code with `@ai-patterns/endpoint-openai` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` invariants.

## Key Exports

- `openaiEndpoint(provider, opts?)` — turns any `Provider<PortableMessage, Out>` into a stateless Web Fetch handler `(request: Request) => Promise<Response>` speaking the OpenAI Responses API (`/v1/responses`, SSE streaming and JSON).
- Low-level codecs: `decode`, `encodeResponse`, `encodeEvents`, `sse`, `OpenAIEndpointError`, `MultiTurnMode`.

## Canonical Pattern

```ts
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { openaiEndpoint } from "@ai-patterns/endpoint-openai";

export const handleResponses = openaiEndpoint(
  (request: Request<PortableMessage>) => boundAgent(request),
);
```

## Package-Specific Guardrails

- **Bind provider `settings` and `cleaned()` inside the wrapped provider** rather than forwarding untrusted client `settings`.
- **Works with any `Provider`:** Bare model adapters (including non-OpenAI models like Anthropic or Gemini), `agentLoop()`, `fallback()`, or `traced()`.
- **Multi-turn agent streams (`multiTurn`):** Set `MultiTurnMode` (`"stream" | "final" | "all"`) when exposing an internal tool loop.
- **Cancellation is automatic:** Incoming `request.signal` forwards to the `Provider`'s `signal`.
