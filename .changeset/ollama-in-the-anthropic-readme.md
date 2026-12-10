---
"@ai-patterns/provider-anthropic": patch
"@ai-patterns/provider-chat-completions": patch
---

The README of `@ai-patterns/provider-anthropic` has a section on Ollama, under "Another vendor's API that works like Anthropic's". Ollama serves Anthropic's form for models on your own machine, so its example can be run with no key and no bill.

It was run against Ollama, and the section says what was found:

- What worked as with Anthropic's own API: a plain reply, the tool loop, a cancelled request, a reply cut short, and the model's working as a `reasoning` part.
- What Ollama passes over without a word: a `shape`, a `tool_choice` that names a tool, a PDF, and whatever of a conversation is longer than the model is loaded for. The only trace of the last is a low `usage.input`. A setting that asks for more room is passed over as well, and the section shows the two ways that give a model more: a model made from it, and a setting where Ollama starts.
- How its two doors differ. Through `@ai-patterns/provider-chat-completions` a `shape` gave JSON, and the model's working is kept and not shown.
- Pictures, with a model that sees them: one sent as its bytes is read, through either door, and one sent by link is refused with an error that says so. Through the Anthropic provider, one in a tool's result is read too.

Nothing in either provider has changed. The README of `@ai-patterns/provider-chat-completions` points to the new section.
