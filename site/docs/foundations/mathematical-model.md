# Mathematical Model & Architecture

> [!NOTE]
> **Optional formal companion:** You do not need category theory or programming-language theory to use `ai-patterns`. Every package and recipe works with plain TypeScript functions, JSON arrays, and `for await` loops. This page maps those pragmatic primitives onto the mathematical structures that explain why they compose cleanly—and where real systems deliberately depart from strict laws.

## Two-Plane Architecture

Agent harnesses usually collapse into spaghetti when one abstraction tries to carry both **conversation data** (messages, tokens, tool calls, wire formats) and **runtime coordination** (nested sub-agent visibility, parallel progress streams, approval dialogs, retries, locks, and crash replay).

`ai-patterns` keeps harnesses composable by separating those concerns into two orthogonal planes:

1. **Data Plane (closed, stateless, linear):** `Provider` functions (`Request -> AsyncIterable<Part | End>`) transform plain JSON `AnyMessage[]` values. Every combinator (`loop()`, `fallback()`, `pipeline()`, `routed()`) accepts `Provider`s and returns a `Provider`.
2. **Interaction & Effect Plane (hierarchical, out-of-band, pluggable):** Execution trees (`createSpanTree()`, OpenTelemetry spans) and bi-directional human/system waits (`ask()`, `askSchema()`, durable `Step`s) live outside `Part | End` and are folded at the application edge by an interpreter (TUI, GUI, ACP server, OTLP exporter, or durable workflow engine).

```mermaid
flowchart LR
    subgraph data["Data Plane (Closed Kleisli Endomorphisms)"]
        req["Request (AnyMessage[])"] --> prov["Provider"]
        prov --> stream["AsyncIterable<Part | End>"]
        stream --> fold["append() / collect()"]
        fold --> req
    end

    subgraph effects["Interaction & Effect Plane (Rose Tree / Interaction Tree)"]
        als["AsyncLocalStorage (parentId)"] --> tree["SpanTree (Map<id, SpanNode>)"]
        tree --> vis["Vis(q, k): pendingAsk / emit"]
        vis --> h1["TUI / GUI Handler"]
        vis --> h2["ACP Handler (v1 / subagents / elicitation)"]
        vis --> h3["OTel / Durable Handler"]
    end

    prov -. "tree.provider() / tree.dispatch()" .-> als
```

## Data Plane: Kleisli Arrows & Endomorphisms

### `Provider` as a Kleisli Arrow ($A \to M(B)$)

In category theory, given a monad $M$, a **Kleisli arrow** is a morphism in the Kleisli category $\mathcal{K}(M)$ of shape $A \to M(B)$—a function producing a value of type $B$ inside a computational context $M$.

A `Provider` has that exact signature:

```ts
// A = Request (messages, system, tools, shape, signal, settings)
// M = AsyncIterable (effectful, asynchronous, cancellable stream)
// B = Part | End
type Provider<M extends AnyMessage, Out extends Part> = (
  request: Request<M>,
) => AsyncIterable<Out | End>;
```

When a downstream stage folds a `Provider`'s streamed `Part | End` chunks back into `AnyMessage[]` via `append()` or `collect()` and feeds the updated `Request` into the next stage, the input and output object types match. Every multi-step stage collapses into a **Kleisli endomorphism** in $\text{End}_{\mathcal{K}(M)}(A)$:

$$
\text{stage} : A \to M(A)
$$

Because every stage shares one uniform signature, stages compose freely via higher-order combinators and `Array.prototype.reduce()`.

### Stream vs. Coherent-Turn Fold Boundary

Finite effectful streams (`AsyncIterable`) form a monad whose `flatMap` (`concatMap`) invokes the next function once per emitted item. For LLM text generation, applying raw stream `flatMap` directly to token chunks would trigger the next stage once per token delta—fanning out into hundreds of downstream model calls instead of waiting for a complete turn.

`ai-patterns` resolves this with an explicit **fold boundary**:
- Inside a turn, chunks stream live as `AsyncIterable<Part | End>` for low-latency UI display.
- Between turns (in `loop()`, `pipeline()`, and `durableModel()`), `append()` or `collect()` folds the stream into coherent `AnyMessage[]` turns before invoking the next `Provider`.

Composition therefore operates over **async turns** (the `Async` / Resumption Kleisli category), while token streaming remains intact inside each turn.

### Algebraic Laws & Honest Boundaries

Knowing which algebraic laws hold—and exactly where real systems break them—prevents subtle bugs when refactoring pipelines and decorators (see [Combinators](/foundations/combinators#algebraic-laws-and-composition-order)):

| Operator / Transform | Algebraic Structure | Law That Holds | Honest Boundary / Caveat |
|---|---|---|---|
| `pipeline(a, b)` | **Semigroup** | Associative: $(a \circ b) \circ c = a \circ (b \circ c)$ | No general two-sided identity on multi-turn histories because `pipeline()` isolates `system`, `tools`, and prior turns. |
| `transparentPipeline(a, b)` | **Endomorphism semigroup** | Associative because $\text{demote}(\text{TextPart}) = \text{ReasoningPart}$ is idempotent ($\text{demote} \circ \text{demote} = \text{demote}$) | No strict identity: $a \circ \text{id}$ demotes $a$'s primary text into `ReasoningPart`, leaving a permanent breadcrumb in the reasoning log. |
| `fallback(a, b)` | **Monoid with absorbing primary** | Associative; a pre-chunk throwing provider is identity; a healthy $a$ absorbs $b$ | Non-distributive with `pipeline()`: `fallback(pipeline(a, b), c)` differs from `pipeline(fallback(a, c), b)` once $a$ yields any chunk. |
| `cleaned()`, `fitted()`, `stripped()` | **Idempotent retractions** | $f(f(x)) = f(x)$ | Lossy projections onto vendor-safe subsets (intentionally drop vendor-private `NativePart` or unsupported schema keywords). |
| `traced(provider, sink)` | **Observational identity** | Emits the exact same `Part \| End` stream as `provider` | Side-effecting observer (`sink`) runs out-of-band. |

### Monadic Fixed-Point Loop & Contravariant Decorators

- **Monadic fixed-point (`loop`, `agentLoop`):** `loop(model, answer)` is a **trace / fixed-point operator** in $\mathcal{K}(M)$:

  $$
  \text{loop} : (A \to M(A)) \to (A \to M(A))
  $$

  It iterates `model` and `answer` until `pendingToolCalls(messages)` is empty (or an unowned tool call remains pending) and closes the entire multi-turn cycle back into a single stateless `Provider`.
- **Contravariance (`Execute` wrappers):** A `Provider` decorator (`Provider -> Provider`) is covariant in control flow—outer wrappers run before inner wrappers on entry. An `Execute` decorator (`(Answer => Execute) => (Answer => Execute)`) wraps the incoming `Answer` callback *before* passing it inward, making it **contravariant**: syntactic outer wrappers execute *after* syntactic inner wrappers at runtime. Keep `Execute` decorators to at most one wrapper (see [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns#contravariant-wrapper-order-execute-and-answer)).

### Stateful Providers & Linear `StateT` (`loopWith`, `agentWith`, `Session`)

When a harness owns history out-of-band—for compaction, self-edited transcripts, or stop-and-resume persistence—`loopWith()` and `agentWith()` move from Cartesian Kleisli arrows ($A \to M(B)$) into a **linear `StateT`** over $M$:

$$
A \otimes S \;\multimap\; M(B \otimes S)
$$

To keep the external TypeScript boundary drop-in compatible with `Provider` (`Request -> AsyncIterable<Part | End>`), `agentWith(model, tools, session)` erases $S$ into a closed-over `Session` reference. Because a mutable `Session` has no safe copy map ($\Delta : S \to S \times S$), `loopWith()` enforces linearity dynamically via a single-flight `activeSessions` (`WeakSet<Session>`) guard that throws on concurrent overlapping calls.

Sequential laws survive this jump because `StateT` bind (`>>=`) uses each $S_t$ once ($S_0 \to S_1 \to S_2$); Cartesian laws that duplicate or discard state do not:

| Property / Combinator | Stateless `Provider` (`loop`, `agentLoop`) | Stateful `Provider` (`loopWith`, `agentWith`) |
|---|---|---|
| **Sequential turns (`>>=`, multi-turn calls)** | Holds (caller folds `append()` / `collect()` between calls) | Holds (`StateT` bind threads $S$ linearly across internal turns and consecutive calls reading `session.messages()`) |
| **Stage sequencing (`pipeline(a, b)`)** | Holds (associative semigroup; `b` receives only `[user(textPart(answer))]`) | Isolates stages rather than threading `Session`: each stateful stage needs its own `Session` so `b`'s entry `session.set(request.messages)` does not overwrite `a`'s history |
| **Fixed-point (`loop` / `loopWith`)** | Holds (trace over $M$) | Holds (trace over $\text{StateT}\langle S, M \rangle$) |
| **Execution plane (`traced`, `@ai-patterns/spans`, `ask`)** | Orthogonal Rose Tree / Interaction Tree | Unchanged — still composes out-of-band |
| **Stream vs. authoritative state** | `collect(stream)` / `append()` *is* the new history | `Session` is authoritative; compaction, disk edits, or rollbacks can diverge $S$ from the emitted stream |
| **Re-entrancy (`fanOut`, `fastest`, parallel reuse)** | Holds (duplicable arrow in $\mathcal{K}(M)$) | Breaks on a shared `Session` (`activeSessions` rejects overlap); each branch requires its own `Session` |
| **Failure recovery (`fallback(a, b)`, retries)** | Clean monoid (`b` sees untouched `request.messages`) | Outer `fallback()` still switches cleanly on pre-chunk failures when `Session.set()` has no surviving side effects; breaks when pre-chunk mutations survive failure or on mid-run/cross-turn retries (requiring explicit rollback such as `withRollback()` or versioned state) |

#### Endomorphism Monoids vs. Persistent Revisions

History transformations—appends, compaction, `cleaned()` retractions, and out-of-band transcript edits—form a **non-invertible endomorphism monoid** $\text{End}(S)$, not a group: lossy rewrites have no algebraic inverse $f^{-1}$.

- **Mutable-cell `Session`:** Strictly forward-only once $S_t$ is overwritten; recovery requires explicit snapshot/rollback hooks (such as Freehand's `fallback` slot) and cannot branch concurrently.
- **Persistent revision DAG ($H$):** Replacing $S$ with an immutable revision history $H$ (where each transition appends a child revision pointing to its parent) keeps all transitions append-only in $H$ even when the projected history shrinks or mutates. Time-travel inspection, rollback, and $O(1)$ explicit forks (`store.at(rev)`) then work by reading a monoid prefix rather than computing $f^{-1}$—while the outer `Provider` signature still hides the active head pointer inside `Session`, so parallel branches must still fork a separate `Session` handle.

## Wire Boundaries: Codec & Retraction Pairs (`provider-*` ↔ `endpoint-*`)

The provider and endpoint packages form a bidirectional codec around the canonical `Part | End` algebra:

$$
\begin{aligned}
\text{decode} &: \text{VendorWire} \to \text{AsyncIterable}\langle\text{Part} \mid \text{End}\rangle \quad (\text{\texttt{@ai-patterns/provider-*}}) \\
\text{encode} &: \text{AsyncIterable}\langle\text{Part} \mid \text{End}\rangle \to \text{VendorWire} \quad (\text{\texttt{@ai-patterns/endpoint-*}})
\end{aligned}
$$

- **Same-vendor round-trip:** $\text{encode} \circ \text{decode}$ preserves text, reasoning, tool calls, usage, and signed `NativePart` thinking blocks across Anthropic, OpenAI Responses, Chat Completions, and Vercel UI streams.
- **Cross-vendor transfer:** Applying the idempotent retraction `cleaned()` projects vendor-private `NativePart` blocks onto portable `AnyMessage[]`, allowing any composed `Provider` (including a multi-agent loop or fallback stack) to sit behind any `endpoint-*` HTTP handler with zero application changes.

## Execution Plane: Rose Trees & Ambient Effects

When an agent invokes tools and sub-agents concurrently via `Promise.all()`, the dynamic execution graph is no longer a linear call stack—it is a **Rose Tree** (a rooted tree where every node has zero or more children):

$$
\text{Tree}(E) = \text{Node}\!\left(E,\; [\text{Tree}(E)]\right)
$$

Trying to expose nested sub-agent activity through the Data Plane creates two classic anti-patterns:

| Naive Approach | Formal Problem | Practical Failure |
|---|---|---|
| **Multiplex everything onto `Provider`'s stream** | Single flat Resumption stream (`AsyncIterable<Part \| ToolLog \| SubEvent>`) | Breaks `append()`, `Session`, and `endpoint-*`; forces a giant `switch` at the consumer; serializes parallel sub-agents into one pipe. |
| **Pass layer-specific listener callbacks** (`onSubAgent`, `onToolOutput`, `onApproval`) | Abstraction leakage (same failure mode as checked-exception / prop-drilling cascades) | Wrapping a `for await` loop into a new `Provider` either blinds the caller or balloons every outer type signature. |

`createSpanTree()` ([Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents)) and `withOtelSpan()` ([OpenTelemetry & Production Observability](/patterns/opentelemetry)) solve both by fixing the **topology** instead of typing per-layer callbacks:

- **Normalized Rose Tree storage:** Store nodes in a flat `Map<string, SpanNode>` where each node holds `parentId?: string` (analogous to storing a binary heap in a flat array). Lookups and updates stay $O(1)$ by `call.id` / `spanId`, while `parentId` encodes the exact hierarchy at any depth.
- **Tail-resumptive Reader/Writer effect (`AsyncLocalStorage`):** One-way logging (`emit`) and span parenting are tail-resumptive algebraic effects—isomorphic to dynamic scoping. Binding the active span in `AsyncLocalStorage` across iterator creation, `iter.next()`, and `iter.return()` propagates `parentId` across `await` and concurrent `Promise.all` branches without adding fields to `Request`.
- **Encapsulation becomes a choice:** Any composite `Provider` can remain **transparent** (open child spans), **opaque** (run under a no-op observer), or **summarized** (fold child spans into a parent status update, as core ACP v1 requires).

## Bi-Directional Interactivity: Interaction Trees & Polynomial Functors

Adding per-tool human input (`await span.ask(...)`) upgrades the Execution Plane from a one-way `Writer` (`void`) into an **Interaction Tree** (a coinductive Free Monad over visible request/response steps):

$$
T(R) = \text{Ret}(R) \;\mid\; \text{Tau}\!\left(T(R)\right) \;\mid\; \text{Vis}\!\left(q \in Q,\; k : A(q) \to T(R)\right)
$$

- **$\text{Ret}(R)$:** The tool completes and returns its `ToolResult`.
- **$\text{Tau}(T(R))$:** Internal async execution and one-way `emit()` events.
- **$\text{Vis}(q, k)$:** A suspended interaction asking question $q \in Q$ and parking its continuation $k : A(q) \to T(R)$. In TypeScript, $k$ is the `Promise` resolver stored in `node.pendingAsk.respond(res)`.

### Polynomial Functors for Typed `ask()`

Because different tools expect different answer types, the question/answer signature forms a **polynomial functor**:

$$
P(X) = \sum_{q \in Q} X^{A(q)}
$$

Each question $q \in Q$ indexes its own dependent answer type $A(q)$:

| Variant | Question Set $Q$ | Dependent Answer Type $A(q)$ | Best Fit |
|---|---|---|---|
| **Closed catalog (`createSpanTree<I>()`)** | `(kind, I[kind]["req"])` (e.g. `approve`, `text`, `choose`) | `I[kind]["res"]` | Applications with a known set of UI widgets (TUI, Electron, web app). |
| **Open schema (`askSchema(span, S, msg)`)** | JSON Schema object $S$ + prompt message | `Infer<S>`, validated at runtime via `parse(S, raw)` | Plugin ecosystems, MCP tools, and ACP `elicitation`. |

### F-Algebras (Effect Handlers / Interpreters)

Tools only *perform* abstract operations (`emit`, `ask`); they never render UI or speak transport protocols. At the composition root, the host supplies an **F-Algebra** (effect handler) that interprets the exact same Interaction Tree into a target runtime:

| Host / Transport | Interpretation of Rose Tree Nodes | Interpretation of $\text{Vis}(q, k)$ (`ask`) |
|---|---|---|
| **Desktop / Web GUI** | Nested collapsible cards grouped by `parentId` with pending-ask badges bubbled upward. | Independent parked prompts per card; user answers in any order (`respond(res)`). |
| **Single-cursor TUI (`stdin`)** | Indented cards in a terminal `Container`. | Serialized through a FIFO `createPromptQueue()` mutex while non-interactive tools stay parallel. |
| **ACP (`subagents` + `elicitation`)** | Child `"provider"` spans map to child ACP `sessionId`s via `subagent_update` + `{ type: "session" }`. | `"approve"` → `session/request_permission`; schema forms → `elicitation/create` (`mode: "form"`). |
| **Core ACP v1** | Child spans fold into summarized `tool_call_update` text on the parent tool call. | `"approve"` → `session/request_permission`; unsupported form asks return a model-readable fallback `ToolResult`. |
| **Durable Workflows** | Memoized `Step` keys prefixed by parent `call.id`. | Replace RAM `Promise`s with `ctx.awakeable()` / `step.waitForEvent()` or park on unowned `pendingToolCalls()`. |

## Failure, Budgets, Concurrency & Replay

Pure category theory explains why `Provider`s and `SpanTree`s compose; operational and resource logic governs how deep, concurrent, long-running harnesses stay safe:

### Recoverable Values (`Either`) vs. Fatal Effects (`ExceptT`)

`ai-patterns` treats two failure classes differently (see [Errors as Values & Boundary Parsing](/foundations/errors-as-values)):

- **Recoverable domain errors** (non-zero exit code, missing file, denied command): encoded as tagged **values** (`toolFailure()`, `End.reason`) inside the Data Plane so the agent loop continues and the model can self-correct.
- **Fatal harness errors** (`BudgetExceededError`, cancelled `AbortSignal`, invalid `SchemaError`): **non-resumptive exception effects** (`ExceptT`). `answerFatalAware()` rethrows them past `toolFailure` conversion so the continuation tree short-circuits immediately to the root and runs `finally` cleanups (`iter.return()`, `cancelAsk`, lock release).

### Generator-Level Invariants (Structural Induction)

Caller-side limits (`capped({ maxTurns })` on one agent) do not bound total spend when an agent fans out into parallel sub-agents. Every composite `Provider` in the library is generated from leaf `model` calls; placing `withGlobalBudget(budget)` on the shared **leaf `model` generator** guarantees by structural induction that every nested `agentLoop()`, `agentWith()`, `pipeline()`, or ad-hoc `for` loop sharing that leaf respects the global circuit breaker—even if a child omits outer wrappers.

### Fractional Permissions & Acyclic Lock Ordering (`createRWLock`)

Caller-side serialization (`sequential`) only serializes siblings inside one `agentWith()` loop and leaves parallel **cousins** uncoordinated on shared files or databases. Moving coordination to the **resource** mirrors Concurrent Separation Logic's **fractional permissions**:

- `withRead(signal, fn)` grants a shared read fraction (unlimited parallel cousins).
- `withWrite(signal, fn)` grants exclusive ownership across siblings, cousins, and nested descendants.
- **Ask Before Lock (acyclic wait order):** Never hold a resource lock across a $\text{Vis}(q, k)$ human-input wait (`await span.ask(...)`). Acquiring locks only after `ask()` resolves—and wiring `AbortSignal` into lock acquisition—prevents cyclic deadlocks and zombie waiters.

### Deterministic Replay (`Step` Memoization)

Because `loop()` is a pure function over plain JSON `AnyMessage[]` with no hidden timers or randomness, memoizing its two leaf effect seams (`durableModel()` and `durableAnswer()`, with parent `call.id`-scoped step keys for parallel sub-agents) lifts the entire Kleisli algebra into replay-based durable execution engines (Temporal, Cloudflare Workflows, Restate, Inngest, DBOS) with zero changes to `loop()` or tool logic. When using stateful `loopWith()` or `agentWith()`, any out-of-band `Session` reads (such as disk-edited `transcript.json`) must also be deterministic across replays or memoized as durable steps.

## Master Rosetta Stone

| `ai-patterns` Symbol / Pattern | Mathematical / PL Concept | Reference Page |
|---|---|---|
| `Provider` (`Request -> AsyncIterable<Part \| End>`) | Kleisli arrow ($A \to M(B)$) / Kleisli endomorphism ($A \to M(A)$) | [Overview & Core Model](/guide/) |
| `append()` / `collect()` | Turn fold boundary (stream → coherent `AnyMessage[]`) | [Streaming & Folding](/guide/streaming) |
| `loop()` / `agentLoop()` | Stateless monadic fixed-point / trace operator in $\mathcal{K}(M)$ | [Custom Agent Loop](/patterns/agent-loop) |
| `loopWith()` / `agentWith()` / `Session` | Linear `StateT` ($A \otimes S \multimap M(B \otimes S)$) + endomorphism monoid $\text{End}(S)$ (enforced via `activeSessions`) | [`@ai-patterns/agent-loop`](/packages/agent-loop) |
| `pipeline()` / `transparentPipeline()` | Endomorphism semigroup (idempotent `demote` to `ReasoningPart`) | [Pipelines & Routers](/patterns/pipelines-and-routers) |
| `fallback()` | Monoid with absorbing primary | [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |
| `cleaned()` / `fitted()` / `stripped()` | Idempotent retractions ($f \circ f = f$) | [Settings & History Cleanup](/guide/settings-and-history) |
| `provider-*` ↔ `endpoint-*` | Bidirectional codec / approximate isomorphism | [Endpoints](/endpoints/anthropic/) |
| `Execute` wrapper (`(Answer => Execute)`) | Contravariant higher-order decorator | [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) |
| `traced()` | Observational identity / push sideband | [Tracing Providers](/patterns/tracing) |
| `createSpans()` / `toRoseTree()` / `withOtelSpan()` | Rose Tree + tail-resumptive Reader/Writer effect (`AsyncLocalStorage`) | [`@ai-patterns/spans`](/packages/spans), [Nested Agents & Span Trees](/patterns/nested-agents) |
| `createAskChannel()` / `askSchema()` | Interaction Tree ($\text{Vis}(q, k)$) over a polynomial functor ($\sum_{q \in Q} X^{A(q)}$) | [`@ai-patterns/spans`](/packages/spans), [Nested Agents & Span Trees](/patterns/nested-agents) |
| `toolFailure()` vs. `answerFatalAware()` | `Either` value vs. non-resumptive `ExceptT` effect | [Errors as Values](/foundations/errors-as-values) |
| `withGlobalBudget()` | Generator-level invariant (structural induction) | [Nested Agents & Span Trees](/patterns/nested-agents) |
| `createRWLock()` | Fractional permissions (Concurrent Separation Logic) | [Nested Agents & Span Trees](/patterns/nested-agents) |
| `durableModel()` / `durableAnswer()` | Memoized leaf algebra for deterministic replay | [Durable Workflows](/patterns/durable-workflows) |

## Related Pages

- [Combinators](/foundations/combinators) — Pragmatic combinator rules, custom combinators (`fastest`, `fanOut`), and nesting behavior.
- [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) — Choosing between piped `Provider` combinators, parented span trees, and plain imperative loops.
- [`@ai-patterns/spans`](/packages/spans) — Standalone Rose Tree execution spans (`createSpans()`, `foldSpan()`, `toRoseTree()`) and bi-directional `AskChannel` (`createAskChannel()`, `askSchema()`).
- [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) — Complete runnable TypeScript implementation of `createSpanTree()`, `askSchema()`, `withGlobalBudget()`, `answerFatalAware()`, and `createRWLock()`.
- [Durable Workflows](/patterns/durable-workflows) — Deterministic replay and cross-restart waits across Temporal, Cloudflare Workflows, Restate, Inngest, and DBOS.
