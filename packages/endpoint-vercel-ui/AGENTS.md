# Using `@ai-patterns/endpoint-vercel-ui`

You are writing HTTP server/edge code with `@ai-patterns/endpoint-vercel-ui` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` invariants.

## Key Exports

- `vercelUiEndpoint(provider, opts?)` — turns any `Provider<PortableMessage, Out>` into a stateless Web Fetch handler `(request: Request) => Promise<Response>` speaking Vercel AI SDK `useChat` UI Message Stream v1 (`x-vercel-ai-ui-message-stream: v1`). Zero dependency on `ai` or `@ai-sdk/*`.
- `toUIMessageStreamResponse(stream, opts?)` — builds a UI Message Stream `Response` directly from an existing `Provider` stream.
- `fromUIMessages(uiMessages, opts?)`, `decode`, `encodeChunks`, `sse`, `UI_MESSAGE_STREAM_HEADERS`, `VercelUiEndpointError`.

## Canonical Pattern

```ts
import { agentLoop } from "@ai-patterns/agent-loop";
import { vercelUiEndpoint } from "@ai-patterns/endpoint-vercel-ui";

const agent = agentLoop(boundModel, [lookupTool]);

// Next.js App Router (`app/api/chat/route.ts`), Hono, Deno.serve, Bun.serve, Workers:
export const POST = vercelUiEndpoint(agent);
```

## Package-Specific Guardrails

- **Bind provider `settings` and `cleaned()` inside the wrapped provider** before passing it to `vercelUiEndpoint()`.
- **No Vercel AI SDK server package needed:** Only the frontend uses `useChat()` from `@ai-sdk/react`; the server requires only `@ai-patterns/*`.
- **Cancellation:** Incoming `request.signal` forwards to `provider({ ..., signal })`. For explicit `/stop` routes in multi-session servers, combine with a single-flight run registry (see `node_modules/@ai-patterns/conversation/agents/harness-shapes.md`).
