# ai-patterns

Plain values and functions for talking to a model, in TypeScript. This is an idiom more than a framework: a few small pieces that you put together in code of your own.

- A conversation is an array you own. It is plain JSON, so it can be stored and read back without the library.
- A provider is a function. It takes a request and streams a reply.
- A tool is plain data. Running it is your code.
- An agent is a `for` loop you write.

```sh
npm install @ai-patterns/conversation @ai-patterns/anthropic-provider @anthropic-ai/sdk
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, pendingToolCalls, textPart, toolResult, user, type ToolSpec } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage } from "@ai-patterns/anthropic-provider";

// A provider is a function. This one is Anthropic's.
const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

// A tool is plain data. Running it is your code.
const clock = {
  name: "clock",
  description: "The current time, as ISO 8601.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

// A conversation is an array you own.
const messages: AnthropicMessage[] = [user(textPart("What time is it?"))];

// An agent is a loop you write: the same call again, with a longer history.
for (;;) {
  messages.push(...(await collect(claude({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])) });
}
```

That loop is also a function, for when you would sooner not write it: [`@ai-patterns/agent`](packages/agent/README.md) makes an agent of a model, its instructions and its tools, and what it gives back is a provider like any other.

The whole of the rest is in [the README of `@ai-patterns/conversation`](packages/conversation/README.md): streaming, the full loop, structured output, files, sources and caching. [The documentation site](https://shovon.github.io/ai-patterns/) says the same, a page to a subject.

## Packages

| Package | What it is | Published |
| --- | --- | --- |
| [`@ai-patterns/conversation`](packages/conversation/README.md) | The values and functions: parts, messages, the one interface a provider fits, and the pieces of a tool loop. No dependencies. | [On npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent`](packages/agent/README.md) | A model, its instructions and its tools as one provider: the tool loop as a function, and an agent made from it. It needs `@ai-patterns/conversation` and nothing else. | [On npm](https://www.npmjs.com/package/@ai-patterns/agent) |
| [`@ai-patterns/observer`](packages/observer/README.md) | What lets you see what a provider does, with the provider left as it was: a tracer, and a way to read an agent with its sub-agents' work in view. It needs `@ai-patterns/conversation` and nothing else. | [On npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/fallback`](packages/fallback/README.md) | A second provider for when the first fails or declines. It needs `@ai-patterns/conversation` and nothing else. | [On npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
| [`@ai-patterns/anthropic-provider`](packages/anthropic-provider/README.md) | Anthropic's API as a provider. Anthropic's SDK is yours to install. | [On npm](https://www.npmjs.com/package/@ai-patterns/anthropic-provider) |
| [`@ai-patterns/openai-provider`](packages/openai-provider/README.md) | OpenAI's Responses API as a provider. OpenAI's SDK is yours to install. | Not yet |
| [`@ai-patterns/chat-completions-provider`](packages/chat-completions-provider/README.md) | The Chat Completions form of OpenAI's API as a provider: the form most other vendors serve, under the name of whoever serves it. OpenAI's SDK is yours to install. | Not yet |
| [`@ai-patterns/gemini-provider`](packages/gemini-provider/README.md) | Google's Gemini as a provider, through its Interactions API, with a key or on Vertex AI. Google's SDK is yours to install. | Not yet |

All eight are ES modules, with their types included.

## Write your own provider

A provider is one function, and the ones for Anthropic and OpenAI use nothing that yours could not: from the library, each imports only what `@ai-patterns/conversation` exports. A provider for another vendor is a package of your own, under any name, with no need to be added here.

[Write a provider](packages/conversation/README.md#write-a-provider) says what one has to do. The first example there is a whole provider in four lines, which is all a test needs.

## What is left out

`@ai-patterns/conversation` has no agent loop and nothing that runs a tool. Both are in `@ai-patterns/agent`, which is a few lines over it, for you to use or to copy and change. There is no retrieval, persistence or scheduling anywhere: those are your code. [What is not here](packages/conversation/README.md#what-is-not-here) has the full list.

## Working on it

The repo is an npm workspace, developed and checked on Node 26. The tests run the TypeScript as it is, which an older Node may refuse.

```sh
npm install
npm test
npm run typecheck
npm run lint
```

Inside the workspace the packages are read as source, so none of those needs a build. `npm run build` makes what is published: each package's `dist/`.

A package in the workspace depends on them as `"*"`, and reads them as source by naming the `@ai-patterns/source` condition: `node -C @ai-patterns/source`, `customConditions` in a tsconfig, or `resolve.conditions` in Vite. Without the condition they are read from `dist/`.

The documentation site is made by [`site/`](site), which is not part of the workspace: it has a lockfile of its own, so run `npm install` there too. It reads the packages as source, and they find one another through the workspace's install, so that comes first. Most of its pages are cut from the READMEs each time it is built, so what such a page says is changed in the README it came from. A page written for the site alone is in `site/written/`, beside a test file that holds the examples it shows. In `site/`, `npm run dev` shows the site as you write, and `npm run build` makes it.

A pull request that changes a published package says so with a changeset: run `npx changeset` and commit the file it writes. [.changeset/README.md](.changeset/README.md) says how big a change to call it.

## The demo

[`demo/`](demo) is not part of the library, and nothing in it is published. It holds two packages of the workspace:

- [`app`](demo/app), a desktop chat app built on the library, to find out what the library is good for.
- [`tree`](demo/tree/tree.ts), a tree as plain data, so that a conversation in the app can fork.

`npm start` opens the app. It needs Anthropic credentials, such as `ANTHROPIC_API_KEY` in the environment.

## License

[MIT](LICENSE)
