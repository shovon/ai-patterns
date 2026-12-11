# Fallbacks & Multi-Vendor Routing

A fallback combines two `Provider` functions into one so a secondary provider handles requests the primary cannot fulfill. Error fallbacks (`fallback()`) and refusal fallbacks (`unlessRefused()`) use different streaming strategies because transport errors throw before output begins, whereas refusals appear only in the terminal `End` chunk.

Both functions ship in `@ai-patterns/fallback`, and their full implementations appear below. Install the package or copy and modify the functions directly. See [`@ai-patterns/fallback`](/packages/fallback) for the complete API reference and multi-vendor setup guide.

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

## Error Fallback (`fallback`)

`fallback(first, second)` streams from `first` and switches to `second` if `first` throws before yielding any chunk:

<<< ../../../packages/fallback/fallback.ts#fallback

Behavioral rules for `fallback()`:

- **Pre-chunk switch only:** Once `first` yields any chunk, downstream consumers have already observed it, so any subsequent error is rethrown instead of switching to `second`.
- **Respects cancellation:** If `request.signal?.aborted` is `true`, `fallback()` rethrows immediately and does not invoke `second`.
- **Silent primary error:** When `fallback()` switches to `second`, the error from `first` is discarded. Wrap `first` with [`traced()`](/patterns/tracing) to record primary failures.

Because `fallback()` returns a `Provider`, chain multiple providers with `Array.prototype.reduce()`:

<<< ./a-fallback.test.ts#ask

## Refusal Fallback (`unlessRefused`)

A provider that refuses a request does not throw—it finishes with an `End` chunk where `reason === "refusal"`. Because that reason is only known after the turn completes, `unlessRefused(first, second)` buffers `first`'s stream until it closes:

<<< ../../../packages/fallback/unless-refused.ts#unless-refused

Behavioral rules for `unlessRefused()`:

- **Buffered streaming:** Nothing from `first` yields until `first`'s stream finishes, trading first-token latency for the ability to discard a refused turn.
- **Lossless replay:** If `first` does not end with `reason === "refusal"`, `unlessRefused()` yields the exact buffered chunks from `first`.
- **Final turn only:** Only the last chunk of `first`'s stream is checked. If a multi-turn agent recovers from an earlier refusal and finishes normally, its output is kept.

<<< ./a-fallback.test.ts#declined

> [!TIP]
> Anthropic supports server-side model fallbacks across Anthropic models without client-side buffering. See [Anthropic Betas & Options](/providers/anthropic/betas-and-options).

## Combining Error and Refusal Fallbacks

Compose `fallback()` and `unlessRefused()` to fall back to `second` when `first` either throws before streaming or ends with `refusal`:

<<< ./a-fallback.test.ts#both

## Multi-Vendor Fallbacks

Neither `fallback()` nor `unlessRefused()` requires `first` and `second` to share a vendor or output type: the returned provider accepts `R1 & R2` and yields `First | Second`, allowing setups such as Anthropic backed by OpenAI.

To combine two vendors safely:

1. Wrap each vendor provider in a closure that binds its vendor-specific `settings` internally so the shared caller request carries no conflicting settings.
2. Apply each vendor's history cleaner (`cleaned()`) inside its closure so each vendor receives only message parts it supports.

See [`@ai-patterns/fallback`](/packages/fallback) for a complete runnable multi-vendor example and compatibility details. For the broader design patterns behind `fallback()` and `unlessRefused()`, see [Combinators](/foundations/combinators) and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
