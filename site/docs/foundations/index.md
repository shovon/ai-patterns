# Functional Foundations: Plain Data & Functions

`ai-patterns` keeps its **library primitives** free of classes, `this`-bound state, inheritance hierarchies, and closed configuration options bags. Every `Provider` is a plain function (`Request -> AsyncIterable<Part | End>`), every conversation is a plain JSON array (`Message[]`), and every tool is a plain `{ spec, run }` object.

Instead of waiting for an SDK to ship a new flag or lifecycle hook for budgets, approvals, retries, routing, or telemetry, you own the control flow—by default composing named `Provider -> Provider` combinators with `pipe()` and scoped call handles (preserving `Provider` closure) or writing a plain imperative `for` / `for await` loop when you prefer one linear app runner. When workflows must be authored or hot-reloaded as data, a declarative graph or streaming workflow DSL can compile down to the same `Provider` interface.

## Framework Smells Replaced by Functions

| Common OOP / Framework Shape | Functional JS/TS Replacement | Page |
|---|---|---|
| Feature-flag options bags (`maxSteps`, `onError`, `beforeTool`) and fluent builders | Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`), input/output adapters, and `pipe` / `reduce` | [Decorators & Middleware](/foundations/decorators-and-middleware) |
| Mandatory orchestration runner classes and framework-owned workflow DSLs that introduce a second runtime interface | Closed-under-composition `Provider` operators (`(Provider, Provider) => Provider`), with declarative DSLs compiled down to `Provider` only when workflows must be data | [Combinators](/foundations/combinators) |
| Constructor injection, `this` config, global singletons, and `AsyncLocalStorage` | Plain-data factories (`{ system, tools }`), lexical closures, and explicit capability parameters | [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) |
| Service classes tangling business logic with network I/O and mocking frameworks | Pure transforms over `Message[]` behind a thin `for await` shell, tested with plain fake functions | [Functional Core, Imperative Shell](/foundations/functional-core) |
| Template Method inheritance (`class CustomAgent extends BaseAgent`) and hook bags | Single-function contracts (`Provider`, `Answer`, `Say`, `pick`, `see`) | [Inversion of Control with Functions](/foundations/inversion-of-control) |
| Scattered `try/catch` blocks, defensive type checks, and opaque error strings | Tagged values for expected outcomes (`toolFailure()`, `End.reason`, `Seen`) and boundary schema parsing | [Errors as Values & Boundary Parsing](/foundations/errors-as-values) |
| Closed library options-bag factories (`createAgent(opts)`) and monolithic `SuperAgent` classes | Open library primitives (`Provider`, `Session`, `{ system, tools }`) paired with flat composition roots or imperative app runners | [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) |
| Ad-hoc runtime frameworks mixing data, telemetry, approvals, and locks | Two-plane model: Kleisli endomorphisms on the data plane; Rose Trees, Interaction Trees, and resource invariants on the effect plane | [Mathematical Model & Architecture](/foundations/mathematical-model) |

## Design Biases in This Section

Four pragmatic biases run through this section:

- **Open library seams, no options bags on core primitives:** `agentLoop(model, tools)` and `provider(client)` take no monolithic options object, so callers are never blocked on upstream flags.
- **Plain data and plain functions at boundaries:** Keeping `Provider` (`Request -> AsyncIterable<Part | End>`), `AnyMessage[]`, and `{ spec, run }` free of classes or `this`-binding traps lets `append()`, `cleaned()`, `parseMessages()`, `traced()`, and `endpoint-*` compose across vendors and storage layers.
- **Pragmatic JavaScript over category theory:** The core pages stick to closures, pure functions, discriminated unions, and `async function*` generators—with an optional formal companion in [Mathematical Model & Architecture](/foundations/mathematical-model) for readers who want the unified theory behind the laws.
- **Default to plain TypeScript; compile DSLs to `Provider` when workflows are data:** Keep library boundaries open; inside an application, default to either named `Provider -> Provider` combinators composed with `pipe()`, `agentWith()`, and scoped call handles (`demos/freehand-tui`) when you want outer `Provider` closure, or a plain imperative `for` / `for await` runner (`demos/desktop-app`) when you prefer one linear control-flow function. Reach for a declarative graph or streaming workflow DSL only when the workflow itself must be authored, stored, or hot-reloaded as data (`demos/flow-studio`), and compile that engine into a `Provider` so the DSL never leaks past the boundary (see [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) and [Custom Agent Loop](/patterns/agent-loop)).

## Relationship to Patterns & Idioms

- **Functional Foundations** (this section) explains the *general JavaScript/TypeScript programming patterns*—what class or options-bag pattern each replaces, how composition order and boundaries work, and where the trade-offs sit.
- **[Patterns & Idioms](/patterns/)** provides the *concrete, copy-pasteable `ai-patterns` recipes* (`loop`, `fallback`, `traced`, sub-agents, routers, and pipelines) built on these foundations.

All `ai-patterns` code examples in this section run deterministically without API keys using [`standIn()`](/patterns/#test-stand-ins-standin) and are verified by the documentation test suite.
