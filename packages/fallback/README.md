# @ai-patterns/fallback

Automatic provider failover on thrown errors (`fallback`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/packages/fallback](https://shovon.github.io/ai-patterns/packages/fallback)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";

const resilient = fallback(primaryModel, backupModel);

const answer = await text(
  resilient({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

## Documentation

- [API reference, multi-vendor fallbacks, and invariants](https://shovon.github.io/ai-patterns/packages/fallback)
- [Fallbacks & multi-vendor routing pattern](https://shovon.github.io/ai-patterns/patterns/fallbacks)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/fallback/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
