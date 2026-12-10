---
"@ai-patterns/provider-gemini": minor
---

The Gemini provider exports `joined`: a stream of Google's events and the streams it is picked up with, as one stream with no break in it. `read` refuses a stream picked up part way, and this is what puts that right. It was thirty lines in the README to copy.

```ts
const kept = (ai: GoogleGenAI): GeminiClient => ({
  interactions: {
    create: async (body, options) =>
      joined(await ai.interactions.create(body, options), ({ id, after }) =>
        ai.interactions.get(id, { stream: true, last_event_id: after }, options),
      ),
  },
});
```

It differs from the README's lines in two ways:

- **What Google sends again is held against what it sent before.** The README's lines counted the events given already and left out as many. Google's pages do not promise that it sends the same events again, so a stream that differs is now refused with a clear error, where it would have dropped or doubled text.
- **The function that picks up is told what broke,** as `{ id, after, error }`, of the new type `GeminiBreak`. What it will not pick up from, it throws: a cancel, a refusal, a try too many.
