# Observing Sub-Agents

When a parent agent invokes a sub-agent inside a tool runner, the parent's stream contains only the final `ToolResult`—not the sub-agent's intermediate tool calls, text chunks, or token usage.

Wrap the sub-agent provider with `traced()` from [`@ai-patterns/observer`](/packages/observer) before passing it into the parent agent. Sub-agent events flow out-of-band to your callback, keeping the parent's `Provider` stream pure (`Part | End`) so `append()`, history persistence, and HTTP endpoints work without filtering synthetic parts.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

## Agents Under Observation

Here, `researcher` and `leadWith(researcher)` are plain `agentLoop()` instances. Neither contains any observation code:

<<< ./watching-a-sub-agent.test.ts#agents

## Out-of-Band Sub-Agent Wrapper (`watched`)

Wrap any sub-agent provider with `traced()` to forward each chunk to an out-of-band sink with a per-run label (or an incrementing run ID / OpenTelemetry span context):

<<< ./watching-a-sub-agent.test.ts#watched

- **Zero agent changes:** Observation is wired at composition time; calling `leadWith(researcher)` directly disables it.
- **Pure parent stream:** The parent's stream emits only its own chunks and folds straight into `history` with `append()`.
- **Custom event shapes:** Your callback chooses the exact metadata to attach (task label, `ToolCall.id`, timestamps, or span IDs) instead of committing to a synthetic `Part` wire format.

## Observing Sub-Agent Steps

Pass the wrapped `researcher` into `leadWith()` and read `lead` like any standard provider:

<<< ./watching-a-sub-agent.test.ts#steps

## Recording Sub-Agent Histories & Usage

Because each chunk delivered to `traced()` is a normal `Part | End`, fold each sub-agent run into its own history to preserve full transcripts and sum token usage across all levels:

<<< ./watching-a-sub-agent.test.ts#keep

In this run, `totalUsage(own).output` captures only the lead's 10 output tokens; the remaining 20 output tokens live in the two sub-agent histories inside `runs`.

## Multi-Level Nesting

Wrap each provider layer with the same `traced()` helper to observe arbitrarily deep delegation trees:

<<< ./watching-a-sub-agent.test.ts#deeper

## Per-Request Isolation

The examples above bind a single sink when constructing `lead`. When one long-lived agent instance serves concurrent requests (such as an HTTP server), isolate sinks per request in one of two ways:

- **Construct per request:** Call `leadWith(watched(..., researcher, requestSink))` inside your request handler (providers and `agentLoop()` are lightweight closures with no internal state; see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring)).
- **Ambient context:** Store the per-request sink or OpenTelemetry span in `AsyncLocalStorage` from `node:async_hooks`—it propagates automatically across `Promise.all()` and nested tool runners without adding fields to `Request` or `Part`. See [OpenTelemetry & Production Observability](/patterns/opentelemetry) for a complete, tested OpenTelemetry implementation (`withOtelSpan` + `withOtelTools`).

## Limitations & Trade-Offs

| Limitation | Detail |
|---|---|
| Duplicate run labels | Two concurrent sub-agent runs with identical requests produce the same `label(messages)` string unless you disambiguate them (for example, with an incrementing run counter). |
| Plain tool internals | `traced()` observes `Provider` invocations, not arbitrary tool code. Wrap tool `run` functions directly for latency or raw exceptions (see [Middleware Around an Agent](/patterns/middleware)). |
| Wire-level traffic | `traced()` observes normalized chunks only, not HTTP requests or response headers (see [Transport and Wire Limitations](/patterns/tracing#transport-and-wire-limitations)). |

For multi-level `Provider -> Tool -> Provider` trees that need automatic parent→child topology without manual `watched()` wiring at every layer—plus bi-directional per-tool `ask()` prompts, global leaf budgets, and cousin resource locks—see [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents).
