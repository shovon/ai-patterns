# Composition Roots & Anti-Patterns

`ai-patterns` keeps its library primitives open—plain `Provider` functions, plain JSON `AnyMessage[]` values, and small loop helpers—so you never get stuck waiting for an SDK to add a new option flag. Keeping library boundaries open, however, does not mean banning normal application structure: inside your own app, plain imperative loops, shared local runners, and typed UI event streams are often clearer than stacking half a dozen higher-order wrappers.

> [!IMPORTANT]
> **Library Invariants vs. Application Choices**
>
> **Enforce at library and `Provider` boundaries:**
> - Emit only canonical `Part | End` chunks from `Provider` functions—never yield custom UI/progress chunks onto a `Provider` stream and never write to `process.stdout` inside tool runners.
> - Export reusable library or cross-package agent definitions as plain `{ system, tools }` data or small single-purpose functions—do not hide `agentLoop()` or `agentWith()` behind a closed general-purpose options bag.
>
> **Choose pragmatically inside your application:**
> - Use flat `agentWith()` composition when 1–3 concerns fit cleanly; switch to a plain imperative `for` / `for await` loop once control flow combines retries, rollbacks, approvals, turn caps, and lifecycle hooks.
> - Share an app-local runner helper or a typed UI event stream across your own entrypoints (`cli.ts`, `tui.ts`, server handlers) whenever they enforce the same invariants.

## Library Boundaries vs. Application Code

Closed options bags (`createAgent({ maxSteps, onError, beforeTool, approve, ... })`) hurt most at **reusable library boundaries**, where callers cannot edit the wrapper and must wait on upstream flags. Inside a single application that you own, repeating 50 lines of nested combinators across `cli.ts`, `tui.ts`, and a server handler causes the opposite failure: silent drift between entrypoints and fragmented UI state.

| Layer | Goal | Recommended Shape | Anti-Pattern |
|---|---|---|---|
| **Reusable library or shared package** | Stay open to callers without upstream flags. | Plain `{ system, tools }` data, small `Provider -> Provider` or `Tool` helpers, canonical `Part | End` streams. | Closed `createAgent(opts)` options bag hiding `agentLoop()` / `agentWith()`. |
| **Provider wire contract** | Compose with `append()`, `Session`, `cleaned()`, `traced()`, and `endpoint-*`. | Strictly `AsyncIterable<Part | End>` with out-of-band tool callbacks (`context.call?.id`). | Synthetic progress chunks yielded on a `Provider` stream, or `process.stdout.write` inside tools. |
| **Application harness (`cli.ts`, `tui.ts`, server)** | Enforce domain invariants (retries, caps, rollback, approvals) predictably across entrypoints. | Flat `agentWith()` root for simple stacks, or a shared app-local imperative runner once concerns multiply. | Copy-pasting a 5–6 layer decorator stack across entrypoints until limits and counters diverge. |
| **Interactive UI state (TUI, desktop, canvas)** | Coordinate streaming text, live tool cards, approvals, retries, and cancellation. | Typed app-level event union (`HarnessEvent`) or state reducer calling a pure `Provider` underneath. | Scattering UI mutations across 6–8 uncoordinated lexical closure sidebands. |

## Flat Composition vs. Imperative Loops

Because `Provider`, `Session`, `answerWith()`, `append()`, and `pendingToolCalls()` are plain functions over plain data, you can move smoothly between flat combinator composition and imperative control flow without changing any underlying adapter or persistence layer.

### Flat Composition for Simple Stacks

When a call site attaches 1–3 independent concerns—such as one retry wrapper, a `Session`, and a single tool-dispatch guard—composing `agentWith()` flat at the entrypoint stays concise and keeps the result a standard `Provider<AnyMessage, Part>`:

<<< ./composition-roots-and-anti-patterns.test.ts#flat-composition-root

Because `agent` remains a standard `Provider<AnyMessage, Part>`, the same root can wrap `agent` with `traced()`, pass `agent` to `text()`, or expose `agent` over an HTTP endpoint (`@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`) without modifying any helper.

### Imperative Loops for Multi-Concern Harnesses

Stacking 5–6 higher-order wrappers—such as `capped(agentWith(withTurnNotice(withRollback(retryEmpty(retryTransient(meter.counting(model)))))))`—recreates the readability problem of an options bag in functional form:

- **Hidden control flow:** Understanding whether a retry increments a turn counter, triggers a budget check, or resets UI state requires tracing execution across five files.
- **Divergent state:** A turn counter wrapped outside `retryEmpty` drifts from a usage meter wrapped inside it whenever a retry fires.
- **Duplication across entrypoints:** Repeating the stack in `cli.ts`, `tui.ts`, and an RPC server invites silent drift (such as enforcing `maxTurns` in one entrypoint and forgetting it in another).

Once a harness combines retries, rollback, turn/cost caps, approvals, and tool lifecycle hooks, drop down to a plain imperative `for` / `for await` loop. `model` remains a canonical `Provider<AnyMessage, Part>`, `answerWith(tools)` still handles schema validation and tool failures, and every interaction reads top-to-bottom in one place:

<<< ./composition-roots-and-anti-patterns.test.ts#imperative-turn-loop

This is the same boundary used by `packages/agent-loop/loop.ts` (designed to be read, copied, and modified) and `demos/desktop-app/src/main/features/threads/threads.ts`.

## Contravariant Wrapper Order (`Execute` & `Answer`)

Higher-order wrappers over `Execute` (`(answer: Answer) => Execute`) wrap the incoming `answer` callback before passing it inward to the inner dispatcher. That makes them **contravariant**: syntactic outer wrappers execute *after* syntactic inner wrappers at runtime.

<<< ./composition-roots-and-anti-patterns.test.ts#contravariant-order

In the snippet above, `withLifecycle` is written on the outside of `withApproval`, yet `withApproval` runs first. Reversing the runtime order (for example, to emit a `pending` tool card *before* prompting for permission) requires flipping the syntactic nesting to `withApproval(withLifecycle(sequential, ...))`—a subtle trap for both humans and coding agents.

Keep `Execute` decorators to at most one wrapper. When tool execution involves two or more ordered steps (policy check, approval prompt, lifecycle start/end events, timing, live output flushing), write the sequence imperatively inside your `Execute` function or turn loop so top-to-bottom code order matches runtime order.

## Pure `Provider` Streams vs. App Event Streams

A long-running tool (such as a shell command) has two separate audiences: the **UI or caller** wants incremental output while the command runs, while the **model** wants the final combined output returned as a normal `ToolResult`. Inject both the command runner (`exec`) and an optional sideband callback (`onOutput`) tagged with `context.call?.id` from `ToolContext`:

<<< ./composition-roots-and-anti-patterns.test.ts#sideband-output

### Anti-Pattern: Synthetic Chunks and Direct `stdout` Writes

Preserve two hard boundaries on `Provider` and `Tool`:

- **Never yield synthetic chunks onto a `Provider` stream** (such as custom `bash_stdout_delta` objects): downstream consumers—`append()`, `text()`, `Session`, `@ai-patterns/observer`, and `@ai-patterns/endpoint-*`—expect canonical `Part | End` values. Custom chunk types break type-checking or leak into persisted history.
- **Never write directly to `process.stdout` inside tool runners:** direct writes couple tools to a single terminal and corrupt TUI raw-mode screens, stdio RPC servers, and parallel sub-agent runs.

### Bridging into an App-Level Event Stream

Keeping `Provider` streams strictly `Part | End` does **not** require avoiding a typed event stream in your application UI:

- **Scripts and simple CLIs:** Passing 1–2 closure callbacks (`onOutput`, `onRetry`) directly at the call site is lightweight and avoids ceremony.
- **Rich TUIs, desktop apps, and protocol servers:** Translating `Provider` chunks plus tool/approval/retry callbacks into one application-level discriminated union (such as `HarnessEvent` in [Imperative Loops for Multi-Concern Harnesses](#imperative-loops-for-multi-concern-harnesses)) keeps UI rendering inside a single predictable subscriber instead of mutating shared view state from half a dozen lexical closures.

### Agent-Agnostic Thread Runners (When They Fit)

When an application runs heterogeneous agents side-by-side—for example, a multi-card canvas mixing tool-free chat cards with shell-enabled worker cards—an agent-agnostic runner over `(Provider, Session)` keeps `send()`, `cancel()`, and orphan-`tool_call` cleanup reusable across every card:

<<< ./composition-roots-and-anti-patterns.test.ts#thread-boundary

Use this split when the UI genuinely consumes arbitrary `(Provider, Session)` pairs. If a UI needs rich, domain-specific events (tool cards, live stdout, approval widgets, retry banners, cost meters) for one application harness, let the runner own those events explicitly rather than pushing 6–8 sideband closures outside an "agnostic" thread wrapper.

### Multi-Session Single-Flight Registry

Multi-session servers and desktop apps—such as an Electron IPC main process (`demos/desktop-app/src/main/features/threads/threads.ts`), an ACP `stdio` server (`demos/freehand-tui/src/acp.ts`), WebSockets, or a single-server resumable HTTP `/stop` route ([Vercel AI SDK Endpoint](/endpoints/vercel-ui/#single-server-runner-with-explicit-stop))—have a different concurrency shape than a single-session TUI prompt queue. They run independent sessions concurrently in one process, reject overlapping runs on the same session ID, and must abort and await cleanup before closing or deleting a session:

<<< ./composition-roots-and-anti-patterns.test.ts#single-flight-registry

Match the concurrency structure to the transport rather than forcing every frontend through one generic queue or observable runtime:

| Surface | Concurrent Sessions | Same-Session Overlap | Transport-Specific Invariant |
|---|---|---|---|
| **Interactive TUI (`thread.ts`)** | 1 active pane | FIFO prompt queue | Drain queued prompts and restore cancelled text into the editor on `Esc`. |
| **Desktop / Electron IPC (`threads.ts`)** | N threads over IPC | Reject (`Error`) | Lock branch navigation (`goTo`) while streaming; abort and await `done` before SQLite `remove`. |
| **ACP Server (`acp.ts`)** | N sessions over 1 stdio pipe | Reject (`RequestError.invalidParams`) | Link external RPC `reqSignal`; serialize async `session/update` writes so `tool_call` precedes `requestPermission`. |
| **Single-Server HTTP `/stop`** | N runs in memory | New `runId` per `POST` | Decouple background `AbortController` from `req.signal`; abort and await `finished` only on `POST /:runId/stop`. |

Keep `createRunRegistry()` as a ~25-line inline idiom in your server or desktop module rather than extracting a general-purpose library package: each transport immediately customizes overlap error types (such as JSON-RPC `-32602`), external `AbortSignal` linking, lock scope (such as locking `goTo`), and abort persistence rules.

## Shared App Runners vs. Point-of-Creation Spawning

Decide whether to share wiring or compose inline based on whether call sites share invariants or diverge in behavior:

### Point-of-Creation Spawning for Asymmetric Sub-Agents

When a tool or background job spawns a child agent with a different model, tighter turn cap, narrower toolset, and no interactive approval prompt, compose the child inline at the spawn site instead of adding conditional flags to a shared factory:

<<< ./composition-roots-and-anti-patterns.test.ts#dynamic-spawn

### Shared App-Local Runners for Convergent Entrypoints

When multiple entrypoints in the **same application**—such as a headless CLI (`-p`), interactive TUI, and ACP/HTTP server—must enforce the same retries, rollback logic, turn/cost budgets, and approval policy, extract a shared app-local runner (like `runHarnessTurn()` above). Sharing app-local code prevents silent drift without introducing a closed library abstraction: you own the runner and can split or inline it whenever requirements diverge.

## Boundary Check Table

Before adding a wrapper, helper, or module boundary around an agent, run four practical checks:

| Question | Warning Sign | Preferred Fix |
|---|---|---|
| **1. Is this a reusable library or cross-package module?** | Hiding `agentLoop()` / `agentWith()` behind a general-purpose `createAgent(opts)` options bag. | Export plain `{ system, tools }` data or single-purpose helpers so callers control wiring. |
| **2. Does the `Provider` stream stay canonical `Part \| End`?** | Yielding custom UI progress objects on a `Provider` stream, or writing to `process.stdout` in tools. | Keep `Provider` pure `Part \| End`; route live output via `context.call?.id` callbacks or bridge into a separate app-level event union. |
| **3. Are you stacking 4+ wrappers or order-sensitive `Execute` decorators?** | Nested `withA(withB(withC(withD(model))))` or `withLifecycle(withApproval(sequential))` where execution order is non-obvious. | Write a flat imperative `for` / `for await` loop (or imperative `Execute` body) so execution order reads top-to-bottom. |
| **4. Are multiple app entrypoints duplicating the same 30–50 line stack?** | Copy-pasting identical retry/rollback/meter/cap wiring across `cli.ts`, `tui.ts`, and a server handler. | Extract one app-local runner function and typed app event union; keep asymmetric sub-agents composed inline at their spawn sites. |

## Project Rules Snippet (`AGENTS.md` / `CLAUDE.md`)

When using coding agents in a repository built on `ai-patterns`, paste these rules into your project's `AGENTS.md` or `CLAUDE.md`. They enforce the library invariants while leaving room for pragmatic imperative app code:

```markdown
## ai-patterns Architecture Rules

- **Keep `Provider` streams strictly canonical `Part | End`:** Never yield synthetic UI/progress chunks onto a `Provider` stream and never call `process.stdout.write` inside tool runners. Pass live tool output out-of-band via callbacks tagged with `context.call?.id`, or bridge into a separate app-level event union above `Provider`.
- **Keep reusable library modules open:** Export shared agent definitions as plain `{ system, tools }` data or small single-purpose functions—do not hide `agentLoop()` or `agentWith()` behind a closed general-purpose options bag.
- **Prefer plain imperative loops over deep decorator stacks:** Use flat `agentWith()` composition when 1–3 wrappers stay clear. Once a flow combines multiple order-sensitive concerns (retries, rollback, approvals, tool lifecycle, turn/cost caps), write a flat imperative `for` / `for await` loop instead of nesting 4+ higher-order decorators or stacking contravariant `Execute` wrappers.
- **Share app-local runners when entrypoints share invariants:** Inside an application, extract shared harness logic (caps, retries, metering, approvals) and typed UI events into an app-local runner rather than copy-pasting combinator stacks across `cli.ts`, `tui.ts`, and server handlers. Compose asymmetric sub-agents (such as `spawn_worker`) inline at their spawn site.
```

## Related Pages

- [Custom Agent Loop](/patterns/agent-loop) — Full source code of `loop()` and how to adapt it to imperative execution rules.
- [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) — Exporting plain `{ system, tools }` data and passing capabilities without DI containers or globals.
- [Decorators & Middleware](/foundations/decorators-and-middleware) — Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`) for small, composable cross-cutting concerns.
- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Recipe for packaging reusable agent definitions across modules.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Out-of-band tracing and usage aggregation across nested agents with `traced()`.
- [OpenTelemetry & Observability](/patterns/opentelemetry) — Attaching OTel spans and GenAI attributes at the composition root without modifying agent code.
- [Freehand Agent Harness: Complete Code & Deployment](/patterns/freehand/complete-and-deploy) — End-to-end Freehand harness wiring `agentWith()`, `freehandSession()`, `withRollback()`, and `meter.ts`.
