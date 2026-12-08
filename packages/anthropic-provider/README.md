# @ai-patterns/anthropic-provider

Anthropic Messages API provider for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Bring your own `@anthropic-ai/sdk`.

**Full documentation:** [shovon.github.io/ai-patterns/providers/anthropic/](https://shovon.github.io/ai-patterns/providers/anthropic/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/anthropic-provider @anthropic-ai/sdk
```

## Quick Example

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());

const answer = await text(
  claude({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  }),
);
```

## Documentation

- [Overview, Setup & Cloud Hosts (Bedrock, Vertex AI, Foundry, Ollama)](https://shovon.github.io/ai-patterns/providers/anthropic/)
- [Tools, Prompt Caching, History Cleanup (`cleaned`) & Schema Fitting (`fitted`)](https://shovon.github.io/ai-patterns/providers/anthropic/tools-and-compatibility)
- [Betas, Per-Request Options & Response Headers](https://shovon.github.io/ai-patterns/providers/anthropic/betas-and-options)
