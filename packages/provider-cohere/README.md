# @ai-patterns/provider-cohere

Cohere v2 Chat API provider (native `documents` grounding, inline streaming citations, reasoning, tools, and vision) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Bring your own `cohere-ai` SDK.

**Full documentation:** [shovon.github.io/ai-patterns/providers/cohere/](https://shovon.github.io/ai-patterns/providers/cohere/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-cohere cohere-ai
```

## Quick Example

```ts
import { CohereClientV2 } from "cohere-ai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { cohere } from "@ai-patterns/provider-cohere";

const model = cohere(new CohereClientV2());

const answer = await text(
  model({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "command-a-plus-05-2026" },
  }),
);
```

## Documentation

- [Overview & Capabilities (Settings, Documents & Citations, Tools, Reasoning, Vision, History Cleanup)](https://shovon.github.io/ai-patterns/providers/cohere/)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/provider-cohere/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
