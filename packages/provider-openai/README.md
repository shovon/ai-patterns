# @ai-patterns/provider-openai

OpenAI Responses API provider for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Bring your own `openai` SDK.

**Full documentation:** [shovon.github.io/ai-patterns/providers/openai/](https://shovon.github.io/ai-patterns/providers/openai/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-openai openai
```

## Quick Example

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { openai } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const answer = await text(
  gpt({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "gpt-5.4-mini" },
  }),
);
```

## Documentation

- [Overview & Capabilities (Settings, Tools, Structured Outputs, Files, Sources, Reasoning)](https://shovon.github.io/ai-patterns/providers/openai/)
- [History Cleanup (`cleaned`), Azure OpenAI & Compatible Endpoints](https://shovon.github.io/ai-patterns/providers/openai/compatibility-and-hosts)
