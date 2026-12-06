---
"@ai-patterns/gemini-provider": patch
---

`joined` takes an event sent again with a list in another order as the same event. It held a list against a list in the order each came, and took an event's keys in whatever order.

Google does not write a stream the same to the letter when it sends it again. A finished run's closing event listed the output's tokens by kind in another order than the stream had while the run was under way. `joined` never holds that event against another, since it is the last. But the same kind of list is in events it does hold, such as a step's end on Vertex AI, and a sound stream would have been refused there.

A list with other things in it is still refused, and so is one with the same things a different number of times. The event given first is the one that stands.
