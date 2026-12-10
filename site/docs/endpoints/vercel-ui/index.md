# Vercel AI SDK `useChat` Endpoint

`@ai-patterns/endpoint-vercel-ui` exposes any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent` as a stateless Vercel AI SDK `useChat` (UI Message Stream Protocol v1, `x-vercel-ai-ui-message-stream: v1`) Web Fetch handler (`(request: Request) => Promise<Response>`). It performs no socket or server I/O and has zero runtime dependencies beyond `@ai-patterns/conversation` — no `ai` or `@ai-sdk/*` packages are required on the server.

## Installation & Setup

Install `@ai-patterns/conversation` and `@ai-patterns/endpoint-vercel-ui`, then wrap any provider or agent with `vercelUiEndpoint()`:

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-vercel-ui
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { vercelUiEndpoint } from "@ai-patterns/endpoint-vercel-ui";

const claude = anthropic(new Anthropic());

const handleChat = vercelUiEndpoint((request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Mount `handleChat` in your runtime or router:
// Next.js App Router (`app/api/chat/route.ts`): export const POST = handleChat;
// Deno:    Deno.serve(handleChat);
// Bun:     Bun.serve({ fetch: handleChat });
// Workers: export default { fetch: handleChat };
// Hono:    app.post("/api/chat", (c) => handleChat(c.req.raw));
```

On the frontend, point `useChat()` at `/api/chat` with `DefaultChatTransport` as usual — no custom client protocol glue is needed.

## Server-Owned Canonical History (`toUIMessageStreamResponse`)

`UIMessage[]` is a UI projection and does not natively preserve vendor-specific `NativePart` blocks (such as Anthropic thinking signatures or OpenAI encrypted reasoning items). When your server stores the canonical `@ai-patterns/conversation` history, have `DefaultChatTransport` send only the newest user message via `prepareSendMessagesRequest`, run your provider/agent against the canonical history, and return `toUIMessageStreamResponse()`:

```ts
import { textPart, user, type End, type Part, type PortableMessage } from "@ai-patterns/conversation";
import { toUIMessageStreamResponse } from "@ai-patterns/endpoint-vercel-ui";

async function* runTurn(_messages: readonly PortableMessage[]): AsyncIterable<Part | End> {
  yield textPart("Hello from canonical history.");
  yield { type: "end", reason: "stop", usage: { input: 20, output: 5 } };
}

export async function POST(request: Request): Promise<Response> {
  const { text } = (await request.json()) as { text: string };
  const history: PortableMessage[] = [user(textPart(text))];

  return toUIMessageStreamResponse(runTurn(history), {
    messageMetadata: ({ end, usage }) => ({ model: end.model, usage }),
  });
}
```

## Stateless `useChat` Decoding (`decode`, `fromUIMessages`)

For stateless routes where `useChat` POSTs the full `{ id, messages: UIMessage[], trigger, messageId, ... }` payload, `vercelUiEndpoint()` calls `decode()` automatically (and you can call `fromUIMessages()` directly):

| `UIMessage` input | `@ai-patterns/conversation` target | Notes |
| --- | --- | --- |
| `role: "system"` | `request.system` | Text parts joined as `TextPart[]`. |
| `role: "user"` (`text`, `file`) | `UserMessage` | Decodes `data:` URIs to base64 `FilePart`s and preserves HTTP URLs. |
| `role: "assistant"` (`step-start`, `text`, `reasoning`, `file`, `source-*`) | `ModelMessage` | Splits multi-step assistant messages at `step-start` and tool output boundaries. |
| `tool-${name}` / `dynamic-tool` | `ToolCall` (+ `ToolResult`) | Emits `ToolCall` in `ModelMessage`; when `state` is `"output-available"` or `"output-error"`, emits the matching `ToolResult` in a following `ToolMessage`. |
| `data-native` | `NativePart` | Restored when `restoreNative` is enabled (default `true`) and outbound used `includeNative: true`. |
| Extra POST body keys | `request.settings` | Forwarded as-is (for custom parameters sent via `DefaultChatTransport`'s `body` option). |

## Stream Mapping (`encodeChunks`, `sse`)

`encodeChunks()` enforces Vercel AI SDK's strict `*-start` → `*-delta` → `*-end` sequencing and maps multi-turn `@ai-patterns/agent` loops natively into steps:

| `@ai-patterns/conversation` | UI Message Stream v1 chunk(s) |
| --- | --- |
| Stream start / finish | `start`, `finish` (`finishReason` + optional `messageMetadata`), `data: [DONE]` |
| Multi-turn step boundaries (`End`) | `start-step` … `finish-step` |
| `TextPart` | `text-start` → `text-delta` → `text-end` |
| `ReasoningPart` | `reasoning-start` → `reasoning-delta` → `reasoning-end` |
| `ToolInputPart` + `ToolCall` | `tool-input-start` → `tool-input-delta` → `tool-input-available` |
| `ToolResult` | `tool-output-available` (or `tool-output-error` when `error: true`) |
| `SourcePart` | `source-url` (when `url` is present) or `source-document` |
| `FilePart` | `file` (`data:` URI for base64 or direct URL) |
| `@ai-patterns/observer` `Work` | `data-work` (enabled by default via `includeWork: true`) |
| `NativePart` | `data-native` (opt-in via `includeNative: true`) |
| Custom parts | Mapped via `options.mapPart(part)` |

### Client-Side Tools (`addToolResult`)

When a provider or `@ai-patterns/agent` yields a `ToolCall` without a following `ToolResult`, `encodeChunks()` emits `tool-input-available` and closes the stream with `finishReason: "tool-calls"`. `useChat` keeps the tool part in `state: "input-available"`, letting the browser render a UI or invoke `addToolResult()` and send the resolved tool output back on the next turn.

## HTTP Errors & Cancellation

- Non-`POST` requests return `405 Method Not Allowed` with `Allow: POST`. Malformed JSON or invalid bodies return `400 Bad Request`.
- `vercelUiEndpoint()` pulls the first chunk before returning HTTP `200` with `UI_MESSAGE_STREAM_HEADERS`, so immediate provider failures (such as `429` rate limits) return HTTP error responses. Failures after streaming begins emit a `{ type: "error", errorText }` SSE frame.
- Aborting `request.signal` (e.g. clicking Stop in `useChat`) or cancelling the SSE `Response.body` stream aborts the `AbortSignal` passed to `provider(request)`.
