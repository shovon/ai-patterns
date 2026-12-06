---
"@ai-patterns/gemini-provider": minor
"@ai-patterns/conversation": patch
---

The Gemini provider takes a request for one of Google's agents, such as Deep Research. It is asked as a model is, with `agent` in the settings where a model's have `model`:

```ts
const research = gemini(ai)({
  messages: [user(textPart("Who laid the first transatlantic telegraph cable, and why did it fail?"))],
  settings: {
    api_version: "v1beta",
    agent: "deep-research-preview-04-2026",
    background: true,
    store: true,
    agent_config: { type: "deep-research", thinking_summaries: "auto" },
  },
});
```

Nothing changes in what is sent: an agent's settings went as they were before, and only the type refused them. One run of Deep Research was read to its end, and what it showed changes three things in what `read` gives:

- **`usage.input` now counts what Google's own tools gave the model to read.** Google counts it apart, as `total_tool_use_tokens`, and it was left out. So `usage.input` and `usage.output` added are Google's `total_tokens`. A reply with a search or a run of code in it reports more input than it did.
- **A stream picked up part way is refused.** Google lets the stream of a run in the background be picked up after an event, which is always in the middle of a step. `read` gave nothing for the rest of that step and said nothing: a thought's signature was lost, or a whole call. It now throws, and says what puts it right. The README shows the few lines that join the legs into one stream before `read` sees them.
- **A citation Google tells of before its text is kept until that text has come.** An agent tells of every citation in its answer at once, part of the way through it. Each was yielded there, after text it had nothing to do with. Each now follows its own text.

`GeminiBody` and `GeminiSettings` are now a model's or an agent's, so `body.model` is read after `"model" in body`.

In `@ai-patterns/conversation` only the README changes: three more notes for someone writing a provider.
