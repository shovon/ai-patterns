# ai-patterns

Cross-vendor streaming adapters, portable plain-JSON conversation histories, and tiny open loop primitives for TypeScript. `ai-patterns` absorbs vendor wire-format differences without locking your application behind a closed SDK options bag:

- **Battle-tested streaming adapters (`provider-*`):** Normalize Anthropic Messages, OpenAI Responses, OpenAI-compatible Chat Completions, Gemini Interactions, and Cohere v2 Chat streaming deltas, reasoning/signature blocks, tool calls, citations, and usage into one stateless `Provider` function (`Request -> AsyncIterable<Part | End>`).
- **Portable plain-JSON histories (`AnyMessage[]`, `cleaned()`, `parseMessages()`):** Store transcripts in SQLite or JSON files with plain `JSON.stringify` / `JSON.parse`, validate them at boundaries with `parseMessages()`, and swap models mid-conversation across Anthropic, OpenAI, Gemini, and Cohere via `cleaned()` without HTTP `400` errors.
- **Open agent loops (`agent-loop` or plain `for` loops):** Write a plain `for` / `for await` loop directly over `collect()` and `pendingToolCalls()`, or compose small, readable helpers in [`@ai-patterns/agent-loop`](/packages/agent-loop) (`loop`, `tool`, `resultTool`, `answerWith`, `firstAnswer`, `agentLoop`, `agentWith`) with `pipe()` so the whole agent stays a standard `Provider`.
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

Switch providers mid-conversation by passing `cleaned(messages)` to another adapter (such as `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, or `@ai-patterns/provider-cohere`), or hand `claude` and typed `tool()` definitions to [`@ai-patterns/agent-loop`](/packages/agent-loop) when you want a reusable `Provider` wrapper.

## Benchmarks

In a 5-way, 180-cell same-machine benchmark (12 automated terminal and desktop tasks × 3 frontier models: `claude-opus-5-5`, `gpt-6-astra`, and `gemini-4-carbon`, all at `reasoning_effort: "high"`), the `@ai-patterns/agent-loop` `agentWith()` + `Session` harness (`ai-patterns-session`) swept all 36 tasks at the lowest total API spend—17% cheaper than verbatim `microsoft/FreeHand` and 36% cheaper than idiomatic Vercel AI SDK v7:

| Harness | Score | Total Spend | vs. `ai-patterns-session` | Avg Time / Task |
| --- | --- | ---: | ---: | ---: |
| **`ai-patterns-session`** (`agentWith` + `Session`) | **36/36 (100%)** | **$3.386** | baseline | 53.7s |
| `vercel-freehand` (Vercel AI SDK v7 FreeHand port) | 32/36 (89%) | $3.417 | +0.9% | **33.6s** |
| `ai-patterns` (`agentLoop`) | 35/36 (97%) | $3.680 | +8.7% | 63.9s |
| `microsoft-freehand` (verbatim Python `v0.1.3`) | **36/36 (100%)** | $4.085 | +20.6% | 56.6s |
| `vercel-idiomatic` (Vercel AI SDK v7 `ToolLoopAgent`) | **36/36 (100%)** | $5.312 | +56.9% | 56.0s |

See [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) for per-model tables, cache hit rates, and forensic failure analysis.

## Design Trade-Offs

- **`Provider` as the universal boundary (open control flow by default):** `ai-patterns` exposes one narrow waist—`Provider` (`Request -> AsyncIterable<Part | End>`)—plus small helpers (`collect()`, `pendingToolCalls()`, `pipe()`). By default, keep control flow in plain TypeScript `for` loops or composable `Provider -> Provider` combinators instead of mandatory framework hooks (`prepareStep`, callback chains, or hidden retry state). When a workflow genuinely needs to be authored, stored, or hot-reloaded as data—such as a visual graph or declarative streaming DSL (`demos/flow-studio`)—compile that DSL into a `Provider` so tools, fallbacks, tracing, endpoints, and UIs compose identically without leaking the DSL past the boundary.
- **Plain-JSON histories across vendors:** `AnyMessage[]` serializes directly with `JSON.stringify` and validates at boundaries with `parseMessages()`. Mid-conversation provider switches call `cleaned(messages)` rather than converting between framework-specific message classes.
- **Official vendor SDKs verbatim:** Each `provider-*` adapter wraps the vendor's official SDK (`@anthropic-ai/sdk`, `openai`, `@google/genai`, `cohere-ai`) and passes native settings through directly. Choose Vercel AI SDK or LangChain when you want batteries-included UI hooks or pre-built RAG/graph frameworks; choose `ai-patterns` when you want direct control over the agent loop, persisted transcripts, and vendor wire formats—or a clean `Provider` target for your own harness or workflow engine.

## Packages

All seventeen packages are published on npm as ES modules with TypeScript declarations (library packages compile to ES2022 for Node LTS, browsers, and Web Fetch runtimes; `@ai-patterns/cli` targets Node 24+ on macOS/Linux/WSL).

| Package | Description | npm |
| --- | --- | --- |
| [`@ai-patterns/conversation`](/guide/) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, `parseMessages()`, `stripForStorage()`, `restoreNative()`, and tool-loop utilities. Zero dependencies. | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent-loop`](/packages/agent-loop) | Reusable tool loops (`loop`, `loopWith`), typed `tool()` / `resultTool()` / `answerWith()` / `firstAnswer()` helpers, `agentLoop()` / `agentWith()` (`Session`), `createThread()`, `capped()`, and `withPromptGuard()`. Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/agent-loop) |
| [`@ai-patterns/resilience`](/packages/resilience) | Pure `Provider -> Provider` error-recovery combinators (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`, `isTransientError`, `isRevertable`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/resilience) |
| [`@ai-patterns/catalog`](/packages/catalog) | Multi-provider model catalog (`buildCatalog`, `BUILTIN_CATALOG`), `models.json` overlay + lazy optional-peer bindings (`@ai-patterns/catalog/defaults`), cross-vendor `cleaned()`, and usage costing (`addUsage`, `createMeter`). | [npm](https://www.npmjs.com/package/@ai-patterns/catalog) |
| [`@ai-patterns/observer`](/packages/observer) | Non-invasive provider tracing (`traced`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/spans`](/packages/spans) | Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional `AskChannel` (`createAskChannel`, `askSchema`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/spans) |
| [`@ai-patterns/fallback`](/packages/fallback) | Automatic failover on errors (`fallback`). Depends only on `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
| [`@ai-patterns/provider-anthropic`](/providers/anthropic/) | Provider for the Anthropic Messages API. Bring your own `@anthropic-ai/sdk`. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-anthropic) |
| [`@ai-patterns/provider-openai`](/providers/openai/) | Provider for the OpenAI Responses API. Bring your own `openai` SDK. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-openai) |
| [`@ai-patterns/provider-chat-completions`](/providers/chat-completions/) | Provider for OpenAI-compatible Chat Completions APIs under any vendor name. Bring your own `openai` SDK. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-chat-completions) |
| [`@ai-patterns/provider-gemini`](/providers/gemini/) | Provider for Google's Gemini Interactions API (API key or Vertex AI). Bring your own `@google/genai` SDK. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-gemini) |
| [`@ai-patterns/provider-cohere`](/providers/cohere/) | Provider for Cohere's v2 Chat API (native `documents` grounding, inline streaming citations, reasoning, tools, vision). Bring your own `cohere-ai` SDK. | [npm](https://www.npmjs.com/package/@ai-patterns/provider-cohere) |
| [`@ai-patterns/endpoint-anthropic`](/endpoints/anthropic/) | Expose any provider or agent as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-anthropic) |
| [`@ai-patterns/endpoint-openai`](/endpoints/openai/) | Expose any provider or agent as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-openai) |
| [`@ai-patterns/endpoint-chat-completions`](/endpoints/chat-completions/) | Expose any provider or agent as a stateless OpenAI-compatible Chat Completions (`/v1/chat/completions`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-chat-completions) |
| [`@ai-patterns/endpoint-vercel-ui`](/endpoints/vercel-ui/) | Expose any provider or agent as a stateless Vercel AI SDK `useChat` (UI Message Stream v1) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-vercel-ui) |
| [`@ai-patterns/cli`](/packages/cli) | `npx @ai-patterns/cli` (`aip`) — Multi-provider CLI (`-p`), interactive TUI, and JSONL RPC stdio server (`--mode rpc`) with neutral defaults, custom prompts (`--system`/`--append-system`), and opt-in metering (`--meter`/`--meter-format`/`--meter-cmd`). | [npm](https://www.npmjs.com/package/@ai-patterns/cli) |

## Where to go next

- **[Guide](/guide/):** Core data model, streaming, tool loops, structured outputs, files, sources, and history cleanup.
- **[Packages](/packages/agent-loop):** API reference, rules, and invariants for `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, `@ai-patterns/catalog`, `@ai-patterns/observer`, `@ai-patterns/spans`, `@ai-patterns/fallback`, and `@ai-patterns/cli`.
- **[Providers](/providers/anthropic/):** Setup, capabilities, and vendor-specific helpers for Anthropic, OpenAI, Chat Completions, Gemini, and Cohere.
- **[Endpoints](/endpoints/anthropic/):** Expose any provider or agent as a stateless Web Fetch HTTP endpoint (Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, and Vercel AI SDK `useChat`).
- **[Functional Foundations](/foundations/):** Practical JavaScript/TypeScript patterns—open library seams, plain data, decorators, combinators, deferred wiring, and when to prefer plain imperative loops—for extending agentic flows without closed SDK options bags.
- **[Patterns & Idioms](/patterns/):** Test-backed recipes for custom agent loops, sharing agents, middleware, sub-agents, pipelines, routers, fallbacks, and tracing.
- **[Writing a Custom Provider](/guide/custom-provider):** The full contract for implementing a custom provider or a 4-line test fake.

## Author & Inquiries

Maintained by Sal Rahman ([salrahman.com](https://salrahman.com/)). Available for AI agent-runtime architecture reviews, custom multi-provider harness sprints, and aligned staff/principal systems engineering roles.
