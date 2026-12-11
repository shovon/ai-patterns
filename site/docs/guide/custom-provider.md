# Writing a Custom Provider

A provider is a single function taking a `Request` and returning an `AsyncIterable<Out | End>`. All official providers in this repository import only `@ai-patterns/conversation`—you can publish or maintain a custom provider in your own package with no registration required.

## Minimal Test Fake

For unit tests, a provider is four lines:

```ts
import { text, textPart, user, type AnyMessage, type Provider, type TextPart } from "@ai-patterns/conversation";

const canned: Provider<AnyMessage, TextPart> = async function* () {
  yield { type: "text", text: "Hello." };
  yield { type: "end", reason: "stop" };
};

const reply = await text(canned({ messages: [user(textPart("Hi."))] })); // "Hello."
```

Consumer functions that only need plain text can accept the narrowest `Provider` signature, and any richer provider will satisfy it:

```ts
import { text, textPart, user, type Part, type Provider, type TextPart, type UserMessage } from "@ai-patterns/conversation";

const summarize = (provider: Provider<UserMessage<TextPart>, Part>) => (doc: string) =>
  text(provider({ messages: [user(textPart(`Summarize: ${doc}`))] }));
```

## Core Contract

### 1. Streaming, Laziness, and Cancellation
- **Lazy start:** Do not send any network request until the returned `AsyncIterable` is first iterated. Using an `async function*` generator enforces this automatically.
- **Early exit cleanup:** Abort or close the underlying API stream if the consumer breaks out of `for await` early (use `finally` or iterate the vendor stream inside `for await`).
- **`AbortSignal` handling:** Forward `request.signal` to the vendor SDK. If the SDK does not abort reliably on every event, also check `signal.aborted` before yielding and throw `signal.reason`.
- **Errors vs. `End`:** Throw on request or stream failure. Yield an `End` chunk only when the vendor reports turn completion—never synthesize an `End` chunk to mask an error or broken connection.
- **Resumed stream integrity:** If a vendor allows resuming streams mid-turn but omits required headers (such as a tool call's `id` or `name`), reject streams that start mid-step with a clear error rather than emitting incomplete parts.

### 2. Chunk Granularity and Part Ordering
- **Streamed vs. whole parts:** Only `text`, `reasoning`, and `tool_input` parts may be yielded incrementally. Yield every other built-in part (`tool_call`, `file`, `source`, `native`, `end`) whole.
- **Custom incremental parts:** If your provider streams a custom part type in chunks, export a matching `Join` reducer beside the provider (see [Custom Streaming Part Types](/guide/streaming#custom-streaming-part-types-appendwith-collectwith)).
- **Tool inputs and tool calls:** If streaming tool inputs, yield `tool_input` chunks consecutively and yield the complete `tool_call` immediately after them (so `append()` replaces the chunks with the call). If the API only emits deltas, assemble the complete `tool_call` before starting the next call.
- **Malformed tool input JSON:** If the model produces invalid JSON or gets cut off, still yield the `tool_call` with the raw string as `input` so the caller can inspect or report the error.
- **Incomplete `tool_input` in history:** Skip any `tool_input` and `reasoning` parts when serializing outgoing requests.
- **Vendor-defined tools:** Yield steps executed by the vendor as complete `native` parts (joining deltas yourself and verifying round-trip serialization against the vendor API). Yield vendor-defined tools that the *caller* executes (such as bash) as regular `tool_call` parts, recording any vendor subtype in `details.<provider>` and looking it up from the matching call when serializing its `ToolResult`. If the call is absent from history, send the result without fabricating fields.

### 3. Sources (`SourcePart`)
- **Position and `span`:** Yield each `source` part whole immediately after the text it supports, with `span` measured in UTF-16 code units (`string.length`). Store vendor-specific citation data (including byte offsets if the vendor counts in bytes) in `details.<provider>`.
- **Late or early vendor citations:** If the vendor emits a citation after additional text has been written, set `span` to reach back to the passage start and preserve exact coordinates in `details`. If the vendor emits a citation *before* its text, buffer it and flush right after the passage ends (splitting text there if needed).
- **Round-tripping:** Forward your own provider's sources back on the text returned by `supported()` (read from the original turn so omitted parts and foreign sources still delimit runs), without merging `TextPart` entries (which preserves per-part `settings`). Ignore other providers' sources.

### 4. Files, Settings, and Extension Fields (`settings` / `details`)
- **Extension namespaces only:** Store all provider-specific data under `settings.<provider>` (inputs addressed to your provider) or `details.<provider>` (outputs reported by your provider). Never add custom top-level fields to shared types.
- **Piece merging:** On incrementally streamed parts, `append()` merges `settings`/`details` across chunks with later chunks overriding earlier ones.
- **Explicit construction:** Always construct outgoing vendor payloads from known fields—never forward a part object wholesale. Ignore `settings` under other provider names, and check own properties (`Object.hasOwn`) so inherited keys like `__proto__` are never read.
- **File handling:** Read file `settings.<provider>` on message-level files (not inside tool results). If the model generates a file, yield a complete `FilePart` with vendor metadata in `details.<provider>` and round-trip both if supported; otherwise throw if a history contains a model-turn file your API cannot accept.
- **No fabricated values:** If your API requires metadata missing from a shared part (e.g., a file or shape name), read it from `settings.<provider>` and throw a descriptive error before sending if absent.
- **Refuse unsupported placements:** If your API cannot represent an input (e.g., a file inside a tool result), throw before sending—never relocate or silently drop content.
- **Validate runtime message shapes:** Histories may come from deserialized or edited JSON. Validate message objects, `content` arrays, and that every entry in a `"tool"` message is a `tool_result` with a `content` array, throwing a named `${name}: ...` `Error` rather than letting a raw `TypeError` leak.

### 5. Request Settings, Tools, and `shape`
- **Stateless constructor:** Accept only what is needed to reach the API (such as an SDK client). Read vendor options from `request.settings` (unnamespaced) and throw if required settings are missing. Never forward `request.settings` as a nested property.
- **Precedence:** Spread `request.settings` first, then apply `request.messages`, `request.system`, `request.tools`, and `request.shape` so settings cannot overwrite core request fields.
- **Tool merging:** Send vendor-defined tools from `request.settings.tools` before `request.tools`. If a user tool and a vendor tool share a name, send both and let the vendor report the conflict. Read per-tool `tool.settings.<provider>`, then apply `name`, `description`, and `schema` afterward so tool settings cannot override them.
- **Structured outputs (`shape`):** Send `request.shape.schema` verbatim, or throw if the API does not support structured outputs. If the vendor restricts JSON Schema syntax, export a pure, idempotent schema-fitting helper built on `fitSchema()` (plus the underlying transform function). A schema helper may relax unsupported bounds into descriptions or close objects, but must throw rather than producing a schema whose responses require rewriting on return.
- **Unknown request fields:** Ignore unrecognized fields on `request` for forward compatibility.

### 6. History Fidelity, `End` Chunks, and Helpers
- **Send history verbatim:** Never mutate, drop, or synthesize entries in `request.messages`, and forward every `native` part's `value` unchanged. Export an explicit `cleaned()` helper (built with `fitToolIds()` and `answerToolCalls()`, plus exported `fitsId`, `freshId`, and `notRun`) for callers that want vendor normalization.
- **`End` metadata:** Populate `reason`, `id`, `model`, `usage`, and `details.<provider>` (plain JSON, no `undefined`, excluding message content).
- **Usage normalization:** Report `usage` only when the API provides it (do not secretly enable vendor flags to fetch it). Include reasoning tokens inside `output` (and report them separately as `reasoning`), and include vendor-tool input tokens inside `input`.
- **Multi-vendor protocol providers:** If your provider implements a shared wire protocol served by multiple vendors (such as Chat Completions), do not hardcode a provider name—expose a factory like `named(vendorName)`. Preserve unknown vendor fields in `details`, widen TypeScript keys safely when `name` is typed as `string`, and document that one vendor accessed via two protocols needs two distinct names.

### 7. Stateless Across Calls {#stateless-across-calls}
- **Complete history per request:** Treat `request.messages` as the entire conversation for each call. Never persist or accumulate conversation history internally across calls; hidden history breaks `agent()` / `looping()` (which re-sends full history each turn), `fallback()` / `unlessRefused()` and retries, history branching or editing, and concurrent callers sharing one provider instance.
- **Stateful sessions belong outside `Provider`:** If your application wants a persisted delta-in runner (accepting only newly added messages), expose it with its own distinct signature—or keep it as a top-level harness loop (see [Freehand Agent Harness](/patterns/freehand/))—rather than disguising it behind `Provider`.
- **Stateful vendor APIs:** Surface server-side thread, interaction, or container IDs explicitly via `End.id` or `End.details.<provider>` on the way out and `request.settings` on the way back in. Never stash the last server ID in a closure variable inside the provider.
- **Transparent prefix caching:** Internal memoization mapping a verified message prefix to a server response ID is acceptable only if the provider checks an exact prefix match against `request.messages` and falls back to sending full history on any edit, branch, or retry, keeping behavior observationally stateless.
