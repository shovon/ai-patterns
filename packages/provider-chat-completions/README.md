# @ai-patterns/provider-chat-completions

OpenAI-compatible Chat Completions API provider for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/), parameterized by vendor name (`named`). Bring your own `openai` SDK.

**Full documentation:** [shovon.github.io/ai-patterns/providers/chat-completions/](https://shovon.github.io/ai-patterns/providers/chat-completions/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-chat-completions openai
```

## Quick Example

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-chat-completions";

const { chatCompletions } = named("ollama");
const ollama = chatCompletions(new OpenAI({ baseURL: "http://localhost:11434/v1", apiKey: "ollama" }));

const answer = await text(
  ollama({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "qwen3" },
  }),
);
```

## Documentation

- [Overview, Vendor Naming (`named`) & Capabilities](https://shovon.github.io/ai-patterns/providers/chat-completions/)
- [Multi-Vendor History & History Cleanup (`cleaned`)](https://shovon.github.io/ai-patterns/providers/chat-completions/compatibility)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/provider-chat-completions/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
