# Patterns & Idioms

Every `Provider` in `@ai-patterns/conversation` is a plain function that accepts a `Request` and returns an async iterable of `Part | End` chunks. Higher-order functions can wrap or combine providers and return a new `Provider`, enabling agent loops, middleware, delegation, routing, fallbacks, and tracing without extra abstractions. For the general JavaScript/TypeScript functional programming principles behind these recipes, see [Functional Foundations](/foundations/).

## Pattern Catalog

| Pattern | Summary |
|---|---|
| [Custom Agent Loop](/patterns/agent-loop) | Wraps a `Provider` in a tool-execution loop that repeats turns until no local tool calls remain. |
| [Sharing Agents as Plain Data](/patterns/sharing-an-agent) | Exports `{ system, tools }` instead of a pre-wired closure so callers can swap models, wrap tools, or customize the loop. |
| [Pluggable Model Catalogs](/patterns/model-catalog) | Decouples harnesses from model configuration via `{ model, meta? }`, supporting both `models.ts` modules and a storage-agnostic JSON catalog schema. |
| [Middleware Around an Agent](/patterns/middleware) | Wraps an agent's inner model, individual tools, or outer stream for request transforms, error logging, approval checks, and token budgets. |
| [Sub-Agents](/patterns/sub-agents) | Delegates tasks from one agent to another `Provider` inside a tool runner. |
| [Observing Sub-Agents](/patterns/observing-sub-agents) | Streams nested sub-agent activity inline with the parent stream without modifying agent code. |
| [Nested Agents & Span Trees](/patterns/nested-agents) | Coordinates multi-level `Provider -> Tool -> Provider` trees with `AsyncLocalStorage` span trees, typed `ask()` prompts, global leaf budgets, and cousin resource locks. |
| [Pipelines & Routers](/patterns/pipelines-and-routers) | Chains providers sequentially (pipelines) or selects a target provider per request (routers). |
| [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) | Falls back to a secondary `Provider` on pre-stream errors or `refusal` endings, including across vendors. |
| [Tracing Providers](/patterns/tracing) | Observes every request, chunk, and stream termination (`finished`, `failed`, or `left`) without altering output. |
| [OpenTelemetry & Production Observability](/patterns/opentelemetry) | Exports nested `gen_ai.*` OpenTelemetry spans across agents, turns, tools, and sub-agents to Datadog, Grafana Tempo, Honeycomb, Langfuse, and any OTLP backend. |
| [Durable Workflows](/patterns/durable-workflows) | Integrates `loop()`, `collect()`, `answerWith()`, and `pendingToolCalls()` with Temporal, Cloudflare Workflows, Restate, Inngest, DBOS, and Vercel Workflow DevKit—plus zero-orchestrator human approvals. |
| [Effect-ts Integration](/patterns/effect) | Integrates `@ai-patterns/conversation`, `provider-*`, and `endpoint-*` natively with Effect `Stream`, `Layer`, `effect/Schema`, structured concurrency, and `Effect.withSpan` without adding `effect` to core packages. |
| [Evaluation & Regression Testing](/patterns/evaluation) | Composes plain-JSON `AnyMessage[]` replay (`parseMessages`, `cleaned`), model/prompt matrices (`pass^k`), record/replay cassettes, `@ai-patterns/spans` trajectory assertions, `Provider`-based LLM judges, headless `AskChannel` HITL, and external HTTP/OTLP eval platforms. |
| [Freehand Agent Harness](/patterns/freehand/) | Seven-part walkthrough building a disk-backed, model-editable `bash` harness with boundary validation, HTTP `400` rollback, and a paired resource meter. |

Two properties hold across every pattern:

- **Full composability:** Every pattern returns a `Provider`, so patterns nest freely—pass an agent into a router, wrap an agent's model in a fallback, or chain pipelines into larger pipelines.
- **Opaque interface:** Callers cannot tell whether a `Provider` is a single model call or a multi-agent workflow. Helpers like `text()`, `collect()`, and `append()` work identically on all of them.

## Reference Packages

Four patterns ship as dedicated packages. The guides for `@ai-patterns/agent-loop`, `@ai-patterns/observer`, and `@ai-patterns/fallback` embed the package source inline so you can import them directly or copy and modify the implementation; [Nested Agents & Span Trees](/patterns/nested-agents) pairs `@ai-patterns/spans` with self-contained usage examples and leaf-invariant helper recipes:

| Package | Exports | Pattern Guides |
|---|---|---|
| [`@ai-patterns/agent-loop`](/packages/agent-loop) | `agentLoop`, `agentWith`, `loop`, `loopWith`, `tool`, `resultTool`, `answerWith`, `firstAnswer`, `parallel`, `sequential`, `attachTurn` | [Custom Agent Loop](/patterns/agent-loop), [Sharing Agents as Plain Data](/patterns/sharing-an-agent) |
| [`@ai-patterns/observer`](/packages/observer) | `traced` | [Tracing Providers](/patterns/tracing), [Observing Sub-Agents](/patterns/observing-sub-agents) |
| [`@ai-patterns/spans`](/packages/spans) | `createSpans`, `foldSpan`, `toRoseTree`, `createAskChannel`, `askSchema`, `agentDepth`, `breadcrumb`, `nodeAmbient` (`@ai-patterns/spans/node`) | [Nested Agents & Span Trees](/patterns/nested-agents) |
| [`@ai-patterns/fallback`](/packages/fallback) | `fallback` | [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |

The remaining patterns are small self-contained functions designed to be copied and adapted directly in application code. Every example across these pages runs as part of the test suite.

## Shared Conventions

| Convention | Behavior |
|---|---|
| Cancellation (`request.signal`) | Every wrapper forwards `request.signal` to inner providers and tool runners. Aborting `request.signal` or breaking out of `for await` stops inner work. |
| History folding (`append`) | Always fold an agent's stream onto existing `history` with `append()`. Resuming a history with pending tool calls emits `ToolResult` chunks that belong in the existing tool message; collecting separately and spreading would create duplicate tool messages. |
| Request fields (`system`, `tools`, `shape`) | Base model providers honor all request fields directly. Composite providers define their own policy—replacing, merging, or forwarding fields—documented on each pattern page. |
| Stream visibility | An agent's stream contains only its own turns and `ToolResult` chunks. Nested provider activity stays private unless explicitly exposed via [Tracing Providers](/patterns/tracing) or [Observing Sub-Agents](/patterns/observing-sub-agents). |

## Test Stand-Ins (`standIn`)

All examples in this section run deterministically without API keys using `standIn()`, a helper that builds a `Provider` from a pure function over `request.messages`:

<<< ./stand-ins.ts#stand-ins

Throughout the pattern pages, `Model` is a type alias for `Provider<AnyMessage, Part>`—any model, agent, or composed provider.
