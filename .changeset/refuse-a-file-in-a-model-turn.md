---
"@ai-patterns/provider-anthropic": patch
"@ai-patterns/conversation": patch
---

`@ai-patterns/provider-anthropic` refuses a file in a model turn before anything is sent, with `anthropic: cannot send a file in a model turn`.

- Such a file is one another provider's model made, such as a picture OpenAI's model drew. Claude writes none into its own turns.
- Before, the provider sent it where it sat, and Anthropic's API refused the request: it takes no picture in a model turn. So a history that failed still fails, sooner, and with an error that says why.
- The file is not dropped, and not moved. The README of `@ai-patterns/conversation` shows the few lines that hand it to the model as the user's.

`@ai-patterns/conversation` is as it was, but for that part of its README.
