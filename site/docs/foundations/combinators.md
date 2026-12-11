# Combinators

A combinator is a function that combines one or more values of type `T` into a new value of the same type `T`. In `ai-patterns`, `T` is `Provider`: combining two providers produces another `Provider`, which can be passed anywhere a base model is expected—without workflow graphs, YAML DSLs, or orchestration classes.

## Orchestration Classes vs. Combinators

Workflow frameworks often model multi-step orchestration as a separate class hierarchy or declarative graph config:

```ts
// Avoid: a separate runtime abstraction that callers cannot treat like a model.
const workflow = new WorkflowRunner({
  nodes: { primary, fallbackNode, editor },
  edges: [{ from: "primary", onError: "fallbackNode" }, { from: "fallbackNode", to: "editor" }],
});
```

That introduces a second interface (`WorkflowRunner`) that cannot be dropped into an existing `agent()`, wrapped with `traced()`, or tested with `text()` without adapters.

Combinators stay **closed under composition**: every operator accepts `Provider` functions and returns a `Provider`.

## Unary vs. N-ary Combinators in `ai-patterns`

| Combinator | Arity | Purpose | Package / Recipe |
|---|---|---|---|
| `looping(model, answer)` | 1 `Provider` + callback | Repeats turns until no local tool calls remain | [`@ai-patterns/agent`](/packages/agent) |
| `fallback(first, second)` | 2 `Provider`s | Switches to `second` if `first` throws before yielding chunks | [`@ai-patterns/fallback`](/packages/fallback) |
| `unlessRefused(first, second)` | 2 `Provider`s | Switches to `second` if `first` ends with `reason: "refusal"` | [`@ai-patterns/fallback`](/packages/fallback) |
| `pipeline(first, second)` | 2 `Provider`s | Feeds `first`'s final text as a user message to `second` | [Pipelines & Routers](/patterns/pipelines-and-routers) |
| `routed(pick)` | Dynamic `Provider` | Selects a target `Provider` per request | [Pipelines & Routers](/patterns/pipelines-and-routers) |

## Closure Under Composition & Opacity

Because every combinator returns a `Provider`, binary operators chain across arbitrary lists with `Array.prototype.reduce()`, and distinct combinators nest freely. Downstream helpers (`text()`, `collect()`, `append()`) never know whether a `Provider` is a single model call or a multi-stage resilient workflow:

<<< ./combinators.test.ts#closure

Opacity also guarantees uniformity: you can pass `flow` above into `agent()` as its model, expose `flow` through an HTTP endpoint package, or wrap `flow` in `traced()`.

## Writing Custom Combinators

Any control-flow strategy over models can be written as a 15–25 line combinator without extending the library.

### Concurrent Racing (`fastest`)

`fastest(...providers)` runs multiple providers concurrently, buffers each stream, yields the first one that completes, and cancels the remaining in-flight requests through a shared `AbortController`:

<<< ./combinators.test.ts#race

### Parallel Fan-Out & Synthesis (`fanOut`)

`fanOut(workers, judge)` runs multiple providers in parallel with `Promise.all()`, passes their outputs to a synthesizer provider, and streams the synthesizer's reply:

<<< ./combinators.test.ts#fanout

## Design Rules for Custom Combinators

When writing a new combinator over `Provider`, preserve four invariants so callers can nest your combinator safely:

| Rule | Why It Matters |
|---|---|
| **Always forward `request.signal`** | Aborting the outer stream or breaking out of `for await` must cancel inner requests (as `fastest()` does with `AbortSignal.any()`). |
| **Document buffering vs. streaming** | Combinators that inspect a terminal `End` chunk (`unlessRefused`, `fastest`, `fanOut`) must buffer inner turns before yielding, trading first-token latency for rollback or comparison. |
| **Document request-field policy** | State explicitly whether `request.system`, `request.tools`, `request.shape`, and `request.settings` are forwarded unchanged (`fallback`, `routed`) or isolated between stages (`pipeline`, `fanOut`). |
| **Stay stateless across calls** | Never store conversation history in closure variables inside a combinator; derive every decision from the incoming `Request`. |

## Related Recipes

- [Pipelines & Routers](/patterns/pipelines-and-routers) — `pipeline()`, `reduce()`, rule-based routing, and model-based routing.
- [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) — `fallback()`, `unlessRefused()`, and cross-vendor history cleanup.
- [Custom Agent Loop](/patterns/agent-loop) — `looping()` as a unary combinator from `Provider` to `Provider`.
