# ai-patterns

Cross-vendor streaming adapters, portable plain-JSON conversation histories, and tiny open loop primitives for TypeScript. `ai-patterns` absorbs vendor wire-format differences without locking your application behind a closed SDK options bag:

- **Battle-tested streaming adapters (`provider-*`):** Normalize Anthropic Messages, OpenAI Responses, OpenAI-compatible Chat Completions, and Gemini Interactions streaming deltas, reasoning/signature blocks, tool calls, citations, and usage into one stateless `Provider` function (`Request -> AsyncIterable<Part | End>`).
- **Portable plain-JSON histories (`AnyMessage[]`, `cleaned()`, `parseMessages()`):** Store transcripts in SQLite or JSON files with plain `JSON.stringify` / `JSON.parse`, validate them at boundaries with `parseMessages()`, and swap models mid-conversation across Anthropic, OpenAI, and Gemini via `cleaned()` without HTTP `400` errors.
- **Open agent loops (`agent-loop` or plain `for` loops):** Write a plain `for` / `for await` loop directly over `collect()` and `pendingToolCalls()`, or compose small, readable helpers in [`@ai-patterns/agent-loop`](packages/agent-loop/README.md) (`loop`, `tool`, `answerWith`, `agentLoop`, `agentWith`) with `pipe()` so the whole agent stays a standard `Provider`.
- **Stateless HTTP endpoints (`endpoint-*`):** Expose any `Provider` or agent as an Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, or Vercel AI SDK `useChat` Web Fetch handler.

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

Switch providers mid-conversation by passing `cleaned(messages)` to another adapter (for example `@ai-patterns/provider-openai` or `@ai-patterns/provider-gemini`), or hand `claude` and typed `tool()` definitions to [`@ai-patterns/agent-loop`](packages/agent-loop/README.md).

## Packages

All thirteen packages ship as ES modules with TypeScript types included.

| Package | Description | Docs | Published |
| --- | --- | --- | --- |
| [`@ai-patterns/conversation`](packages/conversation/README.md) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, `parseMessages()`, and tool-loop utilities. Zero dependencies. | [Guide](https://shovon.github.io/ai-patterns/guide/) | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent-loop`](packages/agent-loop/README.md) | Reusable tool loops (`loop`, `loopWith`), typed `tool()` / `answerWith()` helpers, and `agentLoop()` / `agentWith()` (`Session`) wrappers returning a `Provider`. | [Reference](https://shovon.github.io/ai-patterns/packages/agent-loop) | Not yet |
| [`@ai-patterns/observer`](packages/observer/README.md) | Non-invasive provider tracing (`traced`). | [Reference](https://shovon.github.io/ai-patterns/packages/observer) | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/spans`](packages/spans/README.md) | Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional `AskChannel` (`createAskChannel`, `askSchema`). | [Reference](https://shovon.github.io/ai-patterns/packages/spans) | Not yet |
| [`@ai-patterns/fallback`](packages/fallback/README.md) | Automatic failover on errors (`fallback`). | [Reference](https://shovon.github.io/ai-patterns/packages/fallback) | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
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

### Releases & Demos

- Add a changeset (`npx changeset`) for any pull request affecting a published package (see [.changeset/README.md](.changeset/README.md)).
- [`demos/`](demos) contains unpublished reference apps:
  - [`demos/desktop-app`](demos/desktop-app) — Electron chat app with SQLite branching history and an imperative thread runner over `@ai-patterns/conversation`, `@ai-patterns/provider-anthropic`, and `@ai-patterns/agent-loop`.
  - [`demos/freehand-tui`](demos/freehand-tui) — Multi-provider CLI (`-p`), interactive TUI, and ACP v1 stdio server composing `agentWith()` via `pipe()` (preserving `Provider` closure), scoped call-process handles, mid-session model switching (`cleaned()`), editable disk `transcript.json`, and bash approvals.
  - [`demos/flow-studio`](demos/flow-studio) — Visual drag-and-drop web app for wiring multi-vendor LLMs, tools, fallbacks, tracers, and nested agent loops and exposing the composed `Provider` live via `@ai-patterns/endpoint-anthropic` (`/v1/messages`).

## License

[MIT](LICENSE)
