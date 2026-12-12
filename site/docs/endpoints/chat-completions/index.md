# Chat Completions Endpoint

`@ai-patterns/endpoint-chat-completions` exposes any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent-loop` as a stateless OpenAI-compatible Chat Completions (`/v1/chat/completions`) Web Fetch handler (`(request: Request) => Promise<Response>`). It performs no socket or HTTP server I/O and has zero runtime dependencies beyond `@ai-patterns/conversation`.

## Installation & Setup

Install `@ai-patterns/conversation` and `@ai-patterns/endpoint-chat-completions`, then wrap any provider with `chatCompletionsEndpoint()`:

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-chat-completions
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { chatCompletionsEndpoint } from "@ai-patterns/endpoint-chat-completions";

const claude = anthropic(new Anthropic());

const handleCompletions = chatCompletionsEndpoint(
  (request: Request<PortableMessage>) =>
    claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } }),
);

// Mount `handleCompletions` in your runtime or router:
// Deno:    Deno.serve(handleCompletions);
// Bun:     Bun.serve({ fetch: handleCompletions });
// Workers: export default { fetch: handleCompletions };
// Hono:    app.post("/v1/chat/completions", (c) => handleCompletions(c.req.raw));
// Next.js: export const POST = handleCompletions;
```

- `chatCompletionsEndpoint(provider, options?)` returns a plain `(request: Request) => Promise<Response>` Fetch handler and starts no server of its own.
- For OpenAI's newer Responses API (`/v1/responses`), use [`@ai-patterns/endpoint-openai`](/endpoints/openai/).

## Inbound Request Decoding (`decode`)

`decode(body, options?)` validates a `/v1/chat/completions` JSON body and returns `{ request, stream, includeUsage, model }`. Malformed payloads or `n > 1` throw `ChatCompletionsEndpointError` with HTTP status `400` and error type `"invalid_request_error"`.

| `/v1/chat/completions` field | `@ai-patterns/conversation` target | Notes |
| --- | --- | --- |
| `messages` (`system` / `developer`) | `request.system` | Preserves `prompt_cache_breakpoint` under `settings["chat-completions"]`. |
| `messages` (`user`) | `UserMessage` | Maps `text`, `image_url` (data URL or HTTP URL), and `file` (`file_data` + `filename`). |
| `messages` (`assistant`) | `ModelMessage` | Maps `content`, `refusal`, and `tool_calls` (`function` and `custom`). |
| `messages` (`tool`) | `ToolMessage` | Groups contiguous `role: "tool"` messages into one `ToolMessage`. |
| `tools` (`function` vs custom) | `request.tools` / `request.settings.tools` | Function tools map to `ToolSpec` (preserving `strict` under `settings["chat-completions"]`); non-function tools stay in `request.settings.tools`. |
| `response_format` (`json_schema`) | `request.shape` | Extracts `schema` to `request.shape` (preserving `name`, `description`, `strict` under `settings["chat-completions"]`). |
| `stream`, `stream_options` | `decoded.stream`, `decoded.includeUsage` | `stream` is omitted from `request.settings`; `includeUsage` defaults to `true` unless `stream_options.include_usage === false`. |

## Outbound Encoding (`encodeCompletion`, `encodeChunks`, `sse`)

```ts
import { textPart, type End, type Part } from "@ai-patterns/conversation";
import {
  encodeChunks,
  encodeCompletion,
  sse,
} from "@ai-patterns/endpoint-chat-completions";

async function* reply(): AsyncIterable<Part | End> {
  yield textPart("Hello, ");
  yield textPart("world!");
  yield { type: "end", reason: "stop", usage: { input: 20, output: 4 } };
}

// Non-streaming ChatCompletion JSON (`stream: false`)
const completion = await encodeCompletion(reply(), { model: "gpt-5" });

// Streaming SSE ReadableStream (`stream: true`, ending with `data: [DONE]\n\n`)
const stream = sse(encodeChunks(reply(), { model: "gpt-5" }));
```

### Finish Reason, Usage & Parts Mapping

| `@ai-patterns/conversation` field | `/v1/chat/completions` output |
| --- | --- |
| `TextPart` | `message.content` / `delta.content` |
| `ReasoningPart` | `message.reasoning_content` / `delta.reasoning_content` (when non-empty) |
| `ToolInputPart` + `ToolCall` | `message.tool_calls` / `delta.tool_calls` (indexed function or custom tool calls) |
| `End.reason === "stop"` | `"tool_calls"` when the final turn has tool calls, else `"stop"` |
| `End.reason === "length"` | `"length"` |
| `End.reason === "refusal"` | `message.refusal` (with `"stop"`) when refusal text is present, else `"content_filter"` |
| `Usage` | `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens` |

## Multi-Turn Agents (`turns`)

- **Single-turn providers (default):** Streaming (`turns: "stream"`) emits chunks immediately; non-streaming (`turns: "final"`) folds the reply into one `ChatCompletion`.
- **Multi-turn `@ai-patterns/agent-loop`:** Pass `{ turns: "final" }` to `chatCompletionsEndpoint(myAgent, { turns: "final" })` so internal agent tool calls and results are hidden in both streaming and non-streaming responses while summing total token usage across turns.

## HTTP Errors & Cancellation

- Non-`POST` requests return `405 Method Not Allowed` with `Allow: POST`. Malformed JSON or invalid payloads return `400 Bad Request` with OpenAI's `{ error: { message, type, param, code } }` envelope.
- For `stream: true`, `chatCompletionsEndpoint()` pulls the first chunk before returning HTTP `200`, so immediate provider failures return proper HTTP error status codes. Mid-stream failures emit an OpenAI error JSON SSE frame.
- Aborting `request.signal` or cancelling the SSE `Response.body` stream aborts the `AbortSignal` passed to `provider(request)`.
