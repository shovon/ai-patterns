---
"@ai-patterns/gemini-provider": patch
---

The Gemini provider's README says what was since tried of a stream that breaks. Nothing in the code changes.

- `joined` was tried on an agent's run as it ran: two runs of Deep Research, with the connection cut before any event had an id, in the thinking, in a silence and in the answer. It was listed as not tried.
- A stream picked up while the agent is silent stays open until its next event.
- Google's page names a 600-second timeout on the stream, so a run longer than that is read by picking its stream up. That cut has not been met.
- A model's finished run, asked for again, came with its events cut otherwise. The README said Google sent the same events again in every stream tried, which was true of every pick-up and not of that.
