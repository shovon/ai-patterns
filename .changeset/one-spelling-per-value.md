---
"@ai-patterns/conversation": minor
"@ai-patterns/provider-anthropic": minor
---

Text now goes as a part wherever it goes, and a tool's function always gives back a promise. Four places took a value written two ways, and each now takes one. This breaks code that used the shorter spelling.

New: `textPart`, which makes a text part from a string. It was private before.

- `user` takes parts only. Write `user(textPart("Hello."))` where it was `user("Hello.")`.
- A request's `system` is text parts in order. Write `system: [textPart("Answer in French.")]` where it was `system: "Answer in French."`.
- `Output`, which `toolResult` takes, is text and file parts in order. Write `toolResult(call, [textPart("OK")])` where it was `toolResult(call, "OK")`.
- A function in a `Runs` table gives back `Promise<Output>`. One with its answer already in hand is written `async`.

`toolFailure` and `file` are as they were. A stored history is unchanged: a message always held parts, and still does.

The Anthropic provider takes the same request, so its `system` is text parts too. What it sends to Anthropic is the same as before: instructions with no hint on them still go out as one string.
