# @ai-patterns/agent-loop

Compose a model provider and typed tools into a [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/) `Provider`. Provides stateless `loop()` / `agentLoop()`, session-backed `loopWith()` / `agentWith()` with pluggable `Session` history management and `Execute` tool-batch dispatch (`parallel`, `sequential`), and the minimal `createThread()` conversation handle over `(Provider, Session)`. Depends only on `@ai-patterns/conversation`.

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

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/agent-loop/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
