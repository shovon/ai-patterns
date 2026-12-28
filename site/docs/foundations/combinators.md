# Combinators

A combinator is a function that combines one or more values of type `T` into a new value of the same type `T`. In `ai-patterns`, `T` is `Provider`: combining two providers produces another `Provider`, which can be passed anywhere a base model is expected—without requiring a separate workflow runner class or framework-owned DSL.

## Orchestration Classes vs. Combinators

Workflow frameworks often model multi-step orchestration as a separate class hierarchy or declarative graph config:

```ts
// Avoid: a separate runtime abstraction that callers cannot treat like a model.
const workflow = new WorkflowRunner({
  nodes: { primary, fallbackNode, editor },
  edges: [{ from: "primary", onError: "fallbackNode" }, { from: "fallbackNode", to: "editor" }],
});
```

That introduces a second interface (`WorkflowRunner`) that cannot be dropped into an existing `agentLoop()`, wrapped with `traced()`, or tested with `text()` without adapters.

Combinators stay **closed under composition**: every operator accepts `Provider` functions and returns a `Provider`.

This critique targets **separate, non-`Provider` runtime interfaces**, not declarative workflows as a concept. For ordinary code-time orchestration, write plain TypeScript combinators instead of inventing a JSON or YAML DSL. When a workflow genuinely needs to be authored visually, stored in a database, or hot-reloaded as data (as in `demos/flow-studio`), interpret or compile that declarative graph directly into a `Provider` function (`compileGraph(doc): Provider`). Targeting `Provider` preserves full closure under composition—imperative loops, `agentLoop()`, `traced()`, `fallback()`, and `endpoint-*` all consume the compiled workflow without knowing a DSL sits behind it.

## Unary vs. N-ary Combinators in `ai-patterns`

| Combinator | Arity | Purpose | Package / Recipe |
|---|---|---|---|
| `loop(model, answer)` | 1 `Provider` + callback | Repeats turns until no local tool calls remain | [`@ai-patterns/agent-loop`](/packages/agent-loop) |
| `fallback(first, second)` | 2 `Provider`s | Switches to `second` if `first` throws before yielding chunks | [`@ai-patterns/fallback`](/packages/fallback) |
| `pipeline(first, second)` | 2 `Provider`s | Feeds `first`'s final text as a user message to `second` | [Pipelines & Routers](/patterns/pipelines-and-routers) |
| `routed(pick)` | Dynamic `Provider` | Selects a target `Provider` per request | [Pipelines & Routers](/patterns/pipelines-and-routers) |

## Closure Under Composition & Opacity

Because every combinator returns a `Provider`, associative binary operators lift into array folds with `Array.prototype.reduce()` (see [Big-Operator Folds & Conditional Loops](/foundations/mathematical-model#big-operator-folds-conditional-loops)), and distinct combinators nest freely. Downstream helpers (`text()`, `collect()`, `append()`) never know whether a `Provider` is a single model call or a multi-stage resilient workflow:

<<< ./combinators.test.ts#closure

Opacity also guarantees uniformity: you can pass `flow` above into `agentLoop()` as its model, expose `flow` through an HTTP endpoint package, or wrap `flow` in `traced()`.

## Writing Custom Combinators

Any control-flow strategy over models can be written as a 15–25 line combinator without extending the library.

### Concurrent Racing (`fastest`)

`fastest(...providers)` runs multiple providers concurrently, buffers each stream, yields the first one that completes, and cancels the remaining in-flight requests through a shared `AbortController`:

<<< ./combinators.test.ts#race

### Parallel Fan-Out & Synthesis (`fanOut`)

`fanOut(workers, judge)` runs multiple providers in parallel with `Promise.all()`, passes their outputs to a synthesizer provider, and streams the synthesizer's reply:

<<< ./combinators.test.ts#fanout

### Condition-Driven Iteration (`refineUntil`)

`refineUntil(initial, refine, done, maxIterations)` iterates `pipeline()`-style turn handoffs until `done(output)` holds or `maxIterations` runs complete, buffering each turn so `done` inspects the full answer before yielding the final chunks:

<<< ./combinators.test.ts#refine-until

## Design Rules for Custom Combinators

When writing a new combinator over `Provider`, preserve four invariants so callers can nest your combinator safely:

| Rule | Why It Matters |
|---|---|
| **Always forward `request.signal`** | Aborting the outer stream or breaking out of `for await` must cancel inner requests (as `fastest()` does with `AbortSignal.any()`). |
| **Document buffering vs. streaming** | Combinators that inspect a completed turn (`fastest`, `fanOut`, `refineUntil`) must buffer inner turns before yielding, trading first-token latency for rollback, comparison, or loop predicates. |
| **Document request-field policy** | State explicitly whether `request.system`, `request.tools`, `request.shape`, and `request.settings` are forwarded unchanged (`fallback`, `routed`) or isolated between stages (`pipeline`, `fanOut`, `refineUntil`). |
| **Stay stateless across calls** | Never store conversation history in closure variables inside a combinator; derive every decision from the incoming `Request`. |

## Algebraic Laws & Composition Order

Because `ai-patterns` primitives share a small set of algebraic properties, you can fold arrays with `.reduce()`, refactor grouping safely, and predict how nested combinators behave without inspecting internals:

| Property | Primitives | Practical Guarantee |
|---|---|---|
| **Closure** | `fallback()`, `pipeline()`, `routed()`, `loop()`, `traced()` | Every operator accepts and returns a `Provider`, so any composed workflow drops into `agentLoop()`, `traced()`, `text()`, or an HTTP endpoint unchanged. |
| **Associativity** | `fallback()`, `pipeline()`, `transparentPipeline()`, `join()` | Grouping `(a ∘ b) ∘ c` vs. `a ∘ (b ∘ c)` produces identical results, so `providers.reduce(op)` depends only on order, not parenthesization (see [Big-Operator Folds & Conditional Loops](/foundations/mathematical-model#big-operator-folds-conditional-loops)). |
| **Identity** | `fallback()` (pre-chunk error, left / up-to-error), `traced()` (observational) | On non-aborted requests, an immediately-throwing provider (`failEmpty`) is a left identity for `fallback()` and the empty-array fold result—placing it on the right (`fallback(p, failEmpty)`) replaces a pre-chunk error from `p` with `failEmpty`'s error, so it is two-sided only up to which error is thrown. `traced(provider, sink)` yields the exact same stream as `provider`. An echo provider is a `pipeline()` identity only on single-turn text requests, not arbitrary histories (because `pipeline()` isolates `system`, `tools`, and prior turns). |
| **Absorbing primary** | `fallback()` | A healthy `first` provider absorbs `fallback(first, second)` completely; `second` is never invoked. |
| **Idempotency** | `cleaned()`, `fitted()`, `stripped()` | Applying history or schema normalization twice produces the same value as applying it once (`f(f(x)) === f(x)`). |

### Nesting Order: `fallback()` and `pipeline()`

`fallback()` and `pipeline()` do **not** distribute—changing which combinator sits on the outside changes the failover boundary:

<<< ./combinators.test.ts#nesting

- **Buffered vs. streaming pipelines:** `fallback()` commits as soon as its first provider yields any chunk. Wrapping a buffered `pipeline()` in `fallback()` can still recover when stage 2 throws before yielding; wrapping a streaming `transparentPipeline()` in `fallback()` commits as soon as stage 1 emits its first `ReasoningPart`, so failover belongs inside each stage (`transparentPipeline(fallback(a1, a2), fallback(b1, b2))`).

## Related Recipes

- [Pipelines & Routers](/patterns/pipelines-and-routers) — `pipeline()`, `reduce()`, rule-based routing, and model-based routing.
- [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) — `fallback()`, call-site refusal handling, and cross-vendor history cleanup.
- [Custom Agent Loop](/patterns/agent-loop) — `loop()` as a unary combinator from `Provider` to `Provider`.
- [Mathematical Model & Architecture](/foundations/mathematical-model) — Formal map of Kleisli endomorphisms, Rose Trees, Interaction Trees, and algebraic laws across `ai-patterns`.
