# Anthropic Endpoint

`@ai-patterns/endpoint-anthropic` exposes any `@ai-patterns/conversation` provider, fallback chain, traced provider, or `@ai-patterns/agent` as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler (`(request: Request) => Promise<Response>`). It performs no socket or HTTP server I/O and has zero runtime dependencies beyond `@ai-patterns/conversation`.

## Installation & Setup

Install `@ai-patterns/conversation` and `@ai-patterns/endpoint-anthropic`, then wrap any provider with `anthropicEndpoint()`:

```sh
npm install @ai-patterns/conversation @ai-patterns/endpoint-anthropic
```

```ts
import OpenAI from "openai";
import type { PortableMessage, Request } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";
import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";

const model = openai(new OpenAI());

const handleMessages = anthropicEndpoint((request: Request<PortableMessage>) =>
  model({ ...request, settings: { model: "gpt-5" } }),
);

// Mount `handleMessages` in your runtime or router:
// Deno:    Deno.serve(handleMessages);
// Bun:     Bun.serve({ fetch: handleMessages });
// Workers: export default { fetch: handleMessages };
// Hono:    app.post("/v1/messages", (c) => handleMessages(c.req.raw));
// Next.js: export const POST = handleMessages;
```

- `anthropicEndpoint(provider, options?)` returns a plain `(request: Request) => Promise<Response>` Fetch handler and starts no server of its own.
- Standard Web `Request` and `Response` objects run unmodified on Deno, Bun, Cloudflare Workers, Hono, and Next.js, and plug into Node's `node:http` with a Fetch adapter such as `srvx` or `@remix-run/node-fetch-server`.
- Pass-through settings from the incoming `/v1/messages` body (`model`, `max_tokens`, `temperature`, `stop_sequences`, `thinking`, `tool_choice`, and any `anthropic-beta` header as `betas`) arrive in `request.settings`.

## Inbound Request Decoding (`decode`)

`decode(body, options?)` validates an Anthropic `/v1/messages` JSON body and returns `{ request, stream, model }`. Malformed or missing required fields throw `AnthropicEndpointError` with HTTP status `400` and Anthropic error type `"invalid_request_error"`.

| Anthropic `/v1/messages` field | `@ai-patterns/conversation` target | Notes |
| --- | --- | --- |
| `system` (`string` or text blocks) | `request.system` | Preserves `cache_control` under `settings.anthropic`. |
| `messages` (`role: "user"`) | `UserMessage` / `ToolMessage` | Splits contiguous `tool_result` blocks into `ToolMessage` and `text` / `image` / `document` blocks into `UserMessage`. |
| `messages` (`role: "assistant"`) | `ModelMessage` | Maps `text` (+ `citations` as `SourcePart`), `tool_use` as `ToolCall`, and Anthropic blocks (`thinking`, `redacted_thinking`, `server_tool_use`, etc.) as `NativePart` under `"anthropic"`. |
| `tools` (custom vs built-in) | `request.tools` / `request.settings.tools` | Custom tools map to `ToolSpec` (preserving extra keys like `strict` and `cache_control` under `settings.anthropic`); built-in Anthropic tools stay in `request.settings.tools`. |
| `output_config.format` (`json_schema`) | `request.shape` | Extracts `schema` to `request.shape`; remaining `output_config` fields (such as `effort`) remain in `request.settings.output_config`. |
| `stream` | `decoded.stream` | Boolean transport flag (defaults to `false`); omitted from `request.settings`. |
| Remaining fields | `request.settings` | Forwarded as-is (`model`, `max_tokens`, `temperature`, `thinking`, `tool_choice`, `stop_sequences`, etc.). |

## Outbound Encoding (`encodeMessage`, `encodeEvents`, `sse`)

Use the pure encoding functions directly when a framework has already parsed the JSON body or when you want raw Anthropic event objects:

```ts
import { textPart, type End, type Part } from "@ai-patterns/conversation";
import { encodeEvents, encodeMessage, sse } from "@ai-patterns/endpoint-anthropic";

async function* reply(): AsyncIterable<Part | End> {
  yield textPart("Hello, ");
  yield textPart("world!");
  yield { type: "end", reason: "stop", usage: { input: 20, output: 4 } };
}

// Non-streaming JSON payload (`stream: false`)
const message = await encodeMessage(reply(), { model: "my-model" });

// Streaming SSE ReadableStream (`stream: true`)
const stream = sse(encodeEvents(reply(), { model: "my-model" }));
```

### Stop Reason & Usage Mapping

| `@ai-patterns/conversation` field | Anthropic `/v1/messages` output |
| --- | --- |
| `End.reason === "stop"` (no `ToolCall` in final turn) | `"end_turn"` (or `"stop_sequence"` when preserved in `details.anthropic`) |
| `End.reason === "stop"` (with `ToolCall` in final turn) | `"tool_use"` |
| `End.reason === "length"` | `"max_tokens"` (or `"model_context_window_exceeded"` when preserved in `details.anthropic`) |
| `End.reason === "refusal"` | `"refusal"` |
| `End.reason === "pause"` | `"pause_turn"` |
| `Usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `reasoning`) | `input_tokens = max(0, input - cacheRead - cacheWrite)`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, and `output_tokens_details.thinking_tokens` |

### Native Parts, Thinking & Citations

- **Anthropic native blocks:** `NativePart` values with `provider === providerName` (default `"anthropic"`) pass through directly. Native parts from other vendors (`provider !== providerName`) are ignored cleanly.
- **Thinking deduplication:** When a `ReasoningPart` stream is followed immediately by an Anthropic native `thinking` block, `encodeEvents()` emits `signature_delta` on the open thinking block and closes it once instead of emitting a duplicate block. Non-Anthropic `ReasoningPart` chunks emit as `{ type: "thinking", thinking, signature: "" }`.
- **Citations:** `SourcePart` entries carrying Anthropic citation details emit as `citations_delta` on the open text block (streaming) or `citations` on the preceding text block (non-streaming), and start a new text block if more text follows.

## Multi-Turn Agents (`turns`)

`@ai-patterns/agent` streams contain multiple model turns separated by internal `ToolResult` chunks and multiple `End` chunks, while Anthropic's `/v1/messages` response represents a single `Message`:

- **Single-turn providers (default):** Streaming (`turns: "stream"`) emits chunks with zero buffering as they arrive; non-streaming (`turns: "final"`) folds the reply into one `Message`. Paused continuations (`End.reason === "pause"`) merge into the same message with summed usage.
- **Multi-turn `@ai-patterns/agent`:** Pass `{ turns: "final" }` to `anthropicEndpoint(myAgent, { turns: "final" })` so internal agent tool calls and tool results are hidden in both streaming and non-streaming responses while total token usage across all turns is preserved.

```ts
import { agent, tool } from "@ai-patterns/agent";
import { textPart, type End, type Part } from "@ai-patterns/conversation";
import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";

const clock = tool(
  {
    name: "clock",
    description: "Returns the current ISO timestamp.",
    schema: { type: "object", properties: {} },
  },
  async () => [textPart(new Date().toISOString())],
);

const clockAgent = agent(
  async function* (): AsyncIterable<Part | End> {
    yield textPart("Ready.");
    yield { type: "end", reason: "stop" };
  },
  [textPart("Use clock when asked the time.")],
  [clock],
);

const handleMessages = anthropicEndpoint(clockAgent, { turns: "final" });
```

## HTTP Errors & Cancellation

- **Method & validation errors:** Non-`POST` requests return `405 Method Not Allowed` with `Allow: POST`. Malformed JSON or invalid `/v1/messages` bodies return `400 Bad Request` with Anthropic's `{ type: "error", error: { type, message } }` JSON envelope.
- **Immediate vs mid-stream provider errors:** For `stream: true`, `anthropicEndpoint()` pulls the first event before returning HTTP `200`, so failures before the first chunk (such as upstream `429` or `401` errors) return a proper HTTP error status and JSON body. Failures after streaming has begun emit an Anthropic `event: error` SSE frame and close the stream cleanly.
- **Custom error mapping:** Supply `options.onError(error)` to override HTTP status, Anthropic error type, or redact internal error messages.
- **Cancellation:** Aborting `request.signal` or cancelling the SSE `Response.body` stream aborts the `AbortSignal` passed to `provider(request)`.
