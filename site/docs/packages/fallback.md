# @ai-patterns/fallback

## Overview & Install

`@ai-patterns/fallback` combines two [`@ai-patterns/conversation`](/guide/) providers into a single provider that delegates to a backup when the primary provider cannot answer.

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

A provider can fail to answer in two ways: it can throw an error, or it can complete a turn with `end.reason === "refusal"`. `@ai-patterns/fallback` provides one function for each case:

- **`fallback(first, second)`:** Streams `first`, falling back to `second` if `first` throws before yielding any chunk.
- **`unlessRefused(first, second)`:** Buffers `first`, falling back to `second` if `first` ends with `reason === "refusal"`.

Core design properties:

- **Composable providers:** `first` and `second` can be models, agents, bound closures, or other fallbacks—from the same vendor or [across vendors](#multi-vendor-fallbacks).
- **Stateless:** Every request starts with `first`; no failure state is remembered between calls.
- **Vendor-agnostic:** The request is forwarded untouched to whichever provider runs.
- **No options object:** Both functions follow the fixed rules in [Behavioral Rules & Limits](#behavioral-rules-limits). For custom retry policies or error filtering, copy and adapt the short implementations in [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks).

## Error Fallback (`fallback`)

`fallback(first, second)` streams chunks directly from `first` and switches to `second` only if `first` throws before yielding its first chunk and `request.signal` is not aborted.

```ts
export const fallback: <
  R1 extends { signal?: AbortSignal },
  R2,
  First extends Part,
  Second extends Part,
>(
  first: Takes<R1, First>,
  second: Takes<R2, Second>,
) => Takes<R1 & R2, First | Second>;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { text, textPart, user } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";

const claude = anthropic(new Anthropic());

const primary = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const backup = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-sonnet-5-5", max_tokens: 64000 },
  });

const steady = fallback(primary, backup);

const answer = await text(
  steady({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

Key rules:

- **No rollback after streaming starts:** Once `first` has yielded a chunk, it has already been delivered to the consumer. Any subsequent error from `first` is rethrown rather than falling back to `second`.
- **Respects cancellation:** If `request.signal?.aborted` is true when `first` throws, `fallback()` rethrows immediately without invoking `second`.
- **Chain N providers with `reduce`:** Because `fallback()` returns a provider, any ordered list of providers folds into a single fallback chain:

```ts
import type { Part, Takes } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";

const chain = <R extends { signal?: AbortSignal }, Out extends Part>(
  providers: readonly [Takes<R, Out>, ...Takes<R, Out>[]],
): Takes<R, Out> => providers.reduce(fallback);
```

## Refusal Fallback (`unlessRefused`)

`unlessRefused(first, second)` runs `first` to completion and falls back to `second` if the final chunk from `first` is an `End` with `reason === "refusal"`.

```ts
export const unlessRefused: <R1, R2, First extends Part, Second extends Part>(
  first: Takes<R1, First>,
  second: Takes<R2, Second>,
) => Takes<R1 & R2, First | Second>;
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { text, textPart, user } from "@ai-patterns/conversation";
import { unlessRefused } from "@ai-patterns/fallback";

const claude = anthropic(new Anthropic());

const primary = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const backup = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-sonnet-5-5", max_tokens: 64000 },
  });

const careful = unlessRefused(primary, backup);

const answer = await text(
  careful({ messages: [user(textPart("Summarize this security advisory."))] }),
);
```

Key rules:

- **Full buffering while `first` runs:** Because a refusal is only known when the turn ends, `unlessRefused()` buffers every chunk from `first` and yields nothing until `first` finishes.
- **Exact replay on non-refusal:** When `first` ends with any reason other than `"refusal"` (or with no `End` chunk), `unlessRefused()` yields all buffered chunks in their original order.
- **Server-side alternative on Anthropic:** Anthropic supports server-side model fallbacks without client-side buffering across its own models. See [Anthropic Betas, Request Options & Headers](/providers/anthropic/betas-and-options).

## Combining Both

Nest `unlessRefused()` inside `fallback()` to fall back to `second` when `first` either throws or declines with `"refusal"`:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { fallback, unlessRefused } from "@ai-patterns/fallback";

const claude = anthropic(new Anthropic());

const primary = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const backup = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    settings: { model: "claude-sonnet-5-5", max_tokens: 64000 },
  });

const resilient = fallback(unlessRefused(primary, backup), backup);
```

Because `unlessRefused()` yields no chunks to `fallback()` until `primary` completes, any error thrown by `primary` (including mid-stream errors, provided `request.signal` is not aborted) reaches `fallback()` before a chunk is emitted and triggers `backup`.

For additional runnable composition patterns, see [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks).

## Multi-Vendor Fallbacks

`fallback()` and `unlessRefused()` accept providers with different request and part types, so one vendor's model can back up another's. Wrap each vendor provider in a closure that binds its vendor-specific `settings` and runs its own `cleaned()` helper on `request.messages` before composing them:

```ts
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import {
  anthropic,
  cleaned as forClaude,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  openai,
  cleaned as forGpt,
  type OpenAIRequest,
} from "@ai-patterns/provider-openai";
import { fallback, unlessRefused } from "@ai-patterns/fallback";

const claude = anthropic(new Anthropic());
const gpt = openai(new OpenAI());

// Bind each vendor's settings and history cleanup inside its own closure.
const opus = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    messages: forClaude(request.messages),
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });

const gpt55 = (request: Omit<OpenAIRequest, "settings">) =>
  gpt({
    ...request,
    messages: forGpt(request.messages),
    settings: { model: "gpt-5.5" },
  });

// Use Claude first; fall back to GPT on error or refusal.
const either = fallback(unlessRefused(opus, gpt55), gpt55);

const answer = await text(
  either({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

Placement rules for cross-vendor composition:

- **Per-vendor transforms go inside each branch:** Put `settings` binding and vendor-specific `cleaned()` around each vendor provider *before* passing them to `fallback()` or `unlessRefused()`. Placing one vendor's `cleaned()` outside the fallback would strip parts needed by the other vendor.
- **Shared multi-vendor history works automatically:** Fold the stream into a single history and pass that history back into `either` on subsequent turns. Each vendor's `cleaned()` drops parts only the other vendor understands.
- **Vendor-agnostic transforms go outside the fallback:** Operations that do not depend on a vendor (such as truncating long histories) can wrap the combined provider.

### Omitting Vendor History Cleanup (`cleaned`)

Without per-vendor `cleaned()` calls, turns generated by one vendor are forwarded raw to the other vendor on later turns:

- **Cross-vendor `native` parts:** Vendor-specific `native` parts (such as preserved reasoning items) may be rejected by the other vendor, or silently ignored by vendors that skip unknown parts.
- **Vendor-specific IDs:** Message or tool-call IDs minted by one vendor may be rejected by the other.
- **Unanswered tool calls:** Pending tool calls without results are rejected by both vendors, just as in single-vendor usage.

Each rejection surfaces as the target vendor's own API error. See [Settings & History Cleanup](/guide/settings-and-history).

### Schema Compatibility (`fitted` for Structured Outputs)

Providers send `request.shape.schema` as written, and vendors enforce different JSON Schema subsets. For example, OpenAI accepts numeric bounds such as `maximum`, whereas Anthropic rejects them. Apply `fitted()` from `@ai-patterns/provider-anthropic` inside the Anthropic wrapper so each vendor receives a compatible schema:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  cleaned as forClaude,
  fitted,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    shape: request.shape && {
      ...request.shape,
      schema: fitted(request.shape.schema),
    },
    messages: forClaude(request.messages),
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });
```

- **Original schema stays intact:** GPT still receives the unmodified schema with its bounds, and `parse()` validates against the original schema regardless of which vendor answered.
- **Closed schemas without bounds need no fitting:** Schemas with `additionalProperties: false` and no unsupported bounds work as-is on both vendors.
- **Silent fallback hazard:** If `fitted()` is omitted when sending a schema containing `maximum`, Anthropic rejects the request with HTTP 400 before yielding any chunk. `fallback()` catches that pre-chunk error and silently routes every call to GPT—only tracing exposes that Claude never answered. See [Anthropic Tools, Caching & Compatibility](/providers/anthropic/tools-and-compatibility).

### Unbound Cross-Vendor Providers Hazard

Passing two unbound providers from different vendors directly into `fallback(claude, gpt)` compiles whenever a request's `settings` satisfies both types, but causes severe runtime bugs:

- **Wrong parameters and leaked secrets:** `fallback()` forwards the exact same `request.settings` object to both providers. Vendor-specific fields—including secrets such as `authorization_token` inside Anthropic's `mcp_servers`—are forwarded to the second vendor.
- **Silent or misleading errors:** Sending Claude settings causes OpenAI to throw on unknown parameters (such as `max_tokens`). Sending GPT settings causes Anthropic to reject the model name before yielding, silently falling back to GPT on every request.

`fallback()` does not guard against unbound cross-vendor settings; always bind each vendor's settings in a closure first. (Two clients of the *same* vendor can safely share request-level `settings`.)

### Tracing a Bound Provider

Wrapping a bound provider (`opus`) with `traced()` from [`@ai-patterns/observer`](/packages/observer) only shows requests without `settings`. Wrap the raw vendor provider (`claude`) with `traced()` *before* binding its settings:

```ts
import Anthropic from "@anthropic-ai/sdk";
import {
  anthropic,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { traced } from "@ai-patterns/observer";

const claude = anthropic(new Anthropic());
const watchedClaude = traced(claude, (seen) => {
  if (seen.type === "failed") {
    console.error("Claude failed:", seen.error);
  }
});

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  watchedClaude({
    ...request,
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });
```

### Live API Verification Notes

<details>
<summary>Empirical live-API runs against Anthropic and OpenAI (2026-12-04 to 2026-12-06)</summary>

Tested with `claude-haiku-5-5` as primary and `gpt-5.4-mini` as secondary, each bound to its own `settings` with its own `cleaned()` helper and observed via `traced()` inside each binding closure (first verified on 2026-12-04, re-verified on 2026-12-05):

| Scenario | Observed Result |
|---|---|
| Claude answered | Claude's reply streamed; GPT was not called |
| Claude failed before first chunk | GPT was called and its reply streamed |
| Both failed | GPT's error was thrown |
| Request aborted before send and mid-stream | Abort error was thrown; GPT was not called |
| Primary declined with `refusal` | Secondary answered and nothing from primary was yielded (observed with `gpt-4.1-mini` primary and Claude secondary; none of three tested Claude models emitted `end.reason === "refusal"`) |
| Multi-turn conversation across a failure | GPT turn with preserved reasoning followed by Claude turn, and Claude turn followed by GPT turn; both continued cleanly |
| Agent backed by the fallback | Claude emitted two tool calls and then failed on the next turn; GPT answered from those calls and tool results |

Additional negative-path checks:

- **Omitted `cleaned()` (2026-12-05):** Sending a GPT turn containing preserved reasoning directly to Claude failed with `"Input tag 'reasoning' found using 'type' does not match any of the expected tags"`. With `cleaned()` inside the Anthropic wrapper, Claude accepted the history and continued. The reverse direction did not fail because Claude produced no thinking blocks in that turn.
- **Omitted `fitted()` (2026-12-06):** With a `maximum` bound in `request.shape.schema`, Claude answered when `fitted()` was applied; without `fitted()`, Anthropic returned HTTP 400 and `fallback()` silently routed the request to GPT.
- **Unbound settings (2026-12-05):** Passing Claude settings to `fallback(claude, gpt)` when Claude failed caused OpenAI to reject `claude-haiku-5-5` with `"Unknown parameter: 'max_tokens'"`. Passing GPT settings caused Anthropic to reject `gpt-5.4-mini` and silently fall back to GPT without notifying the caller.

</details>

## Behavioral Rules & Limits

### Decision Matrix

| Scenario | `fallback(first, second)` | `unlessRefused(first, second)` |
|---|---|---|
| **When `second` is called** | `first` threw before yielding any chunk and `request.signal?.aborted` is false | Last chunk from `first` is an `End` with `reason === "refusal"` |
| **Request passed to `second`** | Original `request` unchanged | Original `request` unchanged |
| **Output from `first`** | Streamed chunk-by-chunk as it arrives | Buffered until `first` completes; then all chunks or none |
| **`first` throws after yielding at least one chunk** | Rethrows `first`'s error | Rethrows `first`'s error (no chunks were yielded) |
| **`first` throws before yielding any chunk** | Calls `second` (unless aborted) | Rethrows `first`'s error |
| **Disposition of `first`'s error on fallback** | Discarded | — |
| **`second` throws** | Rethrows `second`'s error | Rethrows `second`'s error |
| **`first` ends with zero chunks** | Completes empty; `second` is not called | Completes empty; `second` is not called |
| **Earlier `refusal` followed by more chunks** | — | Preserved; only the final chunk is checked |

Two details worth noting:

- **Inspecting discarded errors:** `fallback()` swallows `first`'s pre-chunk error when switching to `second`. To log or inspect why `second` was invoked, wrap `first` with `traced()` from [`@ai-patterns/observer`](/packages/observer).
- **Last-chunk-only check in `unlessRefused()`:** Only the final chunk of `first`'s stream is inspected. A stream that ends on a `ToolResult` or has no `End` chunk is yielded as-is.

### Limits

- **No error classification:** `fallback()` does not inspect why `first` failed. Request-level errors (such as a prompt exceeding the context window) are forwarded unchanged to `second` and may fail there as well.
- **Compatible request shape required:** Both providers must accept the same `request`. For cross-vendor fallbacks, bind vendor-specific `settings` (along with `cleaned()` and `fitted()` when needed) inside each provider closure before composing them.
- **No retries or backoff:** `first` is invoked at most once per request. Retrying the same provider after a delay requires a separate wrapper function (see [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks)).

## Invariants

Four invariants are verified by the package test suite (covering providers that answer, fail immediately, and fail mid-stream):

1. **Healthy primary pass-through:** When `first` succeeds, `fallback(first, second)` yields `first`'s exact chunks one-for-one and never invokes `second`. Likewise, `unlessRefused(first, second)` yields `first`'s exact chunks and never invokes `second` when `first` does not end with `reason === "refusal"`.
2. **Immediate failure identity:** When `first` always throws before yielding any chunk, `fallback(first, second)` produces the exact same stream as `second`.
3. **Heterogeneous provider composition:** Given `Takes<R1, First>` and `Takes<R2, Second>`, both `fallback()` and `unlessRefused()` return `Takes<R1 & R2, First | Second>`, accepting requests compatible with both providers and yielding parts from either.
4. **Associativity of `fallback()`:** `fallback(fallback(a, b), c)` behaves identically to `fallback(a, fallback(b, c))`, so only the order of providers in a chain matters.
