# Nested Agents, Span Trees & Leaf Invariants

When an application nests `Provider -> Tool -> Provider -> Tool` across multiple levels—especially with parallel `Promise.all` sub-agents and interactive tool prompts—two distinct problems appear:

1. **Flat observation and interaction break at depth ≥ 2:** Flat `call.id` handle registries (`createHandleRegistry()`) and per-layer `traced()` callbacks lose the parent→child relationship once a tool spawns a child `Provider` with its own tools, or force callback drilling through every layer.
2. **Caller-scoped wrappers miss global invariants:** Putting `capped()` or `sequential` on each individual `agentWith()` loop does not bound total spend across fan-out trees and does not serialize **cousin** tools running inside parallel sub-agents.

Solve both without changing `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, or `@ai-patterns/observer`:

- **Keep the data plane closed:** Every `Provider` (root, planner, worker) emits only canonical `Part | End` chunks.
- **Move execution visibility and interactive `ask()` into an ambient `SpanTree`:** One flat `Map<string, SpanNode>` linked via `parentId` and propagated through Node's `AsyncLocalStorage`.
- **Enforce global invariants on shared leaf capabilities:** Put global budgets on the leaf `model` `Provider`, rethrow fatal errors past tool-error conversion, and put concurrency locks on the shared resource rather than on individual agent loops.

The core Rose Tree span instrumentor and bi-directional prompt channel ship as a standalone package in [`@ai-patterns/spans`](/packages/spans) (`createSpans`, `foldSpan`, `toRoseTree`, `createAskChannel`, `askSchema`, and `@ai-patterns/spans/node`). Install `@ai-patterns/spans`, or copy and modify the self-contained inline recipes and leaf-invariant helpers below (`withGlobalBudget`, `answerFatalAware`, `failFastParallel`, `createRWLock`, `createPromptQueue`). All runnable examples on this page are verified by `site/docs/patterns/nested-agents.test.ts`.

## Span Tree (`createSpanTree`)

`createSpanTree()` stores every active and completed `Provider` or `Tool` execution in a flat `Map<string, SpanNode<I>>` where each node points upward via `parentId`. At runtime, `AsyncLocalStorage` holds the active `ActiveSpan<I>` so nested `Provider` calls and `Promise.all` branches attach to their exact parent automatically—zero observer fields on `Request` and zero callback parameters on tools.

<<< ./nested-agents.test.ts#span-tree

Key implementation mechanics:

| Mechanism | Purpose |
|---|---|
| **Wrapping `iter.next()` and `iter.return()`** | JavaScript `async function*` generators run lazily on each `.next()` pull; wrapping iterator creation, `.next()`, and `.return()` inside `als.run()` keeps `AsyncLocalStorage` bound across every `yield` and early consumer `break` (the same technique used in [OpenTelemetry & Production Observability](/patterns/opentelemetry)). |
| **Flat `Map` with unique `spanId` + `parentId`** | Mints a globally unique `spanId` per node and stores `toolCallId` and `input` as metadata—preventing overwrites or `parentId` cycles when nested providers reuse per-request IDs such as `call_0`. UIs group by `parentId` to render nested cards; CLIs format breadcrumbs; databases persist flat rows with a `parent_id` column. |
| **`scope()` vs. leaf `provider()`** | Wrap composite agents (`lead`, `worker`) with `tree.scope()` (lifecycle and grouping only) and leaf model calls (`chat`) with `tree.provider()` (records chunks and usage). That prevents composite wrappers from duplicating child chunks upward. |
| **Unowned tool cleanup** | When `inner(call, signal)` returns `null` (a deferred tool call left pending for the caller), `tree.answer()` deletes the tentative tool node instead of leaving an orphaned span. |
| **Abort and span-end eviction** | Every parked `ask()` registers a one-shot `AbortSignal` listener and a `cancelAsk` hook; cancelling the root `AbortController` or ending the span clears `node.pendingAsk` and rejects immediately with zero leaked Promises. |

## Bi-Directional Tool Input (`ask` & `askSchema`)

`ActiveSpan.ask()` suspends only the calling tool's async branch on a parked `Promise` attached to `node.pendingAsk`. Sibling and cousin branches continue executing concurrently, and the UI or transport resumes the branch by calling `node.pendingAsk.respond(reply)`.

### App-Level Interaction Catalog

Inside an application you own (a TUI, desktop app, or web canvas), parameterize `createSpanTree<I>()` with a small closed `InteractionMap` of the UI widgets your frontend knows how to render (such as `approve`, `text`, and `choose`). Adding new tools or nesting more `Provider` layers never adds new listener signatures:

```ts
type AppInteractions = {
  approve: { req: { readonly command: string; readonly cwd: string }; readonly res: "allow" | "always" | "deny" };
  text:    { req: { readonly question: string }; readonly res: string };
  choose:  { req: { readonly question: string; readonly options: readonly string[] }; readonly res: string };
};
```

Tools call `span.ask("approve", ...)` or `span.ask("choose", ...)` with end-to-end TypeScript inference, and the UI renders an exhaustive `switch (node.pendingAsk.kind)`.

### Schema-Driven Input (`askSchema`)

For open plugin ecosystems, MCP tools, or ACP `elicitation`, tools cannot share an app-specific `InteractionMap`. Reuse `@ai-patterns/conversation`'s `parse()` and `Infer<S>` so each tool describes the reply it needs as plain JSON Schema and receives a validated, strongly typed value:

<<< ./nested-agents.test.ts#schema-ask

### Parallel Prompts vs. Single-Cursor Terminals (`createPromptQueue`)

Under `parallel` dispatch, two nested tools can call `await span.ask(...)` at the same time:

- **GUIs (desktop apps, web UIs):** Each `SpanNode` holds its own `pendingAsk`. Render prompts directly on their nested cards (and bubble a pending-count badge up the `parentId` chain when a parent card is collapsed) so the user can answer them in any order.
- **Single-cursor terminals (`stdin`):** Wrap the terminal prompt handler in a tiny FIFO queue so non-interactive tools continue running in parallel while interactive prompts take turns cleanly at the cursor:

<<< ./nested-agents.test.ts#prompt-queue

## Leaf Invariants (Budgets, Fatal Errors & Depth)

Caller-side decorators (`capped()`, `sequential`) protect one agent loop. In multi-level trees, enforce global safety invariants on the **shared leaf capabilities** handed down from the composition root so child agents inherit them automatically.

### Global Budget Circuit Breaker, Fatal Error Rethrow & Fail-Fast Cancellation

Wrap the shared leaf `model` `Provider` with `withGlobalBudget(budget)` so every model turn across every depth shares one call/token/dollar counter. Pair it with two companion guards:

- **`answerFatalAware()`:** A one-line wrapper over `answerWith(tools, isFatal)` that rethrows fatal harness errors (`BudgetExceededError`, `AbortError`) straight out of the tree instead of converting them into model-readable `toolFailure` results. Compose with `withTools(loopWith(model, failFastParallel(tree.answer(answerFatalAware(tools))), session), tools)`.
- **`failFastParallel()`:** Plain `Promise.all()` rejects immediately on one branch while leaving sibling branches running as uncancelled zombies. `failFastParallel()` links a per-batch `AbortController` (`AbortSignal.any([signal, batchAc.signal])`), aborts all siblings on first fatal error, and awaits `Promise.allSettled()` before rethrowing so zero running spans or parked `ask()` prompts leak.

<<< ./nested-agents.test.ts#leaf-invariants

### Depth Bounds & Per-Run Sessions

Two operational rules apply whenever an agent delegates to another agent:

- **Bound recursion depth:** Prefer structural bounds first—omit delegation tools from leaf workers so the call graph is a fixed-depth DAG. When recursive delegation is needed, check `tree.agentDepth() >= maxDepth` inside the delegation tool before spawning a child.
- **Create a fresh `Session` per concurrent sub-agent run:** `loopWith()` / `agentWith()` rejects overlapping runs on the same `Session` instance to prevent interleaved writes. Wrap child construction in a factory (`spawnWorker = () => tree.provider("worker", agentWith(..., memorySession(), ...))`) or use stateless `loop()` for ephemeral sub-agents.

## Cousin Concurrency & Resource Locks (`createRWLock`)

`sequential` dispatch only serializes **siblings** inside one `agentWith()` loop. Two parallel sub-agents (**cousins**) can still invoke mutating tools on the same working directory, git repository, or database at the same time.

Choose the simplest isolation strategy that fits the resource:

| Strategy | Parallelism | Best Fit |
|---|---|---|
| **Read-only sub-agents** | Unlimited parallel cousins | Explorers/researchers that only receive read-only tools (`read_file`, `grep`); only the single parent holds mutating tools. |
| **Isolated workspaces** | Unlimited parallel mutators | Coding workers each assigned their own `git worktree` or temp directory, merged by the parent after `Promise.all`. |
| **Resource-level `RWLock` / keyed lock** | Parallel readers, serialized writers across siblings and cousins | Shared working directory, single browser tab, or shared SQLite database where cousins must coordinate in place. |

`createRWLock()` binds a shared read/write lock into the workspace capability and honors `AbortSignal` so cancelled waiters leave the queue without blocking subsequent writers:

<<< ./nested-agents.test.ts#rw-lock

> [!WARNING]
> **Ask Before Lock (Deadlock Avoidance):** Always `await span.ask(...)` **before** calling `workspaceLock.withWrite(signal, ...)`. Holding a write lock while parked on human input starves every sibling and cousin—and can deadlock if the UI or parent needs the same lock.

## End-to-End Composition Root

This complete example wires a `lead` agent that spawns two parallel `worker` sub-agents (`alpha` and `beta`), each running an approval-gated `edit_note` tool backed by `createSpanTree()`, `withGlobalBudget()`, and `createRWLock()`:

<<< ./nested-agents.test.ts#wiring

Every invariant holds simultaneously:
- `lead`'s stream contains only `lead`'s canonical `Part | End` turns.
- Both depth-2 `edit_note` calls park concurrently on `pendingAsk` and resume independently when answered out of order (`edit-beta` before `edit-alpha`).
- `workspaceLock.withWrite()` serializes the two cousin writes (`maxConcurrentWrites === 1`).
- `tree.nodes()` records the full parent→child chain (`lead -> del-alpha -> worker -> edit-alpha`) without adding any observer fields to `Request` or `ToolSpec`.

## Transport & Protocol Compatibility (ACP & Durable Waits)

Keeping `SpanTree` separate from `Provider` allows each transport to act as its own interpreter over the same agent tree:

| Transport / Runtime | Tree Projection | Bi-Directional `ask()` Mapping |
|---|---|---|
| **TUI / Desktop / Web** | Render cards grouped by `parentId`; bubble pending-ask badges up collapsed parents. | Direct `node.pendingAsk.respond()` (or `createPromptQueue()` on `stdin`). |
| **ACP (`subagents` + `elicitation` advertised)** | Child `"provider"` spans map to child ACP `sessionId`s via `subagent_update` + `{ type: "session", sessionId }` tool-call content. | `"approve"` → `session/request_permission`; schema forms → `elicitation/create` (`mode: "form"`) scoped to `{ sessionId, toolCallId }`. |
| **Core ACP v1 (without `subagents` / `elicitation`)** | Collapse child spans into summarized `tool_call_update` text on the parent tool call. | `"approve"` → `session/request_permission`; unsupported text/form prompts fall back to a model-readable `ToolResult` asking the user in the next chat turn. |
| **Durable Workflows (Temporal / Restate / Cloudflare)** | Run `@ai-patterns/spans` inside the workflow sandbox with `syncAmbient`, path-derived `makeId` hooks, and `call.id`-scoped `Step` keys (see [Durable Span Trees & Mid-Tool HITL](/patterns/durable-workflows#durable-span-trees-mid-tool-hitl)). | Wire Temporal Signals (`respondAskSignal`) into `createAskChannel()` between activities, expose `toRoseTree()` + `asks.pending()` via Queries, or park on unowned `pendingToolCalls()`. |

## Related Pages

- [Sub-Agents](/patterns/sub-agents) — Minimal delegation pattern (`leadWith`) before adding span trees or shared locks.
- [`@ai-patterns/spans`](/packages/spans) — Standalone package shipping `createSpans()`, `foldSpan()`, `toRoseTree()`, `createAskChannel()`, `askSchema()`, and `@ai-patterns/spans/node`.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Lightweight out-of-band sub-agent tracing with `traced()` for single-level or read-only observation.
- [OpenTelemetry & Production Observability](/patterns/opentelemetry) — Exporting the same `AsyncLocalStorage` provider/tool span tree as OTLP `gen_ai.*` traces.
- [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns) — Choosing between flat `call.id` handles, parented span trees, and plain imperative loops.
- [Mathematical Model & Architecture](/foundations/mathematical-model) — Formal two-plane model mapping Kleisli endomorphisms, Rose Trees, Interaction Trees, polynomial functors, and fractional permissions across `ai-patterns`.
- [Durable Workflows](/patterns/durable-workflows#durable-span-trees-mid-tool-hitl) — Crash-safe replay, durable `@ai-patterns/spans` trees, and multi-day mid-tool HITL across Temporal, Cloudflare Workflows, Restate, Inngest, and DBOS.
