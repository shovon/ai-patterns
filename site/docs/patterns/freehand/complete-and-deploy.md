# Complete Code, Deployment & Next Steps

Putting Chapters 1 through 6 together produces one small, copy-pasteable TypeScript file (`main.ts`) with every Freehand-specific helper exported, zero bespoke `for (;;)` loops, zero hidden module globals, and a declarative `pipe()` composition root over `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, and `@ai-patterns/catalog`.

## Complete Copy-Pasteable Code (`main.ts`)

<<< ./main.ts#main

Run it with `ANTHROPIC_API_KEY=... node main.ts "What Node version is installed here?"`. Each run writes a fresh transcript under `./session/`; pass `FREEHAND_TRANSCRIPT=./session/<file>.json` to resume a previous session.

> [!TIP]
> **Enabling adaptive thinking:** `main.ts` leaves thinking off by default to keep quick runs cheap and fast, while `microsoft/FreeHand` defaults to high reasoning effort. To enable it, add `thinking: { type: "adaptive" }` and `output_config: { effort: "high" }` to `settings` in `main.ts` (`max_tokens: 64000`, `stripForStorage()`, `restoreNative()`, and `withRollback(session)` are already wired for it; Anthropic includes thinking tokens in `usage.output`, so `createMeter()` prices them automatically).

## Swapping Providers & Models

`freehandSession()`, `withMeter()`, `bashWith()`, `parseMessages()`, `stripForStorage()`, `restoreNative()`, `retryTransient()`, `retryEmpty()`, and `withRollback()` have zero vendor SDK dependencies. Swapping Claude for OpenAI (Responses API), Gemini, or an Ollama / OpenAI-compatible server changes only the model lookup inside `if (import.meta.main)`.

### Dynamic Multi-Provider Catalog (`@ai-patterns/catalog`)

For multi-provider harnesses, replace the hardcoded Anthropic client in `if (import.meta.main)` with [`@ai-patterns/catalog`](/packages/catalog) (`loadCatalogConfig`, `buildCatalog`, and `await defaultProtocols()`). It lazily loads whichever optional provider SDKs you install, merges `~/.config/ai-patterns/models.json` overlays (Ollama, OpenRouter, LiteLLM), resolves `<provider>/<model>[:variant]` refs (such as `openai/gpt-6-astra:high`), binds `cleaned()` automatically, and provides `entry.price` and `entry.makeCheck`:

```sh
# Install whichever additional provider adapters and SDKs you want to target
npm install @ai-patterns/provider-openai @ai-patterns/provider-chat-completions openai
```

```ts
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { text, textPart, user } from "@ai-patterns/conversation";
import { agentWith, capped, withPromptGuard } from "@ai-patterns/agent-loop";
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";
import { buildCatalog, createMeter } from "@ai-patterns/catalog";
import {
  defaultProtocols,
  loadCatalogConfig,
} from "@ai-patterns/catalog/defaults";
import {
  bashIn,
  defaultLine,
  freehandSession,
  freehandSystem,
  strictSequential,
  withMeter,
} from "./main.ts";

if (import.meta.main) {
  const cwd = process.cwd();
  const file = resolve(
    process.env.FREEHAND_TRANSCRIPT ||
      `./session/${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}.json`,
  );
  const { config } = loadCatalogConfig(
    join(homedir(), ".config", "ai-patterns", "models.json"),
  );
  const catalog = buildCatalog(config, await defaultProtocols(), process.env);
  const entry = catalog.resolve(process.env.FREEHAND_MODEL);

  const meter = createMeter(entry.price, defaultLine);
  const tools = [bashIn(cwd)];
  const specs = tools.map((t) => t.spec);
  const system = freehandSystem(file, cwd);
  const check = entry.makeCheck?.(system, specs);

  const session = freehandSession({ file, check, footer: meter.line });
  const resilientModel = pipe(
    entry.model,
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
  const history = [...(await session.messages()), user(textPart(prompt))];
  const output = await text(agent({ system, messages: history }));
  console.log(output);
  console.error(`[harness] model: ${entry.id}`);
  console.error(`[harness] transcript: ${file}`);
  console.error(meter.line());
}
```

### Direct Single-Vendor Swap (Without a Catalog)

If your harness targets one vendor directly—such as OpenAI's Responses API or Google's Interactions API (`@ai-patterns/provider-gemini`)—only three values change in `main.ts`:

```ts
// Example: swapping Anthropic for OpenAI Responses API directly inside `if (import.meta.main)`
import OpenAI from "openai";
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import { createMeter } from "@ai-patterns/catalog";
import {
  openai,
  params as openaiParams,
  type OpenAIRequest,
  type OpenAISettings,
} from "@ai-patterns/provider-openai";
import { defaultLine } from "./main.ts";

const gpt = openai(new OpenAI());
const settings: OpenAISettings = {
  model: "gpt-6-astra",
  store: false,
  reasoning: { effort: "high" },
  max_output_tokens: 32768,
};
const model: Provider<AnyMessage, Part> = (req) =>
  gpt({ ...(req as Omit<OpenAIRequest, "settings">), settings });
const meter = createMeter(
  { input: 10, cached: 1, caching: 12.5, output: 50 },
  defaultLine,
);
const makeCheck =
  (system: OpenAIRequest["system"], specs: OpenAIRequest["tools"]) =>
  (messages: readonly AnyMessage[]) =>
    openaiParams({
      system,
      messages: messages as OpenAIRequest["messages"],
      tools: specs,
      settings,
    });
void model;
void meter;
void makeCheck;
```

| Touchpoint | What Changes | What Stays Identical |
| --- | --- | --- |
| **`settings`** | Each provider passes its SDK's native request options verbatim (Anthropic `cache_control` / `thinking`, OpenAI `store: false` / `reasoning`, Gemini `store: false` / `generation_config`). | `agentWith()`, `freehandSession()`, `freehandSystem()`, `bashWith()`, and `pause` continuation (`end === "pause"`). |
| **`createMeter()` rates** | Update `{ input, cached, caching, output }` per 1M tokens for the chosen model (or read `entry.price` from `@ai-patterns/catalog`). | `addUsage()` and `withMeter()`—every `@ai-patterns/provider-*` adapter normalizes `Usage.input` to total input tokens (including cache reads and writes), hiding Anthropic vs. OpenAI accounting differences. |
| **Optional `check`** | Pass the target provider's `params()` serializer (or `entry.makeCheck?.(system, specs)`) for pre-flight wire checks, or omit `check` entirely. | `parseMessages()`, `stripForStorage()`, `restoreNative()`, and `withRollback(session)` handle structural validation, opaque `NativePart` preservation, and HTTP `400` / `INVALID_ARGUMENT` rollback across all providers. |

### Cross-Vendor Resume & Failover

- **Resuming a transcript on another provider:** Because `stripForStorage()` writes `@ai-patterns/conversation`'s canonical `{ from, content }` JSON without vendor `NativePart` blocks or `details`, you can resume an existing session file on a different provider with zero migration (`FREEHAND_MODEL=openai/gpt-6-astra:high FREEHAND_TRANSCRIPT=./session/<file>.json node main.ts "Continue from here"`). If you switch providers mid-process on an in-memory history that still contains `NativePart` blocks, wrap the incoming provider with its `cleaned()` helper (which `@ai-patterns/catalog` already binds onto `entry.model`).
- **Automatic failover:** Because `entry.model` / `model` is a plain `Provider<AnyMessage, Part>`, compose [`fallback()`](/patterns/fallbacks) directly inside `pipe()` around multiple providers for cross-vendor `429`/`5xx` failover.

## Deployment & Isolation

`main.ts` already passes a sanitized `env` to `bash` (hiding `ANTHROPIC_API_KEY`), writes its transcript atomically via `renameSync`, isolates command execution behind `ShellExecutor`, and stores per-run transcripts under `./session/` separate from `cwd`. The harness itself needs no changes to run safely in production—only the `ShellExecutor` boundary changes:

- **Inside a container or microVM:** Run `main.ts` inside the container as-is with `/work` as `cwd` and `/session/transcript.json` as `file`.
- **Host-orchestrated container:** Keep `main.ts` and API keys on the host and pass a custom `ShellExecutor` to `bashWith()` that spawns `docker exec <containerId> bash -c <command>` with `/session` bind-mounted between host and container.
- **Multi-user / concurrent server:** A `Session` belongs to a single active run (overlapping calls sharing the same `Session` throw immediately via `loopWith()`'s `WeakSet<Session>` guard). Construct `{ agent, session }` per request or per user session inside your route handler.
- **Exposing a worker as a stateless `Provider`:** Boot one fresh container/microVM per task, seed its `transcript.json` from `request.messages`, stream chunks back over `stdout` or SSE, and tear down the VM when done—keeping the outer `Provider` contract strictly stateless (see [Writing a Custom Provider](/guide/custom-provider#stateless-across-calls)).

## Going Beyond Freehand

Chapters 1–7 implement the Freehand paper's three primitives (single `bash` tool, editable `transcript.json`, resource meter) on top of `agentWith()`, `Session`, and `@ai-patterns/resilience` as a clean starting point rather than a ceiling. Because the wired `agent` is a standard streaming `Provider`, you can build past barebones Freehand without rewriting the loop:

| Extension | What Changes | Reference |
| --- | --- | --- |
| **Swapping providers or model catalogs** | Wire [`@ai-patterns/catalog`](/packages/catalog) (`loadCatalogConfig`, `buildCatalog`, `defaultProtocols`) or compose `fallback()` inside `pipe()` without touching `freehandSession()`. | [`@ai-patterns/catalog`](/packages/catalog), [`@ai-patterns/resilience`](/packages/resilience), [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |
| **Streaming live progress (CLI, TUI, SSE)** | Because `agent` is already a streaming `Provider`, replace `await text(agent(...))` with `for await (const chunk of agent(...))` to print live text, tool calls, and pure `ToolResult`s as they arrive—or pass `agent` directly into `@ai-patterns/endpoint-vercel-ui`. | [Streaming & Folding](/guide/streaming), [Vercel AI SDK Endpoint](/endpoints/vercel-ui/) |
| **Enforcing edit policy & mid-run steering** | Pass a `policy(before, after)` predicate to `freehandSession()` (for example, keeping `before[0]`, the original task, immutable), or queue mid-run user steering messages inside `freehandSession` and drain them at the end of `commitTurn()`. | [`@ai-patterns/agent-loop`](/packages/agent-loop#loopwithmodel-execute-session) |
| **Auto-continuing `max_tokens` cutoffs (`end === "length"`)** | `loopWith()` saves the truncated reply to `session` and exits cleanly on `end === "length"`. If your tasks produce long single-shot outputs that hit `max_tokens`, wrap `agent` in an outer `Provider` that detects `reason === "length"`, fails loudly on context-window exhaustion (e.g., Anthropic's `details.anthropic.stop_reason === "model_context_window_exceeded"`), repairs any cut-off `tool_call` parts, and re-invokes `agent` with a continuation `user` message. | [Turn Endings](/guide/streaming#turn-endings-end), [Anthropic Provider](/providers/anthropic/) |
| **Adding local or approval tools** | Add more `tool()` definitions to `tools`, or switch `dispatch` from `strictSequential` to plain `sequential` and pass a runnerless `ToolSpec` in `request.tools` so `agentWith()` pauses on pending calls for user approval before resuming. | [Pending Tool Calls](/guide/pending-tool-calls), [Middleware Around an Agent](/patterns/middleware) |
| **Enabling vendor-hosted server tools** | Freehand omits hosted tools (`web_search`, server code execution) by design. If you add them on Anthropic/OpenAI/Gemini, note that `stripForStorage()` drops all `NativePart`s (so raw server-tool payloads are hidden from `transcript.json`, leaving text and `SourcePart` citations). `restoreNative()` restores unedited post-last-user tool-calling turns verbatim (preserving interleaved part order); if the model edits visible text inside a turn containing interleaved server tools, prepend-restoration assumes native blocks precede text. | [Anthropic Tools](/providers/anthropic/tools-and-compatibility), [OpenAI Provider](/providers/openai/) |
| **Observability & HTTP / UI frontends** | Wrap `model` or `agent` with `traced()` from `@ai-patterns/observer` for structured logs or OpenTelemetry spans, or expose a per-session worker over HTTP with `@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`, `@ai-patterns/endpoint-openai`, or `@ai-patterns/endpoint-chat-completions`. See [In-Band Harness Feedback and UI Display](#in-band-harness-feedback-and-ui-display) for keeping `[harness]` lines out of UI tool boxes without breaking prompt caching. | [Tracing Providers](/patterns/tracing), [Vercel AI SDK Endpoint](/endpoints/vercel-ui/) |
| **Sub-agents & database storage** | Spawn isolated child `agentWith()` + `freehandSession()` runs on their own `transcript.json` inside a tool runner (observing them out-of-band with `traced()`), or swap `freehandSession()` for a SQLite/Postgres `Session` projecting an editable JSON snapshot for `bash`. | [Sub-Agents](/patterns/sub-agents), [Observing Sub-Agents](/patterns/observing-sub-agents) |

### In-Band Harness Feedback and UI Display

Unlike out-of-band telemetry (`traced()`, `meter.stats()`), `[harness]` lines are **in-band feedback** meant to influence the model's decisions (when to compact `transcript.json` or stop). When adding a TUI, web UI, or HTTP frontend on top of Freehand, do not try to hide `[harness]` from `transcript.json` by injecting only the current turn's `[harness]` line ephemerally inside a `Provider` wrapper (such as `askedWith()`): on the next turn, the previous turn's `[harness]` line disappears from `request.messages`, mutating the earlier prefix and invalidating prompt caches on every turn.

Two approaches preserve prompt caching while handling UI display cleanly:

| Approach | How It Works | Tradeoffs |
| --- | --- | --- |
| **1. Persist `[harness]` in `ToolResult` / `transcript.json` inside `commitTurn()`** *(tutorial default)* | `loopWith()` yields each raw `ToolResult` to the live stream *before* calling `session.commitTurn()`. `freehandSession` appends `[harness]` once per turn as a separate trailing `TextPart` onto a new copy of `results.at(-1)` and commits it to `transcript.json`, keeping cached prefixes byte-for-byte stable. | Simplest setup, survives restarts automatically, and **live streams (including TUIs and `@ai-patterns/endpoint-vercel-ui`) already receive pure `ToolResult`s with zero `[harness]` noise**. Only a UI that re-renders historical turns directly from `transcript.json` needs to hide trailing `[harness]` `TextPart`s at display time. |
| **2. Keep `transcript.json` pure and re-inject from a sidecar map** | Store each turn's `[harness]` line in a sidecar map keyed by `tool_call.id` (the same pattern `restoreNative()` uses for opaque `NativePart` blocks) and re-inject all surviving entries in `session.messages()` (or a `Provider` wrapper) right before sending `request.messages` to `model`. | Keeps `transcript.json`, persisted history reloads, and live UI/TUI streams completely pure while preserving prompt-cache prefixes, and automatically drops old `[harness]` lines when the model compacts earlier turns out of `transcript.json`. Requires persisting the sidecar map alongside `transcript.json` for cache-stable resume across restarts. |

### Paper and Reference Alignment Notes

The core code in Chapters 1–7 keeps functional parity with the `ai-patterns-session` harness in [`benchmarks/freehand-vs-vercel/`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md). If you want to align even more closely with *Freehand: The Bitter Lesson Comes to Agent Harnesses* (`arXiv:2612.02442`) or Microsoft's `microsoft/FreeHand` Python runtime, five deliberate tradeoffs are worth knowing:

1. **Spilling clipped `bash` outputs to disk:** Section 3 (A3) of the paper pushes back on aggressive per-output truncation (e.g., 8k-character caps that force extra turns). The tutorial sets `clipOutput()` much higher (`250_000` chars head+tail, plus a `16 MiB` buffer ceiling—matching [`benchmarks/freehand-vs-vercel/src/container.ts`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/src/container.ts)) so it behaves as a safety circuit breaker rather than routine compaction, while keeping `localExec()` filesystem-stateless. When that breaker *does* trip, `clipOutput()` discards the middle characters. To match `microsoft/FreeHand`'s spill-to-disk behavior, write the full uncut output to a file (for example under `./session/outputs/` or `tmpdir()`) whenever output exceeds `MAX_OUTPUT_CHARS` (or stream to disk past `MAX_BUFFER_BYTES`) and include the path in the truncation notice (`... [truncated N chars; full output saved to <path>] ...`) so the model can inspect the middle with `grep` or `sed` without re-running a slow command.
2. **Canonical stripped transcript vs. provider-native schema (`keep_reasoning_items`):** `microsoft/FreeHand` writes the provider's native wire schema directly to `transcript.json` and defaults to `keep_reasoning_items: true`, persisting thinking/encrypted reasoning blocks on disk across turns. The tutorial instead writes `@ai-patterns/conversation`'s vendor-agnostic canonical schema (`{ from, content }`), strips reasoning/native parts and raw metadata via `stripForStorage()`, and keeps unstripped turns in memory with `restoreNative()` for active post-last-user tool chains. That buys multi-provider portability, compact human/model-editable JSON, avoidance of Anthropic `reasoning_extraction` refusals when `bash` reads `transcript.json`, and fewer thinking-signature `400` rejections when earlier turns are edited—at the cost of losing stripped reasoning blocks across process restarts and documenting `@ai-patterns`'s canonical message shape in `freehandSystem()`. Anthropic-specific harnesses that keep thinking blocks across edited histories can alternatively opt into [`thinking.block_binding.prefix_mismatch_behavior: "drop_block"`](/providers/anthropic/betas-and-options#thinking-block-binding).
3. **The "crutch-to-cage" boundary (frontier vs. smaller models):** A core finding of `arXiv:2612.02442` is that minimal scaffolding helps **frontier** models but hurts **smaller or lower-tier** models, which rely on dedicated tools and structured workflows. Our own smoke test on `openai/gpt-5.4-mini` in [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) reproduced this exact reversal: both Freehand harnesses dumped base64 screenshots to stdout instead of editing `transcript.json`, while the dedicated-tool `vercel-idiomatic` harness passed in 3 turns. For smaller models, prefer adding explicit tools (see the table above) over barebones Freehand.
4. **What editable memory and the meter actually contribute (paper ablation):** Do not mistake `transcript.json` self-editing for the primary source of Freehand's capability gains. In `arXiv:2612.02442`'s ablations, removing both the editable transcript and the `[harness]` meter barely changed accuracy (`67.5%` vs. `67.7%` on one benchmark; `57.1%` vs. `56.8%` on another) while increasing cost by `7%–19%`, and models left the file untouched on many tasks (edit rates ranged from `0.2%` to `91.7%` depending on how bulky command outputs were, such as screenshots or build logs). Strategy and execution freedom drive the accuracy gains and the bulk of cost savings; context self-management primarily cuts cost further on long-horizon or bulky-output runs.
5. **HTTP `422` validation errors:** Strict API gateways or proxies sometimes return HTTP `422` instead of `400` when a model-edited transcript fails schema validation. If you run behind such a gateway, pass a custom `shouldRevert` predicate as the second argument to `withRollback(session, (err) => { const e = err as { status?: number; statusCode?: number } | null; return isRevertable(err) || e?.status === 422 || e?.statusCode === 422; })`.

## Benchmarks & Related Reading

- **Empirical benchmark:** See [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) in the repository for recorded 5-way terminal and desktop benchmark results comparing both `ai-patterns` Freehand harnesses (`ai-patterns-session` and `ai-patterns`) against Vercel AI SDK and verbatim `microsoft/FreeHand`.
- **Foundations:** [Functional Core, Imperative Shell](/foundations/functional-core), [Decorators & Middleware](/foundations/decorators-and-middleware), [Deferred Wiring & Capability Passing](/foundations/deferred-wiring), [Errors as Values & Boundary Parsing](/foundations/errors-as-values), and [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns).
- **Related patterns:** [Custom Agent Loop](/patterns/agent-loop), [Middleware Around an Agent](/patterns/middleware), and [Writing a Custom Provider](/guide/custom-provider).
