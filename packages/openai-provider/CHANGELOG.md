# @ai-patterns/openai-provider

## 0.1.0

### Minor Changes

- 70fea8a: A new package: OpenAI's Responses API as a provider. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { openai } from "@ai-patterns/openai-provider";
  
  const gpt = openai(new OpenAI());
  
  const answer = await text(
    gpt({
      messages: [user(textPart("Write a haiku about rain."))],
      settings: { openai: { model: "gpt-5.5" } },
    }),
  );
  ```
  
  - It is made with a client and nothing else. OpenAI's settings go on each request, under `settings.openai`, and are sent as they are.
  - `params` and `read` are its two halves, for making the call yourself. `named` makes the same provider under another vendor's name.
  - Reasoning, and what OpenAI's own tools did, are `native` parts that go back to OpenAI as they came. A call to a tool of OpenAI's that you run, such as the shell, is a `tool_call` like any other.
  - A call that a program of OpenAI's makes to a tool of yours is a `tool_call` like any other, and is answered to that program. A tool says who may call it in its settings, as `allowed_callers`, and may be written as a constant.
  - A history made with Anthropic's provider can be sent to this one, and the other way.
  - A response that fails, a stream that stops short and an `error` event each make the stream throw, with OpenAI's message where it gave one. No `end` is made up. An `error` event is read as OpenAI sends it, with its message inside `error`, and as the SDK types it.

### Patch Changes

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
