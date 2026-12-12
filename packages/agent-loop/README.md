# @ai-patterns/agent-loop

Compose a model provider and typed tools into a single stateless `Provider` for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/packages/agent-loop](https://shovon.github.io/ai-patterns/packages/agent-loop)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/agent-loop
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const capitals: Record<string, string> = { Peru: "Lima", France: "Paris" };

const lookUp = tool(
  {
    name: "look_up",
    description: "Returns the capital of a country.",
    schema: {
      type: "object",
      properties: { country: { type: "string" } },
      required: ["country"],
    },
  },
  async ({ country }) => [textPart(capitals[country] ?? "not known")],
);

const researcher = agentLoop(model, [lookUp]);

const answer = await text(
  researcher({
    system: [textPart("You are a researcher.")],
    messages: [user(textPart("What is the capital of Peru?"))],
  }),
);
```

## Documentation

- [API reference, request forwarding, limits, and invariants](https://shovon.github.io/ai-patterns/packages/agent-loop)
- [Custom agent loop pattern](https://shovon.github.io/ai-patterns/patterns/agent-loop)
- [Sharing agents as plain data](https://shovon.github.io/ai-patterns/patterns/sharing-an-agent)
- [Middleware around an agent](https://shovon.github.io/ai-patterns/patterns/middleware)
