---
"@ai-patterns/chat-completions-provider": minor
"@ai-patterns/conversation": patch
"@ai-patterns/openai-provider": patch
---

`@ai-patterns/chat-completions-provider` is new: the Chat Completions form of OpenAI's API as a provider. It is the form most other vendors serve. OpenAI's SDK is yours to install.

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/chat-completions-provider";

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

`@ai-patterns/conversation` is as it was. "Write a provider" in its README gains what a third provider showed was missing. `@ai-patterns/openai-provider` is as it was too: its README now points here for a vendor that serves only Chat Completions.
