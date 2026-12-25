# Effect-ts Integration

`@ai-patterns/conversation`, `@ai-patterns/provider-*`, and `@ai-patterns/endpoint-*` have zero dependency on `@ai-patterns/agent-loop`, `@ai-patterns/spans`, `@ai-patterns/fallback`, or `@ai-patterns/observer`. In an **Effect-ts** (`effect@^3.x`) codebase, keep Effect in charge of control flow, dependency injection (`Layer`), typed errors (`E`), structured concurrency, and tracing (`Effect.withSpan`), while using `ai-patterns` as your cross-vendor streaming wire codec and plain-JSON history model (`AnyMessage[]`, `cleaned()`, `parseMessages()`).

```sh
npm install effect@^3 @ai-patterns/conversation @ai-patterns/provider-anthropic @anthropic-ai/sdk
```

All runnable helpers and regression tests on this page live in `site/docs/patterns/effect.test.ts` and run under `cd site && npm test`.

## Architecture Seam (Data Plane vs. Effect Runtime)

Lift each leaf `Provider` into an `EffectProvider` (`(request) => Stream.Stream<Out, E, R>`) once at the vendor boundary, write tools and nested sub-agents natively in Effect, and optionally lower the outermost `EffectProvider` back to a standard `Provider` for `@ai-patterns/endpoint-*`:

```text
provider-* (Anthropic / OpenAI / Gemini)
  └─ fromProvider() ──▶ EffectProvider (Stream<Part | End, ProviderError>)
                          └─ effectAgentLoop() + effectTool() + sub-agents (full R, E, Scope, FiberRef, spans)
                               └─ toProvider(agent, runtime) ──▶ endpoint-* (HTTP / SSE)
```

- **Full Effect semantics across arbitrary sub-agent depth:** `Context.Tag` / `Layer` requirements (`R`), typed fatal errors (`E`), `Scope` finalizers, `FiberRef`s, and `Effect.withSpan` parent→child trees flow across parallel tool calls and nested sub-agents without `Runtime.runPromise` bridges.
- **Plain-JSON history portability:** Histories stay standard `AnyMessage[]` values, so `append()`, `pendingToolCalls()`, `cleaned()` mid-conversation vendor switches, `totalUsage()`, and `parseMessages()` work unchanged inside Effect.
- **When shallow bridging is enough:** If your application already runs on `@ai-patterns/agent-loop` and only needs occasional leaf calls into an Effect service (without nested Effect sub-agents), bridging individual tool runners with `Runtime.runPromiseExit` works—see [Bringing Effect-ts into `@ai-patterns/agent-loop`](#bringing-effect-ts-into-ai-patterns-agent-loop) below for the exact error and cancellation rules.

## Lifting a Provider (`fromProvider`)

`fromProvider()` adapts any `@ai-patterns/provider-*` (preserving generic `Takes<RReq, C>` chunk and vendor `NativePart` / `End` types) into an `EffectProvider` whose fiber interruption cancels the underlying vendor HTTP request cleanly:

<<< ./effect.test.ts#from-provider

Key cancellation details:

- **Abort before `iterator.return()` (LIFO safety):** `Effect.Scope` runs finalizers in LIFO order. Registering `controller.abort()` in an outer finalizer before `Stream.fromAsyncIterable()` would run `iterator.return()` first—hanging behind an in-flight `iterator.next()` until the HTTP request times out. A single finalizer that calls `controller.abort()` *before* `await iterator.return?.()` avoids that deadlock.
- **Preserves caller `request.signal`:** When `request.signal` is already supplied, `AbortSignal.any([request.signal, controller.signal])` composes both signals rather than overwriting the caller's signal.
- **Typed transport boundary:** Both synchronous setup throws and async stream failures map into `ProviderError`, where you can inspect vendor status codes (for example, separating retryable HTTP `429`/`5xx` from terminal `400` errors).

## Typed Tools & Error Boundaries (`effectTool` & `answerEffect`)

`effectTool()` pairs an `effect/Schema` definition (`JSONSchema.make()` for `ToolSpec.schema`, `Schema.decodeUnknown()` at runtime) with an Effect runner. `answerEffect()` composes a heterogeneous list of `EffectTool`s into one `EffectAnswer` whose `R` and `E` types are the exact unions of the tools' requirements and errors:

<<< ./effect.test.ts#effect-tool

Error channel behavior mirrors [`answerWith()`](/foundations/errors-as-values):

- **Invalid model tool arguments (`ParseError`):** Converted inside `effectTool()` into a formatted `toolFailure()` (`ParseResult.TreeFormatter.formatErrorSync()`) so the model sees the validation message and can self-correct without failing `E`. Unsupported `JSONSchema.make()` AST errors throw synchronously at tool construction time (matching `isSchemaError()`).
- **Recoverable domain errors vs. fatal errors:** Pass a `Predicate.Refinement` to `answerEffect(tools, isRecoverable)` to fold expected domain errors (such as `OrderNotFound`) into `toolFailure()` and **subtract them from the TypeScript `E` channel**. Unmatched fatal errors (such as `DatabaseDown`), defects (`Cause.Die`), and interruptions (`Cause.Interrupt`) propagate cleanly out of the loop.

## Effect-Native Agent Loop (`effectLoop` & `effectAgentLoop`)

`effectLoop()` and `effectAgentLoop()` preserve the turn invariants of [`loop()` and `agentLoop()`](/packages/agent-loop) directly on Effect `Stream` and `Effect.forEach`:

<<< ./effect.test.ts#effect-loop

Invariants preserved from `@ai-patterns/agent-loop`:

- **Re-runnable `Stream`:** Loop state is allocated inside `Stream.suspend()`, so retrying or re-consuming the same `Stream` never shares state across runs.
- **Entry pending calls & unowned tool deferral:** Checks `pendingToolCalls(messages)` on entry before calling `model`, merges owned tool specs with `request.tools` (rejecting duplicate tool names), and exits cleanly whenever an unowned tool call returns `null`.
- **`end === "pause"` continuation:** Automatically re-invokes `model` while the last turn ends with `reason: "pause"`.
- **Fail-fast sibling interruption:** `Effect.forEach(..., { concurrency: "unbounded" })` interrupts all parallel sibling tools and sub-agents (and runs `fromProvider()`'s `AbortController` finalizer on their in-flight HTTP calls) as soon as one branch fails fatally or the outer fiber is cancelled.

## Pre-First-Chunk Failover (`fallbackBeforeFirstChunk`)

Plain `Stream.catchAll` and `Stream.retry` can trigger *mid-stream*—splicing a second model's tokens onto a partial sentence already shown to the user. `fallbackBeforeFirstChunk()` guards failover to pre-first-chunk errors only:

<<< ./effect.test.ts#fallback

- Allocates `emitted` inside `Stream.suspend()` so the stream stays re-runnable, and updates it in element-level `Stream.tap` (not `Stream.tapChunks`, which can fire on empty `Chunk`s).
- `Stream.catchAll` ignores `Cause.Interrupt` and `Cause.Die`, so cancelled requests and defects never fail over. Apply the same `emitted` guard before using `Stream.retry` on streaming providers.

## Exposing Endpoints (`toProvider`)

To serve an `EffectProvider` through `@ai-patterns/endpoint-anthropic`, `@ai-patterns/endpoint-openai`, `@ai-patterns/endpoint-chat-completions`, or `@ai-patterns/endpoint-vercel-ui`, lower it back to a standard `Provider` once at the HTTP edge with `toProvider()`:

<<< ./effect.test.ts#to-provider

Wiring an Effect agent into [`@ai-patterns/endpoint-vercel-ui`](/endpoints/vercel-ui/) takes two lines:

<<< ./effect.test.ts#endpoint

- **TTFB cancellation:** `Stream.interruptWhen(onAbort)` interrupts the Effect fiber immediately when `request.signal` aborts—even while waiting for the first token—rather than queuing behind an in-flight `iterator.next()`.
- **`conversation.ts` abort contract:** Because `Stream.interruptWhen` terminates the stream cleanly (`done: true`), `toProvider()` calls `signal?.throwIfAborted()` after the `for await` loop so `collect()`, `fallback()`, and `endpoint-*` see a thrown `AbortError` on cancellation while early consumer `break` exits cleanly without throwing.
- **Error propagation:** Typed `E` failures surface as `FiberFailure` rejections on the async iterable; unwrap with `Cause.squash()` inside an `endpoint-*` `onError` callback if you want custom HTTP status mapping.

## End-to-End Composition Root

This complete example wires a `lead` agent that delegates two parallel order checks to a `worker` sub-agent using Effect DI (`OrderRepo` `Context.Tag` / `Layer`), `effect/Schema`, `OrderNotFound` recovery, fatal `DatabaseDown` propagation, and `Effect.withSpan`:

<<< ./effect.test.ts#composition

- `OrderRepo` bubbles automatically from `lookupOrder` → `worker` → `delegateOrder` → `lead`, and is satisfied once at the edge with `Effect.provide(OrderRepoLive)`.
- `OrderNotFound` is folded into a model-readable `toolFailure()` inside `worker` and removed from `lead`'s `E` channel; `DatabaseDown` stays in `E` and interrupts parallel siblings if triggered.
- `Effect.withSpan("agent:lead")` → `Effect.withSpan("subagent:worker")` → `Effect.withSpan("tool:lookup_order")` builds a parented span tree automatically. To export those spans with GenAI semantic conventions (`gen_ai.usage.*` on `isEnd(chunk)`), attach `Effect.annotateCurrentSpan` in a `Stream.tap` and export via `@effect/opentelemetry`—see [OpenTelemetry & Production Observability](/patterns/opentelemetry) for the attribute names and token-inclusion semantics.

## Coordination Mapping & Shared Invariants

You do not need to re-port `@ai-patterns/agent-loop`'s `Session`, `@ai-patterns/spans`, or the plain-TS concurrency helpers from [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents)—Effect already provides native primitives for each, while the **architectural placement rules** stay the same:

| Concern | Plain-TS `ai-patterns` | Effect-ts Equivalent | Shared Architectural Invariant |
|---|---|---|---|
| Parallel dispatch & fail-fast | `parallel()` | `Effect.forEach(..., { concurrency })` | Sibling cancellation on fatal errors |
| Session mutual exclusion | `loopWith()` `activeSessions` guard | `Effect.Semaphore.make(1)` / `SynchronizedRef` | Persist non-tool replies *before* emitting `End`; merge resumed tool results via `attachTurn()` semantics |
| Global spend / turn budgets | `withGlobalBudget()` | Shared `Ref` / `SynchronizedRef` service | **Leaf-level placement:** wrap the shared leaf `EffectProvider` `Layer`, not individual agent loops, so parallel sub-agents cannot bypass the cap |
| Cousin resource locking | `createRWLock()` | `Effect.Semaphore` / `STM` `TReentrantLock` | **Resource-level placement:** `concurrency: 1` only serializes siblings; put locks on the shared workspace/DB `Layer` |
| Mid-tool HITL prompts | `createAskChannel()` | `Deferred` + `Ref` + `PubSub` + `Effect.onInterrupt` | **Ask Before Lock:** never hold a `Semaphore` permit across a human `Deferred.await` |
| UI Rose Tree projection | `@ai-patterns/spans` `tree.ts` | Reuse `foldSpan()` / `toRoseTree()` directly | `tree.ts` is pure JSON/functions with zero Node/ALS imports; drive `SpanEvent`s from `FiberRef` + `PubSub` if you need nested UI cards |

## Trade-Offs & Caveats

### Bringing `ai-patterns` into an Effect-ts Codebase

| Area | Behavior & Trade-Off |
|---|---|
| **HTTP client (`@effect/platform`)** | Each `@ai-patterns/provider-*` wraps the official vendor SDK over standard `fetch`, bypassing `@effect/platform`'s `HttpClient`. Apply middleware, retries, and test doubles at the `EffectProvider` service `Layer` (or pass a custom `fetch` to the vendor SDK). |
| **Leaf error typing** | Leaf `Provider`s throw untyped vendor SDK exceptions (`unknown`). Normalize and tag them once inside `fromProvider()` (for example, mapping HTTP `429`/`5xx` to retryable tagged errors and `400` to terminal errors). |
| **Plain JSON vs. `effect/Schema` / `Data`** | `AnyMessage[]`, `Part`, and `parseMessages()` are plain TypeScript interfaces and a throwing boundary validator rather than `effect/Schema` codecs or `Equal`/`Hash` `Data` types. Wrap `parseMessages()` in `Effect.try` at persistence/HTTP boundaries. |
| **`JSONSchema.make()` & `$defs`/`$ref` with `fitted()`** | `effect/Schema`'s `JSONSchema.make()` emits `$defs` and `$ref` for identified, reused, or recursive schemas. `fitSchema()` in `@ai-patterns/conversation` only recurses into `properties`, `items`, and `anyOf`—it does **not** walk `$defs` or resolve `$ref`—so a provider's `fitted()` helper alone will not close or rewrite objects inside `$defs`. Keep tool schemas flat/inline or normalize `$defs` before sending to strict vendor dialects. |
| **When `@effect/ai` is simpler** | If your stack is all-in on `@effect/platform` `HttpClient`, `@effect/workflow`, and native `effect/Schema` end-to-end—and you do not need `ai-patterns`'s cross-vendor `cleaned()` histories or `endpoint-*` handlers—first-party `@effect/ai` avoids even the thin `fromProvider()` leaf bridge. |

### Bringing Effect-ts into `@ai-patterns/agent-loop`

If you keep `@ai-patterns/agent-loop` as the outer loop and run Effect code inside tool runners via `Runtime.runPromiseExit(runtime)(effect, { signal: ctx.signal })`:

- **Shallow leaf tools work**, provided you inspect `Exit` explicitly so expected domain errors become `toolFailure()`, while `Cause.Die` defects, interruptions, and fatal errors rethrow past `answerWith()` (otherwise `answerWith()` converts thrown `FiberFailure`s into model-readable tool errors).
- **Parallel sibling cancellation** is built into `@ai-patterns/agent-loop`'s `parallel()` dispatcher: when a tool throws a fatal error (re-thrown past `answerWith(tools, rethrow)`), `parallel()` aborts sibling calls via a linked per-batch `AbortSignal` and awaits teardown (`Promise.allSettled`) so sibling Effect fibers interrupt cleanly when they forward `ctx.signal`.
- **Nested Effect sub-agents lose Effect context across `Provider` hops:** Crossing `Effect -> AsyncIterable -> Effect` strips `R`, `E`, `Scope`, `FiberRef`, and parent `Effect.withSpan` unless each tool re-captures `Effect.runtime()` and constructs a fresh child `Provider`. Switch to `effectLoop()` as soon as sub-agents are Effect code.

## Related Pages

- [Custom Agent Loop](/patterns/agent-loop) — Plain-TS `loop()` source code and turn invariants.
- [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) — Leaf-level budgets, cousin resource locks, Ask-Before-Lock, and Rose Tree span projection.
- [OpenTelemetry & Production Observability](/patterns/opentelemetry) — GenAI semantic conventions (`gen_ai.*`), token-inclusion rules, and OTLP export.
- [Durable Workflows](/patterns/durable-workflows) — Integrating `loop()` and `collect()` with Temporal, Cloudflare Workflows, Restate, Inngest, DBOS, and Vercel Workflow DevKit.
- [Vercel AI SDK `useChat` Endpoint](/endpoints/vercel-ui/) — Serving any `Provider` (including `toProvider()`) over the UI Message Stream v1 protocol.
