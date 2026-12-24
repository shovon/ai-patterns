# Chat Completions Compatibility & Multi-Vendor History

This page covers sharing conversation histories between Chat Completions and other providers, cleaning histories with `cleaned()`, pre-request validation rules, and building custom wrappers with `params()` and `read()`.

## Multi-Vendor History Sharing

Conversation histories move cleanly between `@ai-patterns/provider-chat-completions` and every other provider package:

- **Outbound from Chat Completions:** Turns produced by Chat Completions contain only text and tool calls, which every other provider accepts (subject to each target provider's tool call ID rules).
- **Inbound from other providers:** Turns created by Anthropic, OpenAI Responses, or Gemini are serialized as their text and tool calls. Because Chat Completions has no wire format for vendor-specific items (such as Anthropic or OpenAI `native` reasoning blocks), those items are naturally omitted during serialization.
- **Empty turns:** If a foreign model turn contained only reasoning or native parts and no text or tool calls, it serializes as an empty assistant message unless `cleaned()` is applied first.

## History Cleanup (`cleaned`)

`named(vendor).provider()` sends `request.messages` verbatim without adding results or dropping turns. Wrap it with `named(vendor).cleaned` when forwarding interrupted or multi-vendor histories:

```ts
import OpenAI from "openai";
import { named, type ChatCompletionsRequest } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});

const { provider, cleaned } = named("acme");
const acme = provider(client);

const tidyAcme = (request: ChatCompletionsRequest<"acme">) =>
  acme({ ...request, messages: cleaned(request.messages) });
```

### Refused Histories & Cleanup Actions

| History Condition | Sent Unchanged | After `cleaned()` |
|---|---|---|
| Unanswered `tool_call` | Rejected by OpenAI and Anthropic endpoints; accepted by Ollama | Inserts a `tool_result` via `notRun` stating the call was not run |
| Model turn with no text or tool calls (e.g., foreign reasoning-only turn) | Sent as an empty assistant message | Removed |
| Tool call ID from another vendor | Sent verbatim (may be rejected depending on vendor rules) | Left unchanged—use `fitToolIds()` for vendor-specific ID rules |

### Cleanup Properties

- **Pure and idempotent:** `cleaned(messages)` returns a new array without mutating `messages`, returns clean histories unchanged, and is idempotent.
- **No automatic ID rewriting:** Because Chat Completions vendors disagree on valid ID characters and lengths, `cleaned()` does not modify tool call IDs. Compose `fitToolIds()` from `@ai-patterns/conversation` when targeting a vendor with strict ID constraints.
- **Composable `notRun` export:** `notRun` is exported from `@ai-patterns/provider-chat-completions` so you can fill unanswered calls alone via `answerToolCalls(messages, notRun)`.

## Pre-Request Validation & Stream Errors

`@ai-patterns/provider-chat-completions` validates requests upfront and throws before making an HTTP call when an input cannot be represented faithfully in Chat Completions:

| Invalid Input | Reason Rejected |
|---|---|
| Missing `request.settings` | No model specified |
| `n` set in `request.settings` (multiple choices) | A provider yields one turn per request; extra choices would be silently dropped |
| `request.shape` without `settings[name].name` | Chat Completions requires a schema name and none is synthesized |
| Non-image `file` (bytes) without `settings[name].filename` | Chat Completions requires a filename and none is synthesized |
| Non-image `file` passed by URL | Chat Completions schema has no URL field for non-image files |
| `file` part inside a `tool_result` | Chat Completions tool results are text-only; files are not relocated |
| `file` part inside a `model` turn | Chat Completions does not accept files in assistant turns |
| User-defined function inside `request.settings.tools` | User-defined functions must be passed in `request.tools` |

### Stream Errors

During streaming, `read()` throws in four protocol-violation or failure cases:

1. The stream closes before a chunk with a `finish_reason` arrives.
2. A choice finishes with `finish_reason: "error"`.
3. A tool call arrives without an `id`.
4. Argument chunks arrive for an earlier tool call after a subsequent tool call has already started.

## Cohere Compatibility API

[Cohere](https://cohere.com) exposes an OpenAI-compatible Chat Completions endpoint at `https://api.cohere.ai/compatibility/v1` (`POST /compatibility/v1/chat/completions`) serving `command-a-plus-05-2026` and other Command A models:

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type ChatCompletionsMessage } from "@ai-patterns/provider-chat-completions";

const cohere = named("cohere");
const model = cohere.provider(
  new OpenAI({
    baseURL: "https://api.cohere.ai/compatibility/v1",
    apiKey: process.env.COHERE_API_KEY,
  }),
);

const messages: ChatCompletionsMessage<"cohere">[] = [
  user(textPart("What is 17 * 23? Answer with just the number.")),
];
messages.push(
  ...(await collect(
    model({
      messages,
      settings: {
        model: "command-a-plus-05-2026",
        stream_options: { include_usage: true },
      },
    }),
  )),
);
```

### Choosing an Access Path for Cohere Command A+

| Capability | Direct Cohere Compatibility API (`@ai-patterns/provider-chat-completions`) | OpenRouter Responses (`@ai-patterns/provider-openai`, `cohere/command-a-plus`) | OpenRouter Anthropic (`@ai-patterns/provider-anthropic`, `cohere/command-a-plus`) |
|---|---|---|---|
| Base URL | `https://api.cohere.ai/compatibility/v1` | `https://openrouter.ai/api/v1` | `https://openrouter.ai/api` |
| Reasoning | Captured in `details.cohere.unread.reasoning_content` (not streamed as `reasoning` parts or replayed) | Streamed `reasoning` + `native` reasoning item + `usage.reasoning` | Streamed `reasoning` + `native` thinking block + `usage.reasoning` |
| Tools, PNG vision & strict `shape` | Supported (`<name>_<12alnum>` tool call IDs) | Supported | Supported |
| Token usage & metadata | `usage.reasoning` & `usage.cacheRead` with `include_usage: true` | `usage.reasoning` + inline `cost` + `gen-...` `turn.id` | `usage.reasoning` + `details.openrouter.provider: "Cohere"` |
| Cohere `documents` & inline `citations` | Not supported (`documents` silently ignored with `200 OK`; zero citations) | Not supported | Not supported |

- **No Responses or Anthropic endpoints on Cohere:** `POST https://api.cohere.ai/compatibility/v1/responses` returns `403 forbidden`, and Cohere exposes no Anthropic-compatible `/v1/messages` endpoint (`404`).
- **Streamed reasoning today:** Use [OpenRouter Responses](/providers/openai/compatibility-and-hosts#openrouter) or [OpenRouter Anthropic](/providers/anthropic/#openrouter) with `model: "cohere/command-a-plus"` when you want streamed `reasoning` parts and `native` reasoning items.
- **Native RAG `documents` and citations:** Neither the Compatibility API nor OpenRouter exposes Cohere's `documents` parameter or inline `citation-start`/`citation-end` events—use [`@ai-patterns/provider-cohere`](/providers/cohere/) on Cohere's native v2 Chat API (`cohere-ai`) when you need grounded documents and citations.
- **Cross-door history:** When moving a `command-a-plus-05-2026` conversation between Cohere's Compatibility API (`"cohere"`) and OpenRouter (`"openrouter-responses"` or `"openrouter-anthropic"`), assign a distinct `named()` key per API dialect and apply `cleaned()` at the boundary.

## Custom SDK Call Wrappers (`params` & `read`)

`named(vendor)` exports `params` and `read` so you can invoke the SDK directly, inspect raw chunks, set per-request timeouts/headers, or transform vendor extension fields into custom parts:

```ts
import OpenAI from "openai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type ChatCompletionsRequest } from "@ai-patterns/provider-chat-completions";

const client = new OpenAI({
  baseURL: "https://api.acme.example/v1",
  apiKey: process.env.ACME_API_KEY,
});
const { params, read } = named("acme");

const request: ChatCompletionsRequest<"acme"> = {
  messages: [user(textPart("Write a haiku about rain."))],
  settings: { model: "acme-large", stream_options: { include_usage: true } },
};

const stream = await client.chat.completions.create(params(request), {
  signal: request.signal,
  timeout: 30_000,
});
const turns = await collect(read(stream));
```

- **Minimal stream interface:** `read()` consumes only an async iterable of Chat Completions stream chunks, making it straightforward to wrap or inspect chunks mid-stream.
- **Structural client interface:** `provider(client)` only requires `client.chat.completions.create`, so custom auth wrappers or non-OpenAI SDK adapters that expose that method work directly.

## Live API Verification Notes

<details>
<summary>Live verification matrix across OpenAI, Anthropic Chat Completions endpoint, and Ollama (2026-12-04 to 2026-12-05)</summary>

Tested live on 2026-12-04 against three Chat Completions endpoints:

| Dimension | OpenAI API (`gpt-5.4-mini`, `gpt-4.1-mini`; SDK 7.69.0) | Anthropic Chat Completions endpoint (`claude-haiku-5-5`, wrapped client) | Ollama 0.40.21 (`qwen3:4b`; `gemma3:4b` & `bonsai-2:4b` for vision) |
|---|---|---|---|
| Baseline features | Plain reply + multi-part system prompt, opt-in usage, streaming multi-call tool loop, `end: "length"`, strict `shape` JSON | Same | Same |
| Unanswered tool call in history | Rejected (names call) | Rejected (names call) | Accepted |
| Tool call ID rules | Max 64 chars (73-char rejected); space/slash/colon accepted | `[A-Za-z0-9_-]` only (73-char accepted; space/slash/colon rejected) | All tested formats accepted |
| Foreign setting (`thinking`) | Rejected | Accepted | Accepted |
| Non-standard chunk fields | None | None | `reasoning` per chunk + `timings` at end captured in `details.ollama.unread` |
| `usage.cacheRead` | Populated | Not reported | Populated |
| `usage.reasoning` | Populated | Not reported | Not reported |
| Image (bytes) | Read | Read | Read by vision models (spatial left/right & multi-image order verified) |
| Image (URL) | Fetched by OpenAI (unreachable host returned API error) | Not tested | Rejected (requires bytes) |
| PDF (`file` bytes) | Read | Not tested | Not tested |
| Plain text (`file` bytes) | Rejected (PDF only) | Rejected | Rejected |

**OpenAI model differences on Chat Completions (`gpt-5.4-mini` vs. `gpt-4.1-mini`):**

| Scenario | `gpt-5.4-mini` | `gpt-4.1-mini` |
|---|---|---|
| `reasoning_effort` without tools | Accepted; `usage.reasoning` counted | Rejected (unsupported setting) |
| `reasoning_effort` with user tools | Rejected (instructs caller to use Responses API) | Not tested |
| Legacy `max_tokens` | Rejected (requires `max_completion_tokens`) | Accepted |
| `{ type: "custom" }` tool | Called with SQL string input, round-tripped cleanly | Rejected (unsupported) |
| Duplicate function + custom tool name (2026-12-05) | Both accepted; dispatched to the custom tool (opposite of Responses API) | — |
| Refused structured output request | Returned empty fields in schema | Closed with `end: "refusal"` and refusal text |

**Cross-provider history checks:**

- Histories exchanged across Chat Completions, `@ai-patterns/provider-openai`, and `@ai-patterns/provider-anthropic` with tool calls in each direction succeeded (Anthropic `toolu_...` IDs and 37-char Responses IDs accepted; OpenAI Responses reasoning dropped cleanly by Chat Completions).
- Note on Ollama's Anthropic endpoint: through `@ai-patterns/provider-anthropic`, Ollama exposes `qwen3:4b` thinking as `reasoning` parts but silently ignores `shape`; through Chat Completions, `shape` returns valid JSON while thinking lands in `details.ollama.unread.reasoning`.

**Not tested live:** `content_filter` stop reason (verified via mocked `fetch` only), vendors beyond these three, and audio input/output (ignored by the provider).

</details>

<details>
<summary>OpenRouter Chat Completions test log (2026-12-21 to 2026-12-22)</summary>

- **Models tested (`https://openrouter.ai/api/v1/chat/completions`, `named("openrouter")`):** `anthropic/claude-haiku-5.5`, `openai/gpt-5.4-nano`, `google/gemini-3.1-flash-lite`, `deepseek/deepseek-v4-flash`, and `cohere/command-a-plus` (2026-12-22).
- **Core features & metadata:** Verified plain replies with system prompts, streamed `tool_input` → `tool_call` + `tool_result` round-trips, PNG image bytes, PDF bytes (with `settings.openrouter.filename`), strict `shape` JSON outputs, `provider` routing, and `models` fallback (`anthropic/claude-haiku-5.5` → `openai/gpt-5.4-nano`). OpenRouter returned `gen-...` in `turn.id` (resolving on `/api/v1/generation?id=...`) and inline `usage.cost` / `cost_details` in `turn.details.openrouter.usage` automatically even without `stream_options: { include_usage: true }` or `usage: { include: true }`.
- **Reasoning caveat:** OpenRouter streams `delta.reasoning_details` as an incremental array per chunk; because `unread` only retains the last non-string value and never replays turn-level `unread`, Chat Completions cannot round-trip OpenRouter `reasoning_details` (observed on `cohere/command-a-plus` as well, where full text landed in `unread.reasoning` while `unread.reasoning_details` kept only the final token fragment). Use `@ai-patterns/provider-openai` (Responses) or `@ai-patterns/provider-anthropic` for OpenRouter reasoning workflows.
- **SSE keepalives & stream errors (offline SDK harness):** Verified `: OPENROUTER PROCESSING` SSE comments are ignored and mid-stream error chunks carrying a top-level `error` object throw inside the `openai` SDK.

</details>

<details>
<summary>Mistral Chat Completions test log (2026-12-22)</summary>

- **Models tested (`https://api.mistral.ai/v1/chat/completions`, `named("mistral")`):** `ministral-8b-latest`, `mistral-small-latest`, `magistral-small-latest`, and `codestral-latest` (requires Pay-as-you-go / API budget; free accounts return `402 billing_no_api_budget_configured`).
- **Core features & usage:** Verified plain replies with system prompts, streamed tool calls + `tool_result` round-trips, `request.shape` strict JSON schema (`city_info`), `max_tokens: 5` truncation (`end: "length"`), and Mistral-only settings forwarded via cast (`safe_prompt: true`, `random_seed: 42`, `tool_choice: "any"`). Mistral returns `usage` (including `prompt_tokens_details.cached_tokens` and `completion_tokens_details.reasoning_tokens`) automatically even without `stream_options: { include_usage: true }` (`stream_options` is also accepted). Mistral's SSE obfuscation field `p` is captured in `details.mistral.unread.p`.
- **Reasoning (`mistral-small-latest`, `reasoning_effort: "high"`):** Mistral streams thinking inside array-shaped `delta.content` chunks (`[{ type: "thinking", thinking: [{ type: "text", text }] }]`) and mixes `{ type: "thinking" }` with the first `{ type: "text" }` answer token in the transition chunk before switching to string `delta.content`. Verified `@ai-patterns/provider-chat-completions` preserves the complete answer text (`"391"`, `usage.reasoning: 69`) and collects the `{ type: "thinking" }` items in `details.mistral.unread.content`. Use [`@ai-patterns/provider-openai`](/providers/openai/compatibility-and-hosts#mistral) when you want streamed `reasoning` parts on Mistral.
- **Tool call IDs & message ordering:** Raw Anthropic `toolu_01A09q90qw90lq917835lq9`, OpenAI `call_abc123def456`, 9-char non-alphanumeric `abcd_1234`, whitespace (`"call with space"`), and 70-char IDs were all accepted (`200 OK`) across tested models (`fitToolIds()` with `/^[a-zA-Z0-9]{9}$/` also verified for legacy/strict deployments). `user` directly after `tool` was accepted (`200 OK`); empty assistant turns were rejected (`400 code: 3240: Assistant message must have either content or tool_calls, but not none.`), and trailing assistant turns were rejected (`400 code: 3230`).

</details>

<details>
<summary>Cohere Compatibility API test log (2026-12-22)</summary>

- **Model & endpoint tested (`https://api.cohere.ai/compatibility/v1/chat/completions`, `named("cohere")`):** `command-a-plus-05-2026` (`GET /compatibility/v1/models` listed `command-a-plus-05-2026`, `command-a-03-2025`, `command-a-reasoning-08-2025`, `command-a-translate-08-2025`, and `command-a-vision-07-2025`).
- **Core features & usage:** Verified plain replies with system prompts, `stream_options: { include_usage: true }` (`usage.reasoning` and `usage.cacheRead` populated), streamed `tool_input` → `tool_call` (`<name>_<12alnum>`, e.g., `get_weather_8b9s50y0raa5`) + `tool_result` round-trips, inline 32×32 PNG vision (`"red"`), and strict `shape` JSON schema (`capital_info` → `{"capital":"Bern","country":"Switzerland"}`).
- **Reasoning (`delta.reasoning_content`):** `command-a-plus-05-2026` runs always-on reasoning and streams thinking tokens in `delta.reasoning_content`, which `@ai-patterns/provider-chat-completions` concatenates into `turn.details.cohere.unread.reasoning_content` without emitting `reasoning` parts or replaying it on follow-up turns.
- **Unsupported native features & endpoints:** Passing `documents` in the JSON request body returned HTTP `200` while silently ignoring the documents (`"I don't have the specific opening hours..."`) and emitting zero citations; tool-result turns also emitted zero citations/annotations in raw SSE (compared to inline `citation-start` events on Cohere's native v2 API). `POST /compatibility/v1/responses` returned `403 forbidden`, and Bearer-authenticated `POST` probes to `/v1/messages`, `/anthropic/v1/messages`, and `/compatibility/v1/messages` returned `404`.
- **Cross-door history:** Verified clean bidirectional handoffs using distinct `named()` keys + `cleaned()` across Cohere Compatibility API (`"cohere-chat"`), OpenRouter Responses (`"openrouter-responses"`), and OpenRouter Anthropic (`"openrouter-anthropic"`), including mid-tool-loop transfers.

</details>
