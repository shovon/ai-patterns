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

## Core Types & Shapes (`@ai-patterns/conversation`)

### Provider Signatures (`Provider` vs. `Takes`)

Use `Provider<In, Out, E>` when `request.settings` is optional/untyped (such as test fakes or bound wrappers). Use `Takes<Req, Out, E>` when your provider requires vendor-typed `request.settings` and returns typed `End` details:

```ts
type MyRequest = Omit<Request<MyIn>, "settings"> & { settings: MySettings };
type MyEnd = End<{ readonly myVendor: MyEndDetails }>;
type MyProvider = Takes<MyRequest, MyOut, MyEnd>;
```

### `Request` Fields

| Field | Type | Contract |
| --- | --- | --- |
| `system` | `readonly TextPart[]` (optional) | Concatenate parts with `""` (no separator) when building a single system string. |
| `messages` | `readonly M[]` | Complete conversation history sent verbatim. |
| `tools` | `readonly ToolSpec[]` (optional) | Each entry has `{ name: string, description: string, schema: object, settings?: ByProvider }`. An empty array `[]` means the same as omitting `tools`. |
| `shape` | `ShapeSpec` (optional) | `{ schema: object, settings?: ByProvider }` for structured JSON output. |
| `settings` | vendor-typed (or `unknown`) | Unnamespaced vendor options for this provider. |
| `signal` | `AbortSignal` (optional) | Cooperative cancellation signal forwarded to the underlying SDK. |

### Messages & Parts

Messages use `from: "user" | "model" | "tool"` (not `role` or `"assistant"`) and `content: readonly Part[]`. Completed model messages carry optional `end`, `id`, `model`, `usage`, and `details` fields populated from the `End` chunk.

| Part `type` | Required / Key Fields | Streaming & Serialization Notes |
| --- | --- | --- |
| `"text"` | `text: string` | Streamable in chunks; suppress empty `""` deltas to avoid phantom empty text parts on tool-only turns. |
| `"reasoning"` | `text: string` | Streamable in chunks; skip when serializing outgoing requests. |
| `"tool_input"` | `id: string`, `name: string`, `text: string` | Streamable in chunks; carry `id` and `name` on every chunk (`text: ""` signals call start). Skip on outgoing requests. |
| `"tool_call"` | `id: string`, `name: string`, `input: unknown` | Yield whole immediately after its `tool_input` chunks. |
| `"tool_result"` | `id: string`, `content: readonly (TextPart \| FilePart)[]`, `error?: boolean` | Lives inside `from: "tool"` messages. Uses `error` (not `isError`) and has no `name` field. |
| `"file"` | `mediaType: string`, `bytes?: Uint8Array`, `url?: URL` | Yield whole; store vendor file IDs/metadata in `details.<provider>`. |
| `"source"` | `span?: number`, `inset?: number`, `url?: string`, `title?: string`, `quote?: string` | Yield whole immediately after the text it supports (`span` and `inset` in UTF-16 code units). |
| `"native"` | `provider: string`, `value: unknown` | Yield whole; forward only entries where `part.provider === name` unchanged and ignore other providers' entries. |
| `"end"` | `reason: Reason`, `id?`, `model?`, `usage?`, `details?` | Yield once at stream completion after trailing usage chunks arrive. |

Exported helpers in `@ai-patterns/conversation` include type guards (`isText`, `isReasoning`, `isToolCall`, `isToolInput`, `isSource`, `isToolResult`, `isNative`, `isEnd`), boundary validation (`parseMessages`), and history/schema helpers (`fitToolIds`, `answerToolCalls`, `fitSchema`, `supported`).

### `Reason` & `Usage` Mapping

| `Reason` | Meaning | Typical Vendor Mapping |
| --- | --- | --- |
| `"stop"` | Model finished its turn, **including turns that emit tool calls**. | `"stop"`, `"end_turn"`, `"tool_calls"`, `"tool_use"` |
| `"length"` | Hit token or context limit. | `"length"`, `"max_tokens"`, `"model_length"` |
| `"refusal"` | Blocked by safety/policy refusal. | `"content_filter"`, `"refusal"` |
| `"pause"` | Vendor paused mid-run; caller should resend history to continue. | `"pause_turn"` |
| `"unknown"` | Any other non-error terminal stop reason. | Unrecognized vendor string (preserve raw string in `details.<provider>`) |

`Usage` has `{ input: number, output: number, cacheRead?: number, cacheWrite?: number, reasoning?: number }`:
- `input` includes all tokens read by the model (including `cacheRead` and `cacheWrite`).
- `output` includes all tokens generated by the model (including `reasoning` tokens, which are also reported separately in `reasoning`).

## Provider Skeleton (`params` & `read`)

Splitting request serialization (`params`) from stream translation (`read`) lets you unit-test both halves without mocking HTTP. The runnable example below covers text, streamed tool calls, `tool_result` name lookup, `AbortSignal` cleanup, and `End` metadata:

<<< ./custom-provider.test.ts#skeleton

## Core Contract

### 1. Streaming, Laziness, and Cancellation

- **Lazy start:** Do not send any network request until the returned `AsyncIterable` is first iterated. Using an `async function*` generator enforces this automatically.
- **Early exit cleanup:** Abort or close the underlying API stream if the consumer breaks out of `for await` early (use `finally` with a local `AbortController` combined via `AbortSignal.any`, or iterate the vendor stream inside `for await`).
- **`AbortSignal` handling:** Forward `request.signal` to the vendor SDK. For SDKs that take `(body, options)` as two arguments, map `request.settings` to `body` and pass `{ signal }` in `options`. If the SDK does not abort reliably on every event, also check `signal.aborted` before yielding and throw `signal.reason`.
- **Errors vs. `End`:** Throw on request failure, stream failure, or an in-band error finish reason (such as `finish_reason: "error"`). Yield `End` only when the vendor reports turn completion—if a stream ends without a finish reason, return without yielding `End` (and without fabricating a `tool_call` from incomplete `tool_input`).
- **Trailing usage chunks:** Hold `End` until the vendor stream finishes iterating so trailing `usage`-only chunks (with empty `choices`) are included in `End.usage`.
- **Resumed stream integrity:** If a vendor allows resuming streams mid-turn but omits required headers (such as a tool call's `id` or `name`), reject streams that start mid-step with a clear error rather than emitting incomplete parts.

### 2. Chunk Granularity, Tool Calls, and Part Ordering

- **Streamed vs. whole parts:** Only `text`, `reasoning`, and `tool_input` parts may be yielded incrementally. Yield every other built-in part (`tool_call`, `file`, `source`, `native`, `end`) whole. Suppress empty `""` text deltas.
- **Custom incremental parts:** If your provider streams a custom part type in chunks, export a matching `Join` reducer beside the provider (see [Custom Streaming Part Types](/guide/streaming#custom-streaming-part-types-appendwith-collectwith)).
- **Tool inputs and tool calls:** Yield `tool_input` chunks consecutively for one call and yield the complete `tool_call` immediately after them (so `append()` replaces the chunks with the call). Never interleave `tool_input` chunks from two different calls—or emit another part such as `native` between a call's `tool_input` chunks and its `tool_call`—even if the vendor interleaves deltas or closes an earlier output item late; buffer until the active call closes.
- **Malformed tool input JSON & replay:** If the model produces invalid JSON or gets cut off, still yield the `tool_call` with the raw string as `input` so the caller can inspect or report the error. When re-serializing `ToolCall.input` on subsequent turns, forward `typeof input === "string"` verbatim and `JSON.stringify(input ?? {})` otherwise.
- **`ToolResult` serialization:** Skip `tool_input` and `reasoning` parts on outgoing requests. Because `ToolResult` has no `name` field, if your vendor API accepts or requires the tool's function name on tool messages, look it up from the matching `tool_call` by `id` and omit it if absent from history. If the vendor API has no `is_error` boolean on tool messages, send `ToolResult.content` verbatim without wrapping or inventing error text (callers such as `toolFailure()` encode failure details in `content`).
- **Vendor-defined tools:** Yield steps executed by the vendor as complete `native` parts (joining deltas yourself and verifying round-trip serialization against the vendor API). Yield vendor-defined tools that the *caller* executes (such as bash) as regular `tool_call` parts, recording any vendor subtype in `details.<provider>` and looking it up from the matching call when serializing its `ToolResult`. If the call is absent from history, send the result without fabricating fields.

### 3. Sources (`SourcePart`)

- **Position and `span`:** Yield each `source` part whole immediately after the text it supports, with `span` measured in UTF-16 code units (`string.length`). Store vendor-specific citation data (including byte offsets if the vendor counts in bytes) in `details.<provider>`.
- **Late or early vendor citations:** If the vendor emits a citation after additional text has been written, set `span` to reach back to the passage start and preserve exact coordinates in `details`. If the vendor emits a citation *before* its text, buffer it and flush right after the passage ends (splitting text there if needed).
- **Round-tripping:** Forward your own provider's sources back on the text returned by `supported()` (read from the original turn so omitted parts and foreign sources still delimit runs), without merging `TextPart` entries (which preserves per-part `settings`). Ignore other providers' sources.

### 4. Files, Settings, Validation, and Extension Fields (`settings` / `details`)

- **Extension namespaces only:** Store all provider-specific data under `settings.<provider>` (inputs addressed to your provider) or `details.<provider>` (outputs reported by your provider). Never add custom top-level fields to shared types.
- **Piece merging:** On incrementally streamed parts, `append()` merges `settings`/`details` across chunks with later chunks overriding earlier ones.
- **Explicit construction:** Always construct outgoing vendor payloads from known fields—never forward a part object wholesale. Ignore `settings` under other provider names, and check own properties (`Object.hasOwn`) so inherited keys like `__proto__` are never read.
- **Multiple `TextPart`s:** For plain text messages without per-part hints or citations, joining adjacent `TextPart`s with `""` or sending content blocks is a vendor choice; preserve separate blocks when per-part `settings` (such as cache breakpoints) or sources are attached.
- **File handling:** Read file `settings.<provider>` on message-level files (not inside tool results). If the model generates a file, yield a complete `FilePart` with vendor metadata in `details.<provider>` and round-trip both if supported; otherwise throw if a history contains a model-turn file your API cannot accept.
- **No fabricated values:** If your API requires metadata missing from a shared part (e.g., a file or shape name), read it from `settings.<provider>` and throw a descriptive error before sending if absent.
- **Refuse unsupported placements:** If your API cannot represent an input (e.g., a file inside a tool result), throw before sending—never relocate or silently drop content.
- **Validate runtime inputs with `${name}: ...` errors:** Histories and settings may come from deserialized or edited JSON. Validate `request.settings`, `request.system`, `request.tools`, `request.shape`, message objects, `content` arrays, and that every entry in a `"tool"` message is a `tool_result` with a `content` array, throwing a prefixed `${name}: ...` `Error` (where `name` is your provider identifier) rather than letting a raw `TypeError` leak.

### 5. Request Settings, Tools, and `shape`

- **Stateless constructor:** Accept only what is needed to reach the API (such as an SDK client). Read vendor options from `request.settings` (unnamespaced) and throw if required settings are missing. Never forward `request.settings` as a nested property.
- **Precedence:** Spread `request.settings` first, then apply `request.messages`, `request.system`, `request.tools`, and `request.shape` so settings cannot overwrite core request fields.
- **Tool merging:** Send vendor-defined tools from `request.settings.tools` before `request.tools`. If a user tool and a vendor tool share a name, send both and let the vendor report the conflict. Read per-tool `tool.settings.<provider>` (merging into the vendor tool object or inner `function` object as required by the API), then apply `name`, `description`, and `schema` afterward so tool settings cannot override them.
- **Structured outputs (`shape`):** Send `request.shape.schema` verbatim, or throw if the API does not support structured outputs. If the vendor restricts JSON Schema syntax, export a pure, idempotent schema-fitting helper built on `fitSchema()` (plus the underlying transform function). A schema helper may relax unsupported bounds into descriptions or close objects, but must throw rather than producing a schema whose responses require rewriting on return.
- **Unknown request fields:** Ignore unrecognized fields on `request` for forward compatibility.

### 6. History Fidelity, Message Ordering, `End` Chunks, and Helpers

- **Send history verbatim:** Never mutate, drop, or synthesize entries in `request.messages`. Forward **your own provider's** `native` parts (`part.provider === name`) with their `value` unchanged, and ignore other providers' `native` parts. Export an explicit `cleaned()` helper (built with `fitToolIds()` and `answerToolCalls()`, plus exported `fitsId`, `freshId`, and `notRun`) for callers that want vendor normalization.
- **Message ordering:** A caller's history may contain any sequence of `user`, `model`, and `tool` messages—for example, consecutive `user` turns, a `user` message directly after a `tool` message, or a trailing `model` turn. Forward `request.messages` in the exact order given and let the vendor API reject unsupported orderings (or throw a descriptive `${name}: ...` error before sending). Never fabricate synthetic turns (such as an empty `assistant` message between `tool` and `user`, which invents a turn nobody said and is rejected by strict APIs like Mistral). Document vendor-specific ordering restrictions in your provider guide.
- **`End` metadata:** Populate `reason`, `id`, `model`, `usage`, and `details.<provider>` (plain JSON, no `undefined`, excluding message content; typically includes the raw vendor finish reason and top-level response metadata such as `created` or `serviceTier`).
- **Usage normalization:** Report `usage` only when the API provides it (do not secretly enable vendor flags to fetch it). Include reasoning tokens inside `output` (and report them separately as `reasoning`), and include cached and vendor-tool input tokens inside `input`.
- **Multi-vendor protocol providers:** If your provider implements a shared wire protocol served by multiple vendors (such as Chat Completions), do not hardcode a provider name—expose a factory like `named(vendorName)` (optionally parameterized on vendor `Settings` types). Preserve unknown vendor fields in `details`, widen TypeScript keys safely when `name` is typed as `string`, and document that one vendor accessed via two protocols needs two distinct names.

### 7. Stateless Across Calls {#stateless-across-calls}

- **Complete history per request:** Treat `request.messages` as the entire conversation for each call. Never persist or accumulate conversation history internally across calls; hidden history breaks `agentLoop()` / `loop()` (which re-sends full history each turn), `fallback()` and retries, history branching or editing, and concurrent callers sharing one provider instance.
- **Stateful sessions belong outside `Provider`:** If your application wants a persisted delta-in runner (accepting only newly added messages), expose it with its own distinct signature—or keep it as a top-level harness loop (see [Freehand Agent Harness](/patterns/freehand/))—rather than disguising it behind `Provider`.
- **Stateful vendor APIs:** Surface server-side thread, interaction, or container IDs explicitly via `End.id` or `End.details.<provider>` on the way out and `request.settings` on the way back in. Never stash the last server ID in a closure variable inside the provider.
- **Transparent prefix caching:** Internal memoization mapping a verified message prefix to a server response ID is acceptable only if the provider checks an exact prefix match against `request.messages` and falls back to sending full history on any edit, branch, or retry, keeping behavior observationally stateless.
