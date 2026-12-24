# Gemini Provider (Interactions API)

`@ai-patterns/provider-gemini` adapts Google's Gemini Interactions API (`ai.interactions.create`) into a `@ai-patterns/conversation` provider. It supports both the Gemini API (API key) and [Vertex AI](/providers/gemini/vertex-and-compatibility), as well as Google-hosted agents such as Deep Research.

## API Selection & Installation

Google offers multiple APIs for Gemini:

- **Interactions API (`@ai-patterns/provider-gemini` via `@google/genai`):** Google's recommended API for new projects, representing conversations as ordered steps (user input, model text, thoughts, tool calls, tool results) and supporting both models and Google-hosted agents. Calls `ai.interactions.create` with streaming enabled.
- **`generateContent` & deprecated `@google/generative-ai`:** Older API shapes not used by this package. Install `@google/genai`, not `@google/generative-ai`.
- **Gemini Chat Completions endpoint:** Reachable via [`@ai-patterns/provider-chat-completions`](/providers/chat-completions/) if you need the OpenAI Chat Completions dialect.

Install `@ai-patterns/conversation`, `@ai-patterns/provider-gemini`, and `@google/genai`:

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-gemini @google/genai
```

```ts
import { GoogleGenAI } from "@google/genai";
import {
  collect,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { gemini, type GeminiMessage } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
const settings = { model: "gemini-3.8-flash", store: false };

const clock = {
  name: "clock",
  description: "The current time, as ISO 8601.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

const messages: GeminiMessage[] = [user(textPart("What time is it?"))];

for (;;) {
  messages.push(...(await collect(flash({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])),
  });
}
```

For long decode, `resumed()`, background runs, `joined()`, and Deep Research, see [Gemini Long Decode & Background Runs](/providers/gemini/long-decode-and-background). For Vertex AI, `cleaned()`, `named()`, and custom SDK wrappers, see [Gemini Vertex AI, Hosts & Compatibility](/providers/gemini/vertex-and-compatibility).

## Settings

`gemini(ai)` accepts a `GoogleGenAI` client and retains no state. Pass Interactions API parameters directly in `request.settings`:

```ts
import { GoogleGenAI } from "@google/genai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const answer = await text(
  flash({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: {
      model: "gemini-3.8-flash",
      store: false,
      generation_config: {
        thinking_level: "low",
        thinking_summaries: "auto",
        max_output_tokens: 2000,
      },
    },
  }),
);
```

- **Full SDK pass-through:** `GeminiSettings` accepts all `ai.interactions.create` options except `input`, `system_instruction`, and `stream` (for both model and `agent` calls). New API parameters become typed when you upgrade `@google/genai`.
- **Nested generation options:** Sampling and decoding options (`max_output_tokens`, `thinking_level`, `thinking_summaries`, `tool_choice`, `temperature`) live under `request.settings.generation_config`.
- **SDK-only options:** `api_version` and `automatic_continuation` are read locally by `@google/genai` rather than serialized into the API body.
- **Required and stateless:** Omitting `request.settings` throws before sending. The provider adds no defaults and remembers nothing between calls.
- **Request-owned fields:** `messages`, `system`, and user-defined tools belong on the request. If `request.shape` is set, it overrides any `response_format` in `request.settings`.
- **Multi-vendor safety:** Bind `request.settings` inside a closure per provider when routing across multiple vendors (for example, behind [`@ai-patterns/fallback`](/packages/fallback)).

## Tools

### User-Defined Function Tools (`GeminiTool`)

Define application tools in `request.tools`. Attach Gemini-specific function options (such as `defer_loading`) under `tool.settings.gemini`:

```ts
import type { GeminiTool } from "@ai-patterns/provider-gemini";

const readFileTool = {
  name: "read_file",
  description: "Read a file from the workspace.",
  schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  settings: { gemini: { defer_loading: true } },
} as const satisfies GeminiTool;
```

- **Core fields take precedence:** `name`, `description`, and `schema` come from the `ToolSpec` itself; `settings.gemini` configures extra Gemini function fields only and is ignored by other providers.
- **Streaming call arguments:** Tool calls emit `tool_input` chunks followed by the complete `tool_call` (always carrying an `id`).
- **Required function name on tool results:** Google requires the function's name on every tool result (`"Name cannot be empty."`). Because `ToolResult` stores only the call `id`, the provider looks up the name from the matching `tool_call` in `request.messages`.
- **Sending tool results without the model turn (`previous_interaction_id`):** When continuing a stored interaction with `previous_interaction_id` and sending only the `tool` message, provide the function name under `result.settings.gemini.name`:

```ts
import { textPart, toolResult, type ToolCall } from "@ai-patterns/conversation";

const namedResult = (call: ToolCall) => ({
  ...toolResult(call, [textPart("22 C")]),
  settings: { gemini: { name: call.name } },
});
```

  (Including the model turn alongside `previous_interaction_id` also works, but Google counts the call's input tokens twice. If the call exists in `request.messages`, its name takes precedence; if neither is present, Google rejects the result.)
- **Errors and files in results:** Error flags (`toolFailure()`) and `file` parts are both supported inside Gemini tool results.
- **Truncated tool arguments:** Google expects function call arguments to be JSON objects. If a cut-off turn left raw non-JSON text on `call.input`, Google rejects it (`"Expected an object, got string."`).

### Google-Defined Tools

Pass Google's built-in tools in `request.settings.tools`; they are sent verbatim before `request.tools`:

```ts
import type { GeminiSettings } from "@ai-patterns/provider-gemini";

const settings = {
  model: "gemini-3.8-flash",
  store: false,
  tools: [{ type: "google_search" }, { type: "code_execution" }],
} satisfies GeminiSettings;
```

| Tool Type | Execution Side | Wire Representation & Notes |
|---|---|---|
| `google_search`, `code_execution`, `url_context`, `file_search`, `google_maps`, `mcp_server` | Server-run by Google | Emits `native` call and result parts in order (reassembled from stream chunks by the provider). Ignored by `pendingToolCalls()` and round-tripped back to Google unchanged. |
| `computer_use` (`environment: "browser"`) | Client-run by you | Emits regular `tool_call` parts (such as `navigate`, `wait`) and ends with `status: "requires_action"` (`end: "stop"`). Execute and reply with `toolResult()` containing a screenshot. |
| `retrieval` | Server-run (Vertex AI only) | Rejected on the Gemini API (`"allowed on the Gemini Enterprise Agent Platform"`); accepted on Vertex AI with a configured datastore or engine. |

- **URL context:** Fetched page contents count toward `usage.input` and produce `source` parts with spans (on Vertex AI, sources have no `span` and follow a search step). A page whose fetch fails with status `error` does not mark the step as failed, and the model continues normally.
- **File search, Google Maps, and MCP servers:** `file_search` and `google_maps` emit `source` parts with spans (file names/store URIs for file search; place titles/Maps URLs for Maps). `file_search` and `mcp_server` tool results count toward `usage.input` (`total_tool_use_tokens`).
- **User functions rejected in `settings.tools`:** Placing a user-defined function in `request.settings.tools` throws before sending.
- **Duplicate tool names:** Both `request.settings.tools` and `request.tools` are forwarded without deduplication.

## Structured Outputs

`request.shape` maps to Gemini's `response_format: { type: "text", mime_type: "application/json", schema }` with `request.shape.schema` sent verbatim:

```ts
import { GoogleGenAI } from "@google/genai";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const person = {
  type: "object",
  properties: {
    name: { type: "string", maxLength: 40 },
    age: { type: "integer", minimum: 0, maximum: 150 },
  },
  required: ["name", "age"],
} as const;

const answer = parse(
  person,
  JSON.parse(
    await text(
      flash({
        messages: [user(textPart("Extract: Ada is 36."))],
        shape: { schema: person },
        settings: { model: "gemini-3.8-flash", store: false },
      }),
    ),
  ),
);
```

- **No name or extra settings required:** Unlike OpenAI, Gemini requires no `shape.settings` entry and accepts numeric/string/array bounds as well as open objects without schema fitting.
- **`response_format` passthrough:** When `request.shape` is omitted, any `response_format` in `request.settings` is forwarded as-is (which is how you request image or audio output).
- **Combining `shape` with tools:** On `gemini-3.8-flash`, combining `request.shape` with `request.tools` can cause the model to call tools repeatedly instead of emitting the final JSON. Either set `generation_config: { tool_choice: "none" }` on the follow-up turn after tool results arrive, or use a model such as `gemini-4-hydrogen` or `gemini-3.6-flash`.

## Files

### User & Tool-Result Files

Files are routed to Google's content type based on their media type prefix:

| Media Type | Gemini Content Kind |
|---|---|
| `image/*` | `image` |
| `audio/*` | `audio` |
| `video/*` | `video` |
| Any other media type | `document` |

- **Bytes or URI:** Files can be supplied as raw bytes or by URL (serialized as `uri`).
- **Per-file Gemini settings:** Pass Gemini file options (such as image `resolution: "low"`) under `file.settings.gemini`. File settings are read on `user` messages only, not on files inside `tool_result` parts.
- **Files in tool results:** Supported directly inside `toolResult()`.

### Model-Generated Files (Images, Audio, Video)

Models that generate media emit whole `file` parts inside their model turn (with Google's extra metadata preserved in `part.details.gemini`):

- **Images (`gemini-3.1-flash-image`), audio (`lyria-3-clip-preview`, `audio/mpeg`), and video (`gemini-omni-flash-preview`, `video/mp4`)** all arrive as `file` parts with `part.details.gemini.type` indicating `"image"`, `"audio"`, or `"video"`.
- **Replaying model-turn files:** Because Gemini's wire format allows media in model turns, `@ai-patterns/provider-gemini` forwards any model-turn `file` part directly—even one created by another provider without a preceding thought block.
- **Cross-model thought caveat:** Sending a drawn-image turn along with its original `gemini-3.1-flash-image` thoughts to a *different* Gemini model can fail with `"Request contains an invalid argument."` Stripping those thought `native` parts allows the other Gemini model to accept the turn.
- **Nano Banana thought-order caveat:** In rare cases where an image model streams text before its thought block and picture, replaying that turn verbatim can trigger `"Model turns with images must start with a thought block in Nano Banana models."`

## Sources & Citations

Citations from Google Search, URL context, file search, Google Maps, or Google-hosted agents arrive as `source` parts:

- **Span & inset calculation (UTF-8 conversion):** Google reports annotation offsets in UTF-8 bytes (`end_index` is the byte immediately after the cited passage, typically stopping before sentence-ending punctuation). `source.details.gemini` preserves Google's raw UTF-8 byte indices, while `source.span` (passage length) and `source.inset` (trailing characters already yielded after `end_index`) are converted into JavaScript UTF-16 `string.length` units for `supported()`.
- **Post-announced citations:** When Google emits citations after streaming text, each `source` part is yielded at that point with exact `span` and `inset` (omitting `inset` when `0`), so `supported()` returns only the cited passage without trailing punctuation or subsequent sentences.
- **Pre-announced citations:** When Google (for example, Deep Research) announces citations before streaming their text, the provider buffers them and splits the text at each passage boundary so each `source` part immediately follows its exact passage (`inset` omitted). No source is inserted inside another upcoming citation's passage; overlapping citations wait until the enclosing passage ends, and `inset` keeps each held citation scoped to its own passage. Citations whose referenced text never arrives are emitted at step end without `span` or `inset`.
- **Counting across model-generated files:** Google's byte offsets continue across inline model-generated files within a single step; the provider adjusts `source.span` to measure only the contiguous text immediately preceding the source.
- **Titles:** File citations carry the filename in `title`; Google Maps citations carry the place name in `title`.
- **Vertex AI difference:** On Vertex AI, Google streams the text first, then the search steps, and finally the citations. Because non-text parts sit between the text and the sources, Vertex AI `source` parts have no `span` (so `supported()` returns `""`), and offsets live solely in `source.details.gemini`.
- **Outbound serialization:** `source` parts are not sent back to Google.

### Deduplicating Repeated Citations

Occasionally a model emits citations even without search tools enabled (for instance, matching published material) and re-emits the same citation repeatedly as the passage grows. Because Google preserves every emission in the stored interaction, the provider yields all of them. Keep only the final emission of each citation with a short filter:

```ts
import { isSource, type Part } from "@ai-patterns/conversation";

const citationKey = (part: Part) => {
  const meta = part.details?.gemini as { url?: string; start_index?: number } | undefined;
  return `${meta?.url} ${meta?.start_index}`;
};

const lastOfEach = (content: readonly Part[]) =>
  content.filter(
    (part, index) =>
      !isSource(part) ||
      !content
        .slice(index + 1)
        .some((later) => isSource(later) && citationKey(later) === citationKey(part)),
  );
```

## Thinking

Gemini models emit thought steps before answering:

- **Wire representation (`native`):** Each thought arrives as a `native` part under `"gemini"` containing its cryptographic `signature` (and `summary`, if requested). It round-trips unchanged to Google. Altering a signature causes Google to reject the turn with `"Invalid thought signature"`.
- **Display representation (`reasoning`):** A `reasoning` part marks thought start and streams thought summaries for display; it is never sent back. Request summaries with `generation_config: { thinking_summaries: "auto" }` (models such as `gemini-3.8-flash` provide summaries, whereas some models like `gemini-4-hydrogen` and `gemini-3.5-flash-lite` omit them without error).
- **Token budget:** `generation_config.max_output_tokens` counts both thinking tokens and output text tokens.
- **Cross-model compatibility:** Thought `native` parts from text turns can be passed between different Gemini models (such as `gemini-3.8-flash`, `gemini-4-hydrogen`, `gemini-3.6-flash`, and `gemini-3.1-flash-image`).

## Turn Endings & Usage

| Interaction `status` | `turn.end` | Notes |
|---|---|---|
| `completed` | `"stop"` | Normal completion |
| `requires_action` | `"stop"` | Turn contains `tool_call` parts waiting for results |
| `incomplete` | `"length"` | Truncated by `max_output_tokens` (or token budget) |
| `budget_exceeded` | `"length"` | Mapped by status name |
| `requires_continuation` | `"pause"` | Long decode checkpoint; see [Long Decode & Continuation](/providers/gemini/long-decode-and-background) |
| `failed` | Stream throws | Provider throws with failure details |
| `cancelled` | `"unknown"` (Gemini API) or throws (Vertex AI) | Gemini API closes with status `cancelled`; Vertex AI emits an `error` event |
| Any other status | `"unknown"` | Unrecognized terminal status |

### Error Events, Refusals & Usage Accounting

- **Truncated streams & `error` events:** Ending without a terminal event throws rather than fabricating `end`. Any SSE `error` event throws with Google's message and the event as `cause`.
- **Refusals vs. safety blocks:** Soft model refusals finish normally as `completed` (`end: "stop"`) containing refusal text. Safety blocks either fail pre-stream with HTTP 400 (Gemini API) or throw mid-stream via an `error` event with `code: "safety"` (both Gemini API and Vertex AI). Gemini has no refusal terminal status.
- **Usage formula:**
  - `usage.output` = Gemini output tokens + `total_thought_tokens`, with `usage.reasoning` reporting `total_thought_tokens` alone.
  - `usage.input` = `total_input_tokens` (which already includes cached tokens) + `total_tool_use_tokens` (tokens fed to the model by Google's server-side tools).
  - Consequently, `usage.input + usage.output` equals Google's `total_tokens`.
- **Billing caveat:** `usage` tracks token counts, not billing rules—check Google's pricing docs (for example, URL context and code execution results are billed as input tokens, whereas Google Search is billed per request). Google's raw usage breakdown is preserved in `turn.details.gemini.usage`.
- **Turn details:** `turn.details.gemini` stores the closed interaction object (excluding its output steps), including `status`, `usage`, and `service_tier`.

## Cancellation

`request.signal` is forwarded to `@google/genai` and also monitored directly by `@ai-patterns/provider-gemini`:

- **Pre-aborted signal:** Throws immediately without sending a request.
- **Mid-stream abort:** Stops reading and throws immediately without waiting for the SDK (essential because `@google/genai` has occasionally ignored abort signals on Vertex AI).
- **Thrown error:** If `@google/genai` aborts first, its `APIUserAbortError` is thrown; if the provider intercepts the signal first, `signal.reason` is thrown.
- **Background runs:** Aborting `request.signal` stops local stream reading only—it does not cancel a server-side `background: true` run. Call `ai.interactions.cancel(id)` to stop a background run.

## Server-Side Storage (`store` & `previous_interaction_id`)

- **Default storage:** Leaving `store` unset instructs Google to store the interaction and assign `turn.id`. Passing `store: false` disables server-side storage and omits `turn.id` (recommended when sending full portable histories across providers).
- **Continuing stored interactions:** Pass `previous_interaction_id: lastTurn.id` in `request.settings` and send only new `user` or `tool` messages. The provider keeps no state, so you track `previous_interaction_id` yourself (and supply `result.settings.gemini.name` if sending a `tool` message without its preceding model turn).
