---
"@ai-patterns/agent-loop": minor
"@ai-patterns/conversation": patch
---

`@ai-patterns/agent-loop` is new: a stateless tool-execution loop (`agentLoop` and `loop`) plus typed `tool()` and `answerWith()` for `@ai-patterns/conversation`.

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const lookUp = tool(
  {
    name: "look_up",
    description: "The capital of a country.",
    schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
  },
  async ({ country }) => [textPart(capitals[country] ?? "not known")],
);

const researcher = agentLoop(model, [lookUp]);

await text(
  researcher({
    system: [textPart("You are a researcher.")],
    messages: [user(textPart("What is the capital of Peru?"))],
  }),
);
```

- What `agentLoop` gives back is a provider, so it is called, streamed, and composed like any model, including nesting inside another `agentLoop`. It keeps no state between calls: the history is yours.
- A tool is written whole with `tool(spec, run)`. Pass a list of tools to `answerWith(tools)` (and `tools.map((t) => t.spec)` for `request.tools`) when writing a loop of your own.
- Caller-supplied `request.tools` are appended after the loop's own tools, and calls to those tools remain pending for the caller. All other request fields (`system`, `settings`, `shape`, `signal`, etc.) pass through to `model` untouched.
- Every tool must have a unique name: duplicate names in `tools` throw when the loop is created, and a collision with `request.tools` throws on the first stream read.
- `loop` and `answerWith` are exported too. They are everything `agentLoop` is built on, so a different rule is a copy of its few lines with one changed.

`@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.
