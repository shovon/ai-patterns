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
| `fallback(a, b)` | **Monoid (up to error identity) with absorbing primary** | Associative; a pre-chunk throwing provider is a left identity on non-aborted requests (and two-sided up to which pre-chunk error is thrown); a healthy $a$ absorbs $b$ | Right-composing `fallback(p, failEmpty)` replaces a pre-chunk error from `p` with `failEmpty`'s error; non-distributive with `pipeline()`: `fallback(pipeline(a, b), c)` differs from `pipeline(fallback(a, c), b)` once $a$ yields any chunk. |
| `cleaned()`, `fitted()`, `stripped()` | **Idempotent retractions** | $f(f(x)) = f(x)$ | Lossy projections onto vendor-safe subsets (intentionally drop vendor-private `NativePart` or unsupported schema keywords). |
| `traced(provider, sink)` | **Observational identity** | Emits the exact same `Part \| End` stream as `provider` | Side-effecting observer (`sink`) runs out-of-band. |

### Big-Operator Folds & Conditional Loops

In algebra, any associative binary operation $\oplus : T \times T \to T$ lifts canonically into an $n$-ary "big operator" (just as $+$ lifts to $\sum$ and $\times$ lifts to $\prod$):

$$
\bigoplus_{i=1}^{n} p_i \;=\; p_1 \oplus p_2 \oplus \cdots \oplus p_n
$$

Because `ai-patterns`'s binary `Provider` combinators (`pipeline()`, `transparentPipeline()`, `fallback()`) are closed under composition and associative, callers can iterate them either **over an array** (a finite fold / list catamorphism) or **over a runtime condition** (guarded iteration / conditional fold) while keeping the result a single `Provider`.

#### Folding Over Arrays (`reduce` / Semigroup vs. Monoid)

For any non-empty array, associativity guarantees that left-associated grouping (`providers.reduce(op)`) and right-associated grouping (`providers.reduceRight((right, left) => op(left, right))`, flipping callback arguments to preserve operand order for non-commutative operators) produce the same composite `Provider`, independent of parenthesization. The algebraic structure from [Algebraic Laws & Honest Boundaries](#algebraic-laws-honest-boundaries) determines the empty-array boundary ($n = 0$):

| Binary Operator | Structure | Big-Operator Form | Empty-Array Boundary ($n = 0$) | TypeScript Realization |
|---|---|---|---|---|
| `pipeline(a, b)`, `transparentPipeline(a, b)` | **Semigroup** (no general two-sided identity) | $\bigodot_{i=1}^{n} p_i \;\;(n \ge 1)$ | **Non-empty arrays only:** `[]` has no neutral `Provider` on arbitrary histories because `pipeline()` isolates `system`, `tools`, and prior turns (and `transparentPipeline()` demotes primary text to `ReasoningPart`). | `stages.reduce(pipeline)` (throws on `[]` without an explicit base stage) |
| `fallback(a, b)` | **Monoid up to pre-chunk error identity** (left identity on non-aborted requests) | $\bigoplus_{i=1}^{n} p_i \;\;(n \ge 0)$ | **Arbitrary arrays ($n \ge 0$) with error-identity caveat:** `failEmpty` is the empty-array result and a left identity on non-aborted requests (left-folding `models.reduce(fallback, failEmpty)` preserves the last failing model's error for $n \ge 1$). Placing `failEmpty` on the right (`fallback(p, failEmpty)`) catches a pre-chunk error from `p` and replaces it with `failEmpty`'s error, so it is only a two-sided identity up to "fails before yielding" equivalence. | `models.reduce(fallback, failEmpty)` (prefer left fold so $n \ge 1$ preserves the final model's error) |
| `pipe(...wraps)` over `Provider -> Provider` | **Endomorphism monoid** (strict two-sided identity `p => p`) | $w_n \circ \cdots \circ w_1 \;\;(n \ge 0)$ | **Arbitrary arrays ($n \ge 0$):** folding `[]` returns the identity decorator `p => p`. | `wraps.reduce((p, wrap) => wrap(p), base)` |

Because big operators remain closed over `Provider`, they nest like $\sum$ and $\prod$ expressions—for example, a multi-stage pipeline in which each stage has its own fallback chain:

$$
\bigodot_{i=1}^{n} \left(\bigoplus_{j=1}^{m_i} p_{i,j}\right)
$$

Because `fallback()` does not distribute over `pipeline()`, swapping the outer $\bigodot$ and inner $\bigoplus$ changes the failure boundary from per-stage failover to whole-pipeline failover (see [Nesting Order: `fallback()` and `pipeline()`](/foundations/combinators#nesting-order-fallback-and-pipeline)).

#### Looping Over Conditions (`while` / `until` Iteration)

Instead of iterating over a fixed index set $i \in \{1, \dots, n\}$, a combinator can iterate a binary operation dynamically until a runtime predicate `done` holds (up to an explicit bound $N_{\max}$):

- **Sequential refinement (`pipeline`-style `do ... while` / Kleene plus $a^+$):** Run an initial stage, fold its turn output, and repeatedly chain the next stage via `pipeline`-style turn handoff while `!done(output)` and `attempt < maxIterations` (see [`refineUntil()`](/foundations/combinators#condition-driven-iteration-refineuntil)). Because `pipeline()` is a semigroup with no general identity ($1$), conditional pipeline iteration executes **at least once**—a guarded Kleene plus ($a^+ = a \circ (1 + a^+)$) rather than a zero-step Kleene star ($a^* = 1 + a \circ a^*$). A zero-step pass-through only exists when the caller explicitly defines a base output for zero iterations.
- **Conditional failover (`fallback`-style retry loop):** Generate candidate attempts lazily while an error predicate `retryable(err)` holds and `attempt < maxAttempts`, folding them under `fallback()`'s commit-on-first-chunk semantics:

  $$
  \bigoplus_{k=1}^{K} p_k, \qquad K = \min\!\left(\{k \ge 1 \mid p_k \text{ yields or } \neg\,\text{retryable}(e_k)\} \cup \{N_{\max}\}\right)
  $$

  Unlike a static `models.reduce(fallback)`, each subsequent candidate $p_{k+1}$ can incorporate backoff, jitter, or failure context from $e_k$—an unfold-then-fold (**hylomorphism**) closed into one `Provider`.
- **Honest boundaries (buffering & termination):** Evaluating `done(output)` on a completed turn requires either buffering intermediate turns (like `pipeline()`) or demoting intermediate `TextPart` chunks to `ReasoningPart` chunks (like `transparentPipeline()`, which commits an outer `fallback()` on the first chunk). Because stochastic model outputs may never satisfy `done(output)`, condition-driven loops are partial unless paired with an explicit `maxIterations` bound, `request.signal` checks, or a leaf-level `withGlobalBudget()` circuit breaker.

### Monadic Fixed-Point Loop, Encapsulated Trace Laws & Contravariant Decorators

- **Operational fixed-point loop & encapsulated trace (`loop`, `agentLoop`):** On its raw stream, `loop(model, answer)` is a **transparent operational fixed-point loop** in $\mathcal{K}(M)$: it iterates `model` and `answer` until `pendingToolCalls(messages)` contains no owned calls while yielding *every* model chunk—including `ToolCall`s—and every executed `ToolResult` onto the output stream. Because those internal tool events remain observable on the raw stream, `loop()` itself does not hide its feedback wire. When a caller **projects out intermediate tool turns**—for example, via `text()`, `pipeline()`, or wrapping an `agentLoop()` inside a sub-agent `Tool`—the internal channel $T_{\text{int}}$ is hidden, and the encapsulated boundary behaves like a Joyal–Street–Verity **categorical trace** over $T_{\text{int}}$:

  $$
  \operatorname{Tr}^{T_{\text{int}}}_{X,Y} : \left(X + T_{\text{int}} \to Y + T_{\text{int}}\right) \;\longrightarrow\; (X \to Y)
  $$

  Under that encapsulated projection (and with explicit operational boundaries on the raw stream), the trace laws guide safe refactorings:
  - **Vanishing:** On clean histories with no pending tool calls (and non-paused turns), `loop(m, () => null)` is an identity over `m`, and `agentLoop(m, [])` matches `m` whenever `request.tools` is already provided (because `withTools()` normalizes an omitted `request.tools` to `tools: []`). If `request.messages` already contains unanswered tool calls, `loop()` exits without calling `m` (whereas calling `m` directly would invoke it), and `loop()` also auto-continues `end === "pause"` turns. Tracing two disjoint, independent toolsets sequentially equals tracing their union up to mixed-batch result ordering and cross-layer sequentialization (see below).
  - **Tightening (naturality):** Pure Data-Plane outer transforms that do not inspect internal tool calls or `ToolResult`s (such as attaching constant `system` instructions or `settings` defaults) commute across the loop boundary whenever the `Execute` dispatcher does not read the transformed request fields (which holds for the default `parallel` and `sequential` dispatchers, since they ignore `Execute`'s third `request` argument; custom request-aware `Execute` dispatchers that read `system` or `settings` observe whether the transform wraps the outer loop or only the inner `model`). Sideband observers such as `traced()` also do *not* commute: wrapping the outer `agentLoop()` records one combined trace including `ToolResult`s, whereas wrapping the inner `model` records per-turn model calls without `ToolResult`s.
  - **Sliding (dinaturality):** Under the encapsulated projection, for transforms that preserve the schema-validation and tool-ownership/deferral boundary—such as post-execution `ToolResult` transforms or input transforms that do not alter whether `answerWith()` validates or defers a `ToolCall`—applying the transform inside a `Tool` wrapper versus before feeding results back into the loop is equivalent. Pre-validation input rewrites do *not* slide freely across `answerWith()`, because `answerWith()` validates raw `ToolCall.input` against `ToolSpec.schema` before invoking `Tool.run()`, and on the raw `loop()` stream callers can still observe whether a transform ran before or after the emitted `ToolCall` / `ToolResult`.
  - **Int-construction (Geometry of Interaction):** Any traced category generates bidirectional dialogue morphisms, formally modeling two encapsulated `Provider`s conversing with each other (such as critic/actor pairs or simulated users against an agent).
- **Contravariance (`Execute` wrappers):** A `Provider` decorator (`Provider -> Provider`) is covariant in control flow—outer wrappers run before inner wrappers on entry. An `Execute` decorator (`(Answer => Execute) => (Answer => Execute)`) wraps the incoming `Answer` callback *before* passing it inward, making it **contravariant**: syntactic outer wrappers execute *after* syntactic inner wrappers at runtime. Keep `Execute` decorators to at most one wrapper (see [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns#contravariant-wrapper-order-execute-and-answer)).

### Algebraic Effect Handlers & Partial Tool Discharge

In `loop()`, any `ToolCall` that `answer` returns `null` for causes the loop to stop and yield the unanswered call upward to the caller. Formally, `ToolCall`s act as **unhandled algebraic effect operations** $\Sigma$, and a stateless `agentLoop(model, T_1)` is a **deep algebraic effect handler** (Plotkin & Pretnar) that discharges $T_1 \subseteq \Sigma$ while re-emitting $\Sigma \setminus T_1$:

$$
\text{agentLoop}\!\left(\text{agentLoop}(m, T_1),\, T_2\right) \;\simeq\; \text{agentLoop}(m,\, T_1 \cup T_2) \quad (T_1 \cap T_2 = \emptyset,\;\text{independent tools, up to mixed-batch order})
$$

- **Staged capability discharge:** Inner `agentLoop()` layers can discharge pure or local tools (search, calculation, read-only queries) while outer layers discharge privileged or UI-bound tools (approvals, client-side tools, human-in-the-loop waits) without changing the `Provider` signature between layers.
- **Disjointness & collision boundary:** Nested `agentLoop()` enforces $T_1 \cap T_2 = \emptyset$ strictly: the outer loop forwards its specs in `request.tools`, and the inner `withTools()` throws a duplicate-name error before invoking `model` when names overlap. Scoped shadowing (inner overriding outer) requires composing raw `loop()` / `firstAnswer()` handlers without registering duplicate specs.
- **Mixed-batch ordering & concurrency boundary:** When a single model turn emits calls from both layers—for example, `[outerCall, innerCall]`—the nested inner `loop()` runs `innerCall` to completion first, yields its `ToolResult`, and returns with `outerCall` pending so the outer `loop()` runs `outerCall` strictly afterward (`[result(innerCall), result(outerCall)]`). By contrast, a union `agentLoop(m, T_1 ∪ T_2)` dispatches both calls concurrently in one `parallel` batch (sharing a single batch `AbortController`) and emits `ToolResult`s in original call order (`[result(outerCall), result(innerCall)]`). Equivalence therefore requires independent tools (no shared mutable state or cross-tool races between $T_1$ and $T_2$) and holds strictly on single-handler turns and up to result/spec permutation on mixed batches.

### Operads, Guarded Recursion & Iteration Theories

Closing `agentLoop(model, tools)` back into a stateless `Provider` lets multi-turn agents compose hierarchically and algebraically without introducing a separate `Agent` container type:

- **Operadic composition (sub-agents as tools):** Wrapping any `Provider` (including another `agentLoop()`) inside a `Tool` turns a `Provider` parameterized by $n$ sub-agent tools into an $n$-ary operation $(P_1, \dots, P_n) \to P_0$. Substituting composite agents into tool slots forms a **symmetric operad**—associative, unital tree substitution capturing arbitrary hierarchies of specialist agents.
- **Guarded recursion (bounded self-delegation):** A `Provider` can receive a tool that invokes a depth-decremented copy of itself for recursive divide-and-conquer. Formally, the depth index acts like Nakano's later modality ($\triangleright$ / step-indexed recursion), bounding the **delegation tree depth** so self-delegation is well-founded. Depth alone does not bound non-delegating tool cycles or `end === "pause"` continuations inside an individual `agentLoop()`; full termination additionally requires either bounded internal loops at each level or a leaf-level global budget (`withGlobalBudget()`, see [Generator-Level Invariants](#generator-level-invariants-structural-induction)) covering every model invocation across all turns and depths.
- **Elgot iteration & rewrite boundaries:** `loop(model, answer)` behaves as a **tool-call Elgot fixed point** ($f^\dagger = [\mathrm{id},\, f^\dagger] \circ f$): run one model turn, discharge owned `ToolCall`s and re-enter, or exit when none remain. It is *not* a generic Kleene star ($a^* = 1 + a \cdot a^*$) over `pipeline()`: because `pipeline()` has no general identity (`1`) (see [Big-Operator Folds & Conditional Loops](#big-operator-folds-conditional-loops)) and `fallback()` does not distribute over streaming `pipeline()`, declarative graph compilers such as `demos/flow-studio` should restrict rewrites to laws that actually hold—associativity of `pipeline()`, hoisting constant request transforms across `loop()` when `Execute` ignores the transformed fields, and eliminating unreachable tools—rather than arbitrary Kleene-algebra star identities.

### Observational Equivalence & Markov Categories

Because a tool-injected `agentLoop()` keeps the uniform `Provider` signature (`Request -> AsyncIterable<Part | End>`), downstream stages that consume only the final reply (`text()`, `pipeline()`, or sub-agent `Tool` wrappers) observe external input/output behavior rather than internal loop structure:

- **Representation independence & bisimulation:** Under a final-answer projection (discarding the raw stream's intermediate `ToolCall` and `ToolResult` turns), a multi-turn `agentLoop(smallModel, [search, calc])`, a single-shot frontier model, a fine-tuned model, and a deterministic replay cache share the same external contract. Under **bisimulation** (or behavioral distance on evals) at that projection, one can be distilled into or substituted for another—and cached or mocked—without changing downstream callers.
- **Markov categories & request copying ($\Delta_A$):** Real LLMs are stochastic, so a stateless `Provider` is a **Markov kernel** $\kappa : A \to \mathcal{P}(B)$ in Fritz's Markov categories. A stochastic `Provider` does *not* preserve copying ($\Delta_B \circ \kappa \neq (\kappa \otimes \kappa) \circ \Delta_A$—copying one output differs from drawing two independent outputs, so a graph optimizer must never collapse parallel invocations into one). Instead, because plain-JSON `Request` objects admit a copy map $\Delta_A : A \to A \times A$ and stateless tool-injected `Provider`s with pure, read-only, or isolated tools remain re-entrant, callers can copy the `Request` and evaluate $\kappa$ independently across parallel branches:

  $$
  (\kappa \otimes \kappa) \circ \Delta_A : A \to \mathcal{P}(B \times B)
  $$

  That independent re-invocation is what makes **Best-of-$N$**, **self-consistency / majority voting**, **tree search (MCTS / beam search over `AnyMessage[]`)**, and **`fanOut()` / `fastest()` ensembles** generic combinators over `Provider`. Crossing into mutable stateful providers below breaks $(\kappa \otimes \kappa) \circ \Delta$ because a shared `Session` has no safe copy map $\Delta_S$.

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
| **Re-entrancy (`fanOut`, `fastest`, parallel reuse)** | Holds when the `Provider` and its tools hold no shared mutable state (an implementation invariant, not enforced by the `Provider` type) | Breaks on a shared `Session` (`activeSessions` rejects overlap); each branch requires its own `Session` |
| **Failure recovery (`fallback(a, b)`, retries)** | Clean monoid (`b` sees untouched `request.messages`) | Outer `fallback()` still switches cleanly on pre-chunk failures when `Session.set()` has no surviving side effects; breaks when pre-chunk mutations survive failure or on mid-run/cross-turn retries (requiring explicit rollback such as `withRollback()` or versioned state) |

#### State Spectrum: Endomorphism Monoids to Linear Existential Coalgebras

History transformations—appends, compaction, `cleaned()` retractions, and out-of-band transcript edits—form a **non-invertible endomorphism monoid** $\text{End}(S)$, not a group: lossy rewrites have no algebraic inverse $f^{-1}$. Depending on how much structural control over $S$ a runtime keeps, agents fall along a four-level spectrum:

| Level | Formal Model | Time-Travel & Branching | JavaScript / `ai-patterns` Realization |
|---|---|---|---|
| **1. Stateless** | Cartesian Kleisli arrow<br>$A \to M(B)$ | Trivial — caller holds plain copyable `AnyMessage[]` values | `Provider`, `loop()`, `agentLoop()` |
| **2. Persistent Stateful** | Cartesian `StateT` over revision DAG $H$<br>$(A, H) \to M(B, H)$ | Inspection, rollback, and $O(1)$ explicit forks (`store.at(rev)`) via monoid prefixes (no $f^{-1}$ needed); parallel branches still fork separate `Session` handles | `loopWith()` / `agentWith()` backed by a versioned or content-addressed `Session` |
| **3. Mutable Stateful** | Linear `StateT` (transparent $S$)<br>$A \otimes S \multimap M(B \otimes S)$ | Forward-only once $S_t$ is overwritten (needs explicit rollback slots such as `createThread()`'s `beforePrompt` or Freehand's `fallback`); current $S$ stays inspectable and portable via `session.messages()` / `cleaned()` | `memorySession()`, `freehandSession()` (single `transcript.json` updated in place), `createThread()` |
| **4. Opaque One-Shot Process** | Linear existential coalgebra<br>$P \cong A \multimap M(B \otimes P)$<br>$= \exists S.\; (S,\; A \otimes S \multimap M(B \otimes S))$ | **Impossible by construction** — $S$ cannot be copied, inverted, inspected, or serialized; recovery must compensate forward or restart from $P_0$ | Live `AsyncGenerator` streams, closure-captured state, parked `Promise` continuations (`ask()`), server KV-cache / PTY cursors |

JavaScript naturally lands at **Level 4** inside any live execution: closures enforce existential hiding ($\exists S$), and suspended `AsyncGenerator` frames and `Promise` resolvers are **one-shot linear continuations** ($\multimap$) that advance in place and cannot be cloned. Keeping conversation history in plain JSON `AnyMessage[]` (Level 1–3) avoids trapping turn state inside unserializable Level 4 runtime frames—and [Deterministic Replay](#deterministic-replay-step-memoization) bridges Level 4 async functions back to Level 2 by re-executing from $t = 0$ over a memoized prefix of leaf `Step` outputs.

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

### Profunctor Optics (`dimap`, Lenses & Prisms)

Because `Provider<M, Out>` is **contravariant** in `Request<M>` and **covariant** in `AsyncIterable<Out | End>`, it forms a **Profunctor**:

$$
\text{Provider}(-, +) : \mathcal{C}^{\text{op}} \times \mathcal{C} \to \mathbf{Set}
$$

- **Adapters (`dimap(pre, post)`):** Request/stream boundary transforms—`cleaned()`, `fitted()`, system-prompt scoping, and `provider-*` ↔ `endpoint-*` codecs—are instances of profunctor `dimap` that apply identically to bare models and tool-injected `agentLoop()` instances.
- **Lenses (`Strong`):** Focusing a sub-agent `Provider` onto a slice of a larger conversation or workspace (`Request` projection in, folded summary or `ToolResult` merged back out) lifts a local `Provider` into a wider context without exposing outer state.
- **Prisms (`Choice`) vs. dynamic dispatch (`routed()`):** A profunctor Prism lifts a handler over one branch of an explicit tagged sum ($A + C \to B + C$) while forwarding unmatched $C$ branches untouched. By contrast, `routed(pick)` is a **dynamic request dispatcher**: it inspects the full `Request`, selects a target `Provider`, and forwards the `Request` unchanged rather than lifting a partial handler over a sum type (so Prism laws apply only when an explicit tagged-union optic is constructed, not to `routed()` itself).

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
| `loop()` / `agentLoop()` | Transparent operational fixed-point loop (raw stream logs `ToolCall`/`ToolResult`); categorical trace ($\operatorname{Tr}^{T_{\text{int}}}$) under final-answer / encapsulated projection | [Custom Agent Loop](/patterns/agent-loop) |
| Partial `answer` returning `null` / stacked `agentLoop()` | Deep algebraic effect handler discharging $T_1 \subseteq \Sigma$ and forwarding $\Sigma \setminus T_1$ | [Custom Agent Loop](/patterns/agent-loop) |
| Sub-agents wrapped as `Tool`s / depth-capped self-calls | Symmetric operad composition + guarded / step-indexed recursion ($\triangleright$) | [Nested Agents & Span Trees](/patterns/nested-agents) |
| `loop()` / `agentLoop()` (unfolding) | Tool-call Elgot fixed point ($f^\dagger = [\mathrm{id},\, f^\dagger] \circ f$); scoped graph rewrites (`pipeline()` associativity, constant hoisting) | [Combinators](/foundations/combinators) |
| Stateless `Provider` (raw or pure-tool `agentLoop()`) | Bisimulation / representation independence + stochastic Markov kernel ($\kappa : A \to \mathcal{P}(B)$) supporting independent re-invocation $(\kappa \otimes \kappa) \circ \Delta_A$ (Best-of-$N$, MCTS, `fanOut`) | [Combinators](/foundations/combinators) |
| `loopWith()` / `agentWith()` / `Session` | Linear `StateT` ($A \otimes S \multimap M(B \otimes S)$) + endomorphism monoid $\text{End}(S)$ (enforced via `activeSessions`) | [`@ai-patterns/agent-loop`](/packages/agent-loop) |
| `createThread()` / `Thread` | Level 3 stateful conversation handle (`idle ↔ running ↔ awaiting`) with explicit `beforePrompt` rollback over `(Provider, Session)` | [`@ai-patterns/agent-loop`](/packages/agent-loop#createthreadagent-session-thread) |
| Live `AsyncGenerator` / closure / `Promise` (`ask()`) | Linear existential coalgebra / one-shot Mealy machine ($P \cong A \multimap M(B \otimes P)$) | [Stateful Providers & Linear `StateT`](#state-spectrum-endomorphism-monoids-to-linear-existential-coalgebras) |
| `pipeline()` / `transparentPipeline()` | Endomorphism semigroup (idempotent `demote` to `ReasoningPart`) | [Pipelines & Routers](/patterns/pipelines-and-routers) |
| `fallback()` | Monoid (up to pre-chunk error identity) with absorbing primary | [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |
| `stages.reduce(pipeline)` / `models.reduce(fallback, failEmpty)` / `pipe(...wraps)` | Big-operator fold / list catamorphism ($\bigodot_{i=1}^n p_i$, $\bigoplus_{i=1}^n p_i$): non-empty semigroup fold ($n \ge 1$) vs. monoid fold ($n \ge 0$; `failEmpty` is left / up-to-error identity for `fallback()`) | [Combinators](/foundations/combinators#closure-under-composition-opacity), [Big-Operator Folds & Conditional Loops](#big-operator-folds-conditional-loops) |
| `refineUntil()` / conditional retry loop over `pipeline()` or `fallback()` | Condition-driven guarded iteration: Kleene plus ($a^+$) over a semigroup (`pipeline()`) or lazy unfold/fold hylomorphism over a monoid (`fallback()`) | [Combinators](/foundations/combinators#condition-driven-iteration-refineuntil), [Big-Operator Folds & Conditional Loops](#big-operator-folds-conditional-loops) |
| `cleaned()` / `fitted()` / `stripped()` | Idempotent retractions ($f \circ f = f$) & profunctor `dimap` adapters over `Provider(-, +)` | [Settings & History Cleanup](/guide/settings-and-history) |
| `routed()` | Dynamic request dispatch over `Provider`s (inspects full `Request`, forwards unchanged; not a `Choice` Prism) | [Pipelines & Routers](/patterns/pipelines-and-routers) |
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
