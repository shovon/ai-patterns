---
"@ai-patterns/observer": minor
"@ai-patterns/fallback": minor
---

Two packages are new. Each holds patterns that the site's pages teach, for once you know how they work. Each needs `@ai-patterns/conversation` and nothing else, and what either gives back is a provider.

`@ai-patterns/observer` provides non-invasive provider tracing (`traced`).

```ts
import { traced } from "@ai-patterns/observer";

// Everything that happens to one provider, handed to a function of yours.
const watched = traced(model, (seen) => {
  if (seen.type === "failed") console.log(seen.error);
});
```

- `traced(provider, see)` hands `see` plain values (`Seen`): what was asked, each chunk, and how the run ended (`finished`, `failed`, or `left`). It decides no wording and never alters the provider's request or stream.

`@ai-patterns/fallback` provides automatic failover on pre-chunk errors (`fallback`).

```ts
import { fallback } from "@ai-patterns/fallback";

const steady = fallback(first, second);
```

- `fallback(first, second)` streams `first`, or switches to `second` if `first` throws before yielding any chunk. A cancelled request (`request.signal?.aborted`) is not retried.
- The two providers need not share a vendor or output type: bind each vendor's settings and history cleaner first, and the combined provider yields parts from either.
