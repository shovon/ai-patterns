# ai-patterns

Plain TypeScript values and functions for calling AI models. `ai-patterns` is a minimal set of composable primitives rather than a framework:

- **Conversations are plain JSON arrays.** Store and load them with `JSON.stringify` / `JSON.parse` without needing the library.
- **Providers are functions.** A provider takes a `Request` and returns an `AsyncIterable` of chunks.
- **Tools are plain data.** A `ToolSpec` describes a tool's name, description, and JSON Schema; your code executes it.
- **Agents are loops.** Write a `for` loop directly, or compose one with [`@ai-patterns/agent`](/packages/agent).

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

If you prefer a reusable agent function instead of writing the loop manually, [`@ai-patterns/agent`](/packages/agent) wraps a model, system instructions, and tools into a standard `Provider`.

## Packages

All twelve packages ship as ES modules with TypeScript types included.

| Package | Description | Published |
| --- | --- | --- |
| [`@ai-patterns/conversation`](/guide/) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, schema validation, and tool-loop utilities. Zero dependencies. | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent`](/packages/agent) | Reusable tool loop (`looping`) and `agent()` wrapper that returns a `Provider`. Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/agent) |
| [`@ai-patterns/observer`](/packages/observer) | Non-invasive provider tracing (`traced`) and sub-agent stream observation (`open`, `heard`, `inView`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/fallback`](/packages/fallback) | Automatic failover on errors (`fallback`) and refusals (`unlessRefused`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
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
- **[Packages](/packages/agent):** API reference, rules, and invariants for `@ai-patterns/agent`, `@ai-patterns/observer`, and `@ai-patterns/fallback`.
- **[Providers](/providers/anthropic/):** Setup, capabilities, and vendor-specific helpers for Anthropic, OpenAI, Chat Completions, and Gemini.
- **[Endpoints](/endpoints/anthropic/):** Expose any provider or agent as a stateless Web Fetch HTTP endpoint (Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, and Vercel AI SDK `useChat`).
- **[Functional Foundations](/foundations/):** Practical JavaScript/TypeScript functional programming patterns—decorators, combinators, deferred wiring, functional core/imperative shell, inversion of control, and errors as values—for extending agentic flows without classes or options bags.
- **[Patterns & Idioms](/patterns/):** Test-backed recipes for custom agent loops, sharing agents, middleware, sub-agents, pipelines, routers, fallbacks, and tracing.
- **[Writing a Custom Provider](/guide/custom-provider):** The full contract for implementing a custom provider or a 4-line test fake.
