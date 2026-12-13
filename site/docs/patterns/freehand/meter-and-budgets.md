# Resource Meter & Budgets

An LLM has no internal sense of how full its context window is, how much of its prompt is hitting cache, how much money a run has spent, or how many minutes have passed. Freehand closes that feedback loop without hardcoded compaction rules by appending one factual status line after each command:

```text
[harness] turn 4 | context 32400 tokens | total in 91200 (cached 64000) out 2100 | $0.42 | 1.3 min elapsed
```

Appending the meter line to each new `ToolResult` (instead of updating `system`) keeps the entire preceding prompt prefix byte-for-byte unchanged so Anthropic prompt caching stays hot—and lets old meter lines be pruned automatically when the model compacts earlier turns.

## Meter Module (`meter.ts`)

Split the meter into a **pure functional core** (`addUsage` and `defaultLine`) and a thin stateful decorator pair (`createMeter`), leaving both `bash` and the `for (;;)` loop completely untouched (see [Decorators & Middleware](/foundations/decorators-and-middleware)):

- **`addUsage(spent, usage, price)`:** Pure token/cost reducer. In `@ai-patterns/conversation`, `Usage.input` already includes `cacheRead` and `cacheWrite`, so fresh uncached tokens are `Math.max(0, input - cacheRead - cacheWrite)`.
- **`meter.counting(provider)`:** `Provider -> Provider` decorator that folds `chunk.usage` on every `End` chunk without altering the stream.
- **`meter.wrap(tool)`:** `Tool -> Tool` decorator that appends the formatted line to both normal `Output` and thrown tool errors (while checking `context?.signal?.throwIfAborted()` first so cancellations still abort cleanly).
- **`meter.stats()`:** Exposes current `{ turn, context, in, cached, out, dollars, elapsedMs }` for budget checks.

<<< ./meter.ts#meter

## Model-Chosen Timeouts, Output Clipping & Clean Env (`bash.ts`)

Upgrade `bashIn(cwd)` with three production guardrails:
- **Model-chosen `timeout_s` with process-group cleanup:** Clamped to `1..86400` seconds (default `120`), spawned with `detached: true` so timeouts and aborts signal `-pid` (`SIGTERM`, escalating to `SIGKILL`) and clean up grandchild processes (pipelines, background servers) instead of leaving orphans behind, while returning full `stdout` + `stderr` on non-zero exit codes or timeouts.
- **`clipOutput()`** (250k-character head+tail cap, plus a 16 MiB buffer limit) so one noisy command cannot dump megabytes of output into `transcript.json` or blow memory.
- **`cleanEnv()`** (explicit `PATH`, `HOME: homedir()`, `TMPDIR: tmpdir()`) so secrets such as `ANTHROPIC_API_KEY` in `process.env` are never inherited by child shell commands and temp/cache files never pollute `cwd` (callers can still pass a custom `env`, e.g. container paths or `DISPLAY: ":99"` for desktop tasks).

<<< ./bash.ts#bash

## Updated System Prompt (`freehandSystem`)

Remove the obsolete *"never edit the last message"* rule (fixed by Chapter 5's in-flight `reply` protection), document the `file` part format for injecting images/screenshots into `transcript.json`, and add one sentence describing the `[harness]` footer:

<<< ./transcript.ts#freehand-system

## Budget Guardrail in `run()` (`step-6.ts`)

Add one optional callback—`checkBudget?: () => void`—called right after the completion check so a model that finishes with a final answer on its last allowed turn still returns its answer cleanly, while a runaway loop stops before running more tools:

<<< ./step-6.ts#run

Notice how `run()` still has **zero** imports from `meter.ts` and zero `if (meter)` branches: `meter.counting`, `meter.wrap`, and `checkBudget` all snap in at the composition root.

## Sanity Check: Pure Pricing Math

Test `addUsage()` and `defaultLine()` directly with no mocks or network calls:

<<< ./freehand.test.ts#test-ch6-meter

Next: [Complete Code, Deployment & Next Steps](/patterns/freehand/complete-and-deploy).
