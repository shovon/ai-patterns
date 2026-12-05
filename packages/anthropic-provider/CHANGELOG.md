# @ai-patterns/anthropic-provider

## 0.3.0

### Minor Changes

- d1e5762: A source of Anthropic's own now goes back as a citation on all the text it supports, as `supported` in `@ai-patterns/conversation` reads it. Before, it went on the one text block before it.
  
  - The citation goes on every block its passage covers, and the block the passage begins inside is cut there. Blocks are never joined, so a cache breakpoint stays at the end of the part it was put on.
  - Sources in a row each keep their own `span`. Before, only the first one's was read, and the rest went on its passage.
  - The text is read from the turn, not from what is sent: a part that is left out still ends it, and so does another provider's source.
  
  What is sent differently: a turn with two text parts in a row before a source, and sources in a row with different spans. A reply of Anthropic's own that came through `append` or `collect` has neither, so it is sent back as before.
- 0f212ae: Text now goes as a part wherever it goes, and a tool's function always gives back a promise. Four places took a value written two ways, and each now takes one. This breaks code that used the shorter spelling.
  
  New: `textPart`, which makes a text part from a string. It was private before.
  
  - `user` takes parts only. Write `user(textPart("Hello."))` where it was `user("Hello.")`.
  - A request's `system` is text parts in order. Write `system: [textPart("Answer in French.")]` where it was `system: "Answer in French."`.
  - `Output`, which `toolResult` takes, is text and file parts in order. Write `toolResult(call, [textPart("OK")])` where it was `toolResult(call, "OK")`.
  - A function in a `Runs` table gives back `Promise<Output>`. One with its answer already in hand is written `async`.
  
  `toolFailure` and `file` are as they were. A stored history is unchanged: a message always held parts, and still does.
  
  The Anthropic provider takes the same request, so its `system` is text parts too. What it sends to Anthropic is the same as before: instructions with no hint on them still go out as one string.
- afdab42: The provider now takes the clients Anthropic's SDKs make for its clouds: `AnthropicBedrock`, `AnthropicBedrockMantle`, `AnthropicVertex` and `AnthropicFoundry`.
  
  Before, `anthropic()` asked for a whole `Anthropic` client, and none of these is one. It now asks for the one call it makes, `client.beta.messages.stream`, as the SDK types it.
  
  New type: `AnthropicClient`, what the provider needs of a client. A provider of your own, made from `params` and `read`, can take it in place of `Anthropic`.
  
  Nothing breaks: an `Anthropic` client is taken as before.

### Patch Changes

- a5c95d8: Each package now names the documentation site as its homepage, so its page on npm links there: https://shovon.github.io/ai-patterns/. The site says what the READMEs say, a page to a subject, with a search.
- f8fd45d: New: `named`, for another vendor's API that works like Anthropic's. `named("deepseek")` gives `params`, `read` and `provider`, under that vendor's name. `anthropic`, `params` and `read` are what `named("anthropic")` gives.
  
  Before, a client pointed at such a vendor worked, but everything went by the name `anthropic`. The vendor's thinking was stored as Anthropic's, and sent to Anthropic later with a signature Anthropic did not make. Settings addressed to Anthropic were sent to the vendor. Under its own name, the vendor's provider reads only `settings.deepseek`, and each provider sends back only its own native parts and sources.
  
  The types that hold the name now take it: `AnthropicRequest<"deepseek">`, `AnthropicMessage<"deepseek">`, `AnthropicOut<"deepseek">` and the rest. With no name given, each is Anthropic's, as before.
  
  Nothing breaks. One error reads differently: a request with no settings is now told it "needs this provider's settings", where it said "Anthropic's settings".
- b3dd9c5: The README of `@ai-patterns/anthropic-provider` has a section on Ollama, under "Another vendor's API that works like Anthropic's". Ollama serves Anthropic's form for models on your own machine, so its example can be run with no key and no bill.
  
  It was run against Ollama, and the section says what was found:
  
  - What worked as with Anthropic's own API: a plain reply, the tool loop, a cancelled request, a reply cut short, and the model's working as a `reasoning` part.
  - What Ollama passes over without a word: a `shape`, a `tool_choice` that names a tool, a PDF, and whatever of a conversation is longer than the model is loaded for. The only trace of the last is a low `usage.input`. A setting that asks for more room is passed over as well, and the section shows the two ways that give a model more: a model made from it, and a setting where Ollama starts.
  - How its two doors differ. Through `@ai-patterns/chat-completions-provider` a `shape` gave JSON, and the model's working is kept and not shown.
  - Pictures, with a model that sees them: one sent as its bytes is read, through either door, and one sent by link is refused with an error that says so. Through the Anthropic provider, one in a tool's result is read too.
  
  Nothing in either provider has changed. The README of `@ai-patterns/chat-completions-provider` points to the new section.
- acb1f88: `@ai-patterns/anthropic-provider` refuses a file in a model turn before anything is sent, with `anthropic: cannot send a file in a model turn`.
  
  - Such a file is one another provider's model made, such as a picture OpenAI's model drew. Claude writes none into its own turns.
  - Before, the provider sent it where it sat, and Anthropic's API refused the request: it takes no picture in a model turn. So a history that failed still fails, sooner, and with an error that says why.
  - The file is not dropped, and not moved. The README of `@ai-patterns/conversation` shows the few lines that hand it to the model as the user's.
  
  `@ai-patterns/conversation` is as it was, but for that part of its README.
- Updated dependencies [5d773f0]
- Updated dependencies [d1e5762]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
  - @ai-patterns/conversation@0.3.0

## 0.2.0

### Minor Changes

- 9e73f46: The provider now calls the SDK's beta namespace, `client.beta.messages.stream`, so Anthropic's betas are in reach. Name a beta in the settings as `betas`, beside the settings it brings, such as `mcp_servers` for the MCP connector. A request that names no beta is answered as before.
  
  This breaks code that made the call itself with the provider's two halves:
  
  - `params` now makes the body `client.beta.messages.stream` takes, and `read` takes that call's stream. `client.messages.stream(params(request))` no longer typechecks: call `client.beta.messages.stream` in its place.
  - The exported types, such as `AnthropicSettings`, `AnthropicBlock`, `AnthropicStream` and `AnthropicResponse`, are now made from the SDK's beta types.
  
  Also new: `AnthropicBody`, the type of what `params` makes. A turn that Anthropic ends with its `compaction` reason ends as `unknown`.
- e1f19a7: Anthropic's computer and browser toolsets are now sent as toolsets.
  
  - A call to a member of a toolset keeps the toolset it belongs to, in `call.details.anthropic.toolset_name`. The provider sends it back on the call and on the call's result.
  - A result may carry the browser's state, in `result.settings.anthropic.browser_state`. It is the SDK's own block without its `type`, and is sent after the result's other parts.
  
  New types: `AnthropicToolCall`, a call with that detail, and `AnthropicResultHints`, a result's settings for Anthropic.
  
  This breaks code that answers the browser toolset's `list_tabs`, `new_tab`, `switch_tab` or `close_tab` in text. Before, such a call went back with no toolset, and Anthropic took any result for it. Now Anthropic takes the browser's state and nothing else, or an error. A history whose calls have no toolset in their `details` is sent as before.
- 40ab209: What only one provider understands now sits in one of two declared fields, under the provider's name. It is no longer a bare field named after the provider.
  
  - `settings` holds what is addressed to a provider, as it already did on a request.
  - `details` holds what a provider said.
  
  Every part, every message, a tool, a shape and the `end` chunk may carry both, so a provider needs nothing added to `@ai-patterns/conversation` to use either on any of them. `ByProvider` is new in `@ai-patterns/conversation`: the type of both fields.
  
  Pieces of text, reasoning and tool input now join what they carry in the two fields as well as their text: the entries of both pieces, and for one provider the later piece's.
  
  This breaks code and stored histories that use the bare field. With Anthropic:
  
  - A hint moves from `part.anthropic` to `part.settings.anthropic`. A file's settings and a tool's settings move the same way.
  - A citation moves from `source.anthropic` to `source.details.anthropic`.
  - Anthropic's account of a response moves from `turn.anthropic` to `turn.details.anthropic`.
  
  A bare field is no longer read, and is refused by type where a part, a tool or an `end` is written out. A history stored before this change still loads and sends. Its bare fields are ignored, so its sources are no longer sent back as citations.

### Patch Changes

- Updated dependencies [40ab209]
  - @ai-patterns/conversation@0.2.0
