# @ai-patterns/observer

## 0.2.1

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/conversation@0.3.0

## 0.2.0

### Minor Changes

- 3e37240: Add coding-agent guidance and zero-discovery guardrails across all packages:
  
  - Ship version-locked `AGENTS.md` files inside every npm package tarball (`packages/*/package.json` `"files"`), including the canonical guide and focused `agents/` slices in `@ai-patterns/conversation`, plus 1-line discovery pointers in every package `README.md`.
  - Upgrade JSDoc with `@example` blocks and explicit anti-pattern warnings on core `@ai-patterns/conversation` and `@ai-patterns/agent-loop` exports so compiled `.d.ts` files guide agents automatically.
  - Make `SchemaError` messages in `@ai-patterns/conversation` self-correcting by listing the enforced JSON Schema keyword subset and recommending runner-side validation for extra constraints.

### Patch Changes

- Updated dependencies [3e37240]
  - @ai-patterns/conversation@0.2.0

## 0.1.0

### Minor Changes

- 9401b5f: Two packages are new. Each holds patterns that the site's pages teach, for once you know how they work. Each needs `@ai-patterns/conversation` and nothing else, and what either gives back is a provider.
  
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
- df1590e: Preserve typed `End` details on turns built by `collect()`, `collectWith()`, `append()`, and `appendWith()` (type-only change; no runtime behavior changes):
  
  - **`@ai-patterns/conversation`:** `End<D = ByProvider>`, `ModelMessage<P, D = ByProvider>`, `Reply<Out, D = ByProvider>`, `Takes<R, Out, E = End>`, and `Provider<In, Out, E = End>` now carry typed `End` details. `collect()`, `collectWith()`, `append()`, and `appendWith()` propagate the stream's `End` details onto returned `ModelMessage` turns while leaving plain providers and turns from storage typed as `ByProvider`.
  - **`@ai-patterns/provider-anthropic`, `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, `@ai-patterns/provider-chat-completions`:** Define each `*End` via `End<Under<Name, ...>>` and type `provider()` to yield its own `End`, matching `read()`. Paths such as `turn.details?.anthropic?.usage`, `turn.details?.openai?.usage`, `turn.details?.gemini?.status`, and `turn.details?.ollama?.unread` now typecheck directly on turns returned by `collect()`.
  - **`@ai-patterns/agent-loop`, `@ai-patterns/fallback`, `@ai-patterns/observer`, `@ai-patterns/spans`:** Preserve the wrapped provider's full chunk union (including typed `End`s) through `agentLoop()`, `agentWith()`, `loop()`, `loopWith()`, `fallback()`, `traced()`, `spans.provider()`, and `spans.scope()`.

### Patch Changes

- 7b48993: A request's `settings` are the provider's own, as they are. They are no longer kept under the provider's name.
  
  ```ts
  // Before
  claude({ messages, settings: { anthropic: { model: "claude-opus-5-5", max_tokens: 64000 } } });
  
  // Now
  claude({ messages, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
  ```
  
  The same holds for every provider, and for one made by `named`: `named("deepseek").provider(client)` takes `settings: { model, max_tokens }`.
  
  - **What to change:** wherever a request is written, take its settings out from under the name. Nothing else moves.
  - **What stays under a name:** everything in a history that more than one provider may read. A native part's `provider`, every `details`, a hint on a part, and the settings of a tool, a result and a shape are as they were. So one history still passes between vendors as it did.
  - **In the types,** `Request.settings` in `@ai-patterns/conversation` is `unknown`, and each provider's request type says the rest: `AnthropicRequest["settings"]` is `AnthropicSettings`.
  - **Two vendors behind one function are each bound first.** A fallback hands both the request it was given. So each provider is bound to its own settings with a closure, and the request carries none. The `fallback` README shows it, and `fallback` itself has not changed.
  
  What the caller now bears, where the name used to stand guard:
  
  - **Settings written for one vendor and given to another are sent.** Nothing on them says whose they are. Before, a request with nothing under a provider's name was refused before anything was sent. A request with no settings at all is still refused.
  - **Two vendors of one form share one type for their settings,** so Claude's given in place of DeepSeek's compiles.
  - **Two unbound providers of two vendors in one fallback are both handed the one `settings`,** secrets included. Bind each first.
  
  `@ai-patterns/fallback` and `@ai-patterns/observer` change in their READMEs alone. Both show a provider bound to its settings, and the observer's shows where a tracer goes to see what was asked.
- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [a0610fb]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
- Updated dependencies [642e8e4]
- Updated dependencies [a4f6213]
- Updated dependencies [df1590e]
  - @ai-patterns/conversation@0.1.0
