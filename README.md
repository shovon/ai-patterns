# ai-patterns

Plain TypeScript values and functions for calling AI models. `ai-patterns` is a minimal set of composable primitives rather than a framework:

- **Conversations are plain JSON arrays.** Store and load them with `JSON.stringify` / `JSON.parse` without needing the library.
- **Providers are functions.** A provider takes a `Request` and returns an `AsyncIterable` of chunks.
- **Tools are plain data.** A `ToolSpec` describes a tool's name, description, and JSON Schema; your code executes it.
- **Agents are loops.** Write a `for` loop directly, or compose one with [`@ai-patterns/agent`](packages/agent/README.md).

**Documentation:** [shovon.github.io/ai-patterns](https://shovon.github.io/ai-patterns/)

## Quickstart

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { collect, pendingToolCalls, textPart, toolResult, user, type ToolSpec } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const clock = {
  name: "clock",
  description: "Returns the current time in ISO 8601 format.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

const messages: AnthropicMessage[] = [user(textPart("What time is it?"))];

for (;;) {
  messages.push(...(await collect(claude({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({
    from: "tool",
    content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])),
  });
}
```

## Packages

All twelve packages ship as ES modules with TypeScript types included.

| Package | Description | Docs | Published |
| --- | --- | --- | --- |
| [`@ai-patterns/conversation`](packages/conversation/README.md) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, schema validation, and tool-loop utilities. Zero dependencies. | [Guide](https://shovon.github.io/ai-patterns/guide/) | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent`](packages/agent/README.md) | Reusable tool loop (`looping`) and `agent()` wrapper returning a `Provider`. | [Reference](https://shovon.github.io/ai-patterns/packages/agent) | [npm](https://www.npmjs.com/package/@ai-patterns/agent) |
| [`@ai-patterns/observer`](packages/observer/README.md) | Non-invasive provider tracing (`traced`) and sub-agent observation (`open`, `heard`, `inView`). | [Reference](https://shovon.github.io/ai-patterns/packages/observer) | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/fallback`](packages/fallback/README.md) | Automatic failover on errors (`fallback`) and refusals (`unlessRefused`). | [Reference](https://shovon.github.io/ai-patterns/packages/fallback) | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
| [`@ai-patterns/provider-anthropic`](packages/provider-anthropic/README.md) | Anthropic Messages API provider. Bring your own `@anthropic-ai/sdk`. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/anthropic/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-anthropic) |
| [`@ai-patterns/provider-openai`](packages/provider-openai/README.md) | OpenAI Responses API provider. Bring your own `openai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/openai/) | Not yet |
| [`@ai-patterns/provider-chat-completions`](packages/provider-chat-completions/README.md) | OpenAI-compatible Chat Completions provider under any vendor name. Bring your own `openai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/chat-completions/) | Not yet |
| [`@ai-patterns/provider-gemini`](packages/provider-gemini/README.md) | Google Gemini Interactions API provider (API key or Vertex AI). Bring your own `@google/genai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/gemini/) | Not yet |
| [`@ai-patterns/endpoint-anthropic`](packages/endpoint-anthropic/README.md) | Expose any provider or agent as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/anthropic/) | Not yet |
| [`@ai-patterns/endpoint-openai`](packages/endpoint-openai/README.md) | Expose any provider or agent as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/openai/) | Not yet |
| [`@ai-patterns/endpoint-chat-completions`](packages/endpoint-chat-completions/README.md) | Expose any provider or agent as a stateless OpenAI-compatible Chat Completions (`/v1/chat/completions`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/chat-completions/) | Not yet |
| [`@ai-patterns/endpoint-vercel-ui`](packages/endpoint-vercel-ui/README.md) | Expose any provider or agent as a stateless Vercel AI SDK `useChat` (UI Message Stream v1) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/vercel-ui/) | Not yet |

## Development

This repository is an npm workspace targeting Node 26 (tests execute TypeScript directly).

```sh
npm install
npm test
npm run typecheck
npm run lint
```

Workspace packages resolve directly from source using the `@ai-patterns/source` export condition (`node -C @ai-patterns/source`, TypeScript `customConditions`, or Vite `resolve.conditions`). Run `npm run build` to emit publishable `dist/` bundles.

### Documentation Site

Canonical documentation lives in [`site/docs/`](site/docs) and builds with VitePress. `site/` maintains its own lockfile outside the root workspace, so install dependencies in both the repo root and `site/`:

```sh
cd site
npm install
npm run dev      # local preview
npm run typecheck
npm test         # runs embedded snippet tests and validates <<< directives
npm run build    # production build + dead-link check
```

### Releases & Demo

- Add a changeset (`npx changeset`) for any pull request affecting a published package (see [.changeset/README.md](.changeset/README.md)).
- [`demo/`](demo) contains unpublished workspace packages (`demo/app`, an Electron chat app, and `demo/tree`, a plain-data conversation tree). Run `npm start` with `ANTHROPIC_API_KEY` set to launch the desktop demo.

## License

[MIT](LICENSE)
