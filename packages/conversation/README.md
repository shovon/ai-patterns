# @ai-patterns/conversation

Plain TypeScript values and functions for talking to AI models. Conversations are plain JSON arrays, providers are stateless functions that stream chunks, and tools are plain data schemas. Zero runtime dependencies.

**Full documentation:** [shovon.github.io/ai-patterns/guide/](https://shovon.github.io/ai-patterns/guide/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

## Quick Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const answer = await text(
  claude({
    system: [textPart("Answer concisely.")],
    messages: [user(textPart("Write a haiku about rain."))],
    settings,
  }),
);
```

## Documentation

- [Overview & Core Model](https://shovon.github.io/ai-patterns/guide/)
- [Quickstart & Setup](https://shovon.github.io/ai-patterns/guide/quickstart)
- [Streaming & Folding (`append`, `collect`)](https://shovon.github.io/ai-patterns/guide/streaming)
- [Tool Calling & Agent Loop](https://shovon.github.io/ai-patterns/guide/tools-and-loop)
- [Pending Tool Calls (`pendingToolCalls`)](https://shovon.github.io/ai-patterns/guide/pending-tool-calls)
- [Structured Outputs & Partial JSON](https://shovon.github.io/ai-patterns/guide/structured-outputs)
- [Files, Sources & Usage](https://shovon.github.io/ai-patterns/guide/files-sources-usage)
- [Settings & History Cleanup (`cleaned`)](https://shovon.github.io/ai-patterns/guide/settings-and-history)
- [Writing a Custom Provider](https://shovon.github.io/ai-patterns/guide/custom-provider)

## For Coding Agents

Add this line to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
