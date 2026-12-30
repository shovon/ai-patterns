# Decorators & Middleware

A functional decorator takes a function of type `T` and returns a new function of type `T` with added behavior. Because every `Provider` and `Tool` in `ai-patterns` is a plain function or plain `{ spec, run }` record, cross-cutting features—budgets, logging, redaction, request pruning, and approval checks—compose as small wrappers instead of options bags or lifecycle hooks.

## Options Bags vs. Functional Decorators

Framework-style SDKs typically accumulate flags and callbacks on a single class constructor:

```ts
// Avoid: every new cross-cutting concern bloats one config surface.
const runner = new Agent({
  model,
  maxTurns: 5,
  stripReasoning: true,
  historyWindow: 20,
  beforeToolCall: checkPolicy,
  onUsage: recordUsage,
});
```

Every feature added to that options object couples unrelated concerns inside one implementation, forces the library author to anticipate every hook, and makes combinations harder to test in isolation.

With functional decorators, each concern is an independent `Provider -> Provider` or `Tool -> Tool` function. `agentLoop(model, tools)` needs no options object at all because callers wrap the inner `model`, individual `Tool` values, or the outer `Provider` directly. See [Middleware Around an Agent](/patterns/middleware) for the three wrapping seams around `agentLoop()`.

## Input & Output Adapters

Because a `Provider` has the shape `(Request) => AsyncIterable<Part | End>`, every stateless decorator adapts the input on the way in, the output stream on the way out, or both:

- **Input adapter:** Transforms `Request` before calling `provider(request)` (history windowing, `cleaned()`, injecting system prompts, stripping tools after turn 1).
- **Output adapter:** Transforms, filters, or terminates chunks yielded by `provider(request)` (stripping `reasoning` parts, redacting secrets, stopping on a token cap).

<<< ./decorators-and-middleware.test.ts#adapters

Input adapters keep caller history intact because they transform only what is sent to the inner `Provider`. Output adapters run lazily as consumers pull chunks from the async generator—if the consumer exits early with `break`, the generator's `finally` block runs immediately.

## Seam Wrapping vs. Onion Middleware

There are two ways to structure middleware in JavaScript:

| Style | Signature | Best When |
|---|---|---|
| **Seam wrapping (decorator)** | `(provider: Takes<R, Out>) => Takes<R, Out>` | Wrapping individual seams (`model`, `tool`, outer `agent`) with standalone reusable helpers (`traced`, `capped`, `guarded`). |
| **Onion (`next`-chain)** | `(request: R, next: Takes<R, Out>) => AsyncIterable<Out \| End>` | Applying a uniform ordered stack of before/after policies around one `Provider` without manually threading closures. |

An onion helper takes roughly six lines with `Array.prototype.reduceRight()`:

<<< ./decorators-and-middleware.test.ts#onion

Prefer plain decorators by default—they work identically across `Provider` and `Tool` seams and compose with combinators like `fallback()`. Reach for an onion stack only when an application configures a dynamic list of request/stream interceptors in one place.

## Composition & Wrapper Order (`pipe`)

Nesting four or five decorators (`traced(capped(fallback(askedWith(model, ...), ...)))`) reads inside-out. A small `pipe()` helper built on `Array.prototype.reduce()` applies wrappers linearly from innermost to outermost—replacing fluent builder classes (`new AgentBuilder().withX().withY().build()`).

Order is semantic, not cosmetic. Wrapping `traced()` **inside** `fallback()` records the primary provider's failure; wrapping `traced()` **outside** `fallback()` records only the recovered stream:

<<< ./decorators-and-middleware.test.ts#pipe-order

Common ordering rules:

- Place **per-provider observability** (`traced`, latency timers) inside `fallback()` to see primary errors, and outside `fallback()` to see user-visible outcomes.
- Place **request transforms** (history pruning, prompt-cache hints) inside `agentLoop()` around `model` so they run on every loop turn rather than only once on entry.
- Place **hard budgets** (`capped`, turn limits) outside `agentLoop()` so they count cumulative output across every turn in the loop.

## Pure Core Behind a Thin Stateful Decorator Shell

Most `Provider` wrappers should remain stateless across calls: `Provider` functions must treat `request.messages` as the complete history and never hide conversation state between calls.

Per-run instrumentation—such as a resource meter or cost tracker—is a deliberate exception scoped to a single run. Keep the calculation pure (`addTurn`) and expose paired decorators from one closure so the `Provider` seam and `Tool` seam share the run's metrics without globals:

<<< ./decorators-and-middleware.test.ts#paired-meter

Create a fresh `createTurnMeter()` per run rather than sharing one closure across concurrent requests.

## Stopping Before Over-Wrapping

Decorators work best when the underlying contract stays intact. Stop adding wrappers and own the loop directly when a requirement fights the wrapper seam:

| Symptom | Better Alternative |
|---|---|
| Conversation history lives outside memory (for example, a `transcript.json` file that a `bash` tool edits mid-run) | Swap `agentLoop()` for `agentWith()` backed by a [`Session`](/packages/agent-loop#loopwithmodel-execute-session) (or write a plain `for (;;)` loop if you also need custom turn control). |
| Tool execution needs custom failure attachments or custom scheduling | Pass a custom `Answer` callback to [`loop()`](/patterns/agent-loop) or copy and modify `loop()` directly. |
| Three decorators coordinate via hidden shared flags | Replace the trio with one explicit function whose control flow reads top-to-bottom. |

## Related Recipes

- [Middleware Around an Agent](/patterns/middleware) — Concrete `askedWith`, `reported`, `guarded`, and `capped` wrappers across all three seams.
- [Tracing Providers](/patterns/tracing) — Non-invasive lifecycle observation (`asked`, `chunk`, `finished`, `failed`, `left`) with `@ai-patterns/observer`.
- [Custom Agent Loop](/patterns/agent-loop) — Unpacking `loop()` and `@ai-patterns/agent-loop` primitives when a plain loop is clearer than wrapping `agentLoop()`.
- [Freehand Agent Harness](/patterns/freehand/) — End-to-end walkthrough composing `agentWith()`, a disk-backed `Session`, `pipe()`, `retryTransient()`, `retryEmpty()`, `withRollback()`, `withMeter()`, `capped()`, and `withPromptGuard()`.
