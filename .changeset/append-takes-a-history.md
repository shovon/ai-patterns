---
"@ai-patterns/conversation": patch
---

`append` now adds to a whole history as it adds to a reply. It reads only the last message, so the user messages before it change nothing.

- A tool result added to a history joins the tool message at its end, or begins one. So the results of the calls `pendingToolCalls` gives go in with one fold: `results.reduce(append, messages)`. "Change the loop" in the README shows it, in place of four lines of your own.
- A tool message that a result joins keeps its `settings` and `details`. Before, `append` dropped them.
- `append` and `appendWith(rule)` give back an array of your own, no longer a readonly one. A `Reply` still takes it.
- `answerToolCalls` and `pendingToolCalls` now ask one function which calls have no result, and `answerToolCalls` puts a result where `append` does. Neither gives a different answer.

Nothing breaks: a reply is folded as before, and `append<Out>(reply, chunk)` is typed as it was.
