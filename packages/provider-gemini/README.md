# @ai-patterns/provider-gemini

Google Gemini Interactions API provider (API key or Vertex AI) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Bring your own `@google/genai` SDK.

**Full documentation:** [shovon.github.io/ai-patterns/providers/gemini/](https://shovon.github.io/ai-patterns/providers/gemini/)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-gemini @google/genai
```

## Quick Example

```ts
import { GoogleGenAI } from "@google/genai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { gemini } from "@ai-patterns/provider-gemini";

const flash = gemini(new GoogleGenAI());

const answer = await text(
  flash({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "gemini-4-hydrogen" },
  }),
);
```

## Documentation

- [Overview & Capabilities (Settings, Tools, Files, Sources, Thinking, Turn Endings)](https://shovon.github.io/ai-patterns/providers/gemini/)
- [Long Decode (`resumed`), Background Runs (`joined`) & Google-Hosted Agents](https://shovon.github.io/ai-patterns/providers/gemini/long-decode-and-background)
- [Vertex AI, Compatible Endpoints & History Cleanup (`cleaned`)](https://shovon.github.io/ai-patterns/providers/gemini/vertex-and-compatibility)
