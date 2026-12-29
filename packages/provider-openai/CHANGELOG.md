# @ai-patterns/provider-openai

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

- 70fea8a: A new package: OpenAI's Responses API as a provider. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { openai } from "@ai-patterns/provider-openai";
  
  const gpt = openai(new OpenAI());
  
  const answer = await text(
    gpt({
      messages: [user(textPart("Write a haiku about rain."))],
      settings: { model: "gpt-5.5" },
    }),
  );
  ```
  
  - It is made with a client and nothing else. OpenAI's settings go on each request, in `settings`, and are sent as they are.
  - `params` and `read` are its two halves, for making the call yourself. `named` makes the same provider under another vendor's name.
  - Reasoning, and what OpenAI's own tools did, are `native` parts that go back to OpenAI as they came. A call to a tool of OpenAI's that you run, such as the shell, is a `tool_call` like any other.
  - A call that a program of OpenAI's makes to a tool of yours is a `tool_call` like any other, and is answered to that program. A tool says who may call it in its settings, as `allowed_callers`, and may be written as a constant.
  - A history made with Anthropic's provider can be sent to this one, and the other way, with each one's `cleaned` before it.
  - A response that fails, a stream that stops short and an `error` event each make the stream throw, with OpenAI's message where it gave one. No `end` is made up. An `error` event is read as OpenAI sends it, with its message inside `error`, and as the SDK types it.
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
- e3571d3: A vendor's own tool in a request's settings is sent whatever the request's tools are called. Where a tool of yours had the name of one, the Anthropic provider and the OpenAI provider sent yours and left the vendor's out, without a word. They no longer do: both are sent, as the request said.
  
  - **With Anthropic, such a request is now refused,** by Anthropic: "Tool names must be unique." To have yours stand in the vendor's place, take the vendor's out of the settings yourself, which is two lines the `conversation` README shows.
  - **With OpenAI, both are sent and both are taken.** Which of the two a call by that name reaches is OpenAI's to say. Run on 2026-12-05: through the Responses API it came as a call to the function, and through Chat Completions as a call to the custom tool. Give each tool a name of its own.
  - **All three providers now send the same for the same request:** the vendor's tools, then the request's. The Chat Completions provider already did.
  
  A tool of your own put among the settings' `tools` is still refused before anything is sent, with an error that says it goes in the request's `tools`.
  
  `@ai-patterns/conversation` and `@ai-patterns/provider-chat-completions` change in their READMEs alone.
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
- 642e8e4: Add optional `inset` to `SourcePart` for citations whose passage ends before trailing text already streamed (#292):
  
  - **`@ai-patterns/conversation`:** Added optional `inset?: number` (UTF-16 code units after the cited passage) to `SourcePart`, updated `supported()` to slice `[end - span, end)` where `end = Math.max(0, text.length - Math.max(0, inset))`, and validated `source.inset` in `parseMessages()`.
  - **`@ai-patterns/provider-openai` & `@ai-patterns/provider-gemini`:** Emit exact passage `span` plus `inset` (when non-zero) from vendor `(start, end)` annotation offsets so trailing punctuation, newlines, whole-message annotations, and held overlapping citations extract only their cited passage.
  - **`@ai-patterns/provider-anthropic`:** Updated `cite()` to split text blocks around `[start, end)` intervals with `inset`, preserving `cache_control` on the trailing slice and maintaining exact parity with `supported()`.
  - **`@ai-patterns/endpoint-openai`:** Account for `source.inset` when computing `start_index` and `end_index` on outbound `url_citation` annotations.
- df1590e: Preserve typed `End` details on turns built by `collect()`, `collectWith()`, `append()`, and `appendWith()` (type-only change; no runtime behavior changes):
  
  - **`@ai-patterns/conversation`:** `End<D = ByProvider>`, `ModelMessage<P, D = ByProvider>`, `Reply<Out, D = ByProvider>`, `Takes<R, Out, E = End>`, and `Provider<In, Out, E = End>` now carry typed `End` details. `collect()`, `collectWith()`, `append()`, and `appendWith()` propagate the stream's `End` details onto returned `ModelMessage` turns while leaving plain providers and turns from storage typed as `ByProvider`.
  - **`@ai-patterns/provider-anthropic`, `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, `@ai-patterns/provider-chat-completions`:** Define each `*End` via `End<Under<Name, ...>>` and type `provider()` to yield its own `End`, matching `read()`. Paths such as `turn.details?.anthropic?.usage`, `turn.details?.openai?.usage`, `turn.details?.gemini?.status`, and `turn.details?.ollama?.unread` now typecheck directly on turns returned by `collect()`.
  - **`@ai-patterns/agent-loop`, `@ai-patterns/fallback`, `@ai-patterns/observer`, `@ai-patterns/spans`:** Preserve the wrapped provider's full chunk union (including typed `End`s) through `agentLoop()`, `agentWith()`, `loop()`, `loopWith()`, `fallback()`, `traced()`, `spans.provider()`, and `spans.scope()`.

### Patch Changes

- 5d773f0: `@ai-patterns/provider-chat-completions` is new: the Chat Completions form of OpenAI's API as a provider. It is the form most other vendors serve. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { named } from "@ai-patterns/provider-chat-completions";
  
  const client = new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey });
  const acme = named("acme").provider(client);
  
  await text(acme({ messages: [user(textPart("Hi."))], settings: { model: "acme-large" } }));
  ```
  
  - A provider is always made by `named`, under the name of whoever serves the API. There is none under a name of this package's own. `named` gives `provider`, `params`, `read` and `cleaned`.
  - Settings go on each request, as they are, and are sent as they are. The provider fills nothing in. So a turn's `end` holds usage only where the request asked for it, with `stream_options: { include_usage: true }`.
  - A call is told as it is written and then arrives whole. A history is sent as it is given: a call left with no result goes with none, and a call's id goes as it is. `named` gives `cleaned` too, for a caller who wants each such call given a result and an empty turn left out.
  - What a vendor's reply holds that the provider does not know is kept on the turn, in `details` under the name, as `unread`. It is read as nothing, and never sent back. It is kept wherever it sat in the stream: on a chunk, on the chunk's choice, or in what the choice adds.
  - Refused before anything is sent, each with an error that says why: a request with no settings, one that asks for several choices, a shape or a file that needs a name and has none, and a file in a tool's result or in a model turn.
  
  Tried against OpenAI's own API, Anthropic's endpoint of this form, and Ollama. The README says what was run, and where the three differed.
  
  `@ai-patterns/conversation` is as it was. "Write a provider" in its README gains what a third provider showed was missing. `@ai-patterns/provider-openai` is as it was too: its README now points here for a vendor that serves only Chat Completions.
- a351f9d: Three small faults in the name a provider goes by, mended in all three providers.
  
  - **A name the compiler cannot see no longer refuses ordinary code.** With a name read from a setting and typed `string`, `named(name).provider(client)` refused a plain user message, a `PortableMessage[]`, and its own reply sent back to it. The types now let go where the name is not a literal: any name, and anything under it. With a literal name, hints and details are checked as before. Nothing changed when the code ran.
  - **Only an entry that is an object's own is read.** A hint or a `details` was looked up in a way that also read what every object inherits, so under the name `__proto__` a part with some other provider's hint was taken to be hinted. In the Chat Completions provider that sent a user message's text as a list of parts where it should be a string.
  - **One name stands for one form.** The READMEs say so where `named` is shown. A vendor that serves two forms, reached through two packages under one name, would have each provider's `cleaned` keep the other's parts. The Anthropic provider's README and the OpenAI provider's both show `named("ollama")`, and now say to give each form a name of its own in one history.
  
  `@ai-patterns/conversation` changes in its README alone: its notes for provider authors gain the three points.
- 63fc4bb: Preserve `tool_input` → `tool_call` adjacency and `output_index` order in `read()` when an OpenAI-compatible Responses endpoint (such as Mistral's `/v1/responses`) starts a `function_call` before closing an earlier `reasoning` item, or interleaves parallel function call deltas (#287).
- b0b1c42: Reject non-`tool_result` parts and malformed `content` entries in `"tool"` (and other) messages with named `${name}: ...` errors before sending, instead of crashing with raw `TypeError`s on edited or deserialized histories.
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
