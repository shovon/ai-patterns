# Composition Roots & Anti-Patterns

`ai-patterns` keeps its library primitives open—plain `Provider` functions, plain JSON `AnyMessage[]` values, and small loop helpers—so you never get stuck waiting for an SDK to add a new option flag. Because `Provider` (`Request -> AsyncIterable<Part | End>`) is the universal boundary, applications default to two code-first harness shapes—**piped `Provider` combinators with scoped call handles** (preserving `Provider` closure) or a **plain imperative `for` / `for await` runner** (linear control flow in one function)—and can also compile a **data-driven graph or streaming workflow DSL** into a `Provider` when workflows themselves must be authored or hot-reloaded as data.

> [!IMPORTANT]
> **Library Invariants vs. Application Choices**
>
> **Enforce at library and `Provider` boundaries:**
> - Emit only canonical `Part | End` chunks from `Provider` functions—never yield custom UI/progress chunks onto a `Provider` stream and never write to `process.stdout` inside tool runners.
> - Export reusable library or cross-package agent definitions as plain `{ system, tools }` data or small single-purpose functions—do not hide `agentLoop()` or `agentWith()` behind a closed general-purpose options bag.
> - Keep `Execute` decorators to at most one wrapper—never stack contravariant wrappers like `withLifecycle(withApproval(sequential))`.
>
> **Choose pragmatically inside your application:**
> - **Keep the outer agent a `Provider` (piped combinators + scoped handles):** Factor cohesive `Provider -> Provider` pipelines with `pipe()` (e.g. `resilient`, `capped`, `withPromptGuard`), compose `agentWith()` in ~10 flat lines per entrypoint, route live tool output & approvals through a **scoped call-handle registry** keyed by `call.id`, and pass one typed `NoticeSink` callback for non-tool telemetry.
> - **Use a per-conversation runner (`packages/freehand`, `demos/desktop-app`):** When you don't need outer `Provider` closure, expose a one-way `AsyncIterable` runner (`packages/freehand/src/runner.ts` using `agentWith()`'s native `pendingToolCalls` stop-and-resume, or a plain `for` / `for await` loop as in `demos/desktop-app`) emitting one app-level event union.
- **Compile a declarative graph or workflow DSL to `Provider` (`demos/flow-studio`):** Only when workflows themselves must be authored visually, stored in a database, or hot-reloaded as data without code deploys. Interpret the DSL into a canonical `Provider<AnyMessage, Part>` so the DSL never leaks past the boundary; do not build a DSL engine for ordinary code-time control flow.

## Library Boundaries vs. Application Code

Closed options bags (`createAgent({ maxSteps, onError, beforeTool, approve, ... })`) hurt most at **reusable library boundaries**, where callers cannot edit the wrapper and must wait on upstream flags. Inside an application you own, the main failure modes are the opposite: copy-pasting raw 6-deep nested wrapper calls across `cli.ts`, `tui.ts`, and a server handler until limits drift, or scattering UI mutations across half a dozen lexical closures.

| Layer | Goal | Recommended Shape | Anti-Pattern |
|---|---|---|---|
| **Reusable library or shared package** | Stay open to callers without upstream flags. | Plain `{ system, tools }` data, small `Provider -> Provider` or `Tool` helpers, canonical `Part | End` streams. | Closed `createAgent(opts)` options bag hiding `agentLoop()` / `agentWith()`. |
| **Provider wire contract** | Compose with `append()`, `Session`, `cleaned()`, `traced()`, and `endpoint-*`. | Strictly `AsyncIterable<Part | End>` with out-of-band tool handles (`context.call?.id`) or callbacks. | Synthetic progress chunks yielded on a `Provider` stream, or `process.stdout.write` inside tools. |
| **Application harness (`cli.ts`, `tui.ts`, server)** | Enforce domain invariants (retries, caps, rollback, approvals) predictably across entrypoints. | Default to a shared per-conversation runner over `agentWith()` (`packages/freehand/src/runner.ts`) or imperative loop (`demos/desktop-app`), **or** named `Provider -> Provider` combinators composed with `pipe()` when outer `Provider` closure is required. Compile a declarative graph/DSL to `Provider` (`demos/flow-studio`) only when workflows must be data. | Copy-pasting raw deeply nested `a(b(c(d(e(model)))))` calls across entrypoints until limits drift, or inventing a workflow DSL for fixed code-time logic. |
| **Interactive UI state (TUI, desktop, canvas)** | Coordinate streaming text, live tool cards, approvals, retries, and cancellation. | One app-level `AsyncIterable` event union with stop-and-resume approvals (`packages/freehand/src/runner.ts`, `demos/desktop-app`), **or** scoped call handles (`scope.watch(call.id, fn)`) + one `NoticeSink` over a pure `Provider`. | Scattering direct UI mutations across 6–8 uncoordinated lexical closure sidebands. |

## Harness Shapes: Combinators, Imperative Loops, and Data-Driven DSLs

Because `Provider`, `Session`, `answerWith()`, `append()`, and `pendingToolCalls()` are plain functions over plain data, every harness shape shares the exact same provider adapters, `cleaned()` switching, and plain-JSON transcripts—and you can mix or move between them without changing any storage or vendor code.

### 1. Flat Composition for Simple Stacks

When a call site attaches 1–3 independent concerns—such as one retry wrapper, a `Session`, and a single tool-dispatch guard—composing `agentWith()` flat at the entrypoint stays concise and keeps the result a standard `Provider<AnyMessage, Part>`:

<<< ./composition-roots-and-anti-patterns.test.ts#flat-composition-root

Because `agent` remains a standard `Provider<AnyMessage, Part>`, the same root can wrap `agent` with `traced()`, pass `agent` to `text()`, or expose `agent` over an HTTP endpoint (`@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`) without modifying any helper.

### 2. Multi-Concern Piped Combinators + Scoped Call Handles

If you want a multi-concern harness (retries, rollback, metering, caps, approvals, live stdout) to **preserve `Provider<AnyMessage, Part>` closure**—so the exact same composed agent plugs into an agent-agnostic `createThread()`, `traced()`, `fallback()`, or `endpoint-*`—avoid the two traps that make raw decorator stacks unreadable:

1. **Factor cohesive `Provider -> Provider` pipelines with `pipe()`:** Rather than nesting `capped(agentWith(withTurnNotice(withRollback(retryEmpty(retryTransient(meter.counting(model)))))))` inline at every entrypoint, group the model-level resilience layers into one named `Provider -> Provider` combinator (like `resilient()` in `packages/freehand/src/decorators.ts`) and compose left-to-right with `pipe()`. Always place `meter` *outside* `retryEmpty` (passing an `onDiscard` hook to bill discarded tokens) so turn counters never drift across retries.
2. **Treat each `ToolCall` as a handle (`call.id`) to a concurrent process:** Instead of stuffing `withToolLifecycle` and UI-mutating closures into decorators, tools and a single `withApproval` gate publish state transitions into a keyed handle registry by `call.id`. Clients read the canonical `Provider` stream, attach via `scope.watch(call.id, fn)` when `ToolCall` arrives, and let `scope.close()` clean up on completion or abort:

<<< ./composition-roots-and-anti-patterns.test.ts#piped-handles

With handles owning tool lifecycle and a single `NoticeSink` callback handling non-tool notices (`turn_start`, retries, transcript edits), each entrypoint stays ~10 flat lines with zero options-bag factory and full `Provider` closure. When a sequential harness does not need outer `Provider` closure across its frontends, prefer wrapping `agentWith()` in a one-way `AsyncIterable` stop-and-resume runner (as in `packages/freehand/src/runner.ts`) to avoid maintaining a separate handle registry.

> [!TIP]
> **Graduating from flat `call.id` handles to a parented `SpanTree`:** Flat `createHandleRegistry()` handles work cleanly for single-level harnesses (one root agent with direct tools). Once tools spawn nested child `Provider`s with their own tools and interactive approvals (depth ≥ 2), upgrade to an `AsyncLocalStorage`-parented `SpanTree` with leaf-level global budgets and resource locks—see [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents).

### 3. Plain Imperative Runners (`demos/desktop-app`)

When you do **not** need the outer application harness itself to be a `Provider`—and prefer seeing every retry, rollback, approval, and turn cap inline in one top-to-bottom control flow—write a plain imperative `for` / `for await` runner. `model` remains a canonical `Provider<AnyMessage, Part>`, `answerWith(tools)` still handles schema validation and tool failures, and the runner emits one app-level discriminated event union:

<<< ./composition-roots-and-anti-patterns.test.ts#imperative-turn-loop

This is the same boundary used by `packages/agent-loop/loop.ts` (designed to be read, copied, and modified) and `demos/desktop-app/src/main/features/threads/threads.ts`.

### 4. Data-Driven Graphs & Streaming Workflow DSLs (`demos/flow-studio`)

By default, keep control flow in plain TypeScript (shapes 1–3 above) rather than building a JSON or YAML workflow engine for logic that is known at code time. Reach for a declarative workflow DSL or node graph only when the workflow itself needs to be **data**—for example, edited on a visual canvas, stored in a database, authored by end users, or hot-reloaded without redeploying the binary.

When a workflow is data, make `Provider<AnyMessage, Part>` the compilation target of the interpreter (as in `demos/flow-studio`, which compiles a visual graph of LLM, tool, `agentLoop`, `fallback`, and `traced` nodes into a single `Provider` served live over `@ai-patterns/endpoint-anthropic`). Because the compiled engine emits only canonical `Part | End` chunks and honors `request.signal`, downstream callers—imperative loops, sub-agent tools, HTTP endpoints, and TUI/ACP hosts—compose with the DSL-backed agent without adopting the DSL runtime.

| Criterion | Piped `Provider` Combinators + Scoped Handles | Plain / Stop-and-Resume Runner (`packages/freehand`, `demos/desktop-app`) | Declarative Graph / Workflow DSL Compiled to `Provider` (`demos/flow-studio`) |
|---|---|---|---|
| **When to choose** | Default when you want reusable, composable `Provider` closure in TypeScript. | Default when you want all control flow in one linear TypeScript function. | Only when workflows must be authored, stored, or hot-reloaded as data. |
| **Outer agent is a `Provider`** | Yes — plugs directly into `createThread()`, `traced()`, `fallback()`, `endpoint-*`. | No — returns `Promise` / emits app-specific `HarnessEvent`. | Yes — interpreter compiles the graph/DSL into a canonical `Provider`. |
| **Entrypoint customization (`--yolo`, dynamic model, custom caps)** | Swap `dispatch`, `model`, or `capped()` inline in ~10 lines with zero factory flags. | Pass options/callbacks to your app-local runner function. | Edit graph/DSL data at runtime and recompile into a new `Provider`. |
| **Control-flow locality** | Split into small, independently testable `Provider -> Provider` layers composed via `pipe()`. | Everything reads sequentially inside one `for` / `for await` body. | Declarative graph/DSL schema backed by a small compiler over `ai-patterns` primitives. |
| **Tool progress & approvals** | Published by `call.id` into `createHandleRegistry()`; clients call `scope.watch(call.id, fn)`. | Emitted directly onto the runner's `HarnessEvent` union. | Emitted via `@ai-patterns/spans` / `traced()` or out-of-band handles while keeping the outer stream pure. |

## Contravariant Wrapper Order (`Execute` & `Answer`)

Higher-order wrappers over `Execute` (`(answer: Answer) => Execute`) wrap the incoming `answer` callback before passing it inward to the inner dispatcher. That makes them **contravariant**: syntactic outer wrappers execute *after* syntactic inner wrappers at runtime.

<<< ./composition-roots-and-anti-patterns.test.ts#contravariant-order

In the snippet above, `withLifecycle` is written on the outside of `withApproval`, yet `withApproval` runs first. Reversing the runtime order (for example, to emit a `pending` tool card *before* prompting for permission) requires flipping the syntactic nesting to `withApproval(withLifecycle(sequential, ...))`—a subtle trap for both humans and coding agents.

Keep `Execute` decorators to **at most one wrapper**. Either let a single `Execute` gate pause on `pendingToolCalls` / update a keyed call handle (eliminating `withToolLifecycle` altogether), or write multi-step tool execution imperatively inside your `Execute` function or turn loop so top-to-bottom code order matches runtime order.

## Pure `Provider` Streams vs. App Event Streams

A long-running tool (such as a shell command) has two separate audiences: the **UI or caller** wants incremental output while the command runs, while the **model** wants the final combined output returned as a normal `ToolResult`. Inject both the command runner (`exec`) and an out-of-band output sink (`onOutput` or a keyed handle registry) tagged with `context.call?.id` from `ToolContext`:

<<< ./composition-roots-and-anti-patterns.test.ts#sideband-output

### Anti-Pattern: Synthetic Chunks and Direct `stdout` Writes

Preserve two hard boundaries on `Provider` and `Tool`:

- **Never yield synthetic chunks onto a `Provider` stream** (such as custom `bash_stdout_delta` objects): downstream consumers—`append()`, `text()`, `Session`, `@ai-patterns/observer`, and `@ai-patterns/endpoint-*`—expect canonical `Part | End` values. Custom chunk types break type-checking or leak into persisted history.
- **Never write directly to `process.stdout` inside tool runners:** direct writes couple tools to a single terminal and corrupt TUI raw-mode screens, stdio RPC servers, and parallel sub-agent runs.

### Connecting Pure `Provider` Streams to Rich UIs

Keeping `Provider` streams strictly `Part | End` gives you three clean ways to drive a UI without scattering closures:

- **Scripts and simple CLIs:** Passing 1–2 callbacks (`onOutput`, `onNotice`) directly at the call site is lightweight and avoids ceremony.
- **Composable agents preserving outer `Provider` closure:** Keep `agent` a pure `Provider`, publish live tool stdout and approval requests into a scoped handle registry keyed by `call.id` (`scope.watch(call.id, fn)`), and pass one typed `NoticeSink` for non-tool notices.
- **App-level runners (`packages/freehand/src/runner.ts`, `demos/desktop-app`):** Translate `Provider` chunks plus tool/approval/retry steps into one application-level discriminated event union consumed by a single UI loop.

### Agent-Agnostic Thread Runners (`createThread`)

When an application keeps its agent a canonical `Provider<AnyMessage, Part>`—for example, a multi-card canvas mixing tool-free chat cards with shell-enabled worker cards, or an interactive harness delegating turn-transaction safety—`createThread(agent, session)` from [`@ai-patterns/agent-loop`](/packages/agent-loop#createthreadagent-session-thread) keeps `send()`, `resume()`, `cancel()`, `beforePrompt` rollback, and read-only `messages()` reusable across every agent:

<<< ./composition-roots-and-anti-patterns.test.ts#thread-boundary

Notice why this works cleanly with scoped call handles: `createThread` streams canonical `Part | ToolResult | End` without importing bash or approval code, and the UI latches onto `scope.watch(ev.call.id, fn)` directly (or an app-local `Runner` ViewModel such as `packages/freehand/src/runner.ts` wraps `createThread()` to merge domain sidebands into one `RunnerEvent` union rather than pushing 6–8 sideband closures around each View).

### Multi-Session Single-Flight Registry

Multi-session servers and desktop apps—such as an Electron IPC main process (`demos/desktop-app/src/main/features/threads/threads.ts`), an ACP `stdio` server, WebSockets, or a single-server resumable HTTP `/stop` route ([Vercel AI SDK Endpoint](/endpoints/vercel-ui/#single-server-runner-with-explicit-stop))—have a different concurrency shape than a single-session TUI prompt queue or single-session JSONL RPC process (`packages/freehand/src/rpc.ts`). They run independent sessions concurrently in one process, reject overlapping runs on the same session ID, and must abort and await cleanup before closing or deleting a session:

<<< ./composition-roots-and-anti-patterns.test.ts#single-flight-registry

Match the concurrency structure to the transport rather than forcing every frontend through one generic queue or observable runtime:

| Surface | Concurrent Sessions | Same-Session Overlap | Transport-Specific Invariant |
|---|---|---|---|
| **Interactive TUI (`tui.ts`)** | 1 active pane | FIFO prompt queue | Drain queued prompts and restore cancelled text into the editor on `Esc`. |
| **Desktop / Electron IPC (`threads.ts`)** | N threads over IPC | Reject (`Error`) | Lock branch navigation (`goTo`) while streaming; abort and await `done` before SQLite `remove`. |
| **Single-Session JSONL RPC (`rpc.ts`)** | 1 session per process | Reject (`ok: false`) | Return immediate ACK before `run_start`; clear active slot before emitting `run_end`; abort and await `bash` PGID cleanup on `stdin` EOF or signal. |
| **Multi-Session ACP Server** | N sessions over 1 stdio pipe | Reject (`RequestError.invalidParams`) | Link external RPC `reqSignal`; serialize async `session/update` writes so `tool_call` precedes `requestPermission`. |
| **Single-Server HTTP `/stop`** | N runs in memory | New `runId` per `POST` | Decouple background `AbortController` from `req.signal`; abort and await `finished` only on `POST /:runId/stop`. |

Keep `createRunRegistry()` as a ~25-line inline idiom in your server or desktop module rather than extracting a general-purpose library package: each transport immediately customizes overlap error types (such as JSON-RPC `-32602`), external `AbortSignal` linking, lock scope (such as locking `goTo`), and abort persistence rules.

## Shared Wiring vs. Point-of-Creation Spawning

Decide how to share wiring based on whether call sites share invariants or diverge in behavior:

### Point-of-Creation Spawning for Asymmetric Sub-Agents

When a tool or background job spawns a child agent with a different model, tighter turn cap, narrower toolset, and no interactive approval prompt, compose the child inline at the spawn site instead of adding conditional flags to a shared factory:

<<< ./composition-roots-and-anti-patterns.test.ts#dynamic-spawn

### Sharing Invariants Across Convergent Entrypoints

When multiple entrypoints in the **same application**—such as a headless CLI (`-p`), interactive TUI, and ACP/HTTP server—must enforce the same retries, rollback logic, turn/cost budgets, and approval policy, avoid copy-pasting raw nested stacks. Share the invariants in one of two ways:

- **As named `Provider -> Provider` combinators:** Factor `resilient()`, `capped(meter)` (with shared defaults), and `withPromptGuard(session)` so each entrypoint composes `agentWith()` in ~10 flat lines while keeping `--yolo`, model switching, and transport-specific caps open.
- **As a shared app-local runner (`packages/freehand/src/runner.ts`, `demos/desktop-app`):** Extract one per-conversation runner function if you don't need outer `Provider` closure across frontends.

## Boundary Check Table

Before adding a wrapper, helper, or module boundary around an agent, run four practical checks:

| Question | Warning Sign | Preferred Fix |
|---|---|---|
| **1. Is this a reusable library or cross-package module?** | Hiding `agentLoop()` / `agentWith()` behind a general-purpose `createAgent(opts)` options bag. | Export plain `{ system, tools }` data or single-purpose helpers so callers control wiring. |
| **2. Does the `Provider` stream stay canonical `Part \| End`?** | Yielding custom UI progress objects on a `Provider` stream, or writing to `process.stdout` in tools. | Keep `Provider` pure `Part \| End`; attach live UI state via scoped `call.id` handles (`scope.watch`), or bridge into a separate app-level event union. |
| **3. Are you stacking raw nested wrappers or contravariant `Execute` decorators?** | Inline `a(b(c(d(e(model)))))` or `withLifecycle(withApproval(sequential))` where execution order is obscured. | Either compose named `Provider -> Provider` layers left-to-right with `pipe()` + at most one `Execute` wrapper + scoped call handles, or write a flat imperative `for` / `for await` loop. |
| **4. Are multiple app entrypoints duplicating 30–50 lines of wiring?** | Copy-pasting identical retry/rollback/meter/cap lambdas and UI closures across `cli.ts`, `tui.ts`, and a server handler. | Factor shared `Provider -> Provider` combinators with shared defaults (plus `scope.watch` + one `NoticeSink`), or extract one app-local imperative runner. |

## Project Rules Snippet (`AGENTS.md` / `CLAUDE.md`)

When using coding agents in a repository built on `ai-patterns`, paste these rules into your project's `AGENTS.md` or `CLAUDE.md`:

```markdown
## ai-patterns Architecture Rules

- **Keep `Provider` streams strictly canonical `Part | End`:** Never yield synthetic UI/progress chunks onto a `Provider` stream and never call `process.stdout.write` inside tool runners. Publish live tool output and approvals out-of-band via scoped `call.id` handles (`scope.watch`), or bridge into a separate app-level event union above `Provider`.
- **Keep reusable library modules open:** Export shared agent definitions as plain `{ system, tools }` data or small single-purpose functions—do not hide `agentLoop()` or `agentWith()` behind a closed general-purpose options bag.
- **Avoid unreadable wrapper onions and contravariant `Execute` stacks:** Keep `Execute` to at most one wrapper (never nest `withLifecycle(withApproval(...))`). For multi-concern apps, either compose named `Provider -> Provider` combinators left-to-right with `pipe()` + `agentWith()` + scoped call handles (preserving `Provider` closure), or write a plain imperative `for` / `for await` runner.
- **Share invariants without duplicating raw stacks:** Across convergent app entrypoints (`cli.ts`, `tui.ts`, servers), share named `Provider -> Provider` combinators with default limits (plus one typed `NoticeSink`) or a single app-local imperative runner. Compose asymmetric sub-agents (such as `spawn_worker`) inline at their spawn site.
```

## Related Pages

- [Custom Agent Loop](/patterns/agent-loop) — Full source code of `loop()` and how to adapt it to imperative execution rules.
- [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) — Exporting plain `{ system, tools }` data and passing capabilities without DI containers or globals.
- [Decorators & Middleware](/foundations/decorators-and-middleware) — Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`) for small, composable cross-cutting concerns.
- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Recipe for packaging reusable agent definitions across modules.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Out-of-band tracing and usage aggregation across nested agents with `traced()`.
- [Nested Agents, Span Trees & Leaf Invariants](/patterns/nested-agents) — Parented `AsyncLocalStorage` span trees, typed `ask()` prompts, global leaf budgets, and cousin resource locks for depth ≥ 2 sub-agent harnesses.
- [OpenTelemetry & Observability](/patterns/opentelemetry) — Attaching OTel spans and GenAI attributes at the composition root without modifying agent code.
- [Freehand Agent Harness: Complete Code & Deployment](/patterns/freehand/complete-and-deploy) — End-to-end Freehand harness wiring `agentWith()`, `freehandSession()`, `withRollback()`, and `meter.ts`.
