# @ai-patterns/chat-completions-provider

## 0.1.0

### Minor Changes

- 5d773f0: `@ai-patterns/chat-completions-provider` is new: the Chat Completions form of OpenAI's API as a provider. It is the form most other vendors serve. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { named } from "@ai-patterns/chat-completions-provider";
  
  const client = new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey });
  const acme = named("acme").provider(client);
  
  await text(acme({ messages: [user(textPart("Hi."))], settings: { acme: { model: "acme-large" } } }));
  ```
  
  - A provider is always made by `named`, under the name of whoever serves the API. There is none under a name of this package's own. `named` gives `provider`, `params` and `read`.
  - Settings go on each request, under that name, and are sent as they are. The provider fills nothing in. So a turn's `end` holds usage only where the request asked for it, with `stream_options: { include_usage: true }`.
  - A call is told as it is written and then arrives whole. A call left with no result is answered on the way out. A call's id is sent as it is: what an id may be is each vendor's to say.
  - What a vendor's reply holds that the provider does not know is kept on the turn, in `details` under the name, as `unread`. It is read as nothing, and never sent back. It is kept wherever it sat in the stream: on a chunk, on the chunk's choice, or in what the choice adds.
  - Refused before anything is sent, each with an error that says why: a request with no settings under the name, one that asks for several choices, a shape or a file that needs a name and has none, and a file in a tool's result or in a model turn.
  
  Tried against OpenAI's own API, Anthropic's endpoint of this form, and Ollama. The README says what was run, and where the three differed.
  
  `@ai-patterns/conversation` is as it was. "Write a provider" in its README gains what a third provider showed was missing. `@ai-patterns/openai-provider` is as it was too: its README now points here for a vendor that serves only Chat Completions.

### Patch Changes

- b3dd9c5: The README of `@ai-patterns/anthropic-provider` has a section on Ollama, under "Another vendor's API that works like Anthropic's". Ollama serves Anthropic's form for models on your own machine, so its example can be run with no key and no bill.
  
  It was run against Ollama, and the section says what was found:
  
  - What worked as with Anthropic's own API: a plain reply, the tool loop, a cancelled request, a reply cut short, and the model's working as a `reasoning` part.
  - What Ollama passes over without a word: a `shape`, a `tool_choice` that names a tool, a PDF, and whatever of a conversation is longer than the model is loaded for. The only trace of the last is a low `usage.input`. A setting that asks for more room is passed over as well, and the section shows the two ways that give a model more: a model made from it, and a setting where Ollama starts.
  - How its two doors differ. Through `@ai-patterns/chat-completions-provider` a `shape` gave JSON, and the model's working is kept and not shown.
  - Pictures, with a model that sees them: one sent as its bytes is read, through either door, and one sent by link is refused with an error that says so. Through the Anthropic provider, one in a tool's result is read too.
  
  Nothing in either provider has changed. The README of `@ai-patterns/chat-completions-provider` points to the new section.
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
