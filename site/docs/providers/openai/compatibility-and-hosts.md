# OpenAI Compatibility, Azure & Custom Endpoints

This page covers history cleanup (`cleaned`), running OpenAI models on Azure OpenAI, connecting to third-party Responses-compatible endpoints (including Ollama, OpenRouter, and Mistral), and building custom wrappers with `params()` and `read()`.

## History Cleanup (`cleaned`)

`openai()` sends the conversation history exactly as provided without adding, deleting, or rewriting entries. OpenAI's Responses API rejects several valid portable history shapes:

| History Condition | Behavior Sent Unchanged | Behavior After `cleaned()` |
|---|---|---|
| Unanswered `tool_call` (from a truncated turn or skipped call) | Rejected by OpenAI | Inserts a `tool_result` via `notRun` stating the call was not run |
| `tool_call` ID that is empty or longer than 64 characters | Rejected by OpenAI | Rewrites the ID (on both call and result) via `fitsId` and `freshId` |
| Foreign provider `native` part | Forwarded verbatim as an OpenAI input item | Removed |

Wrap `openai()` with `cleaned()` before sending cross-vendor or interrupted histories:

```ts
import OpenAI from "openai";
import { openai, cleaned, type OpenAIRequest } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const tidyGpt = (request: OpenAIRequest) =>
  gpt({ ...request, messages: cleaned(request.messages) });
```

### Cleanup Rules & Composable Exports

- **Pure and idempotent:** `cleaned(messages)` returns a new array without mutating `messages`, returns clean histories unchanged, and is idempotent (`cleaned(cleaned(messages))` equals `cleaned(messages)`).
- **Empty turns preserved:** A model turn that becomes empty after stripping foreign `native` parts is kept in the array; it serializes to zero OpenAI input items, which OpenAI accepts.
- **Composable primitives:** `@ai-patterns/provider-openai` exports `notRun`, `fitsId`, and `freshId` for use with `answerToolCalls()` and `fitToolIds()` from `@ai-patterns/conversation` (for example, `answerToolCalls(messages, notRun)`).
- **Scoped cleanup for `named()`:** `named("acme").cleaned` retains `"acme"` `native` parts and strips all others.
- **Fallback usage:** When using [`@ai-patterns/fallback`](/packages/fallback), place each provider's `cleaned()` directly before that provider.
- **Dialect mapping (always performed by the provider):** Even without `cleaned()`, `openai()` always omits display-only `reasoning` and `tool_input` parts and serializes foreign `tool_call` parts as standard function calls.

## Azure OpenAI

`openai()` accepts any client exposing `client.responses.create`, including both `AzureOpenAI` and a standard `OpenAI` client pointed at Azure's v1 endpoint:

```ts
import OpenAI, { AzureOpenAI } from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";

const endpoint = process.env.AZURE_OPENAI_ENDPOINT!;
const apiKey = process.env.AZURE_OPENAI_API_KEY!;

// Option 1: AzureOpenAI client with an explicit apiVersion.
const gpt = openai(new AzureOpenAI({ endpoint, apiKey, apiVersion: "2025-04-01-preview" }));

// Option 2: Standard OpenAI client targeting Azure's v1 Responses endpoint (no apiVersion needed).
const gptV1 = openai(new OpenAI({ baseURL: `${endpoint}/openai/v1/`, apiKey }));

const answer = await text(
  gpt({
    messages: [user(textPart("Write a haiku about rain."))],
    // Use your Azure deployment name rather than the base model ID.
    settings: { model: "my-deployment" },
  }),
);
```

- **Deployment name as `model`:** Pass your Azure deployment name in `request.settings.model`.
- **Namespace:** Use `openai()` (not `named()`) for Azure OpenAI—the models and wire objects are OpenAI's, so parts and metadata use the `"openai"` namespace.
- **Azure-specific metadata:** Extra fields returned by Azure (such as `content_filters`) are preserved under `turn.details.openai`.
- **Structural client type:** `OpenAIClient` is exported for custom clients or wrappers exposing `responses.create`.

## OpenAI-Compatible Endpoints (`named`)

For third-party vendors that implement OpenAI's Responses API dialect, create a namespaced provider with `named("<vendor>")`:

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-openai";

const { provider, params, read, cleaned } = named("acme");
const acme = provider(
  new OpenAI({
    baseURL: "https://api.acme.example/v1",
    apiKey: process.env.ACME_API_KEY,
  }),
);

const answer = await text(
  acme({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "acme-large" },
  }),
);
```

- **Scoped namespace:** `named(vendor)` tags emitted `native` parts and `details` entries under `vendor`, reads per-part/per-tool/per-shape hints under `settings[vendor]`, and prefixes provider errors with `${vendor}:`. Request-level `request.settings` remains unwrapped.
- **Default export equivalence:** `openai`, `params`, `read`, and `cleaned` at the package root are `named("openai")`. Parameterize `OpenAIRequest<"acme">`, `OpenAIMessage<"acme">`, and `OpenAIOut<"acme">` with the literal name.
- **Literal vs. dynamic names:** String literals preserve strict typing for hints and `details`; dynamic `string` names relax those checks.
- **One name per API dialect:** `cleaned()` matches `native` parts purely by namespace name. If a single vendor serves both Responses and another API dialect in one history, assign each dialect its own name.
- **Cross-vendor history:** Pass `named("acme").cleaned(messages)` before calling `acme` and `cleaned(messages)` before calling `openai` so each strips the other's reasoning `native` parts while carrying forward text and tool calls.
- **Responses API only:** Vendors that only serve Chat Completions require [`@ai-patterns/provider-chat-completions`](/providers/chat-completions/). For Alibaba Cloud Model Studio (Qwen), which serves all three dialects, see [Comparing Model Studio's Three API Endpoints](/providers/anthropic/#comparing-model-studios-three-api-endpoints) (its `/compatible-mode/v1/responses` endpoint accepts `instructions` and streams reasoning, but silently ignores `request.shape` and rejects tool-result round-trips on `qwen-plus`).

### Ollama (Local Responses Endpoint)

[Ollama](https://ollama.com) serves local models over OpenAI's Responses API dialect at `http://localhost:11434/v1`:

```sh
ollama pull qwen3:4b
ollama serve
```

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-openai";

// Ollama requires no API key, but the openai SDK requires a non-empty string.
const ollama = named("ollama").provider(
  new OpenAI({ baseURL: "http://localhost:11434/v1", apiKey: "ollama" }),
);

const answer = await text(
  ollama({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "qwen3:4b" },
  }),
);
```

#### Ollama Responses Dialect Caveats

| Behavior | OpenAI Responses API | Ollama Responses Endpoint |
|---|---|---|
| Truncation by `max_output_tokens` | Response status is `incomplete`; turn ends with `end: "length"` | Output is truncated, but Ollama reports `completed` so `turn.end` is `"stop"` (check `usage.output === max_output_tokens`) |
| Reasoning token count | Reported in `usage.reasoning` | Reported as `0` even when the model produced reasoning |

- **Truncation via other Ollama endpoints:** On Ollama's [Anthropic](/providers/anthropic/#ollama-local-anthropic-compatible-endpoint) and [Chat Completions](/providers/chat-completions/) endpoints, hitting the token limit properly reports `end: "length"`.
- **Distinct names across dialects:** If the same history mixes Ollama's Responses endpoint with its Anthropic or Chat Completions endpoints, give each a separate `named()` identifier (for example, `"ollama-responses"` and `"ollama-anthropic"`) so `cleaned()` can distinguish their `native` thinking blocks.

### OpenRouter

[OpenRouter](https://openrouter.ai) serves models from OpenAI, Anthropic, Google, and other vendors over a stateless Responses API endpoint at `https://openrouter.ai/api/v1` (`POST /api/v1/responses`). Use `@ai-patterns/provider-openai` with `named("openrouter")` as the default multi-vendor way to reach OpenRouter:

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type OpenAIMessage, type OpenAISettings } from "@ai-patterns/provider-openai";

const openrouter = named("openrouter");
const router = openrouter.provider(
  new OpenAI({
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY,
  }),
);

// OpenRouter-specific routing and fallback fields are forwarded as-is via a type intersection.
type OpenRouterSettings = OpenAISettings & {
  provider?: { order?: string[]; only?: string[]; allow_fallbacks?: boolean };
  models?: string[];
};

const settings: OpenRouterSettings = {
  model: "anthropic/claude-haiku-5.5",
  max_output_tokens: 1024,
  reasoning: { effort: "medium", summary: "auto" },
  provider: { order: ["Anthropic"], allow_fallbacks: true },
};

const messages: OpenAIMessage<"openrouter">[] = [user(textPart("What is 27 * 43?"))];
messages.push(...(await collect(router({ messages, settings }))));

const turn = messages.at(-1);
if (turn?.from === "model") {
  turn.id; // "gen-..." (OpenRouter generation ID)
  const usage = turn.details?.openrouter?.usage as
    | { cost?: number; cost_details?: Record<string, number> }
    | undefined;
  usage?.cost; // Inline USD cost returned automatically
}
```

#### OpenRouter Behavior & Dialect Selection

| Capability | OpenAI Responses (`@ai-patterns/provider-openai`, default) | Anthropic Messages (`@ai-patterns/provider-anthropic`) | Chat Completions (`@ai-patterns/provider-chat-completions`) |
|---|---|---|---|
| Base URL | `https://openrouter.ai/api/v1` | `https://openrouter.ai/api` | `https://openrouter.ai/api/v1` |
| Multi-vendor reasoning | Streamed `reasoning` + `native` round-trip | Streamed `reasoning` + `native` round-trip | Not streamed; `reasoning_details` not replayed |
| Generation ID (`gen-...`) | `turn.id` | `turn.details.openrouter.request_id` | `turn.id` |
| Inline USD cost | `turn.details.openrouter.usage.cost` (automatic) | Not in stream (query `/api/v1/generation`) | `turn.details.openrouter.usage.cost` (automatic) |
| Upstream `provider` name | Not in stream (query `/api/v1/generation`) | `turn.details.openrouter.provider` | `turn.details.openrouter.unread.provider` |
| Claude `cache_control`, `betas`, `web_search` | No | Yes | No |

- **Stateless requests only:** OpenRouter's Responses endpoint rejects `store: true` and `previous_response_id` with HTTP 400. `@ai-patterns/provider-openai` already sends full conversation history on every call, so default stateless requests work without extra settings.
- **One name across vendors on OpenRouter (never across dialects):** A single `named("openrouter")` works even when a conversation switches between OpenAI, Anthropic, Google, and Cohere (`cohere/command-a-plus`) models through OpenRouter—OpenRouter filters incompatible foreign reasoning items server-side. Keep `"openrouter"` distinct from direct `"openai"` / `"anthropic"` / `"cohere"` providers and from other OpenRouter dialects (such as `"openrouter-anthropic"`): even for the exact same model (`cohere/command-a-plus`), sharing one provider name across OpenRouter Responses and OpenRouter Anthropic fails with HTTP 400 because Responses `native` reasoning items are invalid on `/v1/messages`.
- **OpenRouter-only parameters:** Request fields outside OpenAI's SDK types (`provider`, `models`, `transforms`) are forwarded unchanged when typed via an intersection or cast.
- **When to use Anthropic Messages instead:** Use [`@ai-patterns/provider-anthropic`](/providers/anthropic/#openrouter) when you need Anthropic `cache_control` breakpoints, Anthropic `betas`, Anthropic server-side tools (`web_search_20250305`), or inline `details.openrouter.provider`.
- **Mid-stream cancellation note:** Aborting a streaming `openai` SDK call on OpenRouter exits the stream iterator quietly, causing `read()` to throw `openrouter: the stream ended before the response did` rather than an `AbortError`.

### Mistral

[Mistral](https://mistral.ai) exposes a stateless, OpenAI-compatible Responses API endpoint at `https://api.mistral.ai/v1` (`POST /v1/responses`) alongside its Chat Completions endpoint (`POST /v1/chat/completions`). Use `@ai-patterns/provider-openai` with `named("mistral")` as the default way to reach Mistral—it streams reasoning parts, structured outputs, and tool calls cleanly without casts:

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type OpenAIMessage, type OpenAISettings } from "@ai-patterns/provider-openai";

const mistral = named("mistral");
const model = mistral.provider(
  new OpenAI({
    baseURL: "https://api.mistral.ai/v1",
    apiKey: process.env.MISTRAL_API_KEY,
  }),
);

const settings: OpenAISettings = {
  model: "mistral-small-latest",
  max_output_tokens: 1024,
  reasoning: { effort: "high" },
};

const messages: OpenAIMessage<"mistral">[] = [user(textPart("What is 17 * 23?"))];
messages.push(...(await collect(model({ messages, settings }))));
```

#### Mistral Behavior & Dialect Selection

| Capability | OpenAI Responses (`@ai-patterns/provider-openai`, default) | Chat Completions (`@ai-patterns/provider-chat-completions`) |
|---|---|---|
| Base URL | `https://api.mistral.ai/v1` | `https://api.mistral.ai/v1` |
| Reasoning (`mistral-small-latest`, `effort: "high"`) | Streamed `reasoning` + `native` item + `usage.reasoning` | Text answer preserved; `{ type: "thinking" }` array items collected in `details[name].unread.content` + `usage.reasoning` |
| Streamed tool calls & `request.shape` | Supported | Supported |
| Token usage without extra flags | Returned automatically (`input`, `output`, `cacheRead`, `reasoning`) | Returned automatically (`stream_options: { include_usage: true }` also accepted) |
| Truncation (`max_*_tokens`) | Reports `end: "length"` | Reports `end: "length"` |
| Mistral-only params (`safe_prompt`, `random_seed`, `tool_choice: "any"`) | Not typed on `/v1/responses` | Forwarded via cast on `request.settings` |
| Distinct namespace if mixing dialects | `"mistral"` | `"mistral-chat"` |

- **Stateless Responses API:** Mistral's `/v1/responses` endpoint operates with `store: false` and `background: false`, matching `@ai-patterns/provider-openai`'s stateless full-history model.
- **Reasoning replay:** Reasoning turns on `mistral-small-latest` (`reasoning: { effort: "high" }`) succeed on subsequent tool-loop turns both with `native` reasoning items intact and after stripping them with `stripped()`.
- **Message-ordering constraints:** Both `/v1/responses` and `/v1/chat/completions` accept a `user` message directly after a `tool` message, but reject trailing assistant turns (`400 code: 3230`) and empty assistant turns without content or `tool_calls` (`400 code: 3240`). Never synthesize empty assistant turns between `tool` and `user` messages.
- **Tool call IDs:** Current Mistral models (`ministral-8b-latest`, `mistral-small-latest`, `codestral-latest`) accept foreign tool call IDs (such as Anthropic `toolu_...` and OpenAI `call_...`) raw on both endpoints. If targeting a legacy or strict 9-character alphanumeric deployment, compose `fitToolIds()` from `@ai-patterns/conversation`.
- **Billing prerequisite:** Mistral's free tier covers web chat only; programmatic API calls require Pay-as-you-go or an active API budget (`402 billing_no_api_budget_configured` otherwise).
- **Mistral Conversations API (`client.beta.conversations`):** Mistral's hosted stateful Agents API remains in beta and omits a terminal finish reason on `conversation.response.done`, so `@ai-patterns/provider-openai` against `/v1/responses` is the recommended surface for stateless model inference.

## Custom SDK Call Wrappers (`params` & `read`)

`openai()` is composed of two exported functions:

- `params(request)` builds the `client.responses.create` request body.
- `read(events)` transforms any `AsyncIterable` of OpenAI response stream events into `@ai-patterns/conversation` chunks.

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { params, read, type OpenAIRequest, type OpenAIStream } from "@ai-patterns/provider-openai";

const client = new OpenAI();

const request: OpenAIRequest = {
  messages: [user(textPart("Draw a red square."))],
  settings: { model: "gpt-5.5", tools: [{ type: "image_generation" }] },
};

// Observe low-level SDK events (such as partial images) while forwarding them to read().
const watchPartials = async function* (events: OpenAIStream) {
  for await (const event of events) {
    if (event.type === "response.image_generation_call.partial_image") {
      console.log("Partial image bytes:", event.partial_image_b64.length);
    }
    yield event;
  }
};

const rawStream = await client.responses.create(params(request), {
  signal: request.signal,
  timeout: 60_000,
});
const turns = await collect(read(watchPartials(rawStream)));
```

- **Compatible stream sources:** Because `read()` accepts any async iterable of stream events, it works with `client.responses.create(..., { stream: true })`, `client.responses.stream(...)`, and `client.responses.retrieve(id, { stream: true })` for background responses.
- **Request options:** Pass per-call HTTP headers, timeouts, retries, and `signal` as the second argument to `client.responses.create`.
- **Injecting custom input items:** To send an OpenAI input item that has no `@ai-patterns/conversation` part (such as an MCP approval response or client-side tool search output), append it to `params(request).input`: `{ ...body, input: [...body.input, customItem] }`.
- **Out-of-scope endpoints:** `client.responses.compact` and the Realtime API use separate endpoints and are not wrapped by this package.

## Live API Verification Notes

<details>
<summary>OpenAI API, Azure OpenAI, Ollama, and cross-vendor live test logs (2026-12-04 to 2026-12-05)</summary>

- **OpenAI API (2026-12-04 & 2026-12-05, `openai` SDK 7.69.0, `gpt-5.4-mini` unless noted):**
  - Verified plain replies, tool loops, `store: false` with and without reasoning (`encrypted_content` returned and accepted even without `include: ["reasoning.encrypted_content"]`), call ID bounds (1–64 chars), refusal of unanswered calls, `input_tokens` including cached tokens, and strict/non-strict `shape` rules.
  - Verified image input (without `detail`), PDF/text/CSV bytes (with and without `filename`; filename value itself such as `"file"` vs `"report.pdf"` made no difference), URL PDF, and image inside tool results.
  - Verified web search with citations, file search over two text files (spanless `source` parts with `title` and `index` + `native` search item, carried across follow-up turns), local `shell`, `apply_patch`, `{ type: "custom" }`, container shell (`environment: { type: "container_auto" }` persisting across turns), and `{ type: "image_generation" }` round-trip editing.
  - **Duplicate tool names (2026-12-05, `gpt-5.4-mini` and `gpt-5.5`):** Sending both a function tool and a custom tool with the same name was accepted by OpenAI and dispatched calls to the function tool.
  - **Programmatic tool calling (`gpt-5.6-luna`):** Verified `{ type: "programmatic_tool_calling" }` with `allowed_callers: ["programmatic"]`; a program making 3 sequential calls completed in 4 requests with `details.openai.caller` and `native` program parts. `gpt-5.4-mini`, `gpt-5.4`, and `gpt-5.5` rejected the tool.
  - **Computer use (2026-12-05):** Verified `{ type: "computer" }` with a synthetic image screen; calls emitted `name: "computer"` with single-action arrays and accepted screenshot `toolResult` responses. Multi-action calls and `acknowledged_safety_checks` were verified via mocked `fetch` only.
  - **Refusals (`gpt-4.1-mini`):** Refusing a structured output request closed with `end: "refusal"` and refusal text.
  - **Truncation (`max_output_tokens`, `gpt-5.4-mini` & `gpt-4.1-mini`):** Closed with `end: "length"` across plain text, mid-reasoning (0 text, resumable), mid-tool-input (raw string preserved, skipped by `pendingToolCalls()`, accepted on next turn after `notRun`), and mid-JSON shape (throws in `JSON.parse`).
  - **Failures & error events:** Unfetchable URLs, invalid PDFs, and unknown models threw SDK HTTP errors pre-stream; invalid image bytes yielded an `error` event thrown by the SDK; unreachable tool servers emitted `error` followed by `response.failed` (SDK threw on `error`; holding `error` back caused `read()` to throw on `response.failed` with `cause`); premature stream termination threw after yielded text without fabricating `end`.
- **Cross-vendor OpenAI + Anthropic (2026-12-04 & 2026-12-05, `gpt-5.4-mini` + `claude-haiku-5-5`):**
  - Verified bidirectional multi-turn histories with tool calls in both directions (OpenAI 37-char `call_...` IDs accepted by Anthropic; Anthropic 30-char `toolu_...` IDs accepted by OpenAI; OpenAI reasoning stripped before Anthropic).
  - Verified OpenAI-drawn image in a model turn was rejected by Anthropic until moved to a `user` turn.
- **Azure OpenAI (2026-12-05, `gpt-4.1-mini` deployment):**
  - `AzureOpenAI` succeeded with `apiVersion` `"2025-04-01-preview"`, `"2025-03-01-preview"`, and `"latest"`; `"preview"` failed with 404.
  - Standard `OpenAI` at `${endpoint}/openai/v1/` succeeded.
  - Verified plain replies with system prompts, tool loops, structured outputs, `max_output_tokens` ending as `length`, and nonexistent deployments throwing Azure errors.
- **Ollama 0.40.21 Responses endpoint (2026-12-05, `qwen3:4b` & `gemma3:4b`):**
  - Verified plain replies with multi-part system prompts, `"ollama"` namespace tagging and error prefixes, multi-call tool loops, `reasoning` + `native` round-trips, `shape` JSON output, image bytes (`gemma3:4b`; rejected on `qwen3:4b`), `store: false`, `reasoning` settings, and bidirectional history exchange with OpenAI using `cleaned()`.
  - Observed `max_output_tokens` truncation reporting `completed` (`end: "stop"`) and `usage.reasoning` reporting `0`.
  - Not tested on Ollama Responses: mid-stream cancellation, image URLs, and Ollama hosted servers.
- **Verified with mocked `fetch` only:** `acknowledged_safety_checks`, multi-action computer calls, `content_filter` incomplete responses, and sending an Anthropic history containing thinking blocks to OpenAI.

</details>

<details>
<summary>OpenRouter Responses API test log (2026-12-21 to 2026-12-22)</summary>

- **Models tested (`https://openrouter.ai/api/v1/responses`, `named("openrouter")`):** `openai/gpt-5.4-nano`, `anthropic/claude-haiku-5.5`, `google/gemini-2.5-flash-lite`, and `cohere/command-a-plus` (2026-12-22).
- **Core features:** Verified plain replies with system prompts, streamed tool calls (`tool_input` + `tool_call`) and `tool_result` round-trips, PNG image bytes, PDF bytes (with `settings.openrouter.filename`), strict `shape` JSON outputs, and `AbortSignal` mid-stream cancellation (threw `openrouter: the stream ended before the response did`).
- **Cohere Command A+ (`cohere/command-a-plus`, 2026-12-22):** Verified plain reply (`"391"`), streamed `reasoning` parts + `native` reasoning item (`keys=[id,type,status,content,summary]`) + `usage.reasoning` + inline `usage.cost`, tool call (`<name>_<12alnum>`) + `tool_result` round-trip, inline PNG vision (`"red"`), and strict `shape` JSON schema (`capital_info`). Cohere `documents` and inline citations are not exposed through OpenRouter.
- **Same-model cross-dialect naming check (`cohere/command-a-plus`, 2026-12-22):** Sharing one name (`"command-a-plus"`) across OpenRouter Responses and OpenRouter Anthropic failed with `400 Invalid Anthropic Messages API request` when forwarding the Responses `native` reasoning item to `/v1/messages`. Using distinct dialect names (`"openrouter-responses"`, `"openrouter-anthropic"`, `"cohere-chat"`) with `cleaned()` succeeded across all three doors, including mid-tool-loop handoffs.
- **Multi-vendor reasoning & naming:** Verified `reasoning` stream parts and `native` reasoning items (`encrypted_content` for GPT, `signature` for Claude, `content` for Gemini) round-tripping per model and across all five uncleaned cross-vendor transitions (`GPT ↔ Claude`, `Gemini → Claude`, `Gemini → GPT`, `Claude → Gemini`) under a single `"openrouter"` name.
- **OpenRouter settings & metadata:** Verified `provider: { order/only, allow_fallbacks }` routing, `models` fallback switching from `anthropic/claude-haiku-5.5` to `openai/gpt-5.4-nano`, `gen-...` in `turn.id` resolving on `GET /api/v1/generation?id=...` once indexed, and automatic `usage.cost` / `cost_details` in `turn.details.openrouter.usage`. Confirmed upstream `provider` is absent from `response.completed` and response headers.
- **SSE keepalives & stream errors (offline SDK harness):** Verified `: OPENROUTER PROCESSING` SSE comments are ignored cleanly, and mid-stream `event: error`, `response.failed`, and abrupt EOF all throw.

</details>

<details>
<summary>Mistral Responses API test log (2026-12-22)</summary>

- **Model & endpoint tested (`https://api.mistral.ai/v1/responses`, `named("mistral")` / `named("mistral-responses")`):** `mistral-small-latest` (with pay-as-you-go API key; free accounts returned `402 billing_no_api_budget_configured` on inference while `GET /v1/models` listed 55 models).
- **Core features:** Verified plain replies with `system` (`instructions`), streamed `tool_input` → `tool_call` + `tool_result` round-trips (9-char alphanumeric call IDs such as `PQm6bigiM`), `request.shape` strict JSON schema (`city_info`), `max_output_tokens: 5` truncation (`end: "length"`), `store: false`, and automatic prefix caching (`cacheRead: 64`).
- **Reasoning & tool-call ordering:** Verified `reasoning: { effort: "high" }` streaming `reasoning` parts, `native` reasoning items (`type: "reasoning"`, `content: [{ type: "reasoning_text", text }]`, `encrypted_content: null`), and `usage.reasoning` (173 of 179 output tokens on `17 * 23`). Verified multi-turn reasoning tool loops succeed both with `native` reasoning replayed and with `stripped()`. Confirmed Mistral emits `output_item.added` + `function_call_arguments.delta` for `output_index: 1` before `output_item.done` for `output_index: 0` (`reasoning`), and verified `@ai-patterns/provider-openai` preserves `['reasoning', 'native', 'tool_call']` with no leftover `tool_input`.
- **Cross-vendor history & ordering:** Verified raw Anthropic `toolu_01AbCdEfGhIjKlMnOpQrStUv` IDs and `user`-after-`tool` ordering succeeded (`200 OK`); trailing assistant turns were rejected (`400 Expected last role User or Tool (or Assistant with prefix True) for serving but got assistant`).

</details>
