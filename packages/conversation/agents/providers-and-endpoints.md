# Providers & HTTP Endpoints (`@ai-patterns/*`)

## 1. Binding Provider Settings via Closures

Every `@ai-patterns/provider-*` adapter is stateless and takes only the vendor SDK client. Vendor options (`model`, `max_tokens`, `temperature`, reasoning config, etc.) belong on `request.settings`. Bind fixed settings with a closure before passing the provider into `agentLoop()`, `agentWith()`, `fallback()`, or `endpoint-*`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, cleaned as cleanAnthropic } from "@ai-patterns/provider-anthropic";
import type { AnyMessage, Request } from "@ai-patterns/conversation";

const rawClaude = anthropic(new Anthropic());

export const claude = (request: Request<AnyMessage>) =>
  rawClaude({
    ...request,
    messages: cleanAnthropic(request.messages),
    settings: { model: "claude-sonnet-4-5", max_tokens: 4096 },
  });
```

## 2. Provider Packages & Key Helpers

| Package | Vendor API | Key Exports & Notes |
|---|---|---|
| `@ai-patterns/provider-anthropic` | Anthropic Messages API (also Bedrock / Vertex / Foundry via Anthropic SDK clients) | `anthropic(client)`, `cleaned()`, `fitted()` (fits JSON Schema bounds/closed objects for Anthropic structured outputs), `named()`. `settings` requires `{ model, max_tokens }`. |
| `@ai-patterns/provider-openai` | OpenAI Responses API (also Azure OpenAI) | `openai(client)`, `cleaned()`, `named()`, `fitsId`, `freshId`. `settings` requires `{ model }`. |
| `@ai-patterns/provider-chat-completions` | OpenAI-compatible Chat Completions (OpenRouter, Groq, Fireworks, vLLM, Ollama, Together, etc.) | `named("groq")` returns `{ provider, cleaned, params, read }`. Always give each distinct host/vendor its own name via `named()` so `NativePart`s stay isolated. |
| `@ai-patterns/provider-gemini` | Google Gemini Interactions API (AI Studio & Vertex AI) | `gemini(client)`, `cleaned()`, `named()`, `resumed()` (resume after `end: "pause"` or disconnect), `joined()` (stitch disconnected streams). |
| `@ai-patterns/provider-cohere` | Cohere v2 Chat API | `cohere(client)`, `cleaned()`, `named()`. Native document grounding and inline `SourcePart` citations. |

**Multi-vendor history rule:** Whenever a conversation may contain turns produced by a different provider (or unanswered tool calls from a cancelled run), pass `messages` through the target provider's `cleaned(messages)` helper before calling the provider. `cleaned()` drops foreign `NativePart`s, adapts incompatible tool-call IDs, and fills in missing results for unanswered calls where the vendor API requires it.

## 3. Exposing Any Provider or Agent as an HTTP Endpoint

All four `@ai-patterns/endpoint-*` packages accept any `Provider<PortableMessage, Out>` (bare model, `fallback()`, `traced()`, `agentLoop()`, `agentWith()`) and return a standard Web Fetch handler `(request: Request) => Promise<Response>` compatible with `Deno.serve`, `Bun.serve`, Cloudflare Workers, Hono, Next.js App Router (`export const POST = handler`), and Node `http`:

| Package | Wire Protocol | Factory Export |
|---|---|---|
| `@ai-patterns/endpoint-anthropic` | Anthropic Messages API (`/v1/messages`) | `anthropicEndpoint(provider, opts?)` |
| `@ai-patterns/endpoint-openai` | OpenAI Responses API (`/v1/responses`) | `openaiEndpoint(provider, opts?)` |
| `@ai-patterns/endpoint-chat-completions` | OpenAI Chat Completions (`/v1/chat/completions`) | `chatCompletionsEndpoint(provider, opts?)` |
| `@ai-patterns/endpoint-vercel-ui` | Vercel AI SDK `useChat` UI Message Stream v1 | `vercelUiEndpoint(provider, opts?)` (`toUIMessageStreamResponse`, `fromUIMessages`) |

```ts
import { vercelUiEndpoint } from "@ai-patterns/endpoint-vercel-ui";
import { agentLoop } from "@ai-patterns/agent-loop";

const agent = agentLoop(claude, [lookupTool]);
export const POST = vercelUiEndpoint(agent);
```

- Always bind model `settings` (and `cleaned()`) inside the provider passed to `*Endpoint(...)`—do not forward untrusted client `settings` blindly unless you intentionally allow client-selected models.
- Endpoints map incoming `request.signal` directly to the `Provider`'s `signal` for client-disconnect cancellation.
