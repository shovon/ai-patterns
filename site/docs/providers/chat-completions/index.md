# Chat Completions Provider

`@ai-patterns/provider-chat-completions` adapts the OpenAI Chat Completions API (`client.chat.completions.create`) into a `@ai-patterns/conversation` provider. Most third-party vendors advertising an "OpenAI-compatible API" implement this dialect.

## API Selection & Installation

- **Use `@ai-patterns/provider-chat-completions`** for third-party vendors and local servers (Alibaba Cloud Model Studio / Qwen, Cohere, Ollama, vLLM, DeepSeek, Kimi, Together, Fireworks, Groq, etc.) that expose `/v1/chat/completions`. For **Cohere** (`command-a-plus-05-2026`), see [Cohere Compatibility API](/providers/chat-completions/compatibility#cohere-compatibility-api) to compare direct access at `https://api.cohere.ai/compatibility/v1` (plain replies, tools, vision, strict `shape`, and `details.cohere.unread.reasoning_content`) against OpenRouter via [`@ai-patterns/provider-openai`](/providers/openai/compatibility-and-hosts#openrouter) or [`@ai-patterns/provider-anthropic`](/providers/anthropic/#openrouter) (streamed `reasoning` parts and `native` replay; neither Chat Completions nor OpenRouter exposes Cohere's native `documents` or inline `citations`). For Alibaba Cloud Model Studio (Qwen), see [Comparing Model Studio's Three API Endpoints](/providers/anthropic/#comparing-model-studios-three-api-endpoints) to choose between Anthropic Messages (streamed `reasoning`, inline PDFs, and enforced `request.shape`), Chat Completions (`json_object`, `enable_search`, `logprobs`, and explicit `usage.reasoning`), and OpenAI Responses (built-in `web_search` and streamed `reasoning`). For DeepSeek, see [Comparing DeepSeek's Two API Endpoints](/providers/anthropic/#comparing-deepseeks-two-api-endpoints) to choose between Chat Completions (enforced `request.shape` JSON Schema) and Anthropic Messages (streamed `reasoning` parts and built-in web search). For Kimi, see [Comparing Kimi's Two API Endpoints](/providers/anthropic/#comparing-kimis-two-api-endpoints) to choose between Anthropic Messages (streamed `reasoning` parts and `web_search_20250305`) and Chat Completions (`json_object`, `partial` prefill, and `prompt_cache_options.ttl`).
- **Use [`@ai-patterns/provider-openai`](/providers/openai/)** for OpenAI's own models, for [**OpenRouter**](/providers/openai/compatibility-and-hosts#openrouter) by default (or [`@ai-patterns/provider-anthropic`](/providers/anthropic/#openrouter) on OpenRouter when you need Anthropic `cache_control`, `betas`, or server-side tools), and for [**Mistral**](/providers/openai/compatibility-and-hosts#mistral) by default (Mistral's stateless `/v1/responses` endpoint streams `reasoning` parts, `native` reasoning items, tools, and `request.shape` cleanly; use Chat Completions with `named("mistral-chat")` only when you need Mistral-only Chat Completions parameters such as `safe_prompt`, `random_seed`, or `tool_choice: "any"`). Chat Completions works with OpenRouter—including automatic inline `usage.cost` and `gen-...` IDs—but it does not stream `reasoning` parts or replay OpenRouter's incremental `reasoning_details` array, and tool results are text-only. The Responses API also exposes features unavailable in Chat Completions on OpenAI itself—for example, `gpt-5.4-mini` rejects `reasoning_effort` combined with function tools on Chat Completions and directs callers to the Responses API.

Install `@ai-patterns/conversation`, `@ai-patterns/provider-chat-completions`, and the `openai` SDK:

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-chat-completions openai
```

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});

const acme = named("acme").provider(client);
const settings = { model: "acme-large" };

const answer = await text(
  acme({
    messages: [user(textPart("What is the capital of Peru?"))],
    settings,
  }),
);
```

- **Bring your own SDK client:** Point `new OpenAI({ baseURL, apiKey })` at your vendor's endpoint.
- **Stateless and strict:** `named(vendor).provider(client)` keeps no state between requests, injects no defaults, and throws before sending whenever a required field (such as a schema name or non-image filename) is missing.

## Naming Providers (`named`)

Because no single vendor owns the Chat Completions dialect, `@ai-patterns/provider-chat-completions` has no default provider export. Always instantiate it with `named("<vendor>")`:

```ts
import { named } from "@ai-patterns/provider-chat-completions";

const { provider, params, read, cleaned } = named("acme");
```

- **Namespace isolation:** The chosen name is the key used for per-part, per-tool, and per-shape `settings[name]`, emitted `details[name]`, and error prefixes. Request-level `request.settings` is not wrapped in the name.
- **Use distinct names per vendor:** Two Chat Completions vendors with distinct names can share one conversation history without colliding on hints or metadata.
- **One name per API dialect (never per model):** A provider name identifies the API wire dialect and endpoint boundary, never the underlying model. Never reuse `"openai"` if the same history also uses `@ai-patterns/provider-openai` (or `"anthropic"` alongside `@ai-patterns/provider-anthropic`), and never share one name across two dialects serving the same model (such as `cohere/command-a-plus` on OpenRouter Responses and OpenRouter Anthropic). Sharing a name across dialects causes `cleaned()` and `details` lookups to forward incompatible `native` blocks.
- **Literal vs. dynamic names:** Pass a string literal to `named("acme")` for full TypeScript checking of hints and `details`. Passing a dynamic `string` disables compile-time checks on vendor hints and `details`.

## Settings & Usage Opt-In

Pass Chat Completions parameters directly in `request.settings`. `ChatCompletionsSettings` includes every parameter of `client.chat.completions.create` except `messages`, `stream`, and user-defined function tools (which go in `request.tools`):

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type ChatCompletionsSettings } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});
const acme = named("acme").provider(client);

const settings = {
  model: "acme-large",
  max_completion_tokens: 2000,
  // Required to receive token counts on streaming responses:
  stream_options: { include_usage: true },
} satisfies ChatCompletionsSettings;

const turns = await collect(
  acme({ messages: [user(textPart("Summarize HTTP/3 in one sentence."))], settings }),
);
```

### Settings Rules

- **Required:** Omitting `request.settings` throws before sending.
- **Structured output precedence:** If `request.shape` is provided, it replaces any `response_format` in `request.settings`.
- **Vendor-specific parameters:** Extra parameters not in OpenAI's TypeScript definitions are forwarded unchanged when cast into `request.settings`.
- **Closure binding for multi-vendor apps:** Because every Chat Completions vendor shares one `settings` type without a vendor tag, bind each vendor's settings in a closure: `(request) => acme({ ...request, settings })`.

### Opting Into Token Usage

Streaming Chat Completions responses omit token usage unless `stream_options: { include_usage: true }` is set in `request.settings`:

- **Without `include_usage: true`:** `turn.usage` is omitted and `totalUsage()` counts `0` for that turn.
- **With `include_usage: true`:** `usage.input` maps to `prompt_tokens`, `usage.output` maps to `completion_tokens`, and `usage.cacheRead` / `usage.reasoning` are populated when the vendor reports them.
- The provider does not inject `stream_options` automatically because some third-party endpoints reject that parameter.

## Tools

Define function tools in `request.tools` and run them in a standard tool loop:

```ts
import OpenAI from "openai";
import {
  collect,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { named, type ChatCompletionsMessage } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});
const acme = named("acme").provider(client);
const settings = { model: "acme-large", stream_options: { include_usage: true } };

const weather = {
  name: "weather",
  description: "Current weather for a city.",
  schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  settings: { acme: { strict: true } },
} as const satisfies ToolSpec;

const messages: ChatCompletionsMessage<"acme">[] = [
  user(textPart("What is the weather in Lima?")),
];

for (;;) {
  messages.push(...(await collect(acme({ messages, tools: [weather], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [textPart("Sunny, 22 C.")])),
  });
}
```

### Tool Behavior & Constraints

- **Incremental argument streaming:** Arguments arrive as `tool_input` chunks and are replaced by the complete `tool_call` once finished.
- **Per-tool vendor settings:** Pass Chat Completions function options (such as `strict`) under `tool.settings[name]`. They are sent only when specified.
- **Text-only tool results:** Chat Completions tool messages support text only (files in tool results throw before sending) and have no error flag—only the result's text is sent to the model.
- **Unanswered tool calls:** Unanswered calls are sent unchanged. OpenAI and Anthropic's Chat Completions endpoints reject unanswered calls, whereas Ollama accepts them. Use [`cleaned()`](/providers/chat-completions/compatibility#history-cleanup-cleaned) to insert `notRun` results automatically.
- **Truncated call arguments:** If a turn is truncated mid-call and arguments are not valid JSON, the raw string is kept on `call.input`. `pendingToolCalls()` skips calls on non-`stop` turns.
- **API-defined tools (`settings.tools`):** Built-in API tools (such as OpenAI's `{ type: "custom" }` text-input tool) go in `request.settings.tools` and are sent before `request.tools`. Calls to `{ type: "custom" }` arrive as `tool_call` parts with a string `input` and `{ type: "custom" }` in `call.details[name]`, and round-trip in that format. Placing a user function in `request.settings.tools` throws before sending.
- **Duplicate tool names:** If a tool in `request.tools` shares a name with one in `request.settings.tools`, both are sent; vendor dispatch precedence varies by API.

### Tool Call ID Compatibility (`fitToolIds`)

`named(vendor).provider()` sends tool call IDs unchanged, and `named(vendor).cleaned()` does not rewrite them because each Chat Completions vendor enforces different ID rules (for example, OpenAI enforces a 64-character max while allowing spaces/colons, whereas Anthropic's Chat Completions endpoint requires `[a-zA-Z0-9_-]` with no 64-character limit). Rewrite foreign IDs explicitly with `fitToolIds()` from `@ai-patterns/conversation`:

```ts
import { fitToolIds, type AnyMessage } from "@ai-patterns/conversation";

const fitForVendor = (messages: readonly AnyMessage[]) =>
  fitToolIds(
    messages,
    (id) => /^[a-zA-Z0-9_-]{1,64}$/.test(id),
    (index) => `call_${index}`,
  );
```

## Structured Outputs

`request.shape` serializes to `response_format: { type: "json_schema", ... }` with `request.shape.schema` sent verbatim. Provide the required `name` (and optional `strict`) under `request.shape.settings[name]`:

```ts
import OpenAI from "openai";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});
const acme = named("acme").provider(client);

const triage = {
  type: "object",
  properties: {
    category: { enum: ["billing", "bug", "other"] },
    urgent: { type: "boolean" },
  },
  required: ["category", "urgent"],
  additionalProperties: false,
} as const;

const reply = acme({
  messages: [user(textPart("Checkout throws 500."))],
  shape: {
    schema: triage,
    settings: { acme: { name: "triage", strict: true } },
  },
  settings: { model: "acme-large" },
});

const ticket = parse(triage, JSON.parse(await text(reply)));
```

- **`name` is required:** Omitting `shape.settings[vendor].name` throws before sending.
- **`strict` is optional:** Sent only when explicitly provided. Always validate with `parse()`.

## Files

In `user` messages:

- **Images (JPEG, PNG, GIF, WebP):** Supported as bytes or URLs. Optional `detail` hint can be set under `file.settings[name].detail`.
- **Other file types (such as PDFs):** Supported as bytes only, with a required filename under `file.settings[name].filename`:

```ts
import { readFile } from "node:fs/promises";
import { file } from "@ai-patterns/conversation";

const report = {
  ...file("application/pdf", await readFile("report.pdf")),
  settings: { acme: { filename: "report.pdf" } },
};
```

- Non-image URLs, files in tool results, and files in model turns are rejected before sending. See [Pre-Request Validation & Stream Errors](/providers/chat-completions/compatibility#pre-request-validation-stream-errors).
- Supported document media types depend on the target vendor's API.

## Turn Endings & Response Metadata

| Chat Completions `finish_reason` / State | `turn.end` |
|---|---|
| `"stop"` | `"stop"` |
| `"tool_calls"` | `"stop"` (turn completed normally with tool calls) |
| `"length"` | `"length"` |
| `"content_filter"` | `"refusal"` |
| `"error"` | Throws stream error |
| Reply contains a `refusal` field | `"refusal"` |
| Any other `finish_reason` | `"unknown"` |

- **Refusals:** Model refusal explanations arrive as text parts in the turn alongside `end: "refusal"`.
- **Truncated streams:** Ending without a `finish_reason` throws rather than fabricating an `end` chunk.
- **Metadata:** `turn.id` and `turn.model` record the response ID and model. `turn.details[name]` stores `id`, `model`, `created`, `finish_reason`, `usage`, and any captured `unread` vendor fields.

## Vendor Extensions (`unread`)

Third-party Chat Completions servers often attach non-standard fields to chunks, choices, or deltas (such as Ollama's `reasoning` text deltas or final `timings` object). The provider preserves every unrecognized field under `turn.details[name].unread`:

```ts
import type { ChatCompletionsMessage } from "@ai-patterns/provider-chat-completions";

const readOllamaExtras = (turn: ChatCompletionsMessage<"ollama">) => {
  if (turn.from !== "model") return {};
  const { reasoning, timings } = turn.details?.ollama?.unread ?? {};
  return { reasoning, timings };
};
```

- **Aggregation rules:** String fields on `choice.delta` and streamed `delta.tool_calls` pieces are concatenated in order; top-level chunk fields, choice fields, and non-string fields keep their last received non-null value.
- **Capture scope:** Inspects unrecognized fields on top-level stream chunks, choice objects, choice deltas (under `turn.details[name].unread`), and streamed `delta.tool_calls` pieces (under `call.details[name].unread`).
- **Display & replay:** Turn-level `turn.details[name].unread` fields are never added to `turn.content` and are never sent back on subsequent requests (wrap `named(vendor).read` directly to promote a vendor field into a `reasoning` part). Per-call `call.details[name].unread` fields *are* replayed on the outbound `assistant.tool_calls` entry for the same provider `name` (never overwriting `id`, `type`, `function`, or `custom`), so vendor tool-call extensions such as Google's `extra_content.google.thought_signature` round-trip intact without coupling the package to any vendor.
