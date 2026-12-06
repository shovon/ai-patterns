---
"@ai-patterns/conversation": minor
---

`pendingToolCalls` now leaves out a call that already has its result. Before, it looked only at the last message, so a history that ended on a tool message was waiting on nothing, even when that message answered only some of the turn's calls.

- It gives the calls of a finished model turn that have no result yet. The turn is the last message, or the last but for the tool message directly after it.
- A result counts only in that tool message, which is where a provider looks for it. So the calls it gives are the ones `answerToolCalls` would give a result of its own to.
- Put the results of those calls in the tool message that is already there, beside the others. "Change the loop" in the README shows how.
- A history that ends on a model turn gives what it gave before, and the loop in the README is unchanged.

What may break: code of your own that took an empty list to mean "the last message is not a finished model turn". For a history that ends on a tool message with calls still unanswered, the list is no longer empty.
