# Resource Meter & Budgets

An LLM has no internal sense of how full its context window is, how much of its prompt is hitting cache, how much money a run has spent, or how many minutes have passed. Freehand closes that feedback loop without hardcoded compaction rules by appending one factual status line per turn:

```text
[harness] turn 4 | context 32400 tokens | total in 91200 (cached 64000) out 2100 | $0.42 | 1.3 min elapsed
```

Appending the meter line onto the trailing `ToolResult` inside `freehandSession.commitTurn()` (instead of updating `system` or mutating `bash` outputs) gives you three properties at once:

- **Hot prompt caching:** The preceding prompt prefix stays byte-for-byte unchanged, and old meter lines prune automatically when the model compacts earlier turns.
- **One footer per turn:** Even if the model emits multiple `bash` calls in one turn, only the final `ToolResult` carries the `[harness]` line.
- **Clean UI / tool streams:** Because `loopWith()` yields each raw `ToolResult` *before* calling `session.commitTurn()`, live UI streams and error objects stay free of `[harness]` lines while committed history keeps them for the model.

## Meter & Budget Decorators (`meter.ts`)

Split metering into a **pure functional core** (`addUsage` and `defaultLine`) and two thin `Provider` decorators (`meter.counting` and `capped`), keeping tools untouched (see [Decorators & Middleware](/foundations/decorators-and-middleware)):

- **`addUsage(spent, usage, price)`:** Pure token/cost reducer. In `@ai-patterns/conversation`, `Usage.input` already includes `cacheRead` and `cacheWrite`, so fresh uncached tokens are `Math.max(0, input - cacheRead - cacheWrite)`.
- **`meter.counting(provider)`:** Inner `Provider -> Provider` decorator that folds `chunk.usage` on every `End` chunk without altering the stream.
- **`meter.line()` & `meter.stats()`:** Exposes the formatted `[harness]` status line (passed as `footer: meter.line` into `freehandSession()`) and current `{ turn, context, in, cached, out, dollars, elapsedMs }` for budget checks.
- **`capped(provider, checkBudget)`:** Outer `Provider -> Provider` decorator that invokes `checkBudget()` after an `End` chunk only when the turn requests more work (tool calls or `reason === "pause"`), so a final answer on the last allowed turn still completes cleanly while a runaway loop stops before executing more tools.

<<< ./meter.ts#meter

## Model-Chosen Timeouts, Output Clipping, Clean Env & Sandbox Seam (`bash.ts`)

Upgrade `bash` into `bashWith(exec)` + `localExec(cwd)` (with `bashIn(cwd)` as a convenience wrapper) adding four production guardrails:

- **Injectable `ShellExecutor` seam (`bashWith`):** Decouples the `bash` tool schema from *where* commands execute—swap `localExec(cwd)` for a `docker exec` or microVM executor without touching the tool or agent wiring.
- **Model-chosen `timeout_s` with process-group cleanup:** Clamped to `1..86400` seconds (default `120`), spawned with `detached: true` so timeouts and aborts signal `-pid` (`SIGTERM`, escalating to `SIGKILL`) and clean up grandchild processes (pipelines, background servers) instead of leaving orphans behind, while returning full `stdout` + `stderr` on non-zero exit codes or timeouts.
- **`clipOutput()`** (250k-character head+tail cap, plus a 16 MiB buffer limit) so one noisy command cannot dump megabytes of output into `transcript.json` or blow memory.
- **`cleanEnv()`** (explicit `PATH`, `HOME: homedir()`, `TMPDIR: tmpdir()`) so secrets such as `ANTHROPIC_API_KEY` in `process.env` are never inherited by child shell commands and temp/cache files never pollute `cwd` (callers can still pass a custom `env`, e.g. container paths or `DISPLAY: ":99"` for desktop tasks).

<<< ./bash.ts#bash

## Updated System Prompt (`freehandSystem`)

Document the `file` part format for injecting images/screenshots into `transcript.json` and add one sentence describing the `[harness]` footer:

<<< ./transcript.ts#freehand-system

## Composing the Full Freehand Provider (`step-6.ts`)

Wire `freehandSession`, `meter.counting`, `withRollback`, `agentWith`, and `capped` into a single `freehandWith()` factory returning `{ agent, session }`—where `agent` is a standard streaming `Provider`:

<<< ./step-6.ts#run

Notice the decorator stacking order: `meter.counting` sits inside `withRollback` (so rejected HTTP `400` calls are not double-counted), `withRollback` sits inside `agentWith` (so retries stay transparent to the loop), and `capped` sits outside `agentWith` (counting cumulative spend across all turns).

## Sanity Check: Pure Pricing Math

Test `addUsage()` and `defaultLine()` directly with no mocks or network calls:

<<< ./freehand.test.ts#test-ch6-meter

Next: [Complete Code, Deployment & Next Steps](/patterns/freehand/complete-and-deploy).
