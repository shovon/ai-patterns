# Composition Roots & Anti-Patterns

Treating an AI agent as a single, long-lived, all-purpose object tends to produce the opposite of flexibility. As soon as an application needs a CLI flag, a TUI approval prompt, a background worker, or concurrent canvas threads, a monolithic `SuperAgent` or `createAgent(options)` wrapper accumulates boolean switches, callback bags, and lifecycle events until every new call site has to work around it.

In `ai-patterns`, an agent is a small, disposable `Provider` composed on demand at each entrypoint or spawn site. Conversation state endures as plain data (`AnyMessage[]` inside a `Session`); the agent itself is ephemeral compute wired from `agentLoop()` or `agentWith()` plus independent combinators, used for the task at hand, and discarded when the stream closes.

## Disposable Primitives vs. Monolithic Agents

Separating enduring state, ephemeral compute, and interactive lifecycle keeps each layer replaceable without adding configuration flags:

| Layer | Role | Lifespan | Knows About |
|---|---|---|---|
| **`Session` (`AnyMessage[]`)** | Holds conversation history (in memory, on disk, or in a database). | Endures across turns, model switches, and restarts. | Canonical messages (`AnyMessage[]`) and persistence invariants. |
| **Agent (`Provider`)** | Composed via `agentLoop()` or `agentWith()` plus model, tool, and dispatch combinators. | Ephemeral—constructed at a composition root or spawn site and discarded after use. | Model calls, tool execution, retries, budgets, and approvals wired at that site. |
| **Interactive Thread / Runner** | Drives a UI turn (`send`, `cancel`, queue, abort safety) over an arbitrary `(Provider, Session)` pair. | Lives as long as the open tab, pane, or canvas card. | `Provider` stream (`Part \| End`), `Session`, and `AbortSignal`—nothing about tools, models, or policies. |

Because `Session` owns the durable history, swapping models mid-conversation, cancelling a runaway run, spawning five concurrent agents on a canvas, or nesting a cheaper sub-agent inside a tool call requires no shared god-object. Each call site composes only the combinators its workflow needs.

## Options-Bag Agent Factories

The most common relapse when moving from a quick script to an application is wrapping `agentWith()` behind a convenience function that accepts a flat options object:

```ts
// Avoid: hides `agentWith()` behind a closed options bag and forces every
// future concern (retries, budgets, tracing, approvals) to add another field.
type AgentOptions = {
  model: Provider<AnyMessage, Part>;
  cwd: string;
  maxRetries?: number;
  approve?: (call: ToolCall) => Promise<boolean>;
  onOutput?: (ev: { callId: string; chunk: string }) => void;
  onEvent?: (ev: unknown) => void;
};

export const createAgent = (opts: AgentOptions) => {
  // Internally threads opts.cwd, opts.approve, opts.maxRetries, opts.onOutput...
  // Callers can no longer wrap `model`, `dispatch`, or `tools` independently.
};
```

An options bag freezes the set of supported concerns at the factory's parameter list. Adding OpenTelemetry tracing, a provider fallback, or a custom turn budget means editing `AgentOptions`, threading another field through intermediate functions, and expanding every call site's surface area.

Instead, compose the combinators flat at the composition root. Each concern attaches at its own seam—`retryEmpty` on `model`, `runCheckIn` on `tools`, `withApproval` on `dispatch`—and the resulting `agent` stays a plain `Provider<AnyMessage, Part>`:

<<< ./composition-roots-and-anti-patterns.test.ts#flat-composition-root

Because `agent` remains a standard `Provider`, the same composition root can wrap `agent` with `traced()`, pass `agent` to `text()`, stream `agent` into a TUI, or expose `agent` over an HTTP endpoint without modifying any helper.

## Monolithic Interactive Controllers

Interactive applications—TUIs, desktop apps, and multi-card web canvases—often introduce a second form of the options-bag anti-pattern: a `createAgentController(opts)` module that constructs the model, tools, session, approval policy, and retry logic *inside* the UI state machine and re-emits everything through a large discriminated-union event bus (`text_delta`, `bash_stdout`, `approval_requested`, `retry`, `budget_warning`, …).

That coupling breaks two seams at once:

1. **The UI runner becomes tied to one agent stack.** You cannot reuse the same turn runner for a tool-free summarization card, a read-only code reviewer, and a shell-equipped worker without adding mode flags to the controller.
2. **Every new combinator forces an event-bus schema change.** Adding a new tool or retry policy requires editing the controller's union type and every subscriber switch statement.

Keep the interactive thread runner strictly agent-agnostic: accept an already-composed `(agent, session)` pair and manage only `send()`, `cancel()`, prompt queueing, and `AbortSignal` cleanup (such as rolling back if cancellation interrupts a pending `tool_call`).

<<< ./composition-roots-and-anti-patterns.test.ts#thread-boundary

In this split:

- The thread runner has zero imports from model catalogs, tool definitions, approval modules, or retry helpers (see `demos/freehand-tui/src/thread.ts` in the repository for a full queued implementation).
- Creating a TUI pane means instantiating one `createThread(agent, session)`. Creating a multi-card canvas means instantiating `N` independent `createThread(agentN, sessionN)` instances—cancelling Thread A mid-tool cleans up Thread A's pending tool calls without disturbing Thread B.
- UI-specific sidebands (approvals, live command output, turn notices) are bound directly in the composition root via closures before `agent` is handed to `createThread()`.

## Synthetic Progress Chunks on Provider Streams

When adding live shell output or tool progress indicators, it is tempting to yield custom chunk variants (such as `{ type: "bash_stdout_delta", text }`) onto the `Provider` async generator stream, or to have tools write directly to `process.stdout`.

Both shortcuts break composability:

- **Synthetic stream chunks pollute `Part | End`.** Downstream consumers—`append()`, `text()`, `Session`, `@ai-patterns/observer`, and HTTP endpoints (`@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`)—expect canonical `Part | End` values. Custom chunk types either fail type-checking or leak into persisted history.
- **Direct `process.stdout` writes couple tools to a terminal.** The same tool cannot run cleanly inside a TUI raw-mode screen, a web server, or a parallel sub-agent test without interleaving output across runs.

Instead, inject an explicit sideband callback into the tool factory at the composition root and tag each event with `context.call?.id` from `ToolContext`:

<<< ./composition-roots-and-anti-patterns.test.ts#sideband-output

The tool stays unaware of terminals, TUI cards, or WebSockets; the `Provider` stream stays pure `Part | End`; and callers running parallel tool calls can route live output to the exact UI card or log line matching `callId`.

## Premature DRY Across Spawn Points

Once an application has more than one place that creates an agent—for example `cli.ts`, `tui.ts`, a background job, and a `spawn_worker` tool—there is a strong temptation to unify all of them behind one shared `createMyAgent(opts)` factory so the 10–15 lines of wiring are not repeated.

In practice, different spawn points almost always diverge:

| Spawn Point | Typical Wiring |
|---|---|
| **Interactive TUI (`tui.ts`)** | Frontier model, disk-backed `Session`, interactive `withApproval`, live sideband output into a card component, `retryTransient` + `retryEmpty`. |
| **Headless CLI (`cli.ts -p`)** | Non-interactive approval policy (auto-allow or fail closed), plain stderr progress, single `text()` or streamed stdout consumer. |
| **Dynamic sub-agent (`spawn_worker` tool)** | Cheaper/faster model, isolated `memorySession()`, tighter turn cap, no interactive approval prompt, parent `signal` forwarded for cascading cancellation. |
| **Canvas card thread** | Read-only tool subset (or no tools), per-card `Session`, independent `AbortController`. |

Unifying divergent call sites behind one parameterized factory recreates the monolithic options bag under the banner of DRY. Repeat the 10 lines of flat combinator wiring at each composition root—and inside dynamic tool runners—while sharing the small, single-purpose building blocks (`retryEmpty`, `withApproval`, `runCheckIn`, `createThread`):

<<< ./composition-roots-and-anti-patterns.test.ts#dynamic-spawn

Point-of-creation composition makes asymmetric child stacks trivial: `spawn_worker` binds `fastModel`, a per-worker turn cap, a prefixed sideband log sink, and the parent's `signal` in ~20 lines without adding a single flag to any shared agent factory.

## Three-Question Seam Check

Before introducing a new helper, wrapper, or module boundary around an agent, run three quick checks:

| Question | Warning Sign | Preferred Fix |
|---|---|---|
| **1. Does the function hide `agentLoop()` / `agentWith()` behind an options object?** | `createAgent({ model, tools, retries, approval, onOutput })` | Return plain data (`{ system, tools }`) or single-purpose combinators, and compose `agentWith()` flat at the caller's composition root. |
| **2. Are you threading parameters through a wrapper just to reach an inner layer?** | A runner or controller accepts `cwd`, `policy`, or `onBashOutput` only to pass them into a tool or dispatch function inside. | Construct the tool and dispatch combinators at the composition root and pass the resulting `Provider` (or `(Provider, Session)`) inward. |
| **3. Can a caller still pass the result directly to `traced()`, `text()`, `append()`, or an HTTP endpoint?** | The helper returns a custom controller class, buffers with `text()` internally, or yields non-canonical chunk shapes. | Keep the composed agent a standard `Provider<AnyMessage, Part>` and route live tool progress or approvals through explicit closure capabilities. |

## Related Pages

- [Deferred Wiring & Capability Passing](/foundations/deferred-wiring) — Exporting plain `{ system, tools }` data and passing capabilities without DI containers or globals.
- [Decorators & Middleware](/foundations/decorators-and-middleware) — Higher-order wrappers (`Provider -> Provider`, `Tool -> Tool`) that replace options-bag flags.
- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Recipe for packaging reusable agent definitions across modules.
- [Observing Sub-Agents](/patterns/observing-sub-agents) — Out-of-band tracing and usage aggregation across nested agents with `traced()`.
- [OpenTelemetry & Observability](/patterns/opentelemetry) — Attaching OTel spans and GenAI attributes at the composition root without modifying agent code.
- [Freehand Agent Harness: Complete Code & Deployment](/patterns/freehand/complete-and-deploy) — End-to-end flat composition root wiring `agentWith()`, `freehandSession()`, `withRollback()`, and `meter.ts`.
