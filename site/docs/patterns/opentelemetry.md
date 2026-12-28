# OpenTelemetry & Production Observability

Wire standard **OpenTelemetry (OTel)** traces using **GenAI Semantic Conventions (`gen_ai.*`)** directly onto your `Provider` and `Execute` (`dispatch`) seams—with zero vendor SDK monkey-patching and zero observability lock-in.

Exporting over standard **OTLP** lets the exact same instrumentation stream waterfalls, token counts, prompt-cache hit rates, TTFT (Time to First Token), and tool latency straight into **Datadog**, **Grafana Tempo**, **Honeycomb**, **Langfuse**, **Arize Phoenix**, or **Braintrust** by changing environment variables alone.

```sh
npm install @opentelemetry/api @opentelemetry/sdk-node @opentelemetry/exporter-trace-otlp-http
```

## Why a `Provider` Wrapper Instead of `traced()`

[`traced()`](/patterns/tracing) from `@ai-patterns/observer` invokes a synchronous callback (`(seen) => void`) for each event—ideal for structured JSON logs, counters, and UI drawers.

OpenTelemetry's automatic parent → child span trees, however, depend on binding the active span into Node's `AsyncLocalStorage` (`context.with(ctx, ...)`) across asynchronous execution. Wrapping `Provider` directly around `iter.next()` and `iter.return()` keeps every inner LLM hit, tool call, retry, sub-agent, and concurrent `Promise.all` swarm branch automatically nested under the right parent span.

## Spanning Providers (`withOtelSpan`)

`withOtelSpan()` wraps any `Provider`—a raw model, a retry/rollback layer, an entire `agentWith()` / `agentLoop()` run, or a sub-agent—and emits standard `gen_ai.*` span attributes:

- **TTFT:** `gen_ai.client.ttft_ms` recorded on the first chunk.
- **Usage & caching:** `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_creation.input_tokens`, and `gen_ai.usage.reasoning.output_tokens` normalized across Anthropic, OpenAI, Gemini, and Chat Completions.
- **Response metadata:** `gen_ai.response.model`, `gen_ai.response.id`, and `gen_ai.response.finish_reasons`.
- **Zero leaked spans:** Errors set `SpanStatusCode.ERROR` + `recordException()`, and early consumer `break` / `AbortSignal` runs `iter.return()` under the active span before calling `span.end()`.

<<< ./opentelemetry.test.ts#with-otel-span

### Token Semantics, Cost & Vendor Billing Details

- **Token-inclusion semantics:** In `@ai-patterns/conversation`, `usage.input` (`gen_ai.usage.input_tokens`) is **inclusive** of cached tokens (`cacheRead` and `cacheWrite`), and `usage.output` (`gen_ai.usage.output_tokens`) is **inclusive** of `reasoning` tokens (`gen_ai.usage.reasoning.output_tokens` breaks them out separately when the provider reports them). Account for this in dashboards and cost queries so cached or reasoning tokens are not double-counted—see [Files, Sources & Usage](/guide/files-sources-usage) for the normalized `Usage` contract.
- **Cache-write attribute naming:** OTel GenAI semantic conventions and observability backends vary between `gen_ai.usage.cache_creation.input_tokens` and `gen_ai.usage.cache_write.input_tokens`. `withOtelSpan()` emits `gen_ai.usage.cache_creation.input_tokens`; swap to (or also emit) `gen_ai.usage.cache_write.input_tokens` if your backend expects that name.
- **Optional cost attributes (`gen_ai.usage.cost.*`):** Most setups let the observability backend calculate cost from `gen_ai.response.model` and token counts so pricing tables do not live in application code. For price-aware producers (such as negotiated rates or per-tenant billing), attach optional `gen_ai.usage.cost.*` attributes inside the `isEnd(step.value)` branch using your own pricing table.
- **Vendor-specific billable counters (`end.details.<provider>`):** Non-token or provider-specific billable fields—such as Anthropic's `server_tool_use` (web search / code execution counts), cache-creation TTL breakdowns, or `service_tier`—stay on `end.details.<provider>` (for example, `end.details?.anthropic?.usage?.server_tool_use`). Read and attach whichever vendor counters your billing or observability pipeline tracks.

## Spanning Tool Calls (`withOtelTools`)

Wrap your `dispatch` function (`parallel`, `sequential`, or `strictSequential`) with `withOtelTools()` to emit `execute_tool <name>` child spans carrying `gen_ai.tool.name` and `gen_ai.tool.call.id`. Any sub-agent invoked inside a tool runner automatically inherits that tool span as its parent:

<<< ./opentelemetry.test.ts#with-otel-tools

## Wiring the Composition Root

Stack `withOtelSpan()` and `withOtelTools()` directly at the composition root—neither `agentWith()`, `Session`, nor your tool definitions need any tracing code:

<<< ./opentelemetry.test.ts#wiring

Nesting works recursively to arbitrary depth—including concurrent `Promise.all` swarms—producing a standard waterfall tree automatically:

```text
invoke_agent lead
 ├─ chat                        (gen_ai.client.ttft_ms, gen_ai.usage.*)
 ├─ execute_tool delegate       (gen_ai.tool.name="delegate")
 │   └─ invoke_agent researcher (auto-parented via AsyncLocalStorage)
 │       ├─ chat
 │       ├─ execute_tool lookup
 │       └─ chat
 └─ chat
```

> [!TIP]
> **Placing `withOtelSpan("chat", ...)` inside vs. outside retries:** Place `withOtelSpan("chat", ...)` **inside** `fallback()`, `retryEmpty()`, or `withRollback()` to see every raw attempt (and disable hidden SDK-internal retries with `maxRetries: 0` on Anthropic/OpenAI clients). Place it **outside** to record one span per accepted turn.

## Exporting to Braintrust, Datadog, Grafana, Honeycomb, Langfuse & Phoenix

Bootstrap the OpenTelemetry Node SDK once at process startup using standard OTLP HTTP export. For short-lived CLIs or batch jobs, always call `await sdk.shutdown()` in a `finally` block so buffered spans flush before the process exits:

```ts
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";

const sdk = new NodeSDK({
  serviceName: "my-agent-service",
  // Reads OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS automatically
  traceExporter: new OTLPTraceExporter(),
});
sdk.start();

try {
  // Run your wired `agent(...)` here
} finally {
  await sdk.shutdown();
}
```

Switching observability backends requires **zero code changes**—only standard OTLP environment variables:

| Backend | `OTEL_EXPORTER_OTLP_ENDPOINT` | `OTEL_EXPORTER_OTLP_HEADERS` / Auth |
|---|---|---|
| **Braintrust** | `https://api.braintrust.dev/otel/v1/traces` | `Authorization=Bearer <BRAINTRUST_API_KEY>,x-bt-parent=project_name:<name>` (or `project_id:<id>`) |
| **Datadog** (Agent / OTel Collector) | `http://localhost:4318` (or Datadog OTLP intake) | Configured on Datadog Agent (`DD_API_KEY`) |
| **Grafana Tempo / OTel Collector** | `http://localhost:4318` (or Grafana Cloud OTLP URL) | `Authorization=Basic <base64(instanceId:token)>` |
| **Honeycomb** | `https://api.honeycomb.io` | `x-honeycomb-team=<api-key>` |
| **Langfuse** | `https://cloud.langfuse.com/api/public/otel` (or self-hosted URL) | `Authorization=Basic <base64(pk:sk)>` |
| **Arize Phoenix** | `http://localhost:6006` (or Phoenix Cloud OTLP URL) | `api_key=<key>` (for hosted Phoenix) |

### Braintrust Span Attributes & Replayable Root Payloads

Braintrust ingests standard `gen_ai.*` OTLP attributes directly. Adding three optional Braintrust attributes improves waterfall rendering and makes promoting failing production logs to a dataset lossless:

- **Span classification (`braintrust.span_attributes`):** Set `JSON.stringify({ type: "llm" })` on leaf `withOtelSpan("chat", ...)` spans, `{ type: "task" }` on outer agent spans, and `{ type: "tool" }` on `withOtelTools()` spans so Braintrust groups LLM calls, agent tasks, and tool executions accurately.
- **Opt-in redacted payloads (`braintrust.input_json` / `braintrust.output_json`):** When content capture is enabled (always behind a secret/PII redactor), attach `gen_ai.input.messages` / `gen_ai.output.messages` on leaf `llm` spans and `braintrust.input_json` / `braintrust.output_json` on outer `task` and `tool` spans.
- **Canonical `AnyMessage[]` on root spans:** Store `{ messages: stripped(request.messages) }` in the root span's `braintrust.input_json`. When an operator clicks **Add to Dataset** on a failing trace, the resulting dataset row is already valid `@ai-patterns/conversation` JSON ready for `parseMessages()` and `cleaned()` in [`Eval()`](/patterns/evaluation#braintrust-eval-integration) without format translation:

<<< ./opentelemetry.test.ts#braintrust-otel

## Production Practices

- **PII & secret safety by default:** `withOtelSpan()` intentionally records only structural metrics (`tokens`, `ttft_ms`, `model`, `finish_reasons`, `tool.name`)—never dumping raw user prompts or tool stdout onto third-party spans unless you explicitly opt in with redaction.
- **Cross-process / container / HTTP boundaries:** `AsyncLocalStorage` stays inside a single Node process. When a tool spawns a remote HTTP worker or isolated container, pass W3C `traceparent` across the boundary with `propagation.inject(context.active(), carrier)` on the caller and `propagation.extract(context.active(), carrier)` on the worker—`withOtelSpan()` itself needs no changes.
- **Closing the observability → evals loop:** Because every message in `@ai-patterns/conversation` is plain JSON (`AnyMessage`), failing production runs serialize cleanly into deterministic offline regression tests and mid-conversation replays—see [Evaluation & Regression Testing](/patterns/evaluation).

## Related Pages

- [Tracing Providers](/patterns/tracing) — Lightweight `traced()` observer for structured logs, counters, and UI/TUI event sinks.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Out-of-band sub-agent transcript recording and usage aggregation with `traced()`.
- [Decorators & Middleware](/foundations/decorators-and-middleware) — Ordering observability wrappers alongside retries, fallbacks, and budget caps.
