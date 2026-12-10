# Anthropic Tools, Caching & Compatibility

This page covers Anthropic-specific tool definitions, per-tool configuration, prompt caching, computer/browser toolsets, file handling rules, history cleanup (`cleaned`), and JSON Schema fitting (`fitted`).

## Anthropic-Defined Native Tools

Anthropic provides server-executed tools (web search, web fetch, code execution, tool search) and Anthropic-schema client-executed tools (bash, text editor, memory). Pass these entries in `request.settings.tools`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const searching = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
} satisfies AnthropicSettings;

const messages: AnthropicMessage[] = [
  user(textPart("What changed in the last TypeScript release?")),
];

for (;;) {
  messages.push(...(await collect(claude({ messages, settings: searching }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;
  break;
}
```

### Ordering & Name Collision Rules

- **SDK-typed pass-through:** Each entry in `request.settings.tools` uses `@anthropic-ai/sdk` types and is sent unchanged, so newer tool versions require only an SDK upgrade.
- **Tool ordering:** `request.settings.tools` entries are sent before `request.tools`, in the order provided.
- **User-defined tools belong in `request.tools`:** Placing a custom user-defined tool in `request.settings.tools` throws before sending the request.
- **Duplicate tool names:** The provider sends every tool in both lists without deduplication. If a tool in `request.tools` shares a name with one in `request.settings.tools`, Anthropic rejects the request with `"Tool names must be unique."` Filter out conflicting native tools yourself if your custom tool should replace one:

```ts
import type { ToolSpec } from "@ai-patterns/conversation";
import type { AnthropicSettings } from "@ai-patterns/provider-anthropic";

const excludeConflicting = (
  nativeTools: NonNullable<AnthropicSettings["tools"]>,
  customTools: readonly ToolSpec[],
) => {
  const customNames = new Set(customTools.map((tool) => tool.name));
  return nativeTools.filter((tool) => !("name" in tool && customNames.has(tool.name)));
};
```

### Server-Run vs. Client-Run Behavior

- **Server-run tools (web search, web fetch, code execution, tool search):**
  - Tool invocations and their results arrive in order as `native` parts under `"anthropic"`. `pendingToolCalls()` ignores them, and they round-trip back to Anthropic unchanged.
  - Server-side tool errors appear inside the `native` result part rather than throwing on the stream.
  - Long server-side loops may end a turn with `end: "pause"`. Resend the unchanged history to let Anthropic continue.
  - Web search citations arrive as `source` parts carrying a `url`.
  - Per-tool invocation counts appear in `turn.details?.anthropic?.usage.server_tool_use`.
- **Client-run Anthropic tools (bash, text editor, memory):**
  - Invocations arrive as standard `tool_call` parts. Execute them in your tool loop and respond with `toolResult()`.
  - Because these tools are defined by Anthropic's schema rather than `request.tools`, you have no local `ToolSpec` schema to pass to `parse()`.
- **Continuing history on later turns:**
  - Histories containing web search, web fetch, or code execution can be sent on later requests even without re-declaring those tools.
  - Histories where tool search discovered one of your tools require that tool to remain present in `request.tools` on subsequent turns; otherwise Anthropic rejects the request.
  - Code execution runs inside a stateful Anthropic container. Read its ID and expiration from `turn.details?.anthropic?.container` and pass the ID in `request.settings.container` to reuse the same container and files on the next request.

## Per-Tool Settings (`AnthropicTool`)

Attach Anthropic-specific configuration to any user-defined tool via `tool.settings.anthropic`:

```ts
import type { AnthropicTool } from "@ai-patterns/provider-anthropic";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  settings: {
    anthropic: {
      strict: true,
      cache_control: { type: "ephemeral" },
      eager_input_streaming: true,
    },
  },
} as const satisfies AnthropicTool;
```

- **Supported fields:** Accepts every Anthropic custom tool property supported by `@anthropic-ai/sdk`, including `strict`, `cache_control`, `eager_input_streaming`, `input_examples`, `defer_loading`, and `allowed_callers`.
- **Streaming tool arguments (`eager_input_streaming`):** Anthropic emits `tool_input` parts for all user-defined tools, but by default may buffer arguments and deliver them in large chunks. Setting `eager_input_streaming: true` streams JSON input tokens incrementally as the model writes them.
- **Core fields take precedence:** `name`, `description`, and `schema` always come from the `ToolSpec` itself and cannot be overridden via `settings.anthropic`.
- **Cross-provider portability:** Other providers ignore `settings.anthropic` and receive the same tool definition. `parse(readFileTool.schema, call.input)` works identically.
- **No automatic schema rewriting:** Tool schemas are sent as written. If `strict: true` imposes stricter schema requirements, Anthropic's API reports any violation.

## Prompt Caching

Anthropic supports explicit cache breakpoints on individual parts and automatic request-level caching.

### Part-Level Cache Breakpoints

Attach `cache_control: { type: "ephemeral" }` under `settings.anthropic` on any system text part, user text/file part, or tool definition. Hints affect caching cost only and are ignored by other providers:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const instructions = "You are a concise technical editor.";

const answer = await text(
  claude({
    system: [
      {
        type: "text",
        text: instructions,
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      },
    ],
    messages: [user(textPart("Review this paragraph."))],
    settings: { model: "claude-opus-5-5", max_tokens: 4096 },
  }),
);
```

### Automatic Caching

To enable automatic caching without placing individual breakpoints, set `cache_control: { type: "ephemeral" }` directly on `request.settings`:

```ts
import type { AnthropicSettings } from "@ai-patterns/provider-anthropic";

const cachedSettings = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  cache_control: { type: "ephemeral" },
} satisfies AnthropicSettings;
```

## Computer & Browser Toolsets

Anthropic's computer (`computer_toolset_20260801`) and browser (`browser_toolset_20260801`) toolsets declare a family of client-executed tools in a single `request.settings.tools` entry. They require no beta header and carry no top-level tool name.

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  collect,
  file,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const withScreen = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "computer_toolset_20260801" }],
} satisfies AnthropicSettings;

declare function captureScreenshot(): Promise<Uint8Array>;

const executeAction = async (call: ToolCall): Promise<ToolResult> =>
  call.name === "screenshot"
    ? toolResult(call, [file("image/png", await captureScreenshot())])
    : toolResult(call, [textPart("OK")]);

const messages: AnthropicMessage[] = [user(textPart("What is on the screen?"))];
for (;;) {
  messages.push(...(await collect(claude({ messages, settings: withScreen }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: await Promise.all(calls.map(executeAction)) });
}
```

### Toolset Call Identification

- Each member invocation arrives as a standard `tool_call` (for example `screenshot`, `left_click`, or `navigate`). Execute every call in the turn and reply with `toolResult()`.
- The provider records the owning toolset name in `call.details.anthropic.toolset_name` (typed via `AnthropicToolCall`) and forwards it back on both the call and its matching result. Preserve `call.details` in your history.
- Because both `computer_toolset_20260801` and `browser_toolset_20260801` expose overlapping names such as `screenshot` and `left_click`, inspect `call.details?.anthropic?.toolset_name` when both toolsets are enabled in the same request.
- Screenshots are returned as `file` parts inside `toolResult()`, just like images from custom tools.
- A `tool_call` lacking `details.anthropic.toolset_name` is serialized as an ordinary custom tool call and result.

### Browser State (`browser_state`)

Tool results for `browser_toolset_20260801` calls can attach the current browser tab state under `result.settings.anthropic.browser_state` (typed via `AnthropicResultHints`):

```ts
import { textPart, toolResult, type ToolCall, type ToolResult } from "@ai-patterns/conversation";
import type { AnthropicResultHints, AnthropicSettings } from "@ai-patterns/provider-anthropic";

const withBrowser = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "browser_toolset_20260801" }],
} satisfies AnthropicSettings;

const tabs = [
  { tab_id: "t1", title: "Example Domain", url: "https://example.com/" },
  { tab_id: "t2", title: "Notes", url: "https://example.org/notes", active: true },
];

const answerBrowserCall = (call: ToolCall): ToolResult & AnthropicResultHints => {
  switch (call.name) {
    case "list_tabs":
    case "switch_tab":
    case "close_tab":
      return { ...toolResult(call, []), settings: { anthropic: { browser_state: { tabs } } } };
    case "new_tab": {
      const state_changes = [{ type: "tab_opened" as const, tab_id: "t2" }];
      return {
        ...toolResult(call, []),
        settings: { anthropic: { browser_state: { tabs, state_changes } } },
      };
    }
    default:
      return {
        ...toolResult(call, [textPart("Done.")]),
        settings: { anthropic: { browser_state: { tabs } } },
      };
  }
};
```

- **Structure:** `browser_state` matches the Anthropic SDK block (without its `type` field): all open `tabs`, which tab is `active`, and optional `state_changes` (opened tabs and download status). The provider serializes it after any other result parts.
- **State-only members:** `list_tabs`, `new_tab`, `switch_tab`, and `close_tab` accept `browser_state` with empty `content` (`[]`). Anthropic rejects text or images in their results. `new_tab` requires exactly one `{ type: "tab_opened", ... }` entry in `state_changes`.
- **Other members:** All other browser toolset members accept text or images, with or without `browser_state`.
- **Error results:** Error results accept text only; Anthropic rejects `browser_state` on error results. Return a text error result when browser state cannot be retrieved.
- **Invalid placement:** Anthropic rejects `browser_state` on non-browser tool calls or calls missing `details.anthropic.toolset_name`.
- **Cross-provider behavior:** Other providers ignore `settings.anthropic` and receive only `result.content` (which is empty for the four state-only members).

## Files & Documents

### Supported User & Tool-Result Files

- **Supported media types:** JPEG, PNG, GIF, and WebP images, PDFs (`application/pdf`), and plain text files (`text/plain`). Passing any other media type throws before sending the request.
- **Plain text files require bytes:** Plain text files are sent inline as text content and cannot be passed by URL.
- **Per-file Anthropic settings (`settings.anthropic`):**
  - PDFs and plain text files accept all Anthropic document options, including `citations: { enabled: true }`, `title`, `context`, and `cache_control`.
  - Images accept `cache_control` only.
- **Citations:** Document citations require `citations: { enabled: true }` on the file part. Anthropic's `source` parts are re-sent as citations on subsequent turns; other providers' `source` parts are omitted. See [Files, Sources & Usage](/guide/files-sources-usage) for reading `supported()` spans.

### Files in Model Turns

Claude does not emit files inside model turns, and Anthropic's API rejects image/document blocks inside assistant turns (`"'image' blocks are not permitted within assistant turns"`).

If a multi-vendor history contains a `file` part inside a model turn (for example, an image generated by OpenAI or Gemini), `@ai-patterns/provider-anthropic` throws before sending the request:

```text
anthropic: cannot send a file in a model turn
```

- The provider does not silently drop or relocate the file.
- To let Claude inspect a model-generated file from another provider, move the `file` part into a following `user` message using the `filesMoved()` helper shown in [Files, Sources & Usage](/guide/files-sources-usage).

## History Cleanup (`cleaned`)

`anthropic()` sends the conversation history exactly as given without adding, removing, or rewriting parts. Because Anthropic rejects certain valid portable histories, wrap `anthropic()` with `cleaned()` before sending cross-vendor or interrupted histories:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const tidyClaude = (request: AnthropicRequest) =>
  claude({ ...request, messages: cleaned(request.messages) });
```

### Refused Histories Without Cleanup

| History Condition | Behavior Sent Unchanged | Behavior After `cleaned()` |
|---|---|---|
| Unanswered `tool_call` (from a truncated turn or skipped call) | Rejected by Anthropic (every tool call must be answered in the next message) | Inserts an error `tool_result` via `notRun` stating the call was not run |
| `tool_call` ID containing characters outside `[A-Za-z0-9_-]` | Rejected by Anthropic | Rewrites the ID (on both call and result) via `fitsId` and `freshId` |
| Foreign provider `native` part | Forwarded verbatim to Anthropic | Removed |
| Message with no sendable content (for example, reasoning-only turn) | Sent empty and rejected by Anthropic | Removed |

### Properties & Composable Primitives

- **Pure and idempotent:** `cleaned(messages)` returns a new array without mutating `messages`. If no changes are needed, it returns the input unchanged; calling `cleaned(cleaned(messages))` produces the same result as calling it once.
- **Composable exports:** `@ai-patterns/provider-anthropic` exports `notRun`, `fitsId`, and `freshId` so you can apply individual transforms with `answerToolCalls()` and `fitToolIds()` from `@ai-patterns/conversation` (for example, `answerToolCalls(messages, notRun)`).
- **Scoped cleanup for `named()`:** `named("deepseek").cleaned` retains `"deepseek"` `native` parts and strips all others.
- **Pre-request validation still applies:** `cleaned()` does not remove files from model turns or alter unsupported file types.
- **Fallback usage:** When using [`@ai-patterns/fallback`](/packages/fallback), place each provider's `cleaned()` directly in front of that provider.

## Schema Fitting (`fitted`)

`anthropic()` sends `request.shape.schema` verbatim. Anthropic's structured output validator accepts a narrower JSON Schema subset than `@ai-patterns/conversation`:

| Schema Construct | Anthropic API Behavior (Sent Unchanged) | Behavior After `fitted()` |
|---|---|---|
| `minimum`, `maximum` | Rejected (`"For 'integer' type, property 'maximum' is not supported"`) | Removed from schema and appended to `description` (e.g. `"Must be 150 or less."`) |
| `maxItems`, or `minItems > 1` | Rejected (`"For 'array' type, property 'maxItems' is not supported"`) | Removed from schema and appended to `description` |
| Object missing `additionalProperties: false` | Rejected (`"For 'object' type, 'additionalProperties' must be explicitly set to false"`) | Sets `additionalProperties: false` |
| Open object with no listed `properties` | Rejected | Throws (`cannot close an object with no listed properties (<path>)`) |
| `minLength`, `maxLength` | Accepted by API (not strictly enforced by model) | Left unchanged |
| `minItems: 0` or `minItems: 1` | Accepted by API | Left unchanged |
| Closed object with no listed `properties` | Accepted by API (model returns `{}`) | Left unchanged |

Apply `fitted()` to `request.shape.schema` when calling Anthropic, while keeping the original schema for `parse()`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, fitted } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const person = {
  type: "object",
  properties: {
    name: { type: "string" },
    age: { type: "integer", minimum: 0, maximum: 150 },
  },
  required: ["name", "age"],
} as const;

const reply = claude({
  messages: [user(textPart("Extract: Ada is 36."))],
  shape: { schema: fitted(person) },
  settings: { model: "claude-opus-5-5", max_tokens: 1024 },
});

// Validate against the original schema so numeric bounds are still enforced.
const answer = parse(person, JSON.parse(await text(reply)));
```

### `fitted()` Rules & Multi-Vendor Binding

- **Prompt wording caveat:** Moving numeric and array bounds into `description` adds prompt text that you did not author, and the model is advised rather than constrained by grammar. Always validate the response with `parse(originalSchema, ...)` to enforce the original bounds.
- **Open empty objects throw:** Closing `{ type: "object" }` with no `properties` would force the model to output `{}` instead of an arbitrary object, so `fitted()` throws with the schema path (for example `cannot close an object with no listed properties (rows[])`).
- **Pure and idempotent:** `fitted()` leaves the original schema untouched, returns schemas that need no changes unchanged, and is idempotent (`fitted(fitted(s))` equals `fitted(s)`).
- **Composable exports:** `boundsInWords` and `closed` are exported individually for use with `fitSchema()` from `@ai-patterns/conversation` (for example, `fitSchema(person, boundsInWords)`).
- **Shared across `named()` providers:** `fitted` is independent of provider name and is not duplicated on `named()`.
- **Shapes only:** `fitted()` is designed for `request.shape.schema`, not tool schemas in `request.tools`.
- **Binding alongside `cleaned()`:** In multi-vendor setups where OpenAI accepts bounds natively and Anthropic does not, bind both `fitted()` and `cleaned()` inside the Claude wrapper:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  cleaned,
  fitted,
  type AnthropicRequest,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const claudeWith =
  (settings: AnthropicSettings) => (request: Omit<AnthropicRequest, "settings">) =>
    claude({
      ...request,
      shape: request.shape && { ...request.shape, schema: fitted(request.shape.schema) },
      messages: cleaned(request.messages),
      settings,
    });
```

## Live API Verification Notes

<details>
<summary>Toolsets, model-turn files, and structured output schema tests (2026-11-20 to 2026-12-06)</summary>

- **Computer and browser toolsets (2026-11-20, `claude-opus-5-5`):** Verified both toolsets against Anthropic's live API using synthetic tool results (no real screen or browser driven). Member-specific `browser_state` acceptance and rejection rules were verified with hand-crafted tool calls and results.
- **Files in model turns (2026-12-05, `gpt-5.4-mini` + `claude-haiku-5-5`):** Sending an image generated by `gpt-5.4-mini` inside an assistant turn to Anthropic failed with `"'image' blocks are not permitted within assistant turns"`. After relocating the image into a following `user` message, `claude-haiku-5-5` correctly identified its shape and color.
- **Structured output schema rules (2026-12-06, `claude-haiku-5-5`):** Every row in the schema table was tested against the live API. Anthropic reports only the first unsupported schema keyword encountered. Under `maxLength: 5`, the API accepted the schema, but asking for a sentence produced 139 characters—confirming that `maxLength` is not grammar-enforced and still requires `parse()`.

</details>
