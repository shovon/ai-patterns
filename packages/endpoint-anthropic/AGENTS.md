# Using `@ai-patterns/endpoint-anthropic`

You are writing HTTP server/edge code with `@ai-patterns/endpoint-anthropic` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` invariants.

## Key Exports

- `anthropicEndpoint(provider, opts?)` — turns any `Provider<PortableMessage, Out>` into a stateless Web Fetch handler `(request: Request) => Promise<Response>` speaking the Anthropic Messages API (`/v1/messages`, SSE streaming and non-streaming JSON).
- Low-level codecs: `decode`, `encodeMessage`, `encodeEvents`, `sse`, `AnthropicEndpointError`, `MultiTurnMode`.

## Canonical Pattern

```ts
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";

// Bind model settings (and cleaned()) inside the provider passed to the endpoint:
export const handleMessages = anthropicEndpoint(
  (request: Request<PortableMessage>) =>
    boundAgent(request),
);
```

## Package-Specific Guardrails

- **Bind provider `settings` and `cleaned()` inside the wrapped provider:** Do not blindly trust client-supplied `model` or vendor settings unless you explicitly allow client model selection.
- **Works with any `Provider`:** Pass a bare model, `agentLoop()`, `agentWith()`, `fallback()`, or `traced()` directly.
- **Multi-turn agent streams (`multiTurn`):** Configure `MultiTurnMode` (`"stream" | "final" | "all"`) when exposing an `agentLoop()` that runs internal tool turns before answering.
- **Cancellation is automatic:** Incoming `request.signal` forwards to the `Provider`'s `signal`.
