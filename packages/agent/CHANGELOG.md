# @ai-patterns/agent

## 0.1.0

### Minor Changes

- ee1d561: `@ai-patterns/agent` is new: a model, its instructions and its tools as one provider.
  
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
  - A tool is written whole with `tool(spec, run)`. `specsOf` and `runnersOf` give back its two halves, for a loop of your own.
  - What a request says is added to the agent's own: its instructions after the agent's, with a blank line between, and its tools after the agent's. A call to a tool of the request's is left waiting, which is how an agent asks a person something.
  - Every tool needs a name of its own. A name on two of an agent's tools throws when the agent is made, and a name on one of them and on a tool of the request's throws when the agent is asked.
  - `looping`, `answering` and `joined` are exported too. They are everything `agent` is made of, so a different rule is a copy of its few lines with one changed.
  
  `@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.

### Patch Changes

- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
  - @ai-patterns/conversation@0.3.0
