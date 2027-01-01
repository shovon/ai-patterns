# OpenAI Provider (Responses API)

`@ai-patterns/provider-openai` adapts OpenAI's Responses API (`client.responses.create`) into a `@ai-patterns/conversation` provider. It supports the direct OpenAI API, Azure OpenAI, and third-party endpoints that implement the Responses API dialect (such as Ollama).

## API Selection & Installation

OpenAI offers two text-generation APIs:

- **Responses API (`@ai-patterns/provider-openai`):** OpenAI's recommended API for new projects, providing full access to reasoning items, server-run tools, computer use, programmatic tool calling, and image generation. Calls `client.responses.create` with streaming enabled.
- **Chat Completions API ([`@ai-patterns/provider-chat-completions`](/providers/chat-completions/)):** The older dialect served by most third-party "OpenAI-compatible" vendors. Use that package for vendors that only implement Chat Completions.

Install `@ai-patterns/conversation`, `@ai-patterns/provider-openai`, and the `openai` SDK:

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-openai openai
```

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
import { openai, type OpenAIMessage } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());
const settings = { model: "gpt-5.5" };

const clock = {
  name: "clock",
  description: "The current time, as ISO 8601.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

const messages: OpenAIMessage[] = [user(textPart("What time is it?"))];

for (;;) {
  messages.push(...(await collect(gpt({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])),
  });
}
```

Standard streaming, tool loops, structured outputs, files, sources, and cancellation follow the core [Guide](/guide/). For history cleanup (`cleaned`), Azure OpenAI, compatible endpoints, and custom SDK wrappers, see [OpenAI Compatibility, Azure & Custom Endpoints](/providers/openai/compatibility-and-hosts).

## Settings

`openai(client)` accepts a client and holds no configuration state. Pass OpenAI Responses API parameters directly in `request.settings`:

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const answer = await text(
  gpt({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: {
      model: "gpt-5.5",
      reasoning: { effort: "low", summary: "auto" },
      max_output_tokens: 2000,
    },
  }),
);
```

- **Full SDK pass-through:** `OpenAISettings` includes every `client.responses.create` parameter except `input`, `instructions`, and `stream`—such as `model`, `reasoning`, `include`, `store`, `previous_response_id`, `conversation`, `tool_choice`, `max_output_tokens`, and `tools` (for OpenAI-defined tools). New OpenAI settings become typed when you upgrade `openai`.
- **Stateless and required:** `openai()` fills in no defaults and retains no state across requests. Omitting `request.settings` throws before sending a request.
- **Request-owned fields:** `messages`, `system`, and user-defined function tools belong on the request, not in `request.settings`. If `request.shape` is present, it replaces any `format` field inside `request.settings.text`.
- **System prompt mapping:** `request.system` parts are concatenated verbatim into OpenAI's single-string `instructions` parameter. Per-part hints on system parts are ignored because `instructions` has no per-part metadata.
- **Multi-vendor safety:** `request.settings` carries no vendor wrapper. When combining multiple providers behind one function (such as [`@ai-patterns/fallback`](/packages/fallback)), bind each provider's settings in a closure. See [Settings & History Cleanup](/guide/settings-and-history).

## Tools

### User-Defined Function Tools (`OpenAITool`)

Define application tools in `request.tools`. Attach OpenAI-specific function options (such as `strict` and `defer_loading`) under `tool.settings.openai`:

```ts
import type { OpenAITool } from "@ai-patterns/provider-openai";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  settings: { openai: { strict: true } },
} as const satisfies OpenAITool;
```

- **Core fields take precedence:** `name`, `description`, and `schema` always come from the `ToolSpec` itself; `settings.openai` configures extra OpenAI function fields only.
- **Strict mode:** If `strict` is omitted, the field is not sent and OpenAI chooses its default (which accepts non-strict schemas). If `strict: true` is set, OpenAI rejects schemas with unclosed objects or optional properties; tool schemas are sent as written.
- **Tool call IDs and unanswered calls:** OpenAI requires call IDs between 1 and 64 characters and rejects histories containing unanswered tool calls. Use [`cleaned()`](/providers/openai/compatibility-and-hosts#history-cleanup-cleaned) before calling `openai()` when forwarding cross-vendor or truncated histories.
- **Malformed/truncated arguments:** If the model produces incomplete or invalid JSON for a call's arguments, the raw string is preserved in `call.input` so `parse()` rejects it and your loop can report the error.

### OpenAI-Defined Tools

Pass OpenAI's built-in tools in `request.settings.tools`. They are forwarded verbatim before `request.tools`:

```ts
import type { OpenAISettings } from "@ai-patterns/provider-openai";

const searching = {
  model: "gpt-5.5",
  tools: [{ type: "web_search" }],
} satisfies OpenAISettings;
```

- **Avoid duplicate tool names:** If a tool in `request.tools` shares a name with a tool in `request.settings.tools` (such as a custom tool), both are sent without deduplication; OpenAI decides which tool receives calls for that name.
- **Server-run tools (web search, file search, code interpreter, container shell, MCP):**
  - Invocations and results arrive in order as `native` parts under `"openai"`, are skipped by `pendingToolCalls()`, and round-trip back to OpenAI unchanged.
  - A container-hosted shell (`environment: { type: "container_auto" }`) produces two `native` parts: the shell call and its command outputs.
  - MCP approval requests and client-side tool search requests also arrive as `native` parts. Responding to those items requires injecting custom input items via [`params()` and `read()`](/providers/openai/compatibility-and-hosts#custom-sdk-call-wrappers-params-read).
- **Client-run OpenAI tools:** These arrive as standard `tool_call` parts (with no local `ToolSpec` schema for `parse()`). Execute them and respond with `toolResult()`:

| OpenAI Tool | `call.name` | `call.input` | Serialized Result |
|---|---|---|---|
| `{ type: "custom" }` | Custom tool's name | Raw string written by the model | Text and files, like a function result |
| `{ type: "shell", environment: { type: "local" } }` | `"shell"` | `{ commands, timeout_ms, max_output_length }` | Command outputs from `result.settings.openai.output` |
| `{ type: "apply_patch" }` | `"apply_patch"` | `{ type, path, diff }` | Result text, marked `completed` (or `failed` on error) |
| `{ type: "computer" }` | `"computer"` | Array of UI actions | First `file` part in the result as screenshot |

- **Preserving call metadata:** The provider stores the OpenAI call type and metadata in `call.details.openai` so it can serialize both the call and its matching `tool_result` in the right wire format. Keep `call.details` intact in history.
- **Local shell output format:** Local shell tool results require structured per-command stdout/stderr/exit status in `result.settings.openai.output`. Missing `output` throws before sending; `result.content` is not sent for local shell calls:

```ts
import { toolResult, type ToolCall } from "@ai-patterns/conversation";

const shellResult = (call: ToolCall) => ({
  ...toolResult(call, []),
  settings: {
    openai: {
      output: [
        { stdout: "", stderr: "not found\n", outcome: { type: "exit", exit_code: 127 } },
      ],
    },
  },
});
```

- **Computer safety checks:** Pass acknowledged computer-use safety checks in `result.settings.openai.acknowledged_safety_checks`.
- **Cross-provider portability:** If sent to another provider, these calls appear as ordinary function calls under their `call.name` (note that a `{ type: "custom" }` tool's string `input` may be rejected by vendors expecting an object).

### Programmatic Tool Calling

Models that support `{ type: "programmatic_tool_calling" }` can write and execute server-side programs that invoke your local tools. Authorize each callable tool via `settings.openai.allowed_callers`:

```ts
import OpenAI from "openai";
import { textPart, user, type ToolSpec } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const weather = {
  name: "weather",
  description: "The temperature in a city, in degrees Celsius.",
  schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  // "direct" allows the model itself; "programmatic" allows generated programs.
  settings: { openai: { allowed_callers: ["programmatic"] } },
} as const satisfies ToolSpec;

const reply = gpt({
  messages: [user(textPart("Compare temperatures in Tokyo, Lima, and Oslo."))],
  tools: [weather],
  settings: { model: "gpt-5.6-luna", tools: [{ type: "programmatic_tool_calling" }] },
});
```

- **Standard tool loop:** Program-initiated calls arrive as normal `tool_call` parts returned by `pendingToolCalls()`. Reply with `toolResult()`; the provider routes the result back to the waiting program.
- **Caller metadata:** `call.details.openai.caller` identifies the invoking program and must remain on the call in history.
- **Program artifacts:** The generated program and its output arrive as `native` parts (including OpenAI's required fingerprint) and round-trip automatically.
- **Turn cadence and model support:** A program that awaits each tool call sequentially emits one call per request/response round-trip. Models that do not support `programmatic_tool_calling` reject the request with an error naming the tool.

## Structured Outputs

`request.shape` maps to OpenAI's `json_schema` response format with `request.shape.schema` sent verbatim. OpenAI requires a format `name` and accepts optional `strict` and `description` fields under `request.shape.settings.openai`:

```ts
import OpenAI from "openai";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const triage = {
  type: "object",
  properties: {
    category: { enum: ["billing", "bug", "other"] },
    urgent: { type: "boolean" },
    orderId: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["category", "urgent", "orderId"],
  additionalProperties: false,
} as const;

const reply = gpt({
  messages: [user(textPart("I was charged twice on order #42."))],
  shape: {
    schema: triage,
    settings: { openai: { name: "triage", strict: true } },
  },
  settings: { model: "gpt-5.5" },
});

const ticket = parse(triage, JSON.parse(await text(reply)));
```

### Structured Output Rules

- **`name` is required:** OpenAI rejects `json_schema` formats without a name. `openai()` does not invent a default name; omitting `shape.settings.openai.name` throws before sending the request.
- **`strict` default:** `strict` is forwarded only if specified. When omitted, OpenAI treats the format as strict by default.
- **Strict mode schema constraints:**
  - The root schema must be an object.
  - Every object must set `additionalProperties: false` and list every property in `required`.
  - Every subschema must declare `type`, `enum`, or `anyOf` (`const` requires a sibling `type`, and arrays require `items`).
- **Non-strict schemas:** Set `strict: false` for schemas outside strict mode (such as open objects). Always validate the returned JSON with `parse()`.
- **Adapting portable requests:** When exposing `openai()` as a generic `Provider<PortableMessage, OpenAIOut>` where callers omit OpenAI's format name, attach a default name in your provider wrapper:

```ts
import OpenAI from "openai";
import type { PortableMessage, Provider } from "@ai-patterns/conversation";
import { cleaned, openai, type OpenAIOut } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const portableGpt: Provider<PortableMessage, OpenAIOut> = (request) => {
  const own = request.shape?.settings?.openai;
  const ownShape =
    typeof own === "object" && own !== null && !Array.isArray(own)
      ? own
      : undefined;
  return gpt({
    ...request,
    messages: cleaned(request.messages),
    ...(request.shape && {
      shape: {
        ...request.shape,
        settings: {
          ...request.shape.settings,
          openai: {
            ...ownShape,
            name:
              ownShape && "name" in ownShape && typeof ownShape.name === "string"
                ? ownShape.name
                : "answer",
          },
        },
      },
    }),
    settings: { model: "gpt-5.5" },
  });
};
```

## Files

### User & Tool-Result Files

- **Media type routing:** JPEG, PNG, GIF, and WebP files are sent as images; all other media types are sent as files (OpenAI supports PDF, plain text, CSV, and other types depending on model). Bytes serialize as data URLs; URLs are passed directly.
- **`filename` required for non-image bytes:** OpenAI requires a filename when uploading non-image file bytes. Provide it under `file.settings.openai.filename` (in both user messages and tool results). Omitting `filename` throws before sending; images and URL-linked files do not require it:

```ts
import { readFile } from "node:fs/promises";
import { file } from "@ai-patterns/conversation";

const report = {
  ...file("application/pdf", await readFile("report.pdf")),
  settings: { openai: { filename: "report.pdf" } },
};
```

- **Per-part hints:** On user messages (not inside tool results), file parts accept `detail` (image resolution) and `prompt_cache_breakpoint` under `settings.openai`; user text parts also accept `prompt_cache_breakpoint`.
- **Tool results:** Tool results may include files alongside text. Text-only tool results serialize as a single string.

### Model-Generated Images

Enabling `{ type: "image_generation" }` in `request.settings.tools` allows the model to draw images:

- Generated images arrive whole as `file` parts inside the model turn, with OpenAI metadata (such as the revised prompt) preserved under `part.details.openai`.
- Sending that turn back to `openai()` reconstructs the original image-generation item so the model can edit its drawing on follow-up turns.
- Failed image-generation calls contain no image and arrive as `native` parts.
- OpenAI's API does not accept arbitrary files in model turns. Passing a model-turn file created by another provider (missing OpenAI's image-generation metadata) throws before sending. Conversely, when forwarding an OpenAI-drawn image to a provider like Anthropic, move it to a `user` turn as shown in [Files, Sources & Usage](/guide/files-sources-usage).

## Sources

Citations from web search or file search arrive as `source` parts:

- **Web search citations:** OpenAI reports citations after streaming their passage (or at `response.output_item.done` for whole messages). The provider emits each `source` part with `span` set to the passage's UTF-16 length and `inset` set to any trailing UTF-16 characters already yielded after `end_index` (such as a line break in the same chunk or later sentences), so `supported()` extracts the exact cited passage.
- **Index encoding:** `source.details.openai` preserves OpenAI's raw annotation indices (counted in Unicode code points), whereas `source.span` and `source.inset` are converted to JavaScript UTF-16 `string.length` units for use with `supported()`.
- **File search citations:** File citations specify a single position rather than a passage range, so they carry `title` (the filename) and neither `span` nor `inset`. The offset is stored in `source.details.openai.index`.
- **Outbound serialization:** `source` parts are never sent back to OpenAI; model turns serialize as plain text.

## Reasoning & Server-Side Storage

- **Reasoning display (`reasoning` parts):** Request reasoning summaries with `reasoning: { summary: "auto" }` in `request.settings`. Summaries stream as `reasoning` parts for display and are never re-sent.
- **Reasoning wire items (`native` parts):** OpenAI's reasoning items are stored as `native` parts under `"openai"` and round-trip automatically. Other providers' `cleaned()` helpers strip them.
- **Server-side storage (`store`):** OpenAI stores responses by default unless `store: false` is set in `request.settings`. The provider sets neither value. Stateless full-history requests with `store: false` round-trip reasoning items via `encrypted_content`.
- **Server-managed threads:** To have OpenAI retain conversation state, pass `previous_response_id` (set to the previous turn's `turn.id`) or `conversation` in `request.settings` and send only the new messages.

## Turn Endings & Usage

| OpenAI Response State | `turn.end` |
|---|---|
| `completed` (no refusal) | `"stop"` |
| `completed` with a refusal message | `"refusal"` |
| `incomplete` (`reason: "max_output_tokens"`) | `"length"` |
| `incomplete` (`reason: "content_filter"`) | `"refusal"` |
| `incomplete` (any other reason) | `"unknown"` |
| `failed` | Stream throws |

- **Refusals:** When a model declines a request, its refusal explanation arrives as normal text in the turn alongside `end: "refusal"`.
- **Truncated streams and `error` events:** If the stream ends without a terminal response event, the provider throws rather than synthesizing an `end` chunk. On an SSE `error` event, the `openai` SDK throws directly (and custom clients that yield `error` events cause `read()` to throw with OpenAI's message and the event as `cause`).
- **Message metadata:** Text parts carry the OpenAI message `id` and `phase` under `part.details.openai`; `phase` is forwarded back to OpenAI on subsequent turns.
- **Token usage:** `usage.input` maps to `input_tokens` (which already includes cached tokens). `usage.reasoning` is included within `usage.output`.
- **Turn details:** `turn.details.openai` stores the completed OpenAI response object (excluding `output`), including full `usage`, `service_tier`, `incomplete_details`, and echoed `instructions` and `tools`. Keep this in mind if you persist raw turns containing large system prompts or tool lists.
