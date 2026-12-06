---
"@ai-patterns/openai-provider": minor
---

A new package: OpenAI's Responses API as a provider. OpenAI's SDK is yours to install.

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/openai-provider";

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
