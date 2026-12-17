# Functional Foundations: Plain Data & Functions

`ai-patterns` intentionally omits classes, `this`-bound state, inheritance hierarchies, and configuration options bags. Every `Provider` is a plain function (`Request -> AsyncIterable<Part | End>`), every conversation is a plain JSON array (`Message[]`), and every tool is a plain `{ spec, run }` object.

Instead of waiting for a framework to add a flag or lifecycle hook for budgets, approvals, retries, routing, or telemetry, you extend an agentic flow using standard JavaScript and TypeScript patterns borrowed from functional programming.

## Framework Smells Replaced by Functions

| Common OOP / Framework Shape | Functional JS/TS Replacement | Page |
|---|---|---|
| Feature-flag options bags (`maxSteps`, `onError`, `beforeTool`) and fluent builders | Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`), input/output adapters, and `pipe` / `reduce` | [Decorators & Middleware](/foundations/decorators-and-middleware) |
| Workflow DSLs, YAML graphs, and orchestration runner classes | Closed-under-composition operators (`(Provider, Provider) => Provider`) | [Combinators](/foundations/combinators) |
| Constructor injection, `this` config, global singletons, and `AsyncLocalStorage` | Plain-data factories (`{ system, tools }`), lexical closures, and explicit capability parameters | [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) |
| Service classes tangling business logic with network I/O and mocking frameworks | Pure transforms over `Message[]` behind a thin `for await` shell, tested with plain fake functions | [Functional Core, Imperative Shell](/foundations/functional-core) |
| Template Method inheritance (`class CustomAgent extends BaseAgent`) and hook bags | Single-function contracts (`Provider`, `Answer`, `Say`, `pick`, `see`) | [Inversion of Control with Functions](/foundations/inversion-of-control) |
| Scattered `try/catch` blocks, defensive type checks, and opaque error strings | Tagged values for expected outcomes (`toolFailure()`, `End.reason`, `Seen`) and boundary schema parsing | [Errors as Values & Boundary Parsing](/foundations/errors-as-values) |
| Closed library options-bag factories (`createAgent(opts)`) and monolithic `SuperAgent` classes | Open library primitives (`Provider`, `Session`, `{ system, tools }`) paired with flat composition roots or imperative app runners | [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) |

## Design Biases in This Section

Four pragmatic biases run through all seven pages:

- **No classes, no `this`, no inheritance:** Behavior attaches by passing or wrapping functions, not by subclassing or mutating instance fields. Functions have no `this`-binding traps when detached, passed as callbacks, or composed.
- **No options bags on core primitives:** `agentLoop(model, tools)` takes no options object. Cross-cutting concerns live in small, independent wrappers so unrelated features never bloat a single function signature.
- **Pragmatic JavaScript over category theory:** These pages stick to closures, pure functions, discriminated unions, and `async function*` generators—no monad tutorials or abstract algebra jargon.
- **Know when to swap the seam:** Wrappers shine when the underlying contract stays intact. When conversation history must change mid-run—such as a `transcript.json` file edited by a `bash` tool—swap stateless `agentLoop()` for `agentWith()` backed by a `Session` (or drop down to a custom loop when you need non-standard turn control; see [Freehand Agent Harness](/patterns/freehand/)).

## Relationship to Patterns & Idioms

- **Functional Foundations** (this section) explains the *general JavaScript/TypeScript programming patterns*—what class or options-bag pattern each replaces, how composition order and boundaries work, and where the trade-offs sit.
- **[Patterns & Idioms](/patterns/)** provides the *concrete, copy-pasteable `ai-patterns` recipes* (`loop`, `fallback`, `traced`, sub-agents, routers, and pipelines) built on these foundations.

All `ai-patterns` code examples in this section run deterministically without API keys using [`standIn()`](/patterns/#test-stand-ins-standin) and are verified by the documentation test suite.
