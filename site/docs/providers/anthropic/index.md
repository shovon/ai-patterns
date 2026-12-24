# Anthropic Provider

`@ai-patterns/provider-anthropic` adapts the Anthropic Messages API (`client.beta.messages.stream`) into a `@ai-patterns/conversation` provider. It supports the official Anthropic API, cloud-hosted Claude endpoints (Amazon Bedrock, Google Vertex AI, Microsoft Foundry), and Anthropic-compatible third-party endpoints such as Alibaba Cloud Model Studio (Qwen), DeepSeek, Kimi, Ollama, and OpenRouter.

## Installation & Setup

Install `@ai-patterns/conversation`, `@ai-patterns/provider-anthropic`, and `@anthropic-ai/sdk`. Create an SDK client and pass it to `anthropic()`:

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const opus = { model: "claude-opus-5-5", max_tokens: 64000 } satisfies AnthropicSettings;

// Bind shared settings with a plain function so callers can pass standard requests.
const provider = (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: opus });

const answer = await text(
  provider({ messages: [user(textPart("Write a haiku about rain."))] }),
);
```

- `anthropic(client)` accepts a client and holds no request state. It sends nothing until the returned async iterable is consumed.
- Standard streaming, tool loops, structured outputs, files, sources, and cancellation work as documented in the [Guide](/guide/).
- For Anthropic-defined tools, caching, toolsets, history cleanup, and schema fitting, see [Anthropic Tools, Caching & Compatibility](/providers/anthropic/tools-and-compatibility).
- For beta features, per-request timeouts/headers, and response header capture, see [Anthropic Betas, Request Options & Headers](/providers/anthropic/betas-and-options).

## Client & Request Settings

Pass Anthropic API parameters directly in `request.settings`. The `AnthropicSettings` type matches every parameter accepted by `client.beta.messages.stream` except `messages` and `system` (which come from the request itself) and user-defined function tools (which go in `request.tools`).

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const baseSettings = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  output_config: { effort: "high" },
  thinking: { type: "adaptive", display: "summarized" },
} satisfies AnthropicSettings;

// Override settings per call with standard object spread.
const title = await text(
  claude({
    messages: [user(textPart("Give this conversation a title."))],
    settings: { ...baseSettings, output_config: { effort: "low" }, stop_sequences: ["\n"] },
  }),
);

// Inspect Anthropic-specific response metadata on a finished model turn.
const messages: AnthropicMessage[] = [user(textPart("Count to three."))];
messages.push(...(await collect(claude({ messages, settings: baseSettings }))));

const turn = messages.at(-1);
if (turn?.from === "model") {
  turn.id; // "msg_01..."
  turn.model; // Model ID reported by Anthropic
  turn.details?.anthropic?.request_id; // Request ID for Anthropic support
  turn.details?.anthropic?.stop_sequence; // Matched stop sequence, if any
  turn.details?.anthropic?.usage; // Full Anthropic usage object (cache tiers, server_tool_use, service_tier)
}
```

### Settings Rules

- **Required fields:** `request.settings` is required and must specify `model` and `max_tokens`. Omitting `request.settings` throws before sending a request.
- **Pass-through forwarding:** `anthropic()` forwards `request.settings` unchanged and keeps no state between requests. New API parameters or betas become typed automatically when you upgrade `@anthropic-ai/sdk`.
- **Request-owned fields:** `messages`, `system`, and user-defined tools belong on the request, not in `request.settings`. If `request.shape` is set, it overrides any `format` field inside `request.settings.output_config`.
- **Reasoning display:** Set `thinking: { type: "adaptive", display: "summarized" }` in `request.settings` to stream `reasoning` parts for UI display.
- **Response metadata:** Finished turns store the Anthropic message object (excluding `content`) plus `request_id` under `turn.details.anthropic`. Metadata is never re-sent on subsequent requests.
- **Multi-vendor safety:** `request.settings` carries no vendor namespace wrapper. When routing across multiple providers (for example with [`@ai-patterns/fallback`](/packages/fallback)), bind each provider's settings in a closure so settings meant for one vendor are never sent to another. See [Settings & History Cleanup](/guide/settings-and-history) for details.
- **Request options:** Timeouts, custom HTTP headers, and retry counts are SDK call options rather than `request.settings`. See [Per-Request Timeouts, Retries & Headers](/providers/anthropic/betas-and-options#per-request-timeouts-retries-headers).

## Cloud Hosts: Bedrock, Vertex AI & Foundry

`anthropic()` only requires one method on the client: `client.beta.messages.stream`. Any official Anthropic cloud SDK client implements this interface and works directly with `anthropic()`.

| Client Class | Package |
|---|---|
| `Anthropic` | `@anthropic-ai/sdk` |
| `AnthropicBedrock`, `AnthropicBedrockMantle` | `@anthropic-ai/bedrock-sdk` |
| `AnthropicVertex` | `@anthropic-ai/vertex-sdk` |
| `AnthropicFoundry` | `@anthropic-ai/foundry-sdk` |

```ts
import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new AnthropicBedrock());

const answer = await text(
  claude({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "us.anthropic.claude-opus-5-5-v1:0", max_tokens: 4096 },
  }),
);
```

- **SDK installation and auth:** Install the cloud SDK package alongside `@anthropic-ai/sdk`. Authentication is configured through the cloud SDK client.
- **Namespace:** Keep using `anthropic()` (not `named()`) for Claude on Bedrock, Vertex AI, and Foundry. The model and its wire blocks are still Anthropic's, so emitted `native` parts and `details` use the `"anthropic"` namespace.
- **Cloud model IDs:** Pass the cloud host's model identifier in `request.settings.model`.
- **Feature availability:** A cloud host may not support every beta header or server-side tool available on the direct Anthropic API. The provider forwards `request.settings` unchanged and surfaces any error returned by the cloud host.
- **Structural client type:** The `AnthropicClient` type is exported for custom wrappers. Any object providing `beta.messages.stream` satisfies `AnthropicClient`.

## Anthropic-Compatible APIs (`named`)

Third-party vendors that expose an Anthropic-compatible `/v1/messages` endpoint can be reached by pointing `Anthropic` at the vendor's `baseURL` and constructing a provider with `named("<vendor>")`.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-anthropic";

const { provider, params, read, cleaned } = named("deepseek");

const deepseek = provider(
  new Anthropic({
    baseURL: "https://api.deepseek.com/anthropic",
    apiKey: process.env.DEEPSEEK_API_KEY,
  }),
);

const answer = await text(
  deepseek({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "deepseek-v4-pro", max_tokens: 8000 },
  }),
);
```

### Namespace Isolation & Typing

- **Scoped namespace:** `named(vendor)` tags every emitted `native` part and `details` entry with `vendor`, reads per-part/per-tool/per-result hints under `settings[vendor]`, and prefixes provider-thrown errors with `${vendor}:`. Request-level `request.settings` remains unwrapped.
- **Default export equivalence:** `anthropic`, `params`, `read`, and `cleaned` exported at the package root are the result of `named("anthropic")`.
- **Generic types & custom vendor settings:** Parameterize `AnthropicRequest<"deepseek">`, `AnthropicMessage<"deepseek">`, and `AnthropicOut<"deepseek">` with the vendor name literal (omitting the type parameter defaults to `"anthropic"`). Pass an optional second `Settings` type parameter—`named<"deepseek", DeepSeekSettings>("deepseek")` and `AnthropicRequest<"deepseek", DeepSeekSettings>`—to extend or narrow `request.settings` at the composition root (for example, DeepSeek's `deepseek_web_search` / `deepseek_read_url` tools or OpenRouter's `provider` / `models` routing fields) without casts. `AnthropicSettings` itself remains non-generic and strict, and closure-bound providers (`Omit<AnthropicRequest<"deepseek">, "settings">`) keep custom `Settings` from leaking downstream.
- **Thinking signatures on third-party endpoints:** Direct `anthropic()` types `thinking` blocks with required `signature: string`. Under any name other than `"anthropic"`, `AnthropicNative<Name>` relaxes `signature` to `string | undefined` so endpoints that omit signatures (such as Ollama) are type-safe without extra type parameters.
- **Literal vs. dynamic names:** Passing a string literal preserves strict TypeScript checking for hints and `details`. Passing a dynamic `string` relaxes hint and `details` types so they go unchecked.
- **Choose a vendor name once:** `named(vendor)` writes `vendor` into every emitted `native` part (`part.provider`) and every `details` map (`turn.details[vendor]`, `call.details[vendor]`, `source.details[vendor]`). Changing a vendor's name later (for example from `"moonshot"` to `"kimi"`) causes `named("kimi").cleaned()` to strip previously saved `"moonshot"` thinking blocks and breaks `details.kimi` lookups on older turns. Because conversation histories are plain JSON data, migrating an existing history requires rewriting `part.provider` on matching `native` parts and moving `details[oldName]` to `details[newName]`.
- **One name per API dialect:** `cleaned()` identifies a provider's own `native` parts solely by namespace name. If the same vendor is accessed through two different API dialects in the same conversation history (for example, Anthropic Messages and OpenAI Responses), assign a distinct name to each dialect (such as `"ollama"` and `"ollama-responses"`).
- **Vendor capability differences:** `named(vendor)` sends requests in Anthropic's wire format via `client.beta.messages.stream` (`POST <baseURL>/v1/messages`) and defaults settings typing to `@anthropic-ai/sdk`. A third-party endpoint may reject or silently ignore unsupported Anthropic settings, tools, or betas.

### Tested Anthropic-Compatible Endpoints

| Vendor | Recommended Name | Base URL | Verified | Key Unsupported Features & Caveats |
|---|---|---|---|---|
| [Alibaba Cloud Model Studio (Qwen)](#alibaba-cloud-model-studio-qwen) | `"alibaba"` | `https://dashscope-intl.aliyuncs.com/apps/anthropic` (region/plan-scoped) | 2026-12-22 | Base URL must match the key's region and billing plan (`401`/`403` otherwise); silently ignores Anthropic native tools, document citations, images on text-only `qwen-plus`, `tool_choice` with thinking enabled, and `enable_thinking`; `usage.reasoning` is omitted (folded into `usage.output`). |
| [DeepSeek](#deepseek-anthropic-compatible-endpoint) | `"deepseek"` | `https://api.deepseek.com/anthropic` | 2026-12-21 | Silently ignores `request.shape`, document citations, images on `deepseek-v4-pro`, and `tool_choice` with thinking enabled; refuses inline PDFs (`400`) and non-search Anthropic native tools (`422`); mid-tool-loop handoffs into thinking mode fail without thinking blocks. |
| [Kimi](#kimi-anthropic-compatible-endpoint) | `"kimi"` | `https://api.moonshot.ai/anthropic` | 2026-12-22 | Refuses all `document` blocks (PDFs, plain text, citations) (`400`), image URLs (`400`), and specified `tool_choice` while thinking is enabled (`400`); silently ignores `web_search_20260209`, `bash_20250124`, and `code_execution_20250825` (only `web_search_20250305` runs, without `source` citations). |
| [Ollama](#ollama-local-anthropic-compatible-endpoint) | `"ollama"` | `http://localhost:11434` | 2026-12-04 | Silently ignores `request.shape`, specified `tool_choice`, PDFs, `num_ctx`, and context overflow truncation; rejects image URLs; native tools return `"unavailable"`. |
| [OpenRouter](#openrouter) | `"openrouter"` | `https://openrouter.ai/api` | 2026-12-21 | Requires `/api` (not `/api/v1`); omits inline `usage.cost`; direct Anthropic rejects uncleaned OpenRouter Claude thinking blocks (`cleaned()` required across `"openrouter"` ↔ `"anthropic"`). |

### Sharing One History Across Vendors

Assigning distinct names allows one conversation history to move safely between Anthropic and an Anthropic-compatible vendor when each provider is preceded by its own `cleaned()` helper:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, cleaned, named, type AnthropicMessage } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const deepseekKit = named("deepseek");
const deepseek = deepseekKit.provider(
  new Anthropic({
    baseURL: "https://api.deepseek.com/anthropic",
    apiKey: process.env.DEEPSEEK_API_KEY,
  }),
);

const messages: AnthropicMessage<"anthropic" | "deepseek">[] = [
  user(textPart("Why is the sky blue?")),
];

messages.push(
  ...(await collect(
    deepseek({
      messages: deepseekKit.cleaned(messages),
      settings: { model: "deepseek-v4-pro", max_tokens: 8000 },
    }),
  )),
);

messages.push(user(textPart("And at sunset?")));

messages.push(
  ...(await collect(
    claude({
      messages: cleaned(messages),
      settings: { model: "claude-opus-5-5", max_tokens: 64000 },
    }),
  )),
);
```

- **Thinking isolation:** DeepSeek's thinking blocks are stored as `native` parts under `"deepseek"`. Anthropic's `cleaned()` strips non-`"anthropic"` `native` parts so Anthropic receives only the turn text instead of foreign thinking blocks with incompatible signatures. Calling `deepseekKit.cleaned(messages)` strips `"anthropic"` `native` parts in the reverse direction.
- **Mid-tool-loop thinking caveat:** Switching between completed user turns (including earlier turns that finished calling tools) works in both directions. Switching from Anthropic to DeepSeek *mid-tool-loop*—after an Anthropic `tool_call` and its `tool_result`, before the final assistant reply—fails on DeepSeek in thinking mode (`400: The content[].thinking in the thinking mode must be passed back to the API`) because `deepseekKit.cleaned()` strips Anthropic's `thinking` block. Complete the active tool loop before switching to DeepSeek in thinking mode, or send `thinking: { type: "disabled" }` / `deepseek-chat` for that continuation.
- **Without `cleaned()`:** Both providers forward all `native` parts as-is regardless of namespace. Never point `anthropic(client)` at a third-party vendor, or its thinking blocks will be labeled `"anthropic"` and `cleaned()` will be unable to separate them.
- **Hints and sources:** Sources, toolset metadata, and per-part hints require no cleanup because each provider reads only its own namespace entry.
- **Multi-vendor platforms (OpenRouter, Model Studio):** Use one name per dialect (such as `named("openrouter")` or `named("alibaba")`) even when one conversation switches between multiple model families served at the same address—OpenRouter strips incompatible foreign thinking and server-tool blocks server-side while forwarding valid Claude signatures, and Model Studio accepts cross-model thinking handoffs (`qwen3.7-plus` ↔ `deepseek-v4-pro`, `kimi-k3`, `glm-5.4`, `qwen4-max`) under one namespace. Still keep the platform's name separate from direct vendor providers (`"anthropic"`, `"deepseek"`, `"kimi"`): even for the same Claude model pinned to `provider: { only: ["Anthropic"] }`, direct Anthropic rejects uncleaned OpenRouter Claude thinking blocks with `Invalid signature in thinking block`.
- **Settings still require closure binding:** `request.settings` is untagged and shares one TypeScript type across names. Bind settings per provider as shown in [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks).

## Alibaba Cloud Model Studio (Qwen)

Alibaba Cloud Model Studio (hosted on DashScope) exposes an Anthropic-compatible `/apps/anthropic` endpoint (`POST /apps/anthropic/v1/messages`) that serves Qwen models alongside third-party models such as DeepSeek, Kimi, and GLM. **The base URL goes with your API key's region and billing plan**—using a key at a different region or plan address fails with `401` or `403`:

- **Pay-as-you-go (use for your own products):** Use the shared regional URL (`https://dashscope-intl.aliyuncs.com/apps/anthropic` for Singapore, `https://dashscope.aliyuncs.com/apps/anthropic` for Beijing) or your console's workspace-scoped URL (`https://{WorkspaceId}.<region>.maas.aliyuncs.com/apps/anthropic`). Do not append `/v1`.
- **Subscription plans (Coding Plan / Token Plan):** `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic` and `https://token-plan.<region>.maas.aliyuncs.com/apps/anthropic` use separate `sk-sp-` keys intended for coding tools, not your own products.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-anthropic";

const { provider, cleaned } = named("alibaba");

const modelStudio = provider(
  new Anthropic({
    baseURL: "https://dashscope-intl.aliyuncs.com/apps/anthropic",
    apiKey: process.env.DASHSCOPE_API_KEY,
  }),
);

const answer = await text(
  modelStudio({
    messages: cleaned([user(textPart("Write a haiku about rain."))]),
    settings: { model: "qwen3.7-plus", max_tokens: 4096 },
  }),
);
```

- **Canonical name (`"alibaba"`):** Because Model Studio serves multiple model families (`qwen*`, `deepseek-*`, `kimi-*`, `glm-*`) at the same `/apps/anthropic` address and handles cross-model thinking handoffs transparently across them, name the platform (`named("alibaba")`) rather than `"qwen"`. Keep `"alibaba"` distinct from direct `"anthropic"`, `"deepseek"`, or `"kimi"` providers and from other Model Studio dialects (such as `"alibaba-chat"` or `"alibaba-responses"`).
- **Models:** On Singapore pay-as-you-go, `qwen-plus`, `qwen-flash`, `qwen3-vl-plus`, `qwen3.6-plus`, `qwen3.7-plus`, `qwen3.7-max`, `qwen3.8-max`, `qwen4-35b-a3b`, and `qwen4-max` resolve on `/apps/anthropic/v1/messages`, along with third-party models including `deepseek-v4-pro`, `deepseek-v4.1-flash`, `glm-5.1`, `glm-5.4`, `kimi-k3`, and `kimi-k2.7-code`. `claude-*` names and retired IDs such as `qwen3.5-plus` return `400 Model not exist`.
- **Thinking & signatures:** Control thinking with Anthropic's standard `thinking` parameter (`thinking: { type: "disabled" }`, `thinking: { type: "enabled", budget_tokens }`, or `thinking: { type: "adaptive", display: "summarized" }`); Alibaba's OpenAI-style `enable_thinking` field is ignored on `/apps/anthropic`. Models such as `qwen3.7-plus` and `qwen4-max` enable thinking by default, stream `reasoning` parts, and emit `native` thinking blocks with `signature: ""` (or a non-empty encrypted signature on `qwen4-max` when `thinking: { type: "adaptive", display: "summarized" }` is set). Reasoning tokens are folded into `usage.output` rather than `usage.reasoning`, and `max_tokens` caps text output rather than total thinking + text tokens on `qwen3.7-plus`. Model Studio does not fail on tampered/omitted signatures or stripped thinking blocks during mid-tool-loop continuations.
- **Tool-call IDs:** Model Studio emits unique `toolu_<24hex>` IDs (for example, `toolu_4539ecc492494819b3544101`), which pass Anthropic's `fitsId()` unchanged. In the reverse direction, Model Studio accepts Anthropic `toolu_...`, DeepSeek `call_00_...`, Kimi `<name>_<idx>_<hex>`, and `toolu_fitted_...` IDs on both completed turns and mid-tool-loop continuations.

### Model Studio Behavioral Caveats

| Request Feature | Model Studio Behavior (`https://dashscope-intl.aliyuncs.com/apps/anthropic`) |
|---|---|
| `request.shape` (structured outputs via `output_config.format`) | Enforced JSON Schema output on `qwen-plus` and `qwen3.7-plus` (including with thinking enabled, `minimum`/`maximum`, and omitted `additionalProperties` without `fitted()`). |
| Images (`image/png`, URLs) | Both raw bytes and image URLs work on multimodal models (`qwen3.7-plus`, `qwen4-max`, `qwen3-vl-plus`). Silently ignored without error on text-only `qwen-plus`. |
| Documents (`application/pdf`, `text/plain`) | Both inline PDF bytes and inline plain-text bytes are read by the model (`qwen-plus`). |
| Document `citations: { enabled: true }` | Silently ignored; model reads the document text but emits zero `source` parts. |
| `tool_choice` naming a specific tool | Silently ignored when thinking is enabled (`qwen3.7-plus`); honoured when `thinking: { type: "disabled" }` or on non-thinking `qwen-plus`. |
| Per-tool `strict: true` | Accepted without error even on schemas Anthropic rejects (`additionalProperties: true`). |
| Prompt caching (`cache_control: { type: "ephemeral" }`) | Supported (`cache_creation_input_tokens` and `cache_read_input_tokens` reported). Implicit prefix caching also triggers without `cache_control`. |
| Anthropic native tools (`request.settings.tools`) | `web_search_20250305`, `web_search_20260209`, `bash_20250124`, and `code_execution_20250825` are all silently ignored (HTTP 200; model reports no tool is available). |
| `betas` (`anthropic-beta` header) | Accepted without error. |
| `thinking` vs. `enable_thinking` | Standard Anthropic `thinking` toggles reasoning; OpenAI-style `enable_thinking` is silently ignored on `/apps/anthropic`. |
| Tool-call IDs (`toolu_<24hex>`) | Model Studio's IDs pass `fitsId()` unchanged; Model Studio accepts foreign `toolu_...`, `call_00_...`, and Kimi IDs on completed turns and mid-tool-loop. |

### Comparing Model Studio's Three API Endpoints

Model Studio serves Qwen over three dialects under the same regional/workspace host: Anthropic Messages (`/apps/anthropic`), OpenAI Chat Completions (`/compatible-mode/v1`), and OpenAI Responses (`/compatible-mode/v1/responses`; the older `/api/v2/apps/protocols/compatible-mode/v1/responses` path is deprecated).

| Capability | Anthropic (`@ai-patterns/provider-anthropic` at `/apps/anthropic`) | Chat Completions (`@ai-patterns/provider-chat-completions` at `/compatible-mode/v1`) | OpenAI Responses (`@ai-patterns/provider-openai` at `/compatible-mode/v1`) |
|---|---|---|---|
| Reasoning / thinking | Streamed `reasoning` parts + `native` thinking round-trip; `usage.reasoning` omitted (folded into `usage.output`) | Captured in `turn.details[name].unread.reasoning_content` (not streamed as `reasoning` or replayed); `usage.reasoning` populated with `include_usage: true` | Streamed `reasoning` parts + `native` reasoning items; `usage.reasoning` populated |
| System prompts (`request.system`) | Supported (`system`) | Supported (`system` message) | Supported (`instructions` is now accepted and honoured) |
| Structured outputs (`request.shape`) | Enforced JSON Schema (`output_config.format`) | Enforced JSON Schema (`response_format: { type: "json_schema" }`), plus `json_object` | Silently ignored on `qwen-plus` (model replies in prose) |
| Function tool round-trips | Supported across tested models | Supported | Works on `qwen3.7-plus`; `qwen-plus` fails with a server-side `400` validation error on tool results |
| Built-in web search | Anthropic native `web_search_*` tools silently ignored | DashScope `enable_search: true` / `search_options` (extra fields on `request.settings`) | OpenAI-style `tools: [{ type: "web_search" }]` runs server-side |
| Dialect-specific notes | Best default for streamed thinking, inline PDFs, and enforced `request.shape` together | Supports `response_format: { type: "json_object" }`, `enable_search`, `logprobs`, and explicit `usage.reasoning` | Server caps input context at ~80% of nominal window with silent truncation (per Alibaba docs); supports `previous_response_id` / `background` |

If one conversation mixes multiple Model Studio dialects, assign distinct names (for example, `named("alibaba")`, `named("alibaba-chat")`, and `named("alibaba-responses")`) so `cleaned()` isolates their wire formats.

## DeepSeek (Anthropic-Compatible Endpoint)

DeepSeek exposes an Anthropic-compatible endpoint at `https://api.deepseek.com/anthropic` (`POST /anthropic/v1/messages`) that accepts `DEEPSEEK_API_KEY` via `x-api-key` or `Authorization: Bearer` (sent by `@anthropic-ai/sdk`).

- **Models:** `deepseek-v4-pro` (text-only, thinking enabled by default), `deepseek-flash` (text + image input), `deepseek-chat` (non-thinking alias), and `deepseek-reasoner` (thinking alias) all resolve on `/anthropic/v1/messages`. Model names starting with `claude-` are also accepted, mapped to a DeepSeek model server-side, and echoed back in `turn.model`.
- **Thinking & signatures:** DeepSeek streams `reasoning` parts, reports `usage.reasoning` via `output_tokens_details.thinking_tokens`, and emits `native` thinking blocks whose `signature` is the response UUID rather than a cryptographic signature. DeepSeek does not verify `signature` on replay, while Anthropic rejects it unless stripped by `cleaned()`.

### DeepSeek Behavioral Caveats

Several Anthropic features are silently ignored or behave differently on DeepSeek's Anthropic-compatible endpoint:

| Request Feature | DeepSeek Behavior (`https://api.deepseek.com/anthropic`) |
|---|---|
| `request.shape` (structured outputs via `output_config.format`) | Silently ignored on `deepseek-v4-pro` (with thinking on or disabled) and `deepseek-chat`; model responds in prose. Use `@ai-patterns/provider-chat-completions` for enforced JSON Schema output. |
| Images (`image/png`, etc.) | Works on `deepseek-flash` (`input_modalities: ["text", "image"]`). Silently ignored without error on `deepseek-v4-pro` (text-only). |
| PDFs (`application/pdf` bytes) | Refused (`400`: only `file` via DeepSeek's Files API and `text` document sources are supported). |
| Plain text files (`text/plain` bytes) | Supported; document text is read by the model. |
| Document `citations: { enabled: true }` | Silently ignored; model reads the document text but emits zero `source` parts. |
| `tool_choice` naming a specific tool | Silently ignored when thinking is enabled; honoured when `thinking: { type: "disabled" }` or using `deepseek-chat`. |
| Per-tool `strict: true` | Accepted without error even on schemas Anthropic rejects (`additionalProperties: true`); not enforced with Anthropic's strict schema validator. |
| `cache_control: { type: "ephemeral" }` | Accepted without error; DeepSeek applies automatic prefix caching even without `cache_control` (`cache_creation_input_tokens` stays `0`, hits report in `usage.cacheRead`). |
| Anthropic native tools (`request.settings.tools`) | `web_search_20250305` and `web_search_20260209` execute server-side (emitting `server_tool_use` and `web_search_tool_result` `native` parts, with no `source` citations). Other Anthropic tools (such as `bash_20250124` and `code_execution_20250825`) are refused with `422` listing supported variants (`web_search_20250305`, `web_search_20260209`, `deepseek_web_search`, `deepseek_read_url`). |
| `betas` (`anthropic-beta` header) | Accepted and ignored on `/messages` (except DeepSeek's documented `files-api-2025-04-14`). |
| Tool call IDs (`toolu_...` vs `call_00_...`) | DeepSeek's `call_00_...` IDs pass `fitsId()` and are accepted by Anthropic unchanged; DeepSeek accepts Anthropic's `toolu_...` IDs when thinking mode is not missing required mid-loop reasoning. |

### Comparing DeepSeek's Two API Endpoints

DeepSeek serves its models over both Anthropic Messages and OpenAI Chat Completions. Choose the dialect based on which capabilities you need:

| Capability | Anthropic (`@ai-patterns/provider-anthropic` at `/anthropic`) | Chat Completions (`@ai-patterns/provider-chat-completions` at `/v1`) |
|---|---|---|
| Reasoning / thinking | Streamed as `reasoning` parts + `native` thinking blocks that round-trip; `usage.reasoning` populated | Captured in `turn.details[name].unread.reasoning_content` (not emitted as `reasoning` parts or replayed automatically) |
| Structured outputs (`request.shape`) | Silently ignored (`output_config.format` unsupported) | Enforced JSON Schema (`response_format: { type: "json_schema" }`), plus `response_format: { type: "json_object" }` |
| Built-in web search | `web_search_20250305`, `web_search_20260209`, `deepseek_web_search`, `deepseek_read_url` | Not available |
| Images | Works on `deepseek-flash`; silently ignored on `deepseek-v4-pro` | Supported on vision-capable models |
| Chat Completions extras | Not available | `logprobs` / `top_logprobs`; beta `/beta` chat prefix completion and FIM completions (outside `Provider`) |

If one conversation mixes both DeepSeek dialects, assign distinct names (for example, `named("deepseek")` and `named("deepseek-chat")`) so `cleaned()` isolates their wire formats.

## Kimi (Anthropic-Compatible Endpoint)

Moonshot AI serves its Kimi models through an Anthropic-compatible Open Platform endpoint at `https://api.moonshot.ai/anthropic` (`POST /anthropic/v1/messages`; mainland China uses `https://api.moonshot.cn/anthropic` with region-scoped keys). Use the Open Platform address for your own products—Kimi Code (`https://api.kimi.com/...`) is a separate subscription endpoint intended for coding tools.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-anthropic";

const { provider, cleaned } = named("kimi");

const kimi = provider(
  new Anthropic({
    baseURL: "https://api.moonshot.ai/anthropic",
    apiKey: process.env.KIMI_API_KEY,
  }),
);

const answer = await text(
  kimi({
    messages: cleaned([user(textPart("Write a haiku about rain."))]),
    settings: { model: "kimi-k3", max_tokens: 4096 },
  }),
);
```

- **Canonical name (`"kimi"`):** Prefer `named("kimi")` over `named("moonshot")` to match the model family and Kimi's platform branding (`platform.kimi.ai`). Choose one name and keep it fixed across persisted histories (see [Namespace Isolation & Typing](#namespace-isolation-typing)).
- **Models:** `kimi-k3`, `kimi-k3.1-pro`, and `kimi-k3.1-pro-highspeed` (1M context window) resolve on `/anthropic/v1/messages`. Unlike DeepSeek, `claude-*` names and retired model IDs such as `kimi-k2.5` return `404`.
- **Thinking & signatures:** `kimi-k3` enables thinking by default, streams `reasoning` parts, populates `usage.reasoning` via `output_tokens_details.thinking_tokens`, and emits `native` thinking blocks with an empty signature (`signature: ""`). Allocate an adequate `max_tokens` when thinking is active (small budgets such as `512` can exhaust entirely inside reasoning and end with `end: "length"` and no text), or pass `thinking: { type: "disabled" }` / `output_config: { effort: "low" }`. Kimi does not verify thinking signatures on replay and accepts turns whose earlier thinking blocks were stripped—including mid-tool-loop handoffs from another vendor with tools enabled.
- **Tool-call IDs:** Kimi emits unique IDs of the form `<tool_name>_<index>_<8hex>` (for example, `get_weather_0_c2d35e31`), which pass Anthropic's `fitsId()` (`/^[a-zA-Z0-9_-]+$/`) unchanged without rewriting. In the reverse direction, Kimi accepts Anthropic's `toolu_...` IDs, DeepSeek's `call_00_...` IDs, and `toolu_fitted_...` IDs on both completed turns and mid-tool-loop continuations.

### Kimi Behavioral Caveats

| Request Feature | Kimi Behavior (`https://api.moonshot.ai/anthropic`) |
|---|---|
| `request.shape` (structured outputs via `output_config.format`) | Enforced JSON Schema output on `kimi-k3`; accepts standard JSON Schema keywords such as `minimum`/`maximum` and omitted `additionalProperties` without `fitted()`. |
| Images (`image/png`, etc.) | Raw bytes work on `kimi-k3` and `kimi-k3.1-pro`. Image URLs are refused (`400: unsupported image url`). |
| Documents (`application/pdf`, `text/plain`) & `citations` | Refused (`400`: `'document'` is not an accepted block type; accepted tags are `'image'`, `'server_tool_use'`, `'text'`, `'thinking'`, `'tool_result'`, `'tool_use'`, `'video'`, `'web_search_tool_result'`). |
| `tool_choice` naming a specific tool | Refused (`400: tool_choice 'specified' is incompatible with thinking enabled`) while thinking is on; honoured when `thinking: { type: "disabled" }`. |
| Per-tool `strict: true` | Accepted without error even on schemas Anthropic rejects (`additionalProperties: true`). |
| Prompt caching (`cache_control: { type: "ephemeral" }`) | Supported (`cache_creation_input_tokens` / `ephemeral_5m_input_tokens` and `cache_read_input_tokens` reported). Automatic prefix caching also triggers without `cache_control`. |
| Anthropic native tools (`request.settings.tools`) | `web_search_20250305` executes server-side, emitting a leading `text` block (`"Search results for query: ..."`), `server_tool_use` and `web_search_tool_result` `native` parts, and no `source` citations. `web_search_20260209`, `bash_20250124`, and `code_execution_20250825` are silently ignored (HTTP 200; model reports no such tool is available). |
| `betas` (`anthropic-beta` header) | Accepted without error. |
| Tool-call IDs (`<name>_<idx>_<hex>` vs. `toolu_...`) | Kimi's IDs pass `fitsId()` unchanged; Kimi accepts Anthropic `toolu_...` and DeepSeek `call_00_...` IDs on completed turns and mid-tool-loop. |

### Comparing Kimi's Two API Endpoints

Moonshot AI serves Kimi over both Anthropic Messages (`/anthropic`) and OpenAI Chat Completions (`/v1`). Choose the dialect based on which capabilities you need:

| Capability | Anthropic (`@ai-patterns/provider-anthropic` at `/anthropic`) | Chat Completions (`@ai-patterns/provider-chat-completions` at `/v1`) |
|---|---|---|
| Reasoning / thinking | Streamed as `reasoning` parts + `native` thinking blocks that round-trip; controlled via `thinking: { type: "disabled" }` or `output_config.effort` | Captured in `turn.details[name].unread.reasoning_content` (not emitted as `reasoning` parts or replayed automatically); controlled via `reasoning_effort` (`"low"` / `"high"` / `"max"`) |
| Structured outputs (`request.shape`) | Enforced JSON Schema (`output_config.format`) | Enforced JSON Schema (`response_format: { type: "json_schema" }`), plus `response_format: { type: "json_object" }` |
| Built-in web search | `web_search_20250305` runs server-side (no `source` citations) | Legacy `builtin_function: "$web_search"` is rejected (`400`); Moonshot provides standalone REST search/fetch endpoints (`/v1/tools/search`, `/v1/tools/search_pro`, `/v1/tools/fetch`) outside `Provider` |
| Documents / files | `document` blocks rejected (`400`) | Text extraction via `/v1/files` (`purpose: "file-extract"`, outside `Provider`) |
| Chat Completions extras | Not available | `response_format: { type: "json_object" }`, message-level `partial: true` prefill, and `prompt_cache_options.ttl` (`"1h"`). `logprobs` is rejected (`400`) on `kimi-k3`. |

If one conversation mixes both Kimi dialects, assign distinct names (for example, `named("kimi")` and `named("kimi-chat")`) so `cleaned()` isolates their wire formats.

## Ollama (Local Anthropic-Compatible Endpoint)

[Ollama](https://ollama.com) exposes an Anthropic-compatible endpoint locally without an API key:

```sh
ollama pull qwen3:4b
ollama serve
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-anthropic";

// Ollama requires no API key, but @anthropic-ai/sdk requires a non-empty string.
const ollama = named("ollama").provider(
  new Anthropic({ baseURL: "http://localhost:11434", apiKey: "ollama" }),
);

const answer = await text(
  ollama({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "qwen3:4b", max_tokens: 2000 },
  }),
);
```

### Ollama Behavioral Caveats

Ollama silently ignores several Anthropic request fields instead of returning an error:

| Request Feature | Ollama Behavior (Anthropic Endpoint) |
|---|---|
| `request.shape` (structured outputs) | Silently ignored; model responds in prose rather than JSON. |
| `tool_choice` naming a specific tool | Silently ignored; model may reply in text without calling the tool. |
| PDF documents | Accepted without error, but not read. |
| History exceeding loaded context window | Silently truncated; turn ends with `end: "stop"` while dropping earlier messages (visible only via lower `usage.input`). |
| `num_ctx` in `request.settings` or `options` | Silently ignored; model stays at its loaded context length. |
| Anthropic native tools (e.g. `web_search`) | Emits two `native` parts: the model's search request and a result with error `"unavailable"`. |
| `cache_control` breakpoints | Accepted without error. |
| Image by URL | Rejected with `"Only base64 images are supported."` Send raw bytes instead. |

### Increasing Ollama Context Length

Because Ollama ignores `num_ctx` when sent through the Anthropic-compatible endpoint, configure the context window on the Ollama server or via a custom `Modelfile`:

```sh
# Option 1: Create a derived model with a larger context window
printf 'FROM qwen3:4b\nPARAMETER num_ctx 16384\n' > Modelfile
ollama create qwen3-16k -f Modelfile

# Option 2: Set the default context window for all models when starting Ollama
OLLAMA_CONTEXT_LENGTH=16384 ollama serve
```

### Comparing Ollama's Three API Endpoints

Ollama serves the same local models over three API dialects. Behavior differs by dialect:

| Capability | Anthropic (`@ai-patterns/provider-anthropic`) | Chat Completions (`@ai-patterns/provider-chat-completions`) | OpenAI Responses (`@ai-patterns/provider-openai`) |
|---|---|---|---|
| Reasoning output | Streamed as `reasoning` parts + `native` part | Stored in `details[name].unread.reasoning` (not shown as `reasoning`) | Streamed as `reasoning` parts + `native` part |
| Structured outputs (`shape`) | Silently ignored | Enforced JSON | Enforced JSON |
| Truncated by token limit | `end: "length"` | `end: "length"` | `end: "stop"` (Ollama reports completed) |
| Images | Bytes work; URLs rejected | Bytes work; URLs rejected | Bytes work |

When mixing multiple Ollama dialects in one history, assign distinct names to `named()` (for example, `"ollama-anthropic"` vs. `"ollama-responses"`).

## OpenRouter

[OpenRouter](https://openrouter.ai) exposes an Anthropic-compatible `/api/v1/messages` endpoint for Claude and non-Claude models. Use `@ai-patterns/provider-anthropic` with `named("openrouter")` when you need Anthropic-native features on Claude (`cache_control` breakpoints, Anthropic `betas`, or Anthropic server-side tools such as `web_search_20250305`), inline upstream `provider` reporting, or when your application only installs `@anthropic-ai/sdk`. For general multi-vendor OpenRouter usage with inline USD cost reporting, prefer [`@ai-patterns/provider-openai` (Responses API)](/providers/openai/compatibility-and-hosts#openrouter).

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { named, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

type OpenRouterAnthropicSettings = AnthropicSettings & {
  provider?: { order?: string[]; only?: string[]; allow_fallbacks?: boolean };
  models?: string[];
};

const openrouter = named<"openrouter", OpenRouterAnthropicSettings>("openrouter");
const router = openrouter.provider(
  new Anthropic({
    // Point at /api (not /api/v1): @anthropic-ai/sdk appends /v1/messages.
    baseURL: "https://openrouter.ai/api",
    authToken: process.env.OPENROUTER_API_KEY,
    apiKey: null,
  }),
);

const settings: OpenRouterAnthropicSettings = {
  model: "anthropic/claude-haiku-5.5",
  max_tokens: 2048,
  thinking: { type: "adaptive", display: "summarized" },
  output_config: { effort: "medium" },
  provider: { order: ["Anthropic"], allow_fallbacks: true },
};

const messages: AnthropicMessage<"openrouter">[] = [user(textPart("What is 27 * 43?"))];
messages.push(...(await collect(router({ messages, settings }))));

const turn = messages.at(-1);
if (turn?.from === "model") {
  turn.id; // Upstream message ID ("msg_..." or "msg_bdrk_...")
  turn.details?.openrouter?.request_id; // OpenRouter generation ID ("gen-...")
  (turn.details?.openrouter as { provider?: string } | undefined)?.provider; // e.g. "Anthropic"
}
```

### OpenRouter Caveats & Metadata

- **Base URL & authentication:** Set `baseURL: "https://openrouter.ai/api"`. Passing `https://openrouter.ai/api/v1` causes `@anthropic-ai/sdk` to post to `/api/v1/v1/messages` (HTTP 404). OpenRouter accepts both `authToken` (`Authorization: Bearer`) and `apiKey` (`x-api-key`).
- **Claude-native & multi-vendor support:** `cache_control: { type: "ephemeral" }`, `betas`, and Anthropic server-side tools (`web_search_20250305` with citations) work on Claude models. Non-Claude models (such as `openai/gpt-5.4-nano`, `google/gemini-2.5-flash-lite`, and `deepseek/deepseek-v4-flash`) also work through `/api/v1/messages` with streamed `reasoning` and `native` thinking blocks.
- **Generation ID & cost:** `turn.id` contains the upstream provider's message ID (which `/api/v1/generation` rejects with HTTP 400). Use `turn.details.openrouter.request_id` (`gen-...`) to query `GET https://openrouter.ai/api/v1/generation?id=<request_id>`. OpenRouter's Messages endpoint does not return inline `cost` in the stream, even with `usage: { include: true }`.
- **Routing & fallbacks:** Passing a custom settings type via `named<"openrouter", OpenRouterAnthropicSettings>("openrouter")` types OpenRouter's `provider` and `models` fields on `request.settings` without casts, and the selected upstream provider is reported in `turn.details.openrouter.provider`.
- **Distinct name from direct Anthropic:** Never pass an OpenRouter client to `anthropic()`. Keep it under `named("openrouter")` and apply each provider's `cleaned()` when moving a conversation between direct Anthropic and OpenRouter.

## Custom SDK Call Wrappers (`params` & `read`)

`anthropic()` is composed of two exported functions:

- `params(request)` converts an `AnthropicRequest` into the body object for `client.beta.messages.stream`.
- `read(stream)` converts an Anthropic beta message stream into `@ai-patterns/conversation` chunks ending with one `end` chunk.

Call them directly when you need access to raw SDK events, HTTP response headers, or SDK request options:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { append, textPart, user, type Reply } from "@ai-patterns/conversation";
import { params, read, type AnthropicOut, type AnthropicRequest } from "@ai-patterns/provider-anthropic";

const client = new Anthropic();
const controller = new AbortController();

const request: AnthropicRequest = {
  messages: [user(textPart("Write a haiku about rain."))],
  settings: { model: "claude-opus-5-5", max_tokens: 4096 },
};

const stream = client.beta.messages.stream(params(request), {
  signal: controller.signal,
  timeout: 30_000,
});

stream.on("streamEvent", (event) => {
  if (event.type === "message_start") {
    console.log("Message ID:", event.message.id);
  }
});

let reply: Reply<AnthropicOut> = [];
for await (const chunk of read(stream)) {
  reply = append<AnthropicOut>(reply, chunk);
}

const remaining = stream.response?.headers.get("anthropic-ratelimit-requests-remaining");
```

- **Event listeners:** `stream.on("streamEvent", ...)` receives every raw Anthropic SSE event without interfering with `read(stream)`.
- **HTTP response access:** `stream.response` exposes the `Response` object (including headers) once response headers arrive.
- **Request options and `signal`:** Pass SDK options (`headers`, `timeout`, `maxRetries`, `signal`) as the second argument to `client.beta.messages.stream`. `params(request)` does not include `request.signal`.
- **Eager vs. lazy execution:** Calling `client.beta.messages.stream(...)` initiates the HTTP request immediately, whereas `anthropic(client)(request)` defers sending until the returned iterable is first read.
- **Beta namespace required:** Always use `client.beta.messages.stream` rather than `client.messages.stream`. The non-beta stream helper only accumulates stable block types and drops or corrupts beta-only blocks.
- **Structural stream input:** `read()` accepts any object implementing the stream's async events, `currentMessage`, `finalMessage()`, and `request_id`.
- **Custom names:** `named(vendor)` exports scoped `params` and `read` functions under `vendor`.

For reusable provider wrappers that attach timeouts, headers, or capture response headers into `turn.details`, see [Anthropic Betas, Request Options & Headers](/providers/anthropic/betas-and-options).

## Live API Verification Notes

<details>
<summary>Cloud SDKs, Alibaba Cloud Model Studio, DeepSeek, Kimi, and Ollama test logs (2026-12-04 to 2026-12-22)</summary>

- **Alibaba Cloud Model Studio (`https://dashscope-intl.aliyuncs.com/apps/anthropic` and `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`, tested live on 2026-12-22):**
  - **Models, regions & plans:** `GET https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models` listed 107 models including Qwen (`qwen-plus`, `qwen-flash`, `qwen3-vl-plus`, `qwen3.6-plus`, `qwen3.7-plus`, `qwen3.7-max`, `qwen3.8-max`, `qwen4-35b-a3b`, `qwen4-max`) and third-party families (`deepseek-v4-pro`, `deepseek-v4.1-flash`, `glm-5.1`–`glm-5.4`, `kimi-k3`, `kimi-k2.7-code`). All of these resolved on `/apps/anthropic/v1/messages`; `qwen3.5-plus` and `claude-sonnet-5-5` returned `400 Model not exist`. Using the Singapore pay-as-you-go key against Beijing returned `401` on `/compatible-mode/v1/models` and `403 invalid api-key` on `/apps/anthropic/v1/messages`; Coding Plan `/apps/anthropic/v1/messages` returned `401`. Workspace-scoped URLs (`https://{WorkspaceId}.<region>.maas.aliyuncs.com/apps/anthropic`) were documented from Alibaba's docs and not tested live.
  - **Core, tools, cancellation, betas (`qwen-plus` & `qwen3.7-plus`):** Verified streamed replies (`Authorization: Bearer`, `id: "msg_<uuid>"`, `end: "stop"`, `stop_reason: "end_turn"`), incremental `tool_input` streaming + tool-result round-trip, `AbortSignal` cancellation (`APIUserAbortError`), `max_tokens: 16` truncation on `qwen-plus` (`end: "length"`, `stop_reason: "max_tokens"`), and `betas: ["prompt-caching-2024-07-31"]`. On `qwen3.7-plus` with default thinking enabled, `max_tokens` capped text output rather than total thinking + text tokens (`max_tokens: 16` on `"17 * 23"` still ran 615 chars of reasoning and ended with `end: "stop"`, `output: 273`; `"Count from 1 to 200"` with `max_tokens: 16` hung >100s in reasoning).
  - **Thinking & same-endpoint multi-vendor handoffs (`qwen-plus`, `qwen3.7-plus`, `qwen4-max`):** `qwen3.7-plus` and `qwen4-max` enabled thinking by default (`reasoning` parts + `native` thinking blocks with `signature: ""`, `usage.reasoning` omitted), disabled cleanly with `thinking: { type: "disabled" }`, and ignored OpenAI-style `enable_thinking`. Enabling thinking on `qwen-plus` hit `503 InternalError.Algo` capacity throttling / timeout. Under `thinking: { type: "adaptive", display: "summarized" }`, `qwen4-max` emitted a 174–232-byte non-empty `signature`. Mid-tool-loop continuations on `qwen3.7-plus` succeeded with thinking kept, tampered signature, omitted signature, and stripped thinking (thinking on or off); `qwen4-max` also accepted tampered summarized signatures. Uncleaned same-endpoint handoffs (`qwen3.7-plus` → `deepseek-v4-pro`, `kimi-k3`, `glm-5.4`, `qwen4-max`; `deepseek-v4-pro` → `qwen3.7-plus`; `qwen4-max` summarized → `deepseek-v4-pro`) all succeeded on completed turns and mid-tool-loop.
  - **Tool-call IDs & cross-vendor crossings:** Parallel and multi-turn tool calls on `qwen3.7-plus` emitted unique `toolu_<24hex>` IDs (`toolu_4539ecc492494819b3544101`, `toolu_b0481cdd88a04be68445409d`, `toolu_7e4049d5f83a4cbebdd5abdb`), all passing `fitsId()` unchanged. Model Studio accepted synthetic Anthropic `toolu_01...`, DeepSeek `call_00_...`, Kimi `get_weather_0_a1b2c3d4`, and `toolu_fitted_0` IDs on completed turns and mid-tool-loop. Live `Model Studio Qwen → DeepSeek`, `DeepSeek → Model Studio Qwen (mid-loop)`, and `Model Studio Qwen → Kimi` crossings succeeded; wire-level `anthropicParams(anthropicCleaned(qwenHistory))` stripped thinking blocks and kept `toolu_<24hex>` IDs unchanged (live direct Anthropic crossings skipped because `ANTHROPIC_API_KEY` returned `401`).
  - **Silent drops vs. supported features:** Raw PNG bytes worked on `qwen3.7-plus`, `qwen4-max`, and `qwen3-vl-plus` (`"Red"` / `"red"`) and image URLs worked on `qwen3.7-plus` (`"Woman and dog on beach."`), whereas text-only `qwen-plus` silently ignored PNG bytes (`"NO_IMAGE"`). Inline PDF bytes (`"SECRET-CODE-42"`) and inline `text/plain` bytes (`"ALBATROSS"`) worked on `qwen-plus`. `request.shape` enforced valid JSON Schema on `qwen-plus` and on `qwen3.7-plus` with thinking on (accepting `minimum`/`maximum` and omitted `additionalProperties`). `cache_control: { type: "ephemeral" }` wrote and hit `3803` tokens, and implicit prefix caching hit `4864` tokens without `cache_control`. `citations: { enabled: true }` emitted `0` `source` parts; `tool_choice` specified was silently ignored with thinking enabled (`qwen3.7-plus`) and honoured with thinking off; `strict: true` accepted `additionalProperties: true`; all four Anthropic native tools (`web_search_20250305`, `web_search_20260209`, `bash_20250124`, `code_execution_20250825`) were silently ignored (`"NO_TOOL"`).
  - **Chat Completions & Responses spot-checks (`https://dashscope-intl.aliyuncs.com/compatible-mode/v1`):** On Chat Completions (`@ai-patterns/provider-chat-completions`), verified `qwen-plus` plain reply + `include_usage`, `qwen3.7-plus` `usage.reasoning: 150` + `unread.reasoning_content`, `request.shape` (`json_schema`), `response_format: { type: "json_object" }`, and acceptance of `logprobs` and `enable_search: true`. On Responses (`@ai-patterns/provider-openai`), verified `request.system` (`instructions`) is accepted and honoured on `qwen-plus` and `qwen3.7-plus` (`"ZEBRA: Hello!"`), `developer`-role input messages work, `qwen3.7-plus` streams `reasoning` + `native` `"reasoning"` + `usage.reasoning: 260` and completes tool loops (`call_...`), built-in `tools: [{ type: "web_search" }]` runs server-side, `request.shape` is silently ignored on `qwen-plus` (prose reply), and `qwen-plus` tool-result round-trips fail with server-side `400 InternalError.Algo.InvalidParameter` (`role: 'tool' must be one of user,assistant,system,function`).
  - **Reproducible scripts:** Kept in `playground/anthropic-compat/` (`qwen-models.ts`, `qwen-followup.ts`, `qwen-dialects.ts`).
- **Bedrock, Vertex AI, and Foundry SDKs:** Verified with mocked `fetch` that each client targets the expected cloud endpoint URL and that full responses are parsed identically to `Anthropic`. None were run against live cloud deployments, and cross-cloud history portability was not tested live.
- **DeepSeek (`https://api.deepseek.com/anthropic` and `https://api.deepseek.com/v1`, tested live on 2026-12-21):**
  - **Core, tools, cancellation, betas (`deepseek-v4-pro`):** Verified plain streamed replies (`Authorization: Bearer`, `end: "stop"`, `stop_reason: "end_turn"`, `usage.reasoning` populated via `output_tokens_details.thinking_tokens`), incremental `tool_input` streaming + tool result round-trip (`call_00_...` ID passes `fitsId()`), `AbortSignal` cancellation (`APIUserAbortError`), `max_tokens: 16` truncation (`end: "length"`, `stop_reason: "max_tokens"`), and `betas: ["prompt-caching-2024-07-31"]` (`anthropic-beta` header accepted). Verified `deepseek-v4-pro`, `deepseek-flash`, `deepseek-chat`, `deepseek-reasoner`, `claude-opus-5-5`, and `claude-sonnet-5-5` all resolve on `/anthropic/v1/messages`.
  - **Thinking & cross-vendor history (`deepseek-v4-pro` ↔ `claude-haiku-5-5`):** Verified `reasoning` streaming and `native` thinking blocks with 36-char UUID `signature` equal to `turn.id` (tampered signatures accepted on replay). DeepSeek → `cleaned()` → Anthropic succeeded with tool calls and thinking stripped. Anthropic → `named("deepseek").cleaned()` → DeepSeek succeeded on completed tool turns with tools enabled and on mid-tool-loop turns with `thinking: { type: "disabled" }` or `deepseek-chat` (confirming `toolu_...` IDs are accepted), but failed with `400: The content[].thinking in the thinking mode must be passed back to the API` when switching mid-tool-loop into DeepSeek thinking mode.
  - **Silent drops vs. refusals:** `deepseek-flash` read a 32×32 red PNG (`"Red."`) whereas `deepseek-v4-pro` silently ignored it (`"NO_IMAGE"`); inline PDF bytes failed with `400` (Files API required); inline `text/plain` bytes worked; `request.shape` was silently ignored on `deepseek-v4-pro` (thinking on/off) and `deepseek-chat`; `citations: { enabled: true }` was silently ignored (0 `source` parts); `tool_choice: { type: "tool", name: "get_weather" }` was silently ignored with thinking enabled and honoured with `thinking: { type: "disabled" }` or `deepseek-chat`; `strict: true` accepted `additionalProperties: true` without error; prefix caching triggered automatically both with and without `cache_control` (`cacheRead: 3456` / `3712`); `web_search_20250305` and `web_search_20260209` executed server-side with `server_tool_use` + `web_search_tool_result` `native` parts while `bash_20250124` and `code_execution_20250825` failed with `422`.
  - **Chat Completions spot-checks (`https://api.deepseek.com/v1` via `@ai-patterns/provider-chat-completions`):** Verified `deepseek-chat` plain reply with `stream_options: { include_usage: true }`, `request.shape` (`response_format: { type: "json_schema" }`) enforced valid JSON even on a prose prompt, `response_format: { type: "json_object" }` worked, and `deepseek-reasoner`/`deepseek-v4-pro` exposed reasoning only in `details[name].unread.reasoning_content`.
  - **Reproducible scripts:** Kept in `playground/anthropic-compat/`.
- **Kimi (`https://api.moonshot.ai/anthropic` and `https://api.moonshot.ai/v1`, tested live on 2026-12-22):**
  - **Models & hosts:** `GET https://api.moonshot.ai/v1/models` listed `kimi-k3`, `kimi-k3.1-pro`, and `kimi-k3.1-pro-highspeed` (1M context); all three worked on `/anthropic/v1/messages`. `kimi-k2.5` and `claude-sonnet-5-5` returned `404`. `GET https://api.moonshot.cn/v1/models` rejected the `.ai` key with `401`.
  - **Core, tools, cancellation, betas (`kimi-k3`):** Verified streamed replies (`Authorization: Bearer`, `id: "chatcmpl-..."`, `usage.reasoning` via `output_tokens_details.thinking_tokens`), incremental `tool_input` streaming + tool result round-trip, `AbortSignal` cancellation (`APIUserAbortError`), `max_tokens: 16` truncation (`end: "length"`, `stop_reason: "max_tokens"`), and `betas: ["prompt-caching-2024-07-31"]`. A `max_tokens: 512` prompt exhausted entirely in reasoning (`reasoning: 513`, `textChunks: 0`, `end: "length"`).
  - **Thinking & tool-call IDs (`kimi-k3`, `kimi-k3.1-pro`):** Verified thinking on by default with `signature: ""`, disabled cleanly via `thinking: { type: "disabled" }`, and reduced via `output_config: { effort: "low" }`. Mid-tool-loop continuations succeeded with thinking kept, tampered signature, omitted signature, and stripped thinking (with thinking default or disabled). Parallel and multi-turn tool calls emitted unique `<name>_<idx>_<8hex>` IDs (`get_weather_0_334d49c6`, `get_time_1_9e7330a9`, `get_weather_2_fe996287`, `get_weather_0_6e53e9ef`), all passing `fitsId()` without rewriting. Kimi accepted synthetic Anthropic `toolu_01...` IDs (completed and mid-tool-loop, thinking on or disabled), legacy `functions.get_weather:0` IDs, and `toolu_fitted_0`.
  - **Cross-vendor history (`kimi-k3` ↔ `deepseek-v4-pro` + Anthropic wire check):** `Kimi → DeepSeek` succeeded on completed turns (thinking on) and mid-tool-loop (thinking disabled), and failed mid-tool-loop with DeepSeek thinking on (`400: The content[].thinking in the thinking mode must be passed back to the API`). `DeepSeek → Kimi` succeeded on both completed turns and mid-tool-loop with Kimi thinking on. Verified `anthropicParams(anthropicCleaned(kimiHistory))` strips Kimi thinking blocks and preserves `get_weather_0_<hex>` unchanged; live direct Anthropic crossings were skipped because `ANTHROPIC_API_KEY` returned `401 invalid x-api-key`.
  - **Silent drops vs. refusals:** Raw PNG bytes worked (`"red"` / `"Red"`); image URLs failed with `400` (`unsupported image url`); inline PDFs, inline `text/plain`, and document citations failed with `400` (`'document'` unsupported); `request.shape` enforced valid JSON Schema including `minimum`/`maximum` and omitted `additionalProperties`; `cache_control: { type: "ephemeral" }` wrote and hit `3328` tokens, and automatic prefix caching also hit `2816` tokens without `cache_control`; `tool_choice` specified failed with `400` under thinking enabled and succeeded with `thinking: { type: "disabled" }`; `strict: true` accepted `additionalProperties: true`; `web_search_20250305` executed server-side (leading `"Search results for query: ..."` text + `server_tool_use` + `web_search_tool_result`, 0 `source` parts) while `web_search_20260209`, `bash_20250124`, and `code_execution_20250825` were silently ignored.
  - **Chat Completions spot-checks (`https://api.moonshot.ai/v1` via `@ai-patterns/provider-chat-completions`):** Verified `kimi-k3` plain reply + `stream_options: { include_usage: true }`, `reasoning_effort: "low"` with `unread.reasoning_content`, `request.shape` (`json_schema`), `response_format: { type: "json_object" }`, tool-call follow-up without replaying `reasoning_content` (`callId: "get_weather_0_2fcf02a2"`), `400` rejection for legacy `builtin_function: "$web_search"`, and `400` rejection for `logprobs: true`.
  - **Reproducible scripts:** Kept in `playground/anthropic-compat/` (`kimi-models.ts`, `kimi-followup.ts`, `kimi-chat-completions.ts`).
- **Ollama 0.40.21 (tested live on 2026-12-04):**
  - **Text, tools, thinking, cancellation (`qwen3:4b`):** Verified plain replies with system prompts, streaming tool input (`tool_input`), multi-call turns (two calls in one turn), tool result round-trips, immediate cancellation mid-stream, `end: "length"` on `max_tokens` truncation, and `reasoning` + unsigned `native` thinking parts round-tripping in history. Models without vision (`qwen3:4b`) or tool support return explicit errors when given unsupported inputs.
  - **Context window truncation (`qwen3:4b`):** At the default 4,096-token context window, sending ~7,500 tokens with a secret word at the beginning ended with `end: "stop"` and forgot the word; `usage.input` reported `3,787`. Sending `num_ctx` in `request.settings` or `options` had no effect. Creating a `Modelfile` with `PARAMETER num_ctx 16384` or starting Ollama with `OLLAMA_CONTEXT_LENGTH=16384` preserved the full conversation (`usage.input` reported `7,557` and the model recalled the word).
  - **Images (`gemma3:4b` without tools; `bonsai-2:4b` with tools):** Verified solid-color identification, left/right spatial ordering of two-half images, multi-image ordering in one message, and image tool results (including swapped halves and missing-image verification). A 64×64 image added ~270 input tokens on `gemma3:4b` and ~11 input tokens on `bonsai-2:4b`. URL images failed with `"Only base64 images are supported."`
  - **Not tested:** Ollama hosted cloud servers.

</details>

<details>
<summary>OpenRouter Anthropic Messages test log (2026-12-21 to 2026-12-22)</summary>

- **Base URL & auth (`https://openrouter.ai/api` → `POST /api/v1/messages`):** Both `apiKey` (`x-api-key`) and `authToken` (`Authorization: Bearer`) returned HTTP 200; `baseURL: "https://openrouter.ai/api/v1"` failed with HTTP 404 (`/api/v1/v1/messages`).
- **Core features (`anthropic/claude-haiku-5.5`):** Verified plain replies with system prompts, streamed `tool_input` → `tool_call` + `tool_result` round-trips, PNG image bytes, PDF bytes, structured outputs (`shape`), and mid-stream `AbortSignal` (`APIUserAbortError`).
- **Cohere Command A+ (`cohere/command-a-plus`, 2026-12-22):** Verified plain reply (`"391"`), streamed `reasoning` + `native` thinking blocks (`type: "thinking"`, `usage.reasoning` populated even when `thinking` is omitted on vision/shape calls), `details.openrouter.provider: "Cohere"`, `details.openrouter.request_id` (`gen-...`), tool calls (`<name>_<12alnum>`) + `tool_result` round-trips, inline PNG vision (`"Red"`), and `request.shape` JSON schema. Cohere `documents` and inline citations are not exposed through OpenRouter. Also confirmed sharing one provider name across OpenRouter Responses and OpenRouter Anthropic for `cohere/command-a-plus` fails with `400 Invalid Anthropic Messages API request`, while distinct dialect names with `cleaned()` succeed across OpenRouter Responses, OpenRouter Anthropic, and Cohere's Compatibility API.
- **Anthropic-only features on OpenRouter (`anthropic/claude-haiku-5.5`):** Verified `cache_control: { type: "ephemeral" }` (`cacheWrite: 6303`), `betas: ["interleaved-thinking-2025-05-14"]`, and `web_search_20250305` returning `server_tool_use`, `web_search_tool_result`, thinking blocks, and `source` citations.
- **Non-Claude models & cross-vendor naming under one `"openrouter"` name:** Verified `openai/gpt-5.4-nano`, `google/gemini-2.5-flash-lite`, and `deepseek/deepseek-v4-flash` with `thinking` enabled (emitting `reasoning` + `native` thinking blocks with `signature: ""`, plus `redacted_thinking` for GPT). Uncleaned cross-vendor transitions (`Claude ↔ Gemini/GPT`, `DeepSeek → Claude`, and `Claude web_search → GPT/Gemini`) all succeeded; tampering with a Claude thinking signature failed with `400: Invalid signature in thinking block`, confirming OpenRouter forwards valid Claude signatures while stripping incompatible foreign blocks.
- **Direct Anthropic (`"anthropic"`) ↔ OpenRouter (`"openrouter"`):** Direct Anthropic → OpenRouter uncleaned succeeded across default, `Anthropic`, and `Amazon Bedrock` routing. In the reverse direction, OpenRouter (`provider: { only: ["Anthropic"], allow_fallbacks: false }`) → direct Anthropic uncleaned failed with `400: Invalid signature in thinking block`; using distinct names with `cleaned()` succeeded in both directions.
- **OpenRouter settings, metadata & streams:** Verified `provider` routing (`Anthropic` vs. `Amazon Bedrock`), `models` fallback (`anthropic/claude-haiku-5.5` → `openai/gpt-5.4-nano`), `turn.details.openrouter.provider`, and `turn.details.openrouter.request_id` (`gen-...`, resolving on `/api/v1/generation?id=...` once indexed). Confirmed inline `cost` is omitted even with `usage: { include: true }`. Offline SDK harness confirmed `: OPENROUTER PROCESSING` SSE comments are ignored and mid-stream `event: error`, untyped error payloads, and abrupt EOF all throw.

</details>
