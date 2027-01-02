# Settings & History Cleanup

Providers are stateless and pass both your `settings` and your `messages` to the vendor API without silent modifications. Shared configuration is bound with plain closures, and cross-vendor history compatibility is handled explicitly via each provider's `cleaned()` helper.

## Request Settings (`Request.settings`)

A provider is constructed with only a vendor SDK client. Per-call vendor options (including `model`) live on `request.settings`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const opus = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  output_config: { effort: "high" },
} satisfies AnthropicSettings;

// 1. Bind default settings for reuse across calls
const provider = (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: opus });

// 2. Override fields for a single call
const title = await text(
  claude({
    messages: [user(textPart("Give this conversation a title."))],
    settings: { ...opus, output_config: { effort: "low" }, stop_sequences: ["\n"] },
  }),
);

// 3. Parameterize a frequently varied setting
const withEffort = (effort: "low" | "medium" | "high") => (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: { ...opus, output_config: { effort } } });
```

### Settings Rules

- **Direct SDK types:** Each provider's `Settings` type wraps the underlying vendor SDK's request options (minus fields managed by `Request`: `messages`, `system`, user-defined `tools`, and `shape`), so newly released vendor features work as soon as you upgrade the SDK.
- **Required when needed:** If a vendor requires parameters like `model`, passing no `settings` throws before sending a request.
- **Unnamespaced on `Request`:** Unlike part/tool `settings` (which are namespaced under `{ anthropic: ... }`), `Request.settings` is addressed to a single provider and is not wrapped in a vendor key. Sending one vendor's settings to another vendor forwards them untouched.
- **Bind before composing:** Wrappers like `agentLoop()` and `fallback()` accept a generic `Provider` that does not require `settings` on every call. Bind each provider's settings in a closure first (like `provider` above) before passing it into a wrapper or multi-vendor fallback.
- **SDK call options are separate:** Transport options such as timeouts, custom HTTP headers, and retries are SDK call options rather than model settings (see [Per-Request Timeouts, Retries & Headers](/providers/anthropic/betas-and-options#per-request-timeouts-retries-headers)).

## History Cleanup (`cleaned`)

Providers send `request.messages` verbatim—never adding, removing, or rewriting entries. Because a portable conversation history can contain items that a specific vendor rejects, sending raw histories across providers or after interrupted runs can trigger vendor errors:

| History state | Behavior when sent unmodified |
| --- | --- |
| Unanswered tool call (from a `"length"` cutoff or skipped call) | Rejected by Anthropic and OpenAI |
| Foreign tool-call ID format | Rejected by vendors with strict ID patterns |
| Another provider's `NativePart` (e.g., after a [multi-vendor fallback](/packages/fallback#multi-vendor-fallbacks)) | Sent as-is; vendors may reject or silently ignore unknown blocks |
| Empty model turn (e.g., contained only `reasoning` parts) | Rejected by Anthropic |

To normalize a history for a specific vendor, wrap the provider with that package's `cleaned()` helper:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const tidyClaude = (request: AnthropicRequest) =>
  claude({ ...request, messages: cleaned(request.messages) });
```

### What `cleaned()` Guarantees

Each provider documents its exact cleanup steps (for example, Anthropic's `cleaned()` drops foreign `native` parts, drops resulting empty messages, inserts skipped-call results for unanswered tool calls, and rewrites invalid tool-call IDs). Every provider's `cleaned()` obeys these invariants:

- **Non-mutating:** Returns a new array (or the original reference if no changes were needed) and leaves your stored history intact.
- **Idempotent:** Calling `cleaned(cleaned(messages))` produces the same result as `cleaned(messages)`.
- **Composable from primitives:** Built from `answerToolCalls()` and `fitToolIds()` exported by `@ai-patterns/conversation`, paired with each provider's `notRun`, `fitsId`, and `freshId` exports. To apply only one step, call it directly (e.g., `answerToolCalls(messages, notRun)`—or see [Ephemeral Side Questions (`answerToolCalls`)](/guide/pending-tool-calls#ephemeral-side-questions-answertoolcalls) for asking clarifying questions on a throwaway copy while paused on approval).
- **Scoped for `named()` providers (name the dialect, never the model):** Providers created via `named("deepseek")` expose `named("deepseek").cleaned`, which preserves `"deepseek"` `native` parts and strips others. A provider name identifies the API wire dialect and endpoint boundary, never the underlying model: even when the exact same model (such as Cohere's Command A+) answers behind two dialects—for example, OpenRouter's Responses API and OpenRouter's Anthropic Messages API, or OpenRouter and Cohere's Compatibility API—each dialect emits wire-specific `native` parts that the other rejects. Assign a distinct `named()` key per dialect/endpoint and apply `cleaned()` when crossing between them.
- **Same pattern for custom transforms:** History trimming, windowing, or redaction follow the same shape—a pure function over `messages` placed in a closure in front of the provider.

## Stripping Vendor & Display Data (`stripped`)

While each provider's `cleaned()` keeps that provider's own `native` parts and response metadata, `stripped()` in `@ai-patterns/conversation` removes all vendor-specific, display-only, and turn-metadata fields using only structural checks (no vendor names). Use `stripped()` when serializing a compact history to disk, exposing an editable transcript to a human or model, or discarding all vendor state before handing a conversation to another system:

```ts
import { stripped, textPart, user, type AnyMessage } from "@ai-patterns/conversation";

const history: AnyMessage[] = [
  {
    ...user(textPart("Check the build.")),
    settings: { anthropic: { cache_control: { type: "ephemeral" } } },
  },
  {
    from: "model",
    content: [
      { type: "reasoning", text: "Inspecting logs..." },
      { type: "native", provider: "anthropic", value: { type: "thinking", signature: "..." } },
      textPart("The build passed."),
    ],
    end: "stop",
    usage: { input: 120, output: 14 },
    id: "msg_01",
    model: "claude-opus-5-5",
    details: { anthropic: { stop_reason: "end_turn" } },
  },
];

const compact = stripped(history);
// [
//   { from: "user", content: [{ type: "text", text: "Check the build." }] },
//   { from: "model", content: [{ type: "text", text: "The build passed." }] },
// ]
```

### What `stripped()` Removes and Guarantees

| Field or part | Behavior in `stripped(messages)` |
| --- | --- |
| `NativePart` (`isNative`), `ReasoningPart` (`isReasoning`), `ToolInputPart` (`isToolInput`) | Dropped from `content` |
| Shared parts (`text`, `file`, `tool_call`, `tool_result`, `source`) | Preserved in order (including valid `tool_result` entries with empty `content: []`) |
| `details` and `settings` | Removed from every message, part, and nested `tool_result.content` part |
| `usage`, `id`, `model`, `end` on `ModelMessage` | Removed |
| Messages with empty `content` after stripping | Dropped |

- **Non-mutating and reference-preserving:** Returns a new array without mutating `messages`, reuses unchanged message and part references, and returns `messages` unchanged by reference when nothing needed removal.
- **Idempotent:** Calling `stripped(stripped(messages))` returns the same reference and content as `stripped(messages)`.
- **Vendor-blind by design:** `stripped()` never inspects `NativePart.provider` or `details`/`settings` keys. When you need to keep one provider's own `native` parts (such as Anthropic thinking blocks across turns), use that provider's `cleaned()` instead of `stripped()`.

## Boundary Parsing & Validation (`parseMessages`)

When loading conversation history from outside memory—disk files, SQLite or Postgres rows, HTTP request bodies, or a history-compaction/editing step—validate the untrusted JSON at the boundary with `parseMessages()` from `@ai-patterns/conversation`:

```ts
import { readFileSync } from "node:fs";
import { parseMessages, type AnyMessage } from "@ai-patterns/conversation";

const raw: unknown = JSON.parse(readFileSync("transcript.json", "utf8"));
const history: AnyMessage[] = parseMessages(raw);
```

`parseMessages(value)` checks structural invariants of `@ai-patterns/conversation` without requiring any vendor SDK or imposing storage or recovery policies:

| Check | What `parseMessages()` enforces |
| --- | --- |
| Message envelope | `value` is an array of objects with `from: "user" \| "model" \| "tool"`, array `content`, and valid optional `end`, `usage`, `id`, `model`, `settings`, and `details`. |
| Built-in `Part` shapes | Validates `text`, `reasoning`, `file`, `tool_call`, `tool_input`, `source`, `tool_result`, and `native` fields, rejects duplicate `tool_call.id`s within one turn, and enforces role placement (for example, no `tool_result` or `end` inside `"user"`/`"model"` turns). |
| Open extensibility | Custom `Part` types (`{ type: string }`) and extra fields on `Message`/`Part` remain allowed. |
| `"tool"` message rules | Must contain at least one `tool_result`, every part must be a valid `tool_result` (containing only `text` or `file` parts), and the message must immediately follow a `"model"` turn. |
| Bidirectional tool pairing | Every `tool_result.id` must match a distinct `tool_call.id` in the preceding `"model"` turn (no orphans or duplicates). Every mid-history `"model"` turn with `tool_call` parts must be immediately followed by a `"tool"` message answering all of them; trailing pending calls (on a final `"model"` turn or partially answered final `"tool"` message) stay valid for [`pendingToolCalls()`](/guide/pending-tool-calls). |

- **Non-mutating and zero-copy on success:** Returns `value` as `AnyMessage[]` without cloning when valid, or throws a descriptive `Error` pinpointing the failing index and violation.
- **Detection only, never recovery:** Callers choose how to handle invalid histories—return HTTP `400`, fall back to `answerToolCalls()`, shift a compaction cut point, or revert an edited transcript (see [Freehand: Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing)).

## Storage Projection & Native Restoration (`stripForStorage` & `restoreNative`)

When persisting transcripts to disk or exposing them for external/model compaction, vendor-opaque `NativePart` blocks, `ReasoningPart` blocks, and `tool_call.details` add noise and can break cross-vendor portability—yet dropping Anthropic thinking signatures or Gemini thought signatures after the last `"user"` message causes HTTP `400` rejections on subsequent turns in the same run.

`@ai-patterns/conversation` exports two paired helpers for that boundary:

- **`stripForStorage(messages)`** — Returns a clean, storage-safe projection of `messages` with `reasoning` parts, `native` parts, and `tool_call.details` removed from `"model"` messages (dropping any model turn left empty).
- **`restoreNative(edited, live)`** — Re-attaches provider-opaque `native` blocks and `tool_call.details` from `live` onto matching `"model"` turns after the last `"user"` message in `edited` (matched by non-empty `tool_call.id` sequence). Matched post-last-user tool-calling turns whose stripped content is unchanged are restored verbatim (turns without `tool_call` parts are left unchanged).

Pair `stripForStorage()` + `restoreNative()` with `parseMessages()` and [`withRollback()`](/packages/resilience#history-rewrite-rollback-withrollback-isrevertable) whenever a session supports disk editing or compaction rewrites.
