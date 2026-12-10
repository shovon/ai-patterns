---
"@ai-patterns/provider-anthropic": minor
---

A source of Anthropic's own now goes back as a citation on all the text it supports, as `supported` in `@ai-patterns/conversation` reads it. Before, it went on the one text block before it.

- The citation goes on every block its passage covers, and the block the passage begins inside is cut there. Blocks are never joined, so a cache breakpoint stays at the end of the part it was put on.
- Sources in a row each keep their own `span`. Before, only the first one's was read, and the rest went on its passage.
- The text is read from the turn, not from what is sent: a part that is left out still ends it, and so does another provider's source.

What is sent differently: a turn with two text parts in a row before a source, and sources in a row with different spans. A reply of Anthropic's own that came through `append` or `collect` has neither, so it is sent back as before.
