---
"@ai-patterns/gemini-provider": minor
"@ai-patterns/conversation": patch
---

A provider for Google's Gemini: `@ai-patterns/gemini-provider`. It speaks Google's Interactions API, through `@google/genai`, with a key or on Vertex AI.

```ts
import { GoogleGenAI } from "@google/genai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/gemini-provider";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const said = await text(
  flash({
    messages: [user(textPart("What is the capital of Peru?"))],
    settings: { model: "gemini-3.8-flash", store: false },
  }),
);
```

It is made the way the other providers are:

- **Made with a client and nothing else.** Google's settings go on each request, in `settings`, as they are.
- **Two halves, both exported:** `params` and `read`. `gemini(client)` is the two put together.
- **It goes by the name `gemini`.** `named(name)` makes the same under another name.
- **It sends the history it is given.** What Google refuses, Google refuses.

What is Google's own:

- **A thought is a `native` part,** with its signature, and goes back as it came. Its summary, where one is asked for, is shown as `reasoning`.
- **Google's own tools go in `settings.tools`.** What each did arrives as `native` parts, joined from the pieces Google's stream gives, and goes back as it came.
- **A file is sent as the kind its media type is:** an image, audio, video or a document. A file the model makes is a `file` part, and goes back in the turn it was in.
- **A source's `span` is counted as a string counts.** Google counts a passage's place in bytes, which is kept in the source's `details`.
- **A `shape` is asked for as text that is JSON,** with the schema as it was written. Google took bounds and an object that was not closed.
- **`usage.output` is Google's output and its thinking, added.** Google counts thinking apart.
- **A result is sent with its function's name,** which Google asks for and a result does not hold. It is read from the call in the history.
- **A cancelled request makes the stream throw at the next event.** The signal is given to the SDK too, which did not stop for it every time.

A history Google will not take, and `cleaned`:

- **A call another vendor's model made is refused while its exchange is under way.** Google asks for a thought with a signature before a call, in every model turn after the last user message.
- **Another provider's `native` part is refused.**
- **`cleaned` leaves those parts out, and puts a stand-in thought before such a call.** The stand-in is the one Google gives for a call its model did not make, and is exported as `standIn`. `cleaned` does no more than that: Google takes a call with no result, and an id of any form.

In `@ai-patterns/conversation` only the README changes: what a fourth provider showed was missing from the notes for someone writing one.
