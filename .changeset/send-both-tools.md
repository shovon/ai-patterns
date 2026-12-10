---
"@ai-patterns/provider-anthropic": minor
"@ai-patterns/provider-openai": minor
"@ai-patterns/conversation": patch
"@ai-patterns/provider-chat-completions": patch
---

A vendor's own tool in a request's settings is sent whatever the request's tools are called. Where a tool of yours had the name of one, the Anthropic provider and the OpenAI provider sent yours and left the vendor's out, without a word. They no longer do: both are sent, as the request said.

- **With Anthropic, such a request is now refused,** by Anthropic: "Tool names must be unique." To have yours stand in the vendor's place, take the vendor's out of the settings yourself, which is two lines the `conversation` README shows.
- **With OpenAI, both are sent and both are taken.** Which of the two a call by that name reaches is OpenAI's to say. Run on 2026-12-05: through the Responses API it came as a call to the function, and through Chat Completions as a call to the custom tool. Give each tool a name of its own.
- **All three providers now send the same for the same request:** the vendor's tools, then the request's. The Chat Completions provider already did.

A tool of your own put among the settings' `tools` is still refused before anything is sent, with an error that says it goes in the request's `tools`.

`@ai-patterns/conversation` and `@ai-patterns/provider-chat-completions` change in their READMEs alone.
