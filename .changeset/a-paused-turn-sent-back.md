---
"@ai-patterns/gemini-provider": patch
---

The Gemini provider's README says that Google refuses a history that ends on a model turn, which is what a paused turn sent back as it is comes to.

It said that what Google makes of such a history had not been tried. It was since sent, on two models, and refused each time: "Requests ending with a model turn are not supported." So a loop that sends a paused turn back as it is meets that error at once, and `resumed` before the provider is what has the reply carried on. Only the README changes.
