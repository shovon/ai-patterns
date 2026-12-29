# ai-patterns

Cross-vendor streaming adapters, portable plain-JSON conversation histories, and tiny open loop primitives for TypeScript. `ai-patterns` absorbs vendor wire-format differences without locking your application behind a closed SDK options bag:

- **Battle-tested streaming adapters (`provider-*`):** Normalize Anthropic Messages, OpenAI Responses, OpenAI-compatible Chat Completions, Gemini Interactions, and Cohere v2 Chat streaming deltas, reasoning/signature blocks, tool calls, citations, and usage into one stateless `Provider` function (`Request -> AsyncIterable<Part | End>`).
- **Portable plain-JSON histories (`AnyMessage[]`, `cleaned()`, `parseMessages()`):** Store transcripts in SQLite or JSON files with plain `JSON.stringify` / `JSON.parse`, validate them at boundaries with `parseMessages()`, and swap models mid-conversation across Anthropic, OpenAI, Gemini, and Cohere via `cleaned()` without HTTP `400` errors.
- **Open agent loops (`agent-loop` or plain `for` loops):** Write a plain `for` / `for await` loop directly over `collect()` and `pendingToolCalls()`, or compose small, readable helpers in [`@ai-patterns/agent-loop`](packages/agent-loop/README.md) (`loop`, `tool`, `resultTool`, `answerWith`, `firstAnswer`, `agentLoop`, `agentWith`) with `pipe()` so the whole agent stays a standard `Provider`.
- **Stateless HTTP endpoints (`endpoint-*`):** Expose any `Provider` or agent as an Anthropic `/v1/messages`, OpenAI `/v1/responses`, Chat Completions `/v1/chat/completions`, or Vercel AI SDK `useChat` Web Fetch handler.

**Documentation:** [shovon.github.io/ai-patterns](https://shovon.github.io/ai-patterns/) · **Benchmarks:** [36/36 (100%) vs. Vercel AI SDK & FreeHand](benchmarks/freehand-vs-vercel/RESULTS.md) · **Demos:** [Desktop, TUI, Flow Studio & Deep Research](demos)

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

Switch providers mid-conversation by passing `cleaned(messages)` to another adapter (for example `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, or `@ai-patterns/provider-cohere`), or hand `claude` and typed `tool()` definitions to [`@ai-patterns/agent-loop`](packages/agent-loop/README.md).

## Benchmarks

In a 5-way, 180-cell same-machine benchmark (12 automated terminal and desktop tasks × 3 frontier models: `claude-opus-5-5`, `gpt-6-astra`, and `gemini-4-carbon`, all at `reasoning_effort: "high"`), the `@ai-patterns/agent-loop` `agentWith()` + `Session` harness (`ai-patterns-session`) swept all 36 tasks at the lowest total API spend—17% cheaper than verbatim `microsoft/FreeHand` and 36% cheaper than idiomatic Vercel AI SDK v7:

| Harness | Score | Total Spend | vs. `ai-patterns-session` | Avg Time / Task |
| --- | --- | ---: | ---: | ---: |
| **`ai-patterns-session`** (`agentWith` + `Session`) | **36/36 (100%)** | **$3.386** | baseline | 53.7s |
| `vercel-freehand` (Vercel AI SDK v7 FreeHand port) | 32/36 (89%) | $3.417 | +0.9% | **33.6s** |
| `ai-patterns` (`agentLoop`) | 35/36 (97%) | $3.680 | +8.7% | 63.9s |
| `microsoft-freehand` (verbatim Python `v0.1.3`) | **36/36 (100%)** | $4.085 | +20.6% | 56.6s |
| `vercel-idiomatic` (Vercel AI SDK v7 `ToolLoopAgent`) | **36/36 (100%)** | $5.312 | +56.9% | 56.0s |

See [`benchmarks/freehand-vs-vercel/RESULTS.md`](benchmarks/freehand-vs-vercel/RESULTS.md) for per-model tables, cache hit rates, reproducible Docker/DigitalOcean setup, and forensic failure analysis.

## Design Trade-Offs

- **`Provider` as the universal boundary (open control flow by default):** `ai-patterns` exposes one narrow waist—`Provider` (`Request -> AsyncIterable<Part | End>`)—plus small helpers (`collect()`, `pendingToolCalls()`, `pipe()`). By default, keep control flow in plain TypeScript `for` loops or composable `Provider -> Provider` combinators instead of mandatory framework hooks (`prepareStep`, callback chains, or hidden retry state). When a workflow genuinely needs to be authored, stored, or hot-reloaded as data—such as a visual graph or declarative streaming DSL (see [`demos/flow-studio`](demos/flow-studio))—compile that DSL into a `Provider` so tools, fallbacks, tracing, endpoints, and UIs compose identically without leaking the DSL past the boundary.
- **Plain-JSON histories across vendors:** `AnyMessage[]` serializes directly with `JSON.stringify` and validates at boundaries with `parseMessages()`. Mid-conversation provider switches call `cleaned(messages)` rather than converting between framework-specific message classes.
- **Official vendor SDKs verbatim:** Each `provider-*` adapter wraps the vendor's official SDK (`@anthropic-ai/sdk`, `openai`, `@google/genai`, `cohere-ai`) and passes native settings through directly. Choose Vercel AI SDK or LangChain when you want batteries-included UI hooks or pre-built RAG/graph frameworks; choose `ai-patterns` when you want direct control over the agent loop, persisted transcripts, and vendor wire formats—or a clean `Provider` target for your own harness or workflow engine.

## Packages

All seventeen packages are published on npm as ES modules with TypeScript declarations (library packages compile to ES2022 for Node LTS, browsers, and Web Fetch runtimes; `@ai-patterns/cli` targets Node 24+ on macOS/Linux/WSL).

| Package | Description | Docs | npm |
| --- | --- | --- | --- |
| [`@ai-patterns/conversation`](packages/conversation/README.md) | Core types (`Message`, `Part`, `Provider`), streaming/folding helpers, `parseMessages()`, `stripForStorage()`, `restoreNative()`, and tool-loop utilities. Zero dependencies. | [Guide](https://shovon.github.io/ai-patterns/guide/) | [npm](https://www.npmjs.com/package/@ai-patterns/conversation) |
| [`@ai-patterns/agent-loop`](packages/agent-loop/README.md) | Reusable tool loops (`loop`, `loopWith`), typed `tool()` / `resultTool()` / `answerWith()` / `firstAnswer()` helpers, `agentLoop()` / `agentWith()` (`Session`), `createThread()`, `capped()`, and `withPromptGuard()`. | [Reference](https://shovon.github.io/ai-patterns/packages/agent-loop) | [npm](https://www.npmjs.com/package/@ai-patterns/agent-loop) |
| [`@ai-patterns/resilience`](packages/resilience/README.md) | Pure `Provider -> Provider` error-recovery combinators (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`, `isTransientError`, `isRevertable`). Depends only on `@ai-patterns/conversation`. | [Reference](https://shovon.github.io/ai-patterns/packages/resilience) | [npm](https://www.npmjs.com/package/@ai-patterns/resilience) |
| [`@ai-patterns/catalog`](packages/catalog/README.md) | Multi-provider model catalog (`buildCatalog`, `BUILTIN_CATALOG`), `models.json` overlay + lazy optional-peer bindings (`@ai-patterns/catalog/defaults`), cross-vendor `cleaned()`, and usage costing (`addUsage`, `createMeter`). | [Reference](https://shovon.github.io/ai-patterns/packages/catalog) | [npm](https://www.npmjs.com/package/@ai-patterns/catalog) |
| [`@ai-patterns/observer`](packages/observer/README.md) | Non-invasive provider tracing (`traced`). | [Reference](https://shovon.github.io/ai-patterns/packages/observer) | [npm](https://www.npmjs.com/package/@ai-patterns/observer) |
| [`@ai-patterns/spans`](packages/spans/README.md) | Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional `AskChannel` (`createAskChannel`, `askSchema`). | [Reference](https://shovon.github.io/ai-patterns/packages/spans) | [npm](https://www.npmjs.com/package/@ai-patterns/spans) |
| [`@ai-patterns/fallback`](packages/fallback/README.md) | Automatic failover on errors (`fallback`). | [Reference](https://shovon.github.io/ai-patterns/packages/fallback) | [npm](https://www.npmjs.com/package/@ai-patterns/fallback) |
| [`@ai-patterns/provider-anthropic`](packages/provider-anthropic/README.md) | Anthropic Messages API provider. Bring your own `@anthropic-ai/sdk`. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/anthropic/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-anthropic) |
| [`@ai-patterns/provider-openai`](packages/provider-openai/README.md) | OpenAI Responses API provider. Bring your own `openai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/openai/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-openai) |
| [`@ai-patterns/provider-chat-completions`](packages/provider-chat-completions/README.md) | OpenAI-compatible Chat Completions provider under any vendor name. Bring your own `openai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/chat-completions/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-chat-completions) |
| [`@ai-patterns/provider-gemini`](packages/provider-gemini/README.md) | Google Gemini Interactions API provider (API key or Vertex AI). Bring your own `@google/genai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/gemini/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-gemini) |
| [`@ai-patterns/provider-cohere`](packages/provider-cohere/README.md) | Cohere v2 Chat API provider (native `documents` grounding, inline streaming citations, reasoning, tools, vision). Bring your own `cohere-ai` SDK. | [Provider Docs](https://shovon.github.io/ai-patterns/providers/cohere/) | [npm](https://www.npmjs.com/package/@ai-patterns/provider-cohere) |
| [`@ai-patterns/endpoint-anthropic`](packages/endpoint-anthropic/README.md) | Expose any provider or agent as a stateless Anthropic Messages API (`/v1/messages`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/anthropic/) | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-anthropic) |
| [`@ai-patterns/endpoint-openai`](packages/endpoint-openai/README.md) | Expose any provider or agent as a stateless OpenAI Responses API (`/v1/responses`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/openai/) | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-openai) |
| [`@ai-patterns/endpoint-chat-completions`](packages/endpoint-chat-completions/README.md) | Expose any provider or agent as a stateless OpenAI-compatible Chat Completions (`/v1/chat/completions`) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/chat-completions/) | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-chat-completions) |
| [`@ai-patterns/endpoint-vercel-ui`](packages/endpoint-vercel-ui/README.md) | Expose any provider or agent as a stateless Vercel AI SDK `useChat` (UI Message Stream v1) Web Fetch handler. Zero dependencies beyond `@ai-patterns/conversation`. | [Endpoint Docs](https://shovon.github.io/ai-patterns/endpoints/vercel-ui/) | [npm](https://www.npmjs.com/package/@ai-patterns/endpoint-vercel-ui) |
| [`@ai-patterns/cli`](packages/cli/README.md) | `npx @ai-patterns/cli` (`aip`) — Multi-provider CLI (`-p`), interactive TUI, and JSONL RPC stdio server (`--mode rpc`) with neutral defaults, custom prompts (`--system`/`--append-system`), and opt-in metering (`--meter`/`--meter-format`/`--meter-cmd`) (Node 24+, macOS/Linux/WSL). | [Walkthrough](https://shovon.github.io/ai-patterns/patterns/freehand/) | [npm](https://www.npmjs.com/package/@ai-patterns/cli) |

## Development

Published packages compile to ES2022 (`tsconfig.build.json`) for standard Node LTS and Web Fetch runtimes. Local workspace development and tests target Node 26 so Node executes `.ts` files directly without a build step.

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
  - [`demos/flow-studio`](demos/flow-studio) — Visual drag-and-drop web app for wiring multi-vendor LLMs, tools, fallbacks, tracers, and nested agent loops and exposing the composed `Provider` live via `@ai-patterns/endpoint-anthropic` (`/v1/messages`).
  - [`demos/deep-research`](demos/deep-research) — Vendor-agnostic Deep Research `Provider` (CLI and React/Vite Studio) combining depth routing (`request.shape`), multi-vendor model tiering (`cleaned()`), live `@ai-patterns/spans` Rose Trees, interactive `AskChannel` plan approval, fallback search, and verified `SourcePart` citations.

## Using With Coding Agents

Coding agents (Claude Code, Codex, Antigravity, Cursor) have zero pre-training on `@ai-patterns/*` and default to options-bag SDK habits. Point your agent at the version-locked guide using whichever door fits your setup:

- **Agent Skill (install once):** `npx skills add shovon/ai-patterns` (from [`skills/ai-patterns/`](skills/ai-patterns/SKILL.md)).
- **Installed npm package (offline, version-locked):** Every `@ai-patterns/*` package ships an `AGENTS.md` file inside its npm tarball. Add one line to your project's `AGENTS.md` or `CLAUDE.md`:
  ```md
  When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md first.
  ```
- **Web mirrors (`llms.txt` & `.md` twins):** Point any web-capable agent at [`https://shovon.github.io/ai-patterns/llms.txt`](https://shovon.github.io/ai-patterns/llms.txt) (or `/llms-full.txt`, or append `.md` to any docs page URL).

## Author & Inquiries

Maintained by Sal Rahman ([salrahman.com](https://salrahman.com/)). Available for AI agent-runtime architecture reviews, custom multi-provider harness sprints, and aligned staff/principal systems engineering roles.

## License

[MIT](LICENSE)
