# OpenAI Responses Endpoint

`@ai-patterns/endpoint-openai` exposes any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler (`(request: Request) => Promise<Response>`). It performs no socket or HTTP server I/O and has zero runtime dependencies beyond `@ai-patterns/conversation`.

## Installation & Setup

Install `@ai-patterns/conversation` and `@ai-patterns/endpoint-openai`, then wrap any provider with `openaiEndpoint()`:

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-openai
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { openaiEndpoint } from "@ai-patterns/endpoint-openai";

const claude = anthropic(new Anthropic());

const handleResponses = openaiEndpoint((request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Mount `handleResponses` in your runtime or router:
// Deno:    Deno.serve(handleResponses);
// Bun:     Bun.serve({ fetch: handleResponses });
// Workers: export default { fetch: handleResponses };
// Hono:    app.post("/v1/responses", (c) => handleResponses(c.req.raw));
// Next.js: export const POST = handleResponses;
```

- `openaiEndpoint(provider, options?)` returns a plain `(request: Request) => Promise<Response>` Fetch handler and starts no server of its own.
- For the older `/v1/chat/completions` dialect used by many third-party tools and IDEs, use [`@ai-patterns/endpoint-chat-completions`](/endpoints/chat-completions/).

## Inbound Request Decoding (`decode`)

`decode(body, options?)` validates an OpenAI `/v1/responses` JSON body and returns `{ request, stream, model }`. Malformed or missing required fields throw `OpenAIEndpointError` with HTTP status `400` and OpenAI error type `"invalid_request_error"`.

| OpenAI `/v1/responses` field | `@ai-patterns/conversation` target | Notes |
| --- | --- | --- |
| `instructions` and `system`/`developer` items | `request.system` | Concatenated in order as `TextPart[]`. |
| `input` (string or item array) | `request.messages` | Groups contiguous assistant items (`message`, `function_call`, `reasoning`, native items) into `ModelMessage` and contiguous `*_call_output` items into `ToolMessage`. |
| `tools` (`function` vs built-in) | `request.tools` / `request.settings.tools` | Function tools map to `ToolSpec` (preserving extra settings like `strict` under `settings.openai`); OpenAI built-in tools stay in `request.settings.tools`. |
| `text.format` (`json_schema`) | `request.shape` | Extracts `schema` to `request.shape` (preserving `name`, `description`, `strict` under `settings.openai`); remaining `text` fields (such as `verbosity`) stay in `request.settings.text`. |
| `stream` | `decoded.stream` | Boolean transport flag (defaults to `false`); omitted from `request.settings`. |
| Remaining fields | `request.settings` | Forwarded as-is (`model`, `reasoning`, `max_output_tokens`, `temperature`, `tool_choice`, `store`, `previous_response_id`, etc.). |

## Outbound Encoding (`encodeResponse`, `encodeEvents`, `sse`)

Use the pure encoding functions directly when a framework has already parsed the JSON body or when you want typed OpenAI event objects:

```ts
import { textPart, type End, type Part } from "@ai-patterns/conversation";
import { encodeEvents, encodeResponse, sse } from "@ai-patterns/endpoint-openai";

async function* reply(): AsyncIterable<Part | End> {
  yield textPart("Hello, ");
  yield textPart("world!");
  yield { type: "end", reason: "stop", usage: { input: 20, output: 4 } };
}

// Non-streaming Response JSON (`stream: false`)
const response = await encodeResponse(reply(), { model: "gpt-5" });

// Streaming SSE ReadableStream (`stream: true`)
const stream = sse(encodeEvents(reply(), { model: "gpt-5" }));
```

### Status, Usage & Item Mapping

| `@ai-patterns/conversation` field | OpenAI `/v1/responses` output |
| --- | --- |
| `TextPart` + `SourcePart` | `message` item with `output_text` content and `annotations` (`response.output_text.delta` + `response.output_text.annotation.added`) |
| `ReasoningPart` / OpenAI native `reasoning` | `reasoning` item with `summary_text` (deduplicated when followed immediately by an OpenAI native `reasoning` item) |
| `ToolInputPart` + `ToolCall` | `function_call` item (`response.function_call_arguments.delta` + `response.function_call_arguments.done`) or preserved OpenAI call item (`custom_tool_call`, `shell_call`, `apply_patch_call`, `computer_call`) |
| `FilePart` (model-generated image) | `image_generation_call` item |
| `NativePart` (`provider === providerName`) | Passed through directly; foreign vendor `NativePart` values are ignored cleanly |
| `End.reason` | `"stop"` → `completed`; `"length"` → `incomplete` (`max_output_tokens`); `"refusal"` → `refusal` content part or `incomplete` (`content_filter`) |
| `Usage` | `input_tokens`, `input_tokens_details.cached_tokens`, `output_tokens`, `output_tokens_details.reasoning_tokens`, `total_tokens` |

## Multi-Turn Agents (`turns`)

- **Single-turn providers (default):** Streaming (`turns: "stream"`) emits events with zero buffering; non-streaming (`turns: "final"`) folds the reply into a `Response` object.
- **Multi-turn `@ai-patterns/agent-loop`:** Pass `{ turns: "final" }` to `openaiEndpoint(myAgent, { turns: "final" })` so internal agent tool calls and results are hidden in both streaming and non-streaming modes while summing total token usage across turns.

## HTTP Errors & Cancellation

- Non-`POST` requests return `405 Method Not Allowed` with `Allow: POST`. Malformed JSON or invalid request bodies return `400 Bad Request` with OpenAI's `{ error: { message, type, param, code } }` envelope.
- For `stream: true`, `openaiEndpoint()` pulls the first event before returning HTTP `200`, so immediate provider failures (such as `429` rate limits) return HTTP error responses. Mid-stream failures emit an OpenAI `event: error` SSE frame.
- Aborting `request.signal` or cancelling the SSE `Response.body` stream aborts the `AbortSignal` passed to `provider(request)`.
