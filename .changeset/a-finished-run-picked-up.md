---
"@ai-patterns/gemini-provider": patch
---

The Gemini provider's README says what was since tried of a stream picked up once its run is over. Nothing in the code changes.

It listed a model's finished run picked up after an event with no id as not tried, and said `joined` might refuse it. It was tried three times, after a step's end, and joined rightly each time. Google sent that end again and then the answer whole, as one piece. Every piece of a model's stream had an id, so what Google sends again after a break is a step's beginning or its end, which it does not cut otherwise.
