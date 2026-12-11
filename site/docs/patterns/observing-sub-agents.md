# Observing Sub-Agents

`open()` and `heard()` pass an optional `hear` callback through an extra field on `Request`, letting nested sub-agents emit their chunks as `Work` events without modifying any agent code. `inView()` supplies that callback on the request and multiplexes incoming `Work` events with the parent provider's own chunks via `Promise.race`, yielding both in real time on one stream.

This pattern maintains three invariants:

- **Zero agent changes:** Observation is wired externally when composing providers (assuming parent agents accept child providers as arguments).
- **Standard `Provider` interface:** Callers that do not use `inView()` receive the parent agent's unmodified stream.
- **Pure stream output:** Nothing is printed to stdout; callers choose whether to render, store, count, or discard `Work` chunks.

`open`, `heard`, `inView`, and `isWork` ship in `@ai-patterns/observer`. Install the package or copy the implementations shown below. See [`@ai-patterns/observer`](/packages/observer) for the complete API reference.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

## Agents Under Observation

Here, `researcher` and `leadWith(researcher)` are plain `agent()` instances. Neither contains any observation code:

<<< ./watching-a-sub-agent.test.ts#agents

## Observer Primitives (`Work`, `open`, `heard`)

A `Work` part tags any chunk emitted by a nested provider with the label of the sub-agent run that produced it (`by`):

<<< ../../../packages/observer/in-view.ts#work

`open(make)` accepts a factory `(say) => provider` and returns a `Provider` that accepts an optional `hear?: Say` field on `Request`:

<<< ../../../packages/observer/in-view.ts#open

- If `request.hear` is present, `open()` passes it to `make` as `say`; otherwise, it passes a no-op callback.
- `open()` invokes `make` per request so no listener state leaks between invocations.
- The returned stream contains only the wrapped provider's own chunks.

`heard(who, provider, say)` wraps a child provider and reports every chunk it emits to `say` under `by = who(request)`, while yielding the original chunks to its caller unchanged:

<<< ../../../packages/observer/in-view.ts#heard

## Composition Wiring

Wire observation at composition time with a single `open()` and `heard()` call—the only line outside the reader that references `@ai-patterns/observer`:

<<< ./watching-a-sub-agent.test.ts#together

- `named` derives each run's label from `request.messages`, distinguishing concurrent researcher runs from one another.
- Calling `leadWith(researcher)` directly disables observation without changing either agent.

## Default Consumption (Unobserved)

Callers that invoke `lead` directly without `inView()` receive only the lead's own chunks and fold them normally with `append()`:

<<< ./watching-a-sub-agent.test.ts#as-ever

Because `lead` remains a standard `Provider`, it passes directly into `text()`, `collect()`, pipelines, or another parent agent.

## Multiplexed Consumption (`inView`)

Callers that want live visibility wrap `lead` with `inView(lead)` to receive both `Work` events and the lead's own chunks on one stream:

<<< ./watching-a-sub-agent.test.ts#in-view

- **Separate `Work` from history:** Check `isWork(chunk)` before calling `append()`. Never fold `Work` parts into the lead's conversation history.
- **Type safety:** Vendor-typed histories (such as `readonly AnthropicMessage[]`) reject `Work` parts at compile time. An untyped `readonly AnyMessage[]` accepts them in TypeScript but fails when sent to a provider.
- **Unchanged model context:** The lead's model receives the exact same conversation history whether or not `inView()` is used.

`inView()` attaches a `hear` callback to the request, links `request.signal` to a local `AbortController`, and races the parent iterator against queued `Work` notifications:

<<< ../../../packages/observer/in-view.ts#in-view

- Any `Work` chunks emitted before a failure are yielded before the error is rethrown.
- If the reader exits `for await` early, `inView()` aborts `leaving` so inner providers stop without blocking the caller on cleanup.

## Recording Sub-Agent Histories & Usage

Because `chunk.part` is a normal `Part | End`, fold each sub-agent's `Work` events into its own history keyed by `chunk.by` to preserve full transcripts and sum token usage across all levels:

<<< ./watching-a-sub-agent.test.ts#keep

In this run, `totalUsage(own).output` captures only the lead's 10 output tokens; the remaining 20 output tokens live in the two sub-agent histories inside `runs`.

## Multi-Level Nesting

`heard()` automatically calls `inView()` on the child provider it wraps, so nesting an `open()` agent inside another `open()` agent wraps `Work` inside `Work`, preserving the full delegation path:

<<< ./watching-a-sub-agent.test.ts#deeper

## Limitations & Trade-Offs

| Limitation | Detail |
|---|---|
| Duplicate run labels | Two concurrent sub-agent runs with identical requests produce the same `who(request)` label, interleaving their `Work` chunks under one key. |
| Plain tool internals | `heard()` observes nested `Provider` invocations, not arbitrary tool code. Wrap tools or models directly for latency, raw errors, or per-turn requests (see [Middleware Around an Agent](/patterns/middleware)). |
| Extra `hear` request field | `inView()` passes `hear` on `Request`. `agent()` forwards unknown fields, but a provider that rejects unknown request keys will reject `hear`. |
| Unbounded buffering | `inView()` queues `Work` events in memory (`said`) without backpressure if the consumer reads slowly. |
| Post-completion emissions | Any `Work` reported after the parent provider finishes is ignored. |
| Wire-level traffic | `inView()` observes normalized chunks only, not HTTP requests or response headers (see [Transport and Wire Limitations](/patterns/tracing#transport-and-wire-limitations)). |

For the general pattern of passing capabilities explicitly without globals or `AsyncLocalStorage`, see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring).
