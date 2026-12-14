# Tracing Providers

`traced(provider, see)` wraps any `Provider` to observe every request, yielded chunk, and stream termination without modifying requests, chunks, or errors.

## Tracer Implementation (`traced`)

`traced()` ships in `@ai-patterns/observer`, and its full implementation is shown below. Install the package or copy and customize it directly. See [`@ai-patterns/observer`](/packages/observer) for the full `Seen` event contract.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

<<< ../../../packages/observer/traced.ts#traced

Key properties of `traced()`:

- **Bring your own sink (`see`):** `see` receives plain `Seen<R, Out>` event objects so you can emit structured logs, metrics, files, or standalone spans. For nested OpenTelemetry parent→child span trees across agents, tools, and sub-agents, see [OpenTelemetry & Production Observability](/patterns/opentelemetry).
- **Guaranteed terminal event:** Every invocation emits one `asked` event followed by zero or more `chunk` events and exactly one terminal event—`finished`, `failed`, or `left` (when the consumer breaks out of `for await` early)—so spans and timers always close.
- **Transparent errors:** Errors are reported via `{ type: "failed", error }` and immediately rethrown unchanged.

## Formatting Trace Events

`traced()` imposes no log format. Define a `see` callback that filters and formats the events you care about:

<<< ./tracing.test.ts#lines

Each `End` chunk carries `reason`, `usage`, response ID, and model metadata. See [Files, Sources & Usage](/guide/files-sources-usage) for the complete `End` specification.

## Wrapping Models, Agents & Sub-Agents

`traced()` wraps any `Provider`—an inner model, an outer agent, or both simultaneously:

<<< ./tracing.test.ts#ask

- The inner `traced()` logs every individual model turn sent by the agent.
- The outer `traced()` logs the agent call from the caller's perspective: one `asked` event in, followed by all turns and tool calls out.
- Wrapping a [sub-agent](/patterns/sub-agents) with `traced()` observes its execution out-of-band. To stream sub-agent progress inline on the parent stream instead, see [Observing Sub-Agents](/patterns/observing-sub-agents).

## Measuring Latency & Spans

Because every traced run emits one `asked` event and one terminal event (`finished`, `failed`, or `left`), you can measure duration and completion status in a closure:

<<< ./tracing.test.ts#span

> [!NOTE]
> `timed()` stores a single `began` timestamp per closure, which assumes sequential calls. If a traced provider handles concurrent requests, track per-call state in a `WeakMap` keyed by `seen.request` (or pass a fresh tracer per invocation).

## Transport and Wire Limitations

- **Raw HTTP bodies and headers:** `traced()` operates on normalized `Request` and `Part | End` values and does not expose raw HTTP request bodies, response headers, or vendor wire frames. To inspect raw HTTP traffic or capture response headers, wrap the vendor transport or build a custom client—see [Capturing Response Headers](/providers/anthropic/betas-and-options#capturing-response-headers) and [Custom Providers](/guide/custom-provider).
- **Hidden SDK-internal retries:** Vendor SDKs such as `@anthropic-ai/sdk` and `openai` retry transient `429` and `5xx` responses internally by default (`maxRetries: 2`). When an SDK retries underneath `traced()`, `traced()` records only a single `asked` event whose duration includes retry backoff and never sees the intermediate failures. To observe every attempt, error, and backoff directly, disable SDK retries (`maxRetries: 0`) on the client and place a retry wrapper **outside** `traced()`—see [Same-Provider Retries](/patterns/fallbacks#same-provider-retries).

For wrapper ordering with `traced()` and modeling lifecycle states as discriminated unions, see [Decorators & Middleware](/foundations/decorators-and-middleware) and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
