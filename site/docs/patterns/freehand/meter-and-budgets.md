# Resource Meter & Budgets

An LLM has no internal sense of how full its context window is, how much of its prompt is hitting cache, how much money a run has spent, or how many minutes have passed. Freehand closes that feedback loop without hardcoded compaction rules by appending one factual status line per turn:

```text
[harness] turn 4 | context 32400 tokens | total in 91200 (cached 64000) out 2100 | $0.42 | 1.3 min elapsed
```

Appending the meter line onto the trailing `ToolResult` inside `freehandSession.commitTurn()` (instead of updating `system` or mutating `bash` outputs) gives you three properties at once:

- **Hot prompt caching:** The preceding prompt prefix stays byte-for-byte unchanged, and old meter lines prune automatically when the model compacts earlier turns.
- **One footer per turn:** Even if the model emits multiple `bash` calls in one turn, only the final `ToolResult` carries the `[harness]` line.
- **Clean UI / tool streams:** Because `loopWith()` yields each raw `ToolResult` *before* calling `session.commitTurn()`, live UI streams and error objects stay free of `[harness]` lines while committed history keeps them for the model.

## Meter Decorator & Guards (`meter.ts`, `createMeter`, `capped`, `withPromptGuard`)

Usage accounting and outer loop guards live in reusable packages, leaving only the `[harness]` formatter and a ten-line `Provider -> Provider` decorator to write in `meter.ts` (see [Decorators & Middleware](/foundations/decorators-and-middleware)):

- **`createMeter(price, defaultLine)`** (`@ai-patterns/catalog`): Wraps the pure [`addUsage()`](/packages/catalog#usage-costing-addusage-createmeter) reducer (`fresh = Math.max(0, input - cacheRead - cacheWrite)` because `@ai-patterns/conversation` normalizes `Usage.input` to include cached tokens). Exposes `record(usage, countTurn?)`, `stats()`, `line()`, `setPrice()`, and `reset()`.
- **`withMeter(meter)` (`meter.ts`)**: Thin `Provider -> Provider` decorator that records accepted `End.usage` on `meter` without altering the stream.
- **`capped(checkBudget)`** (`@ai-patterns/agent-loop`): Outer `Provider -> Provider` guard that invokes `checkBudget(turn)` (1-indexed per-prompt turn count) after each `End` chunk only when the turn requests more work (tool calls or `reason === "pause"`), so a final answer on the last allowed turn still completes cleanly while a runaway loop stops before executing more tools.
- **`withPromptGuard(session)`** (`@ai-patterns/agent-loop`): Outer `Session` safety guard that snapshots `session.messages()` on entry and rolls back to `beforePrompt` if a fatal error or abort occurs before progress—or would leave an orphaned `tool_call` or trailing unanswered `"user"` message on disk.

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

## Wiring the Composition Root (`main.ts`)

No wrapper factory or options bag is needed—compose the model pipeline and agent pipeline directly with `pipe()` at the entry point:

```ts
// main.ts (composition root)
import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { agentWith, capped, withPromptGuard } from "@ai-patterns/agent-loop";
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";
import { createMeter } from "@ai-patterns/catalog";
import {
  anthropic,
  params,
  type AnthropicRequest,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import { bashIn } from "./bash.ts";
import { defaultLine, withMeter } from "./meter.ts";
import { freehandSystem } from "./transcript.ts";
import { freehandSession, strictSequential } from "./step-5.ts";

if (import.meta.main) {
  const cwd = process.cwd();
  const file = resolve("./session/transcript.json");
  const claude = anthropic(new Anthropic());
  const settings: AnthropicSettings = {
    model: "claude-opus-5-5",
    max_tokens: 64000,
    cache_control: { type: "ephemeral" },
  };
  const model: Provider<AnyMessage, Part> = (req) =>
    claude({ ...(req as Omit<AnthropicRequest, "settings">), settings });
  const meter = createMeter(
    { input: 4, cached: 0.2, caching: 5, output: 20 },
    defaultLine,
  );
  const tools = [bashIn(cwd)];
  const specs = tools.map((t) => t.spec);
  const system = freehandSystem(file, cwd);
  const check = (messages: readonly AnyMessage[]) =>
    params({
      system,
      messages: messages as AnthropicRequest["messages"],
      tools: specs,
      settings,
    });

  const session = freehandSession({ file, check, footer: meter.line });
  const resilientModel = pipe(
    model,
    retryTransient(),
    retryEmpty({
      onDiscard: (end) => {
        if (end.usage) meter.record(end.usage, false);
      },
    }),
    withRollback(session),
    withMeter(meter),
  );
  const agent = pipe(
    agentWith(resilientModel, tools, session, strictSequential),
    capped((turn) => {
      if (turn >= 30) throw new Error("maxTurns (30) reached");
      if (meter.stats().dollars >= 5) {
        throw new Error("maxDollars ($5) reached");
      }
    }),
    withPromptGuard(session),
  );

  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";
  const output = await text(
    agent({
      system,
      messages: [...(await session.messages()), user(textPart(prompt))],
    }),
  );
  console.log(output);
  console.error(meter.line());
}
```

Notice the decorator stacking order (see [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns)):

- **`withMeter(meter)` sits *outside* `retryTransient()`, `retryEmpty()`, and `withRollback()`:** Failed HTTP `400`/`5xx` attempts and discarded empty replies never increment `meter.stats().turn`, while `retryEmpty({ onDiscard })` still bills discarded tokens via `meter.record(end.usage, false)` so dollar spend stays exact.
- **`withRollback(session)` sits *inside* `agentWith()`:** HTTP `400` rollbacks recover transparently without ending the agent loop.
- **`capped()` and `withPromptGuard(session)` sit *outside* `agentWith()`:** `capped()` enforces per-prompt turn limits and cumulative dollar spend across the full loop, and `withPromptGuard(session)` guarantees `transcript.json` never ends with a dangling prompt or orphaned `tool_call` on fatal errors or aborts.

Because every layer speaks the same `Provider` interface, adding `traced()` or `fallback()`—or dropping `capped()`—is adding or deleting one line inside `pipe()` rather than waiting for a new option on a wrapper object.

## Sanity Check: Pure Pricing Math

Test `@ai-patterns/catalog`'s `addUsage()` and `defaultLine()` directly with no mocks or network calls:

<<< ./freehand.test.ts#test-ch6-meter

Next: [Complete Code, Deployment & Next Steps](/patterns/freehand/complete-and-deploy).
