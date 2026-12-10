---
"@ai-patterns/provider-anthropic": patch
"@ai-patterns/provider-openai": patch
"@ai-patterns/provider-chat-completions": patch
"@ai-patterns/conversation": patch
---

Three small faults in the name a provider goes by, mended in all three providers.

- **A name the compiler cannot see no longer refuses ordinary code.** With a name read from a setting and typed `string`, `named(name).provider(client)` refused a plain user message, a `PortableMessage[]`, and its own reply sent back to it. The types now let go where the name is not a literal: any name, and anything under it. With a literal name, hints and details are checked as before. Nothing changed when the code ran.
- **Only an entry that is an object's own is read.** A hint or a `details` was looked up in a way that also read what every object inherits, so under the name `__proto__` a part with some other provider's hint was taken to be hinted. In the Chat Completions provider that sent a user message's text as a list of parts where it should be a string.
- **One name stands for one form.** The READMEs say so where `named` is shown. A vendor that serves two forms, reached through two packages under one name, would have each provider's `cleaned` keep the other's parts. The Anthropic provider's README and the OpenAI provider's both show `named("ollama")`, and now say to give each form a name of its own in one history.

`@ai-patterns/conversation` changes in its README alone: its notes for provider authors gain the three points.
