# Deferred Wiring & Capability Passing

A closure binds its dependencies once and hides them behind a function signature. That opacity is ideal at an application boundary—where callers only want a `Provider`—but premature inside reusable modules, where callers still need to swap models, wrap tools, or inject fakes for tests.

Two complementary patterns solve this without DI containers, constructor injection, or global singletons: **deferred wiring** (export plain data before closing over collaborators) and **explicit capability passing** (thread cross-cutting callbacks and signals through function parameters or request fields).

## Premature Closures & Singletons vs. Deferred Wiring

Exporting a pre-wired class instance or closure locks every caller to one model, one tool list, and module-level globals:

```ts
// Avoid: module-level client and premature closure remove every extension seam.
const claude = anthropic(new Anthropic());
export const researcher = agent(claude, system, [lookUp]);
```

Callers cannot wrap `claude` in a fallback, add an approval guard to `lookUp`, or run a unit test without monkey-patching imports or hitting a live API.

Instead, export a factory returning plain `{ system, tools }` data and let the call site wire `agent()`:

<<< ./deferred-wiring.test.ts#plain-data

Because `def.system` and `def.tools` remain plain arrays until the final `agent()` call, callers keep full access to both the model seam and the tool seam without the module exposing a single configuration flag.

## Closure-Based Dependency Injection & Partial Application

When a tool or helper needs a collaborator—a working directory, a database pool, a lookup table, or an SDK client—bind it through partial application (`lookUpIn(capitals)`, `anthropic(client)`, `answerWith(specs, runners)`) instead of attaching it to `this` or reading module globals.

Apply the same rule to application entrypoints: accept `model` and environment dependencies as explicit parameters (and guard CLI execution behind `if (import.meta.main)`). That turns end-to-end agent flows into deterministic, zero-cost tests:

<<< ./deferred-wiring.test.ts#app-factory

## Explicit Capability Passing (`open`, `heard`, `inView`)

When nested components—such as sub-agents running inside tools—need to report progress or check cancellation, applications often reach for global event buses or `AsyncLocalStorage`. Both hide data flow and couple unrelated modules to ambient runtime state.

`ai-patterns` passes capabilities explicitly:

- **Cancellation (`request.signal`):** Forwarded down through every `Provider` and `Tool` invocation as an explicit parameter.
- **Sub-agent observation (`say` / `hear`):** `@ai-patterns/observer` defers closure creation behind `open((say) => provider)`. When a caller invokes the provider directly, `say` is a no-op. When a caller wraps the provider with `inView()`, `inView()` supplies a `hear` callback on the request and interleaves nested `Work` chunks into the outer stream:

<<< ./deferred-wiring.test.ts#capability-passing

Neither `agent()` nor the intermediate `delegate` tool needs to know whether anyone is listening, and no global state is shared between concurrent runs.

## Boundary Rule: When to Close Over Dependencies

| Code Location | Prefer | Reason |
|---|---|---|
| Shared modules and packages | Plain data (`{ system, tools }`) or factories (`toolIn(deps)`) | Preserves model, tool, and loop seams for callers and tests. |
| Nested observable agents | `open((say) => provider)` | Lets callers opt into sub-agent telemetry via `inView()` without globals. |
| Application entrypoints & HTTP handlers | Final `agent(model, system, tools)` closure | Seals wiring in one place so downstream consumers only see a `Provider`. |

## Related Recipes

- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Full walkthrough of exporting `{ system, tools }` across packages.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Complete implementation and rules for `open()`, `heard()`, and `inView()`.
- [Sub-Agents](/patterns/sub-agents) — Delegating work from one agent to another `Provider` inside a tool runner.
- [Freehand Agent Harness: Shell Tool & Agent Loop](/patterns/freehand/shell-and-loop) — Parameterizing `bashIn(cwd)` and `run()` so all Claude, tool, and meter wiring stays in `if (import.meta.main)`.
