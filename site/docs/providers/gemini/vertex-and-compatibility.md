# Gemini Vertex AI, Hosts & Compatibility

This page covers running Gemini on Vertex AI, connecting to Gemini-compatible endpoints with `named()`, building custom SDK wrappers with `params()` and `read()`, and cleaning cross-vendor histories with `cleaned()`.

## Vertex AI

`gemini()` requires only `ai.interactions.create`, so passing a Vertex AI-configured `GoogleGenAI` client works directly:

```ts
import { GoogleGenAI } from "@google/genai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const onVertex = gemini(
  new GoogleGenAI({
    vertexai: true,
    project: process.env.GOOGLE_CLOUD_PROJECT!,
    location: "global",
  }),
);

const answer = await text(
  onVertex({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "gemini-3.8-flash", store: false },
  }),
);
```

### Behavioral Differences on Vertex AI

Use `gemini()` (not `named()`) for Vertex AI—the models and wire objects are still Google's, so emitted parts use the `"gemini"` namespace. Be aware of the following differences compared to the direct Gemini API:

| Behavior | Gemini API (API Key) | Vertex AI |
|---|---|---|
| Refused request / invalid argument | Pre-stream HTTP 400 from SDK | Arrives mid-stream as an SSE `error` event (thrown by provider) |
| Unknown model | HTTP 404 | HTTP 400 (`"not supported by the Interactions API"`) |
| Regional availability | Global catalog | Depends on `location` (for example, `gemini-3.6-flash` is unavailable in `global`) |
| `store: false` interaction ID | Omitted | Empty string `""` (normalized by provider so `turn.id` is omitted; raw value kept in `turn.details.gemini`) |
| Search, URL context, and Maps citations | Streamed with `span` | Steps arrive *after* text and citations arrive after steps, so `source` parts have no `span`; search replies may pause ~20s before streaming all output at once |
| Safety blocks | Pre-stream 400 or mid-stream `error` event (`code: "safety"` or `code: "prohibited_content"`); AI Studio's `/v1beta/interactions` filter can false-positive on agentic desktop/self-editing tool outputs | Mid-stream `error` event (`code: "safety"`); significantly fewer false positives on agentic tool outputs |
| OpenAI-compatible alternative | With an AI Studio API key, `@ai-patterns/provider-chat-completions` (`baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/"`, `stream_options: { include_usage: true }`) preserves `extra_content.google.thought_signature` via `call.details[name].unread` and avoids `/v1beta/interactions` `prohibited_content` false positives | Same OpenAI-compatible Chat Completions endpoint is available through Vertex AI if needed |
| Cancelled background run | Closes as `interaction.completed` (`status: "cancelled"`, `end: "unknown"`) | Emits an `error` event (`"The operation was cancelled."`), causing the stream to throw |
| Built-in tools | `mcp_server` and `computer_use` work; `retrieval` rejected | `retrieval` accepted (requires configured datastore/engine); `mcp_server` returns 400; `computer_use` emits turn-1 `tool_call` but rejects turn-2 `tool_result` with 400 |
| Hosted agents (Deep Research) | Requires `api_version: "v1beta"` for `agent_config` | `api_version: "v1beta"` returns a 404 HTML page; run on the default API version without `agent_config` |

## Gemini-Compatible Endpoints (`named`)

If another vendor exposes an Interactions-compatible API, construct a namespaced provider with `named("<vendor>")` so its `native` parts, hints, and `details` stay isolated from Google's `"gemini"` namespace:

```ts
import { GoogleGenAI } from "@google/genai";
import { named } from "@ai-patterns/provider-gemini";

const vendor = named("some-vendor");
const model = vendor.provider(new GoogleGenAI({ apiKey: process.env.VENDOR_API_KEY }));
```

- **Exports:** `named(name)` returns `{ params, read, provider, cleaned, resumed }`. The package's top-level exports (`gemini`, `params`, `read`, `cleaned`, `resumed`) are `named("gemini")`.
- **Namespace isolation:** Every `native` part, `details` entry, and `settings` hint uses `name`. Use one distinct name per API dialect.
- **SDK-level options:** `api_version` and `automatic_continuation` remain part of `request.settings` under any name and are forwarded to whatever client implementation you supply.

## Custom SDK Call Wrappers (`params` & `read`)

`gemini()` is composed of `params()` and `read()`, both exported for custom wrappers:

- `params(request)` builds the `ai.interactions.create` request body.
- `read(events)` transforms any `AsyncIterable` of Interactions stream events into `@ai-patterns/conversation` chunks.

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { params, read, type GeminiRequest } from "@ai-patterns/provider-gemini";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const request: GeminiRequest = {
  messages: [user(textPart("Write a haiku about rain."))],
  settings: { model: "gemini-3.8-flash", store: false },
};

const rawStream = await ai.interactions.create(params(request), {
  signal: request.signal,
  timeout: 30_000,
});

const turns = await collect(read(rawStream));
```

- **Request options:** Pass per-call HTTP headers, timeouts, retries, and `signal` as the second argument to `ai.interactions.create`.
- **Observing events and injecting steps:** Wrap `rawStream` in an async generator to inspect raw events before passing them to `read()`, or append custom steps to `params(request).input` (`{ ...body, input: [...body.input, customStep] }`).
- **Stream-from-start requirement:** `read()` requires a stream starting at the first event. To reconnect mid-stream on a background run, stitch legs with [`joined()`](/providers/gemini/long-decode-and-background#background-runs-stream-reconnection-joined) before passing to `read()`.
- **Out-of-scope APIs:** The Gemini Live API, batch jobs, file store management, and context caching endpoints are separate calls not wrapped by this package.

## History Cleanup (`cleaned`)

`gemini()` sends `request.messages` verbatim without adding, stripping, or modifying entries. Google accepts several history shapes that other vendors reject (such as unanswered tool calls, arbitrary tool call IDs, and empty model turns), but strictly rejects two cross-vendor cases:

| History Condition | Behavior Sent Unchanged | Behavior After `cleaned()` |
|---|---|---|
| Foreign provider `native` part (e.g., OpenAI reasoning item) | Rejected (`"The value 'reasoning' is not supported for 'type' at 'input[1]'."`) | Removed |
| Foreign `tool_call` in the active turn sequence (after the last `user` message) lacking a Gemini `thought_signature` | Rejected (`"Function call is missing a thought_signature in functionCall parts."`) | Inserts Google's official `standIn` thought before the first call in each affected model turn |
| Foreign `tool_call` in an earlier completed exchange (before the last `user` message) | Accepted by Google | Left unchanged |
| History ending with a model turn (e.g., paused turn without `continuation_token`) | Rejected (`"Requests ending with a model turn are not supported."`) | Left unchanged—use [`resumed()`](/providers/gemini/long-decode-and-background#manual-continuation-automatic-continuation-false-resumed) |
| Unanswered `tool_call`, arbitrary call IDs, or empty model turns | Accepted by Google | Left unchanged |

Wrap `gemini()` with `cleaned()` whenever a history may contain turns from Anthropic, OpenAI, or Chat Completions:

```ts
import { GoogleGenAI } from "@google/genai";
import { gemini, cleaned, type GeminiRequest } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const tidyFlash = (request: GeminiRequest) =>
  flash({ ...request, messages: cleaned(request.messages) });
```

### `cleaned()` & `standIn` Rules

- **Official stand-in thought (`standIn`):** Google requires every model turn containing a function call after the last `user` message to include a thought with a signature. For calls generated by other vendors, `cleaned()` inserts Google's documented sentinel thought (`signature: "context_engineering_is_the_way_to_go"`), exported as `standIn`, as a `native` part under `"gemini"` directly before the first tool call of that turn (one `standIn` covers all calls in the turn).
- **Minimal edits:** `cleaned()` does not touch completed prior exchanges, unanswered tool calls, or call IDs because Google accepts them as-is.
- **Pure and idempotent:** Returns a new array without mutating `messages`, returns clean histories unchanged, and is idempotent.
- **Scoped cleanup for `named()`:** `named("other").cleaned` keeps `"other"` `native` parts and tags inserted `standIn` parts under `"other"`.
- **Outgoing Gemini histories:** When moving a Gemini history to Anthropic, OpenAI, or Chat Completions, apply that target provider's `cleaned()` to strip Gemini's thought `native` parts.
- **Fallback usage:** When using [`@ai-patterns/fallback`](/packages/fallback), place each provider's `cleaned()` directly in front of that provider.

## Live API Verification Notes

<details>
<summary>Gemini API, Vertex AI, and cross-vendor live test logs (2026-12-05 to 2026-12-07)</summary>

Tested live on 2026-12-06 and 2026-12-07 with `@google/genai` 3.7.0 and `gemini-3.8-flash` (unless noted) against the Gemini API; items marked **(both)** were also verified on Vertex AI in `location: "global"`.

- **Core features:**
  - Plain replies with multi-part system prompts, single and multi-call tool loops (2 calls in 1 turn), and thought round-tripping **(both)**.
  - Thinking summaries (`thinking_summaries: "auto"`) and usage accounting with thinking counted separately (`total_thought_tokens`) **(both)**.
  - `max_output_tokens` truncation ending as `end: "length"` **(both)** (on Vertex AI, truncated mid-thinking with 0 text; a 40-token limit spent 34 tokens thinking and emitted 2 tokens of text).
  - Structured outputs (`shape`) with numeric/string/array bounds and open objects **(both)**. Combining `shape` + tools looped 3/3 times on `gemini-3.8-flash` until `tool_choice: "none"` was set; `gemini-4-hydrogen` and `gemini-3.6-flash` completed without needing `tool_choice: "none"`.
  - Unknown models, missing settings, pre-request cancellation, and mid-stream cancellation **(both)**. Note: on Vertex AI, `@google/genai` ignored `signal` on 0/2 runs on 2026-12-05 and honored it on 2/2 runs on 2026-12-06, motivating the provider's own signal check.
  - Background cancellation via `ai.interactions.cancel`: returned empty turn (`end: "unknown"`) on Gemini API and threw via `error` event on Vertex AI **(both)**.
  - `previous_interaction_id` continuation for text and tool results (confirmed missing function name rejected, named tool result accepted, and sending model turn + result double-counted call input) **(both)**.
  - Edge inputs verified: missing/mismatched result names, non-object call input, odd IDs, unanswered calls, empty model turns, foreign `native` steps, and model-turn images.
- **Files & media models:**
  - Image bytes with `resolution`, images in tool results, error tool results, voice audio bytes, and two-color video clip bytes **(both)**.
  - Model-generated images (`gemini-3.1-flash-image`) round-tripped to self; cross-model thought compatibility verified across `gemini-3.8-flash`, `gemini-4-hydrogen`, `gemini-3.6-flash`, and `gemini-3.1-flash-image` (text turns accepted with thoughts; image turn rejected by other Gemini models until thoughts stripped).
  - `v1beta` audio and video generation (2026-12-07): `lyria-3-clip-preview` (`audio/mpeg`, turn sent back to `gemini-3.8-flash` and read) and `gemini-omni-flash-preview` (`video/mp4`).
- **Google-defined tools & citations:**
  - Google Search + citations + joined step replay **(both; Vertex AI spanless)**, non-period-ending `end_index` verification, and repeated non-search citations (31 tellings of 2 passages in one table-of-squares reply).
  - URL context + failed fetch + `usage.input` counting + replay with/without tool **(both; Vertex AI spanless after search step)**.
  - Code execution + replay **(both)**.
  - File search (temporary store upload/query/sources/replay/delete), Google Maps **(both; spans on API key)**, MCP server (`https://mcp.deepwiki.com/mcp`, `total_tool_use_tokens` counted, replay worked; 400 on Vertex AI), `computer_use` (round-trip with screenshot on API key; turn 1 `tool_call` + turn 2 400 on Vertex AI), and `retrieval` (rejected on API key; validated datastore requirement on Vertex AI).
- **Refusals, safety & budgets:**
  - Default and `block_low_and_above` `safety_settings` **(both)**: soft refusals closed as `completed` (`end: "stop"`); safety blocks threw HTTP 400 pre-stream or `error` event (`code: "safety"`) mid-stream.
  - `antigravity-preview-09-2026` and `antigravity-preview-05-2026` (`v1beta`, `max_total_tokens: "100"`) stopped with `status: "incomplete"` (`end: "length"`), not `budget_exceeded`.
- **Cross-vendor history matrix (`claude-haiku-5-5` + `gpt-5.4-mini` via both OpenAI Responses and Chat Completions):**
  - Completed Claude or Chat Completions histories with tool calls were accepted directly by Gemini (Chat Completions verified on **both**); OpenAI Responses histories required `cleaned()` to strip reasoning items.
  - Active tool-loop histories from Claude, OpenAI Responses, or Chat Completions failed uncleaned on Gemini and succeeded once `cleaned()` inserted `standIn` (Chat Completions verified on **both**).
  - Gemini histories with tool calls transferred cleanly to Claude and OpenAI Responses (via their `cleaned()`) and to Chat Completions (both raw and cleaned, on **both**).
  - Bidirectional fallbacks between Gemini and Claude succeeded across active tool calls **(both)**.
- **Not tested live:** `budget_exceeded` and `failed` interaction statuses (mapped by name), live `retrieval` queries against a populated Vertex AI datastore/RAG store, and mid-stream failures other than safety blocks, Vertex AI invalid-request errors, and Vertex AI cancellations.

</details>
