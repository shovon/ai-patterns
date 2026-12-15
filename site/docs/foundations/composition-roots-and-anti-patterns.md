# Composition Roots & Anti-Patterns

Treating an AI agent as a single, long-lived, all-purpose object tends to produce the opposite of flexibility. As soon as an application needs a CLI flag, a TUI approval prompt, a background worker, or concurrent canvas threads, a monolithic `SuperAgent` or options-bag wrapper accumulates boolean switches, callback bags, and lifecycle events until every new call site has to work around it.

In `ai-patterns`, an agent is a small, disposable `Provider` composed on demand at each entrypoint or spawn site. Conversation state endures as plain data (`AnyMessage[]` inside a `Session`); the agent itself is ephemeral compute wired from `agentLoop()` or `agentWith()` plus independent combinators, used for the task at hand, and discarded when the stream closes.

> [!IMPORTANT]
> **Composition Rules**
> - Compose `agentLoop()` or `agentWith()` directly at each entrypoint or spawn site (`cli.ts`, `tui.ts`, route handler, or tool runner).
> - Do **not** wrap `agentLoop()` or `agentWith()` in `createAgent(...)` factories, `*Options` config bags, or `*Controller` classes.
> - Keep every composed agent a standard `Provider<AnyMessage, Part>` emitting only canonical `Part | End` chunks—never yield custom progress chunks and never write to `process.stdout` inside tool runners.
> - Pass live tool output, approvals, and telemetry through explicit closure callbacks and `Provider` / `Tool` / `Execute` combinators.

## Canonical Flat Composition Root

Attach each cross-cutting concern at its own seam and compose `agentWith()` directly at the call site. In the example below, `memorySession`, `retryEmpty` (re-runs silent empty replies), `withApproval` (gates tool execution), and `shellTool` (runs shell commands through an injected `exec` function and streams live output to an `onOutput` callback—defined in [Sideband Tool Output](#sideband-tool-output-vs-synthetic-stream-chunks)) are small user-defined helpers rather than `@ai-patterns` builtins:

<<< ./composition-roots-and-anti-patterns.test.ts#flat-composition-root

Because `agent` remains a standard `Provider<AnyMessage, Part>`, the same composition root can wrap `agent` with `traced()`, pass `agent` to `text()`, stream `agent` into a TUI, or expose `agent` over an HTTP endpoint without modifying any helper.

### Disposable Primitives vs. Monolithic Agents

Separating enduring state, ephemeral compute, and interactive lifecycle keeps each layer replaceable without adding configuration flags:

| Layer | Role | Lifespan | Knows About |
|---|---|---|---|
| **`Session` (`AnyMessage[]`)** | Holds conversation history (in memory, on disk, or in a database). | Endures across turns, model switches, and restarts. | Canonical messages (`AnyMessage[]`) and persistence invariants. |
| **Agent (`Provider`)** | Composed via `agentLoop()` or `agentWith()` plus model, tool, and dispatch combinators. | Ephemeral—constructed at a composition root or spawn site and discarded after use. | Model calls, tool execution, retries, budgets, and approvals wired at that site. |
| **Interactive Thread / Runner** | Drives a UI turn (`send`, `cancel`, queue, abort safety) over an arbitrary `(Provider, Session)` pair. | Lives as long as the open tab, pane, or canvas card. | `Provider` stream (`Part \| End`), `Session`, and `AbortSignal`—nothing about tools, models, or policies. |

Because `Session` owns the durable history, swapping models mid-conversation, cancelling a runaway run, spawning five concurrent agents on a canvas, or nesting a cheaper sub-agent inside a tool call requires no shared god-object.

### Anti-Pattern: Options-Bag Agent Factories

Avoid hiding `agentWith()` behind a factory call such as `createAgent({ model, cwd, maxRetries, approve, onOutput, onEvent })`. An options bag freezes the set of supported concerns at the factory's parameter list: adding OpenTelemetry tracing, a provider fallback, or a custom turn budget forces editing the options type, threading another field through intermediate functions, and expanding every call site's surface area.

Export small, single-purpose combinators (`retryEmpty`, `withApproval`, `shellTool`) or plain `{ system, tools }` data instead, and wire `agentWith()` flat at each composition root.

## Agent-Agnostic Interactive Threads

Keep interactive runners for TUIs, desktop apps, and multi-card canvases strictly agent-agnostic: accept an already-composed `(agent, session)` pair and manage only `send()`, `cancel()`, prompt queueing, and `AbortSignal` cleanup (such as rolling back if cancellation interrupts a pending `tool_call`):

<<< ./composition-roots-and-anti-patterns.test.ts#thread-boundary

In this split:

- The thread runner has zero imports from model catalogs, tool definitions, approval modules, or retry helpers (see `demos/freehand-tui/src/thread.ts` in the repository for a full queued implementation).
- Creating a TUI pane means instantiating one `createThread(agent, session)`. Creating a multi-card canvas means instantiating `N` independent `createThread(agentN, sessionN)` instances—cancelling Thread A mid-tool cleans up Thread A's pending tool calls without disturbing Thread B.
- UI-specific sidebands (approvals, live command output, turn notices) are bound directly in the composition root via closures before `agent` is handed to `createThread()`.

### Anti-Pattern: Monolithic Interactive Controllers

Avoid `createAgentController(opts)` modules that construct the model, tools, session, approval policy, and retry logic *inside* the UI state machine and re-emit everything through a large discriminated-union event bus (`text_delta`, `bash_stdout`, `approval_requested`, `retry`, `budget_warning`, …). That coupling ties the UI runner to a single agent stack (preventing reuse across tool-free cards, read-only reviewers, and shell workers) and forces an event-bus schema edit every time you add a combinator.

## Sideband Tool Output vs. Synthetic Stream Chunks

A long-running tool (like running a shell command) has two separate audiences for its output: the **UI or caller** wants live chunks incrementally as the command runs, while the **model** wants the final combined output returned as a normal `ToolResult`. Inject both the command runner (`exec`) and an optional sideband callback (`onOutput`) into the tool factory at the composition root, tagging each live chunk with `context.call?.id` from `ToolContext`:

<<< ./composition-roots-and-anti-patterns.test.ts#sideband-output

The tool stays unaware of terminals, TUI cards, or WebSockets; the `Provider` stream stays pure `Part | End`; and callers running parallel tool calls can route live output to the exact UI card or log line matching `callId`.

### Anti-Pattern: Synthetic Chunks and Direct `stdout` Writes

Avoid two common shortcuts when wiring live tool output:

- **Yielding synthetic chunks onto `Provider` streams** (such as custom `bash_stdout_delta` objects): downstream consumers—`append()`, `text()`, `Session`, `@ai-patterns/observer`, and HTTP endpoints (`@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`)—expect canonical `Part | End` values. Custom chunk types break type-checking or leak into persisted history.
- **Writing directly to `process.stdout` inside tool runners:** couples the tool to a single terminal and interleaves output in TUI raw-mode screens, web servers, and parallel sub-agent runs.

## Point-of-Creation Spawning vs. Premature DRY

When an application spawns agents in multiple places—a TUI, a headless CLI, a canvas card, and a `spawn_worker` tool—each spawn point usually needs a different stack:

| Spawn Point | Typical Wiring |
|---|---|
| **Interactive TUI (`tui.ts`)** | Frontier model, disk-backed `Session`, interactive `withApproval`, live sideband output into a card component, `retryTransient` + `retryEmpty`. |
| **Headless CLI (`cli.ts -p`)** | Non-interactive approval policy (auto-allow or fail closed), plain stderr progress, single `text()` or streamed stdout consumer. |
| **Dynamic sub-agent (`spawn_worker` tool)** | Cheaper/faster model, isolated `memorySession()`, tighter turn cap, no interactive approval prompt, parent `signal` forwarded for cascading cancellation. |
| **Canvas card thread** | Read-only tool subset (or no tools), per-card `Session`, independent `AbortController`. |

Compose each child or entrypoint flat at its point of creation while sharing the small, single-purpose building blocks (`retryEmpty`, `withApproval`, `shellTool`, `createThread`):

<<< ./composition-roots-and-anti-patterns.test.ts#dynamic-spawn

Point-of-creation composition makes asymmetric child stacks trivial: `spawnWorkerIn` binds `fastModel`, a per-worker turn cap, a prefixed sideband log sink, and the parent's `signal` in ~20 lines without adding a single flag to any shared factory.

### Anti-Pattern: Unifying Divergent Call Sites Behind One Factory

Avoid deduplicating 10–15 lines of flat `agentWith(...)` wiring across divergent entrypoints (`cli.ts`, `tui.ts`, `spawn_worker`) into a shared `createAppAgent(opts)` helper. The first behavioral difference between two callers immediately introduces optional flags (`approve?: ...`, `maxTurns?: ...`, `interactive?: boolean`), recreating the monolithic options bag under the banner of DRY.

## Three-Question Seam Check

Before introducing a new helper, wrapper, or module boundary around an agent, run three quick checks:

| Question | Warning Sign | Preferred Fix |
|---|---|---|
| **1. Does the function hide `agentLoop()` / `agentWith()` behind an options object?** | A factory taking `{ model, tools, retries, approval, onOutput }` | Return plain data (`{ system, tools }`) or single-purpose combinators, and compose `agentWith()` flat at the caller's composition root. |
| **2. Are you threading parameters through a wrapper just to reach an inner layer?** | A runner or controller accepts `cwd`, `policy`, or `onBashOutput` only to pass them into a tool or dispatch function inside. | Construct the tool and dispatch combinators at the composition root and pass the resulting `Provider` (or `(Provider, Session)`) inward. |
| **3. Can a caller still pass the result directly to `traced()`, `text()`, `append()`, or an HTTP endpoint?** | The helper returns a custom controller class, buffers with `text()` internally, or yields non-canonical chunk shapes. | Keep the composed agent a standard `Provider<AnyMessage, Part>` and route live tool progress or approvals through explicit closure capabilities. |

## Project Rules Snippet (`AGENTS.md` / `CLAUDE.md`)

When using coding agents in a repository built on `ai-patterns`, paste these rules into your project's `AGENTS.md` or `CLAUDE.md` so the constraints stay active across multi-file edits:

```markdown
## ai-patterns Composition Rules

- Compose `agentLoop()` or `agentWith()` flat at each entrypoint or spawn site (`cli.ts`, `tui.ts`, route handler, tool runner). Repeating ~10 lines of combinator wiring across divergent entrypoints is preferred over parameterizing a shared factory.
- Do not define `createAgent(opts)`, `*Options` config bags, or `*Controller` classes around `agentLoop()` / `agentWith()`. Export single-purpose combinators (`Provider -> Provider`, `Tool -> Tool`, `Execute` wrappers) or plain `{ system, tools }` data instead.
- Keep interactive UI runners (`createThread(agent, session)`) strictly agent-agnostic: accept a composed `Provider<AnyMessage, Part>` and `Session` with zero imports from tools, model catalogs, or approval policies.
- Keep `Provider` streams strictly canonical `Part | End`. Never yield synthetic progress chunks and never call `process.stdout.write` inside tools; inject sideband callbacks at the composition root tagged with `context.call?.id`.
```

## Related Pages

- [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) — Exporting plain `{ system, tools }` data and passing capabilities without DI containers or globals.
- [Decorators & Middleware](/foundations/decorators-and-middleware) — Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`) that replace options-bag flags.
- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Recipe for packaging reusable agent definitions across modules.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Out-of-band tracing and usage aggregation across nested agents with `traced()`.
- [OpenTelemetry & Observability](/patterns/opentelemetry) — Attaching OTel spans and GenAI attributes at the composition root without modifying agent code.
- [Freehand Agent Harness: Complete Code & Deployment](/patterns/freehand/complete-and-deploy) — End-to-end flat composition root wiring `agentWith()`, `freehandSession()`, `withRollback()`, and `meter.ts`.
