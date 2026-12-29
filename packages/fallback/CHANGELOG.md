# @ai-patterns/fallback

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

- cfa3496: A provider sends the history it is given. Where one changed a history so that a vendor would take it, it has stopped, and the change is a helper that the caller applies: `cleaned`.
  
  ```ts
  import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/provider-anthropic";
  
  const claude = anthropic(new Anthropic());
  
  // Before: the provider did this without a word.
  // Now: say so, with a function of your own. It is still a provider.
  const tidy = (request: AnthropicRequest) =>
    claude({ ...request, messages: cleaned(request.messages) });
  ```
  
  What a provider did to a history, and no longer does:
  
  | | Anthropic | OpenAI | Chat Completions |
  |---|---|---|---|
  | Gave a call with no result one that says it was not run | Yes | Yes | Yes |
  | Replaced an id the vendor would refuse | Yes | Yes | Never did |
  | Left out another provider's `native` part | Yes | Yes | It sends none, its own included: its form has no place for one |
  | Left out a turn with nothing to send | Yes | A turn is a list of items, so there was nothing to do | Yes |
  
  Each of these is now what `cleaned` does, and the provider sends the history as it is: a call with no result goes with none, an id goes as it is, a `native` part's value goes as it came under any name, and an empty turn goes empty.
  
  - **`cleaned` is exported from `@ai-patterns/provider-anthropic` and `@ai-patterns/provider-openai`,** and is one of the things `named(name)` gives, in all three packages. Under a name, it keeps that name's `native` parts.
  - **It gives back a copy and leaves the history as it was.** A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
  - **Its pieces are exported too:** `notRun`, the result for a call that was never answered, from all three, and `fitsId` and `freshId`, a vendor's rule for an id and an id that fits, from the first two. With `answerToolCalls` and `fitToolIds`, one change and not the others is a line.
  - **Behind a fallback, each vendor's cleaning goes before its own provider.** The `fallback` README shows it, and `fallback` itself has not changed.
  
  What the caller now bears. Each of these worked with no word from the caller, and now needs `cleaned`, or meets the vendor's own error:
  
  - **A history that holds a call with no result,** from a turn that was cut off or a call the caller did not run. Anthropic and OpenAI refuse it.
  - **A history that holds another vendor's ids.** A vendor refuses one that does not fit its rule.
  - **A history that holds another vendor's turn,** as it does behind a fallback of two vendors. That vendor's `native` parts are sent. Run against both APIs: Anthropic refused OpenAI's reasoning item, by name.
  - **A history that holds a turn with nothing to send.** Anthropic refuses an empty turn.
  
  What a provider still does follows from the two forms, the library's and the vendor's, and has not changed: text in a row is joined, `reasoning` and `tool_input` parts are not sent, hints and `details` under another name are not read, and what was refused before anything is sent is still refused.
- 885b12d: The Anthropic provider sends a `shape`'s schema as it was written. Where it changed the schema so that Anthropic would take it, it has stopped, and the change is a helper that the caller applies: `fitted`.
  
  ```ts
  import { anthropic, fitted } from "@ai-patterns/provider-anthropic";
  
  // Before: the provider did this without a word.
  // Now: say so.
  const reply = claude({ messages, shape: { schema: fitted(person) }, settings });
  
  // The answer is checked against the schema as written, as before.
  const answer = parse(person, JSON.parse(await text(reply)));
  ```
  
  What the provider did to a schema, and no longer does:
  
  - **Took out `minimum`, `maximum`, `minLength`, `maxLength`, `maxItems` and a `minItems` above 1,** and said each in the schema's description: "Must be 40 or fewer characters long."
  - **Closed every object** with `additionalProperties: false`.
  - **Refused an open object with no listed properties** before anything was sent.
  
  The provider now sends the schema as it is and refuses none. `fitted` does what gets a schema taken, and no more: it closes every object, and it moves `minimum`, `maximum`, `maxItems` and a `minItems` above 1 into words, which are the bounds Anthropic refuses. It leaves `minLength` and `maxLength` as they were written, since Anthropic takes them. The OpenAI and Chat Completions providers always sent a schema as written, and have not changed.
  
  - **`fitted` is exported from `@ai-patterns/provider-anthropic`.** `named(name)` does not give one: the rule needs no name.
  - **It gives back a copy and leaves the schema as it was.** A schema that needs nothing is given back as it is, and fitted twice is fitted once.
  - **It throws for an open object with no listed properties,** saying where: `cannot close an object with no listed properties (rows[])`. The error no longer begins with a provider's name.
  - **Its two rules are exported too:** `boundsInWords` and `closed`. Each takes one schema, and `fitSchema` takes it through every schema inside another, so one change and not the other is a line: `fitSchema(person, boundsInWords)`.
  - **Behind a fallback of two vendors, the fitting goes in the function that binds Claude,** beside its settings and its cleaning. The `fallback` README shows it, and `fallback` itself has not changed.
  
  What the caller now bears. Each of these worked with no word from the caller, and now needs `fitted`, or meets Anthropic's own error:
  
  - **A schema with `minimum`, `maximum`, `maxItems` or a `minItems` above 1.** Anthropic refuses it. OpenAI takes it as written.
  - **A schema with an object that is not closed.** Anthropic refuses it. So does OpenAI's Responses API, unless `strict: false` is said.
  - **Behind a `fallback`, with Claude first, nothing fails.** Anthropic's refusal is a failure before a word, so the fallback gives way every time and Claude never answers.
  
  A length is the one thing that changes with no way back in `fitted`. The provider used to say a `minLength` or `maxLength` in the description. Now it reaches Anthropic as written, fitted or not, and nothing says it in words. Under a `maxLength` of 5, one model was seen to write 139 characters, so `parse` is still what holds an answer to a length. To have it said in words, write it in the schema's `description`.
  
  In `@ai-patterns/conversation` only the README and comments change: a provider sends a schema as it was written, and `fitSchema` is for a helper and not for what makes a provider's request.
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
