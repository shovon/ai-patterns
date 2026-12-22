# Quickstart & Setup

Install `@ai-patterns/conversation`, a provider package, and that vendor's official SDK.

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

All packages are ES modules with TypeScript definitions included. `@ai-patterns/conversation` has zero dependencies.

## Creating a Provider

A provider takes only a vendor SDK client. Model selection and vendor parameters are passed per request in `settings`. To reuse settings across calls, bind them in a small wrapper function:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());

const opus = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
} satisfies AnthropicSettings;

export const provider = (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: opus });
```

For Anthropic, `settings` accepts any field supported by `beta.messages.stream` except `messages`, `system`, and user-defined `tools` (which belong on the request itself). See [Settings & History Cleanup](/guide/settings-and-history) for details.

## Single-Turn Request

Use `textPart()` to create text parts, `user()` to build a user message, and `text()` to consume a stream into a final string:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const answer = await text(
  claude({
    system: [textPart("Answer in French.")],
    messages: [user(textPart("Write a haiku about rain."))],
    settings,
  }),
);
```

- `text()` reads the stream to completion and returns the combined text of the model's final answer.
- `text()` throws if the final turn does not end with `"stop"` (such as `"length"` or `"refusal"`) or still has pending tool calls, preventing truncated, refused, or incomplete tool-call turns from being treated as valid answers.
- `system` takes an array of `TextPart`s in order. Adjacent text parts concatenate directly with no implicit separator, so include newlines or spaces explicitly if you split instructions across parts.

## Multi-Turn Conversations

A conversation history is a plain array of `Message` values. Append new replies with `collect()` and pass the updated array to the next call:

```ts
import { readFile, writeFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const messages: AnthropicMessage[] = [user(textPart("My name is Ada."))];
messages.push(...(await collect(claude({ messages, settings }))));

messages.push(user(textPart("What is my name?")));
messages.push(...(await collect(claude({ messages, settings }))));

// Persist and restore with standard JSON
await writeFile("thread.json", JSON.stringify(messages));
const loaded: AnthropicMessage[] = JSON.parse(await readFile("thread.json", "utf8"));
```

### Message Structure Notes

- Each message has `from: "user" | "model" | "tool"`.
- Finished model messages include `end` (the stop reason), `usage` (token counts), and response metadata (`id`, `model`, and provider-specific `details`).
- Splitting text across multiple adjacent `TextPart` entries never changes semantics—adjacent parts behave identically to one concatenated string—while allowing per-part provider `settings` (such as prompt cache breakpoints) to stay attached to a specific part.
