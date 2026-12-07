---
"@ai-patterns/gemini-provider": patch
---

The Gemini provider's README says what the cut Google makes to a stream is, now that it has been met, and puts its example of a limit right. Nothing in the code changes.

- **The cut came to a stream asked for again with `get`, 600 seconds after it was opened,** twice in one run of Deep Research, with events still coming. The stream ended with no closing event, and `joined` picked it up. The stream `create` gave was open 3,534 seconds and was not cut.
- **The example of a limit on picking up was wrong for that.** It counted every pick-up and gave up after three, so it would have given up on a sound run half an hour after the first pick-up. It now counts the pick-ups that brought nothing new.
- **Nothing in the library stops a run that goes on.** One went on for 73 minutes, past the 60 Google gives as the most, and used 5.4 million tokens. The README says a limit on time or cost is the caller's to keep.
