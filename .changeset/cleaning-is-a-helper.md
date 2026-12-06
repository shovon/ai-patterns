---
"@ai-patterns/conversation": minor
"@ai-patterns/anthropic-provider": minor
"@ai-patterns/openai-provider": minor
"@ai-patterns/chat-completions-provider": minor
"@ai-patterns/fallback": patch
---

A provider sends the history it is given. Where one changed a history so that a vendor would take it, it has stopped, and the change is a helper that the caller applies: `cleaned`.

```ts
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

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

- **`cleaned` is exported from `@ai-patterns/anthropic-provider` and `@ai-patterns/openai-provider`,** and is one of the things `named(name)` gives, in all three packages. Under a name, it keeps that name's `native` parts.
- **It gives back a copy and leaves the history as it was.** A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
- **Its pieces are exported too:** `notRun`, the result for a call that was never answered, from all three, and `fitsId` and `freshId`, a vendor's rule for an id and an id that fits, from the first two. With `answerToolCalls` and `fitToolIds`, one change and not the others is a line.
- **Behind a fallback, each vendor's cleaning goes before its own provider.** The `fallback` README shows it, and `fallback` itself has not changed.

What the caller now bears. Each of these worked with no word from the caller, and now needs `cleaned`, or meets the vendor's own error:

- **A history that holds a call with no result,** from a turn that was cut off or a call the caller did not run. Anthropic and OpenAI refuse it.
- **A history that holds another vendor's ids.** A vendor refuses one that does not fit its rule.
- **A history that holds another vendor's turn,** as it does behind a fallback of two vendors. That vendor's `native` parts are sent. Run against both APIs: Anthropic refused OpenAI's reasoning item, by name.
- **A history that holds a turn with nothing to send.** Anthropic refuses an empty turn.

What a provider still does follows from the two forms, the library's and the vendor's, and has not changed: text in a row is joined, `reasoning` and `tool_input` parts are not sent, hints and `details` under another name are not read, and what was refused before anything is sent is still refused.
