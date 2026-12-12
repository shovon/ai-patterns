---
"@ai-patterns/agent": minor
"@ai-patterns/conversation": patch
---

`@ai-patterns/agent` is new: a model, its instructions and its tools as one provider.

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";

const lookUp = tool(
  {
    name: "look_up",
    description: "The capital of a country.",
    schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
  },
  async ({ country }) => [textPart(capitals[country] ?? "not known")],
);

const researcher = agent(model, [textPart("You are a researcher.")], [lookUp]);

await text(researcher({ messages: [user(textPart("What is the capital of Peru?"))] }));
```

- What `agent` gives back is a provider, so an agent is asked, read and handed on as a model is, another agent included. It keeps nothing: the history is yours.
- A tool is written whole with `tool(spec, run)`. Pass a list of tools to `answerWith(tools)` (and `tools.map((t) => t.spec)` for `request.tools`) when writing a loop of your own.
- What a request says is added to the agent's own: its instructions after the agent's, with a blank line between, and its tools after the agent's. A call to a tool of the request's is left waiting, which is how an agent asks a person something.
- Every tool needs a name of its own. A name on two of an agent's tools throws when the agent is made, and a name on one of them and on a tool of the request's throws when the agent is asked.
- `looping`, `answerWith` and `joined` are exported too. They are everything `agent` is made of, so a different rule is a copy of its few lines with one changed.

`@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.
