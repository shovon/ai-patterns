# Settings & History Cleanup

Providers are stateless and pass both your `settings` and your `messages` to the vendor API without silent modifications. Shared configuration is bound with plain closures, and cross-vendor history compatibility is handled explicitly via each provider's `cleaned()` helper.

## Request Settings (`Request.settings`)

A provider is constructed with only a vendor SDK client. Per-call vendor options (including `model`) live on `request.settings`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/anthropic-provider";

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
- **Bind before composing:** Wrappers like `agent()` and `fallback()` accept a generic `Provider` that does not require `settings` on every call. Bind each provider's settings in a closure first (like `provider` above) before passing it into a wrapper or multi-vendor fallback.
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
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());

const tidyClaude = (request: AnthropicRequest) =>
  claude({ ...request, messages: cleaned(request.messages) });
```

### What `cleaned()` Guarantees

Each provider documents its exact cleanup steps (for example, Anthropic's `cleaned()` drops foreign `native` parts, drops resulting empty messages, inserts skipped-call results for unanswered tool calls, and rewrites invalid tool-call IDs). Every provider's `cleaned()` obeys these invariants:

- **Non-mutating:** Returns a new array (or the original reference if no changes were needed) and leaves your stored history intact.
- **Idempotent:** Calling `cleaned(cleaned(messages))` produces the same result as `cleaned(messages)`.
- **Composable from primitives:** Built from `answerToolCalls()` and `fitToolIds()` exported by `@ai-patterns/conversation`, paired with each provider's `notRun`, `fitsId`, and `freshId` exports. To apply only one step, call it directly (e.g., `answerToolCalls(messages, notRun)`).
- **Scoped for `named()` providers:** Providers created via `named("deepseek")` expose `named("deepseek").cleaned`, which preserves `"deepseek"` `native` parts and strips others.
- **Same pattern for custom transforms:** History trimming, windowing, or redaction follow the same shape—a pure function over `messages` placed in a closure in front of the provider.
