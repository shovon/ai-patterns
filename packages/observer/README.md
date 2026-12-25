# @ai-patterns/observer

Non-invasive provider tracing (`traced`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/packages/observer](https://shovon.github.io/ai-patterns/packages/observer)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const watched = traced(model, (event) => {
  if (event.type === "asked") console.log("request started");
  if (event.type === "failed") console.error("request failed", event.error);
});

const answer = await text(
  watched({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

## Documentation

- [API reference, event shapes, limits, and invariants](https://shovon.github.io/ai-patterns/packages/observer)
- [Tracing providers pattern](https://shovon.github.io/ai-patterns/patterns/tracing)
- [Observing sub-agents pattern](https://shovon.github.io/ai-patterns/patterns/observing-sub-agents)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/observer/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
