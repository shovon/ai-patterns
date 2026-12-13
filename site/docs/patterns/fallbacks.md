# Fallbacks & Multi-Vendor Routing

`fallback()` combines two `Provider` functions into one so a secondary provider handles requests when the primary provider throws before yielding any chunk.

`fallback` ships in `@ai-patterns/fallback`, and its full implementation appears below. Install the package or copy and modify the function directly. See [`@ai-patterns/fallback`](/packages/fallback) for the complete API reference and multi-vendor setup guide.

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

## Same-Provider Retries

`fallback()` calls `first` at most once and switches to a different provider. To retry the same provider after a backoff delay—while keeping per-attempt failures visible to `traced()`—disable SDK-internal retries (`maxRetries: 0` on the vendor client) and wrap the traced provider in a pre-chunk retry combinator:

<<< ./a-fallback.test.ts#retry

- **Pre-chunk retries only:** Just like `fallback()`, `retrying()` stops retrying once the provider has yielded any chunk so downstream consumers never receive duplicated output.
- **Cancellation-safe backoff:** Passing `request.signal` to `delay` (`setTimeout` from `node:timers/promises`) aborts pending backoff delays immediately.
- **Per-attempt observability:** Placing `traced()` *inside* `retrying()` records each transient failure (`failed`) and the eventual `finished` attempt separately instead of folding silent SDK backoffs into one slow span (see [Tracing Providers](/patterns/tracing#transport-and-wire-limitations)).

## Refusal Handling at the Call Site

A provider that declines a request does not throw—it finishes with an `End` chunk where `reason === "refusal"`. Checking `end === "refusal"` after `collect()` keeps buffering and side-effect trade-offs explicit at the call site instead of hiding full-stream buffering inside a provider combinator:

<<< ./a-fallback.test.ts#declined

> [!TIP]
> Anthropic supports server-side model fallbacks across Anthropic models without client-side buffering. See [Anthropic Betas & Options](/providers/anthropic/betas-and-options).

## Multi-Vendor Fallbacks

`fallback()` does not require `first` and `second` to share a vendor or output type: the returned provider accepts `R1 & R2` and yields `First | Second`, allowing setups such as Anthropic backed by OpenAI.

To combine two vendors safely:

1. Wrap each vendor provider in a closure that binds its vendor-specific `settings` internally so the shared caller request carries no conflicting settings.
2. Apply each vendor's history cleaner (`cleaned()`) inside its closure so each vendor receives only message parts it supports.

See [`@ai-patterns/fallback`](/packages/fallback) for a complete runnable multi-vendor example and compatibility details. For the broader design patterns behind `fallback()`, see [Combinators](/foundations/combinators) and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
