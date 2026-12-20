# ai-patterns

Cross-vendor streaming adapters, portable plain-JSON conversation histories, and tiny open loop primitives for TypeScript. `ai-patterns` absorbs vendor wire-format differences without locking your application behind a closed SDK options bag:

- **Battle-tested streaming adapters (`provider-*`):** Normalize Anthropic Messages, OpenAI Responses, OpenAI-compatible Chat Completions, and Gemini Interactions streaming deltas, reasoning/signature blocks, tool calls, citations, and usage into one stateless `Provider` function (`Request -> AsyncIterable<Part | End>`).
- **Portable plain-JSON histories (`AnyMessage[]`, `cleaned()`, `parseMessages()`):** Store transcripts in SQLite or JSON files with plain `JSON.stringify` / `JSON.parse`, validate them at boundaries with `parseMessages()`, and swap models mid-conversation across Anthropic, OpenAI, and Gemini via `cleaned()` without HTTP `400` errors.
- **Open agent loops (`agent-loop` or plain `for` loops):** Write a plain `for` / `for await` loop directly over `collect()` and `pendingToolCalls()`, or compose small, readable helpers in [`@ai-patterns/agent-loop`](/packages/agent-loop) (`loop`, `tool`, `answerWith`, `agentLoop`, `agentWith`) with `pipe()` so the whole agent stays a standard `Provider`.
- **Stateless HTTP endpoints (`endpoint-*`):** Expose any `Provider` or agent as an Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, or Vercel AI SDK `useChat` Web Fetch handler.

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

Switch providers mid-conversation by passing `cleaned(messages)` to another adapter (such as `@ai-patterns/provider-openai` or `@ai-patterns/provider-gemini`), or hand `claude` and typed `tool()` definitions to [`@ai-patterns/agent-loop`](/packages/agent-loop) when you want a reusable `Provider` wrapper.

## Packages

All thirteen packages ship as ES modules with TypeScript types included.

| Package | Description | Published |
| --- | --- | --- |
| [`@ai-patterns/conversation`](/guide/) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, `parseMessages()`, and tool-loop utilities. Zero dependencies. | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent-loop`](/packages/agent-loop) | Reusable tool loops (`loop`, `loopWith`), typed `tool()` / `answerWith()` helpers, and `agentLoop()` / `agentWith()` (`Session`) wrappers returning a `Provider`. Depends only on `@ai-patterns/conversation`. | Not yet |
| [`@ai-patterns/observer`](/packages/observer) | Non-invasive provider tracing (`traced`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/spans`](/packages/spans) | Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional `AskChannel` (`createAskChannel`, `askSchema`). Depends only on `@ai-patterns/conversation`. | Not yet |
| [`@ai-patterns/fallback`](/packages/fallback) | Automatic failover on errors (`fallback`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
| [`@ai-patterns/provider-anthropic`](/providers/anthropic/) | Provider for the Anthropic Messages API. Bring your own `@anthropic-ai/sdk`. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-anthropic) |
| [`@ai-patterns/provider-openai`](/providers/openai/) | Provider for the OpenAI Responses API. Bring your own `openai` SDK. | Not yet |
| [`@ai-patterns/provider-chat-completions`](/providers/chat-completions/) | Provider for OpenAI-compatible Chat Completions APIs under any vendor name. Bring your own `openai` SDK. | Not yet |
| [`@ai-patterns/provider-gemini`](/providers/gemini/) | Provider for Google's Gemini Interactions API (API key or Vertex AI). Bring your own `@google/genai` SDK. | Not yet |
| [`@ai-patterns/endpoint-anthropic`](/endpoints/anthropic/) | Expose any provider or agent as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | Not yet |
| [`@ai-patterns/endpoint-openai`](/endpoints/openai/) | Expose any provider or agent as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | Not yet |
| [`@ai-patterns/endpoint-chat-completions`](/endpoints/chat-completions/) | Expose any provider or agent as a stateless OpenAI-compatible Chat Completions (`/v1/chat/completions`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | Not yet |
| [`@ai-patterns/endpoint-vercel-ui`](/endpoints/vercel-ui/) | Expose any provider or agent as a stateless Vercel AI SDK `useChat` (UI Message Stream v1) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | Not yet |

## Where to go next

- **[Guide](/guide/):** Core data model, streaming, tool loops, structured outputs, files, sources, and history cleanup.
- **[Packages](/packages/agent-loop):** API reference, rules, and invariants for `@ai-patterns/agent-loop`, `@ai-patterns/observer`, `@ai-patterns/spans`, and `@ai-patterns/fallback`.
- **[Providers](/providers/anthropic/):** Setup, capabilities, and vendor-specific helpers for Anthropic, OpenAI, Chat Completions, and Gemini.
- **[Endpoints](/endpoints/anthropic/):** Expose any provider or agent as a stateless Web Fetch HTTP endpoint (Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, and Vercel AI SDK `useChat`).
- **[Functional Foundations](/foundations/):** Practical JavaScript/TypeScript patterns—open library seams, plain data, decorators, combinators, deferred wiring, and when to prefer plain imperative loops—for extending agentic flows without closed SDK options bags.
- **[Patterns & Idioms](/patterns/):** Test-backed recipes for custom agent loops, sharing agents, middleware, sub-agents, pipelines, routers, fallbacks, and tracing.
- **[Writing a Custom Provider](/guide/custom-provider):** The full contract for implementing a custom provider or a 4-line test fake.
