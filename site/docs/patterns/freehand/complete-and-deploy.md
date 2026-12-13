# Complete Code, Deployment & Next Steps

Putting Chapters 1 through 6 together produces two small, copy-pasteable TypeScript files—`meter.ts` and `main.ts`—with every pure helper exported, zero hidden module globals, and all Anthropic/tool/meter wiring isolated in one visible `if (import.meta.main)` composition root.

## Complete Copy-Pasteable Code

### `meter.ts`

<<< ./meter.ts#meter

### `main.ts`

<<< ./main.ts#main

Run it with `ANTHROPIC_API_KEY=... node main.ts "What Node version is installed here?"`. Each run writes a fresh transcript under `./session/`; pass `FREEHAND_TRANSCRIPT=./session/<file>.json` to resume a previous session.

> [!TIP]
> **Enabling adaptive thinking:** `main.ts` leaves thinking off by default to keep quick runs cheap and fast, while `microsoft/FreeHand` defaults to high reasoning effort. To enable it, add `thinking: { type: "adaptive" }` and `output_config: { effort: "high" }` to `settings` in `main.ts` (`max_tokens: 64000`, `stripForDisc()`, `restoreNative()`, and HTTP `400` rollback are already wired for it; Anthropic includes thinking tokens in `usage.output`, so `meter.ts` prices them automatically).

## Swapping Providers & Models

`run()`, `meter.ts`, `bashIn()`, `parseMessages()`, `stripForDisc()`, and `restoreNative()` have zero vendor SDK dependencies. Swapping Claude for OpenAI (Responses API), Gemini (Interactions API), or an Ollama / OpenAI-compatible server changes only the provider wiring inside `if (import.meta.main)`.

Install whichever additional provider adapter and vendor SDK you want to target:

```sh
# OpenAI (Responses API)
npm install @ai-patterns/provider-openai openai

# Gemini (Interactions API)
npm install @ai-patterns/provider-gemini @google/genai

# Ollama or any OpenAI-compatible Chat Completions server
npm install @ai-patterns/provider-chat-completions openai
```

Replace the Anthropic wiring in `if (import.meta.main)` with a provider selector (or swap in one vendor directly)—the rest of `main.ts` and `meter.ts` stay untouched:

```ts
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import {
  anthropic,
  params as anthropicParams,
  type AnthropicRequest,
  type AnthropicSettings,
} from "@ai-patterns/provider-anthropic";
import {
  openai,
  params as openaiParams,
  type OpenAIRequest,
  type OpenAISettings,
} from "@ai-patterns/provider-openai";
import {
  gemini,
  params as geminiParams,
  type GeminiRequest,
  type GeminiSettings,
} from "@ai-patterns/provider-gemini";
import {
  named as chatNamed,
  type ChatCompletionsRequest,
  type ChatCompletionsSettings,
} from "@ai-patterns/provider-chat-completions";
import { answerWith } from "@ai-patterns/agent-loop";
import { bashIn, freehandSystem, run, type Validate } from "./main.ts";
import { createMeter, type Price } from "./meter.ts";

type Target = {
  model: Provider<AnyMessage, Part>;
  price: Price;
  validate?: Validate;
};

const makeTarget = (vendor: string): Target => {
  if (vendor === "openai") {
    const gpt = openai(new OpenAI());
    const settings: OpenAISettings = {
      model: "gpt-6-astra",
      store: false,
      reasoning: { effort: "high" },
      max_output_tokens: 32768,
    };
    return {
      model: (req) =>
        gpt({ ...(req as Omit<OpenAIRequest, "settings">), settings }),
      price: { input: 10, cached: 1, caching: 12.5, output: 50 },
      validate: (req) =>
        openaiParams({ ...(req as Omit<OpenAIRequest, "settings">), settings }),
    };
  }

  if (vendor === "gemini") {
    const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const flash = gemini(client);
    const settings: GeminiSettings = {
      model: "gemini-4-carbon",
      store: false,
      generation_config: { max_output_tokens: 16384 },
    };
    return {
      model: (req) =>
        flash({ ...(req as Omit<GeminiRequest, "settings">), settings }),
      price: { input: 2, cached: 0.1, caching: 2, output: 10 },
      validate: (req) =>
        geminiParams({ ...(req as Omit<GeminiRequest, "settings">), settings }),
    };
  }

  if (vendor === "ollama") {
    const adapter = chatNamed("ollama");
    const local = adapter.provider(
      new OpenAI({ baseURL: "http://localhost:11434/v1", apiKey: "ollama" }),
    );
    const settings: ChatCompletionsSettings = { model: "qwen3-coder:30b" };
    return {
      model: (req) =>
        local({
          ...(req as Omit<ChatCompletionsRequest<"ollama">, "settings">),
          settings,
        }),
      price: { input: 0, cached: 0, caching: 0, output: 0 },
      // Optional: omit `validate` or pass `adapter.params`; `parseMessages()` already checks structure.
    };
  }

  const claude = anthropic(new Anthropic());
  const settings: AnthropicSettings = {
    model: "claude-opus-5-5",
    max_tokens: 64000,
    cache_control: { type: "ephemeral" },
  };
  return {
    model: (req) =>
      claude({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
    price: { input: 4, cached: 0.2, caching: 5, output: 20 },
    validate: (req) =>
      anthropicParams({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
  };
};

if (import.meta.main) {
  const cwd = process.cwd();
  const file = resolve(
    process.env.FREEHAND_TRANSCRIPT ||
      `./session/${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}.json`,
  );
  const target = makeTarget(process.env.FREEHAND_PROVIDER ?? "anthropic");
  const meter = createMeter(target.price);
  const tools = [meter.wrap(bashIn(cwd))];
  const specs = tools.map((t) => t.spec);
  const answer = answerWith(tools);
  const prompt =
    process.argv.slice(2).join(" ") || "What Node version is installed here?";

  const output = await run({
    model: meter.counting(target.model),
    system: freehandSystem(file, cwd),
    specs,
    answer,
    file,
    prompt,
    validate: target.validate,
    checkBudget: () => {
      const { turn, dollars } = meter.stats();
      if (turn >= 30) throw new Error("maxTurns (30) reached");
      if (dollars >= 5) throw new Error("maxDollars ($5) reached");
    },
  });
  console.log(output);
  console.error(`[harness] transcript: ${file}`);
  console.error(meter.line());
}
```

### Vendor-Specific Touchpoints

Only three values change when moving from one provider to another:

| Touchpoint | What Changes | What Stays Identical |
| --- | --- | --- |
| **`settings`** | Each provider passes its SDK's native request options verbatim (Anthropic `cache_control` / `thinking`, OpenAI `store: false` / `reasoning`, Gemini `store: false` / `generation_config`). | `run()`, `freehandSystem()`, `bashIn()`, and `pause` continuation (`end === "pause"`). |
| **`createMeter()` rates** | Update `{ input, cached, caching, output }` per 1M tokens for the chosen model. | `addUsage()` and `meter.counting()`—every `@ai-patterns/provider-*` adapter normalizes `Usage.input` to total input tokens (including cache reads and writes), hiding Anthropic vs. OpenAI accounting differences. |
| **Optional `validate`** | Pass the target provider's `params()` serializer for pre-flight wire checks, or omit `validate` entirely. | `parseMessages()`, `stripForDisc()`, `restoreNative()`, and `isRevertable()` handle structural validation, opaque `NativePart` preservation, and HTTP `400` / `INVALID_ARGUMENT` rollback across all providers. |

### Cross-Vendor Resume, Fallbacks & Catalogs

- **Resuming a transcript on another provider:** Because `stripForDisc()` writes `@ai-patterns/conversation`'s canonical `{ from, content }` JSON without vendor `NativePart` blocks or `details`, you can resume an existing session file on a different provider with zero migration (`FREEHAND_PROVIDER=openai FREEHAND_TRANSCRIPT=./session/<file>.json node main.ts "Continue from here"`). If you switch providers mid-process on an in-memory history that still contains `NativePart` blocks, wrap the incoming provider with its `cleaned()` helper.
- **Automatic failover & dynamic configuration:** Because `target.model` is a plain `Provider<AnyMessage, Part>`, compose [`fallback()`](/patterns/fallbacks) directly around multiple targets for `429`/`5xx` failover, or load models from TypeScript/JSON via [Pluggable Model Catalogs](/patterns/model-catalog).

## Deployment & Isolation

`main.ts` already passes a sanitized `env` to `bash` (hiding `ANTHROPIC_API_KEY`), writes its transcript atomically via `renameSync`, and stores per-run transcripts under `./session/` separate from `cwd`. The harness loop itself needs no changes to run safely in production—only the shell execution boundary changes:

- **Inside a container or microVM:** Run `main.ts` inside the container as-is with `/work` as `cwd` and `/session/transcript.json` as `file`.
- **Host-orchestrated container:** Keep `main.ts` and API keys on the host and swap only the `spawn("bash", ...)` call inside `runBash` for `spawn("docker", ["exec", containerId, "bash", "-c", command])` with `/session` bind-mounted between host and container.
- **Exposing a worker as a stateless `Provider`:** If an outer orchestrator needs to compose multiple Freehand workers, boot one fresh container/microVM per task, seed its `transcript.json` from `request.messages`, stream NDJSON chunks back over `stdout` or SSE, and tear down the VM when done—keeping the outer `Provider` contract strictly stateless (see [Writing a Custom Provider](/guide/custom-provider#stateless-across-calls)).

## Retrofitting an Existing `agentLoop()` (Paired Seams Note)

If you do not own the loop—for example, a shared module hands you an `agentLoop()` factory that accepts `model`—you can still attach external storage without modifying `agentLoop()` by bracketing it with two coupled wrappers:

- **Inner seam (`fromStore(model, store)`):** Replaces `request.messages` with `store.read()` before every inner model turn.
- **Outer seam (`intoStore(agent, store)`):** Persists incoming messages and writes each yielded chunk (`append(store.read(), chunk)`) back to `store` before yielding onward.

Outer-only wrapping without `fromStore` diverges mid-run because `agentLoop()` keeps sending its stale in-memory `messages` to `model`. Keep `intoStore` strictly at the outermost application boundary (never underneath stateless combinators such as `fallback()`), because it shifts `request.messages` from full history to new delta messages.

## Going Beyond Freehand

Chapters 1–7 implement the Freehand paper's three primitives (single `bash` tool, editable `transcript.json`, resource meter) as a clean starting point rather than a ceiling. Because every seam in `main.ts` is a plain `Provider`, `Tool`, or pure helper, you can build past barebones Freehand without rewriting the loop:

| Extension | What Changes | Reference |
| --- | --- | --- |
| **Swapping providers or model catalogs** | Swap only the composition-root provider block as shown in [Swapping Providers & Models](#swapping-providers-models), or compose `fallback()` / a declarative catalog without touching `run()` or `meter.ts`. | [Pluggable Model Catalogs](/patterns/model-catalog), [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |
| **Streaming live progress & yielding chunks** | `main.ts` buffers each turn with `await collect(model(...))` and returns a single `Promise<string>`, leaving the terminal silent until the run completes. Replace `collect()` with a `for await` loop folding `reply = append(reply, chunk)` (clearing `fallback` on the first chunk) to print live text and tool calls to `stdout`/`stderr`, or turn `run()` into an `async function*` `Provider` yielding `Part`, `ToolResult`, and `End` chunks so callers can compose it with `text()`, UIs, and HTTP endpoints. | [Streaming & Folding](/guide/streaming), [Custom Agent Loop](/patterns/agent-loop) |
| **Auto-continuing `max_tokens` cutoffs (`end === "length"`)** | The starter loop exits cleanly on `end === "length"` rather than encoding a continuation policy. If your tasks produce long single-shot outputs that hit `max_tokens`, branch on `tail.end === "length"`: fail loudly on context-window exhaustion (e.g., Anthropic's `details.anthropic.stop_reason === "model_context_window_exceeded"`), answer any cut-off `tool_call` parts with `toolFailure`, drop empty reasoning-only turns, append a continuation `user` turn (avoiding trailing assistant prefill `400`s), and accumulate answer text across continuation turns. | [Turn Endings](/guide/streaming#turn-endings-end), [Anthropic Provider](/providers/anthropic/) |
| **Adding local or approval tools** | Add more `tool()` definitions to `tools` (`specs = tools.map((t) => t.spec)`, `answer = answerWith(tools)`), or pass a runnerless `ToolSpec` in `specs` so the loop pauses on pending calls for user approval before resuming. | [Pending Tool Calls](/guide/pending-tool-calls), [Middleware Around an Agent](/patterns/middleware) |
| **Enabling vendor-hosted server tools** | Freehand omits hosted tools (`web_search`, server code execution) by design. If you add them on Anthropic/OpenAI/Gemini, note that `stripForDisc()` drops all `NativePart`s (so raw server-tool payloads are hidden from `transcript.json`, leaving text and `SourcePart` citations). `restoreNative()` restores unedited post-last-user turns verbatim (preserving interleaved part order); if the model edits visible text inside a turn containing interleaved server tools, prepend-restoration assumes native blocks precede text. | [Anthropic Tools](/providers/anthropic/tools-and-compatibility), [OpenAI Provider](/providers/openai/) |
| **Observability & HTTP / UI frontends** | Wrap `model` with `traced()` from `@ai-patterns/observer` for structured logs or OpenTelemetry spans, or expose a per-task worker over HTTP with `@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`, `@ai-patterns/endpoint-openai`, or `@ai-patterns/endpoint-chat-completions`. See [In-Band Harness Feedback and UI Display](#in-band-harness-feedback-and-ui-display) when hiding `[harness]` lines from a UI without breaking prompt caching. | [Tracing Providers](/patterns/tracing), [Vercel AI SDK Endpoint](/endpoints/vercel-ui/) |
| **Sub-agents & database storage** | Spawn isolated child Freehand runs on their own `transcript.json` inside a tool runner (observing them out-of-band with `traced()`), or back `read()`/`write()` with SQLite/Postgres while projecting an editable JSON snapshot for `bash`. | [Sub-Agents](/patterns/sub-agents), [Observing Sub-Agents](/patterns/observing-sub-agents) |

### In-Band Harness Feedback and UI Display

Unlike out-of-band telemetry (`traced()`, `meter.stats()`), `[harness]` lines are **in-band feedback** meant to influence the model's decisions (when to compact `transcript.json` or stop). When adding a TUI, web UI, or HTTP frontend on top of Freehand, do not try to hide `[harness]` from `transcript.json` by injecting only the current turn's `[harness]` line ephemerally inside a `Provider` wrapper (such as `askedWith()`): on the next turn, the previous turn's `[harness]` line disappears from `request.messages`, mutating the earlier prefix and invalidating prompt caches on every turn.

Two approaches preserve prompt caching while handling UI display cleanly:

| Approach | How It Works | Tradeoffs |
| --- | --- | --- |
| **1. Persist `[harness]` in `ToolResult` / `transcript.json`** *(tutorial default)* | Commit each `[harness]` line once into `ToolResult.content` so `transcript.json` and the cached prefix stay byte-for-byte stable across turns, and filter `[harness]` out at UI display time. | Simplest setup and survives restarts automatically. Attaching `[harness]` once per turn as a separate trailing `TextPart` on `results.at(-1)` (rather than via `meter.wrap()`, which repeats the line on multi-call turns and re-throws a mutated `Error` string on failure) keeps tool outputs and errors cleanly separable. If streaming through `@ai-patterns/endpoint-vercel-ui`, filter `[harness]` in a small stream wrapper before `encodeChunks()`, because `encodeChunks()` concatenates every `TextPart` on `error: true` tool results via `toolErrorText()`. |
| **2. Keep `transcript.json` pure and re-inject from a sidecar map** | Store each turn's `[harness]` line in a sidecar map keyed by `tool_call.id` (the same pattern `restoreNative()` uses for opaque `NativePart` blocks) and re-inject all surviving entries in a `Provider` wrapper right before sending `request.messages` to `model`. | Keeps `transcript.json`, tool outputs, and UI/TUI streams completely pure while preserving prompt-cache prefixes, and automatically drops old `[harness]` lines when the model compacts earlier turns out of `transcript.json`. Requires persisting the sidecar map alongside `transcript.json` for cache-stable resume across restarts. |

### Paper and Reference Alignment Notes

The core code in Chapters 1–7 keeps 1:1 parity with the `ai-patterns` harness in [`benchmarks/freehand-vs-vercel/`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md). If you want to align even more closely with *Freehand: The Bitter Lesson Comes to Agent Harnesses* (`arXiv:2612.02442`) or Microsoft's `microsoft/FreeHand` Python runtime, four deliberate tradeoffs are worth knowing:

1. **Spilling clipped `bash` outputs to disk:** Section 3 (A3) of the paper pushes back on aggressive per-output truncation (e.g., 8k-character caps that force extra turns). The tutorial sets `clipOutput()` much higher (`250_000` chars head+tail, plus a `16 MiB` buffer ceiling—matching [`benchmarks/freehand-vs-vercel/src/container.ts`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/src/container.ts)) so it behaves as a safety circuit breaker rather than routine compaction, while keeping `bashIn()` filesystem-stateless. When that breaker *does* trip, `clipOutput()` discards the middle characters. To match `microsoft/FreeHand`'s spill-to-disk behavior, write the full uncut output to a file (for example under `./session/outputs/` or `tmpdir()`) whenever output exceeds `MAX_OUTPUT_CHARS` (or stream to disk past `MAX_BUFFER_BYTES`) and include the path in the truncation notice (`... [truncated N chars; full output saved to <path>] ...`) so the model can inspect the middle with `grep` or `sed` without re-running a slow command.
2. **Canonical stripped transcript vs. provider-native schema (`keep_reasoning_items`):** `microsoft/FreeHand` writes the provider's native wire schema directly to `transcript.json` and defaults to `keep_reasoning_items: true`, persisting thinking/encrypted reasoning blocks on disk across turns. The tutorial instead writes `@ai-patterns/conversation`'s vendor-agnostic canonical schema (`{ from, content }`), strips reasoning/native parts and raw metadata in `stripForDisc()`, and keeps unstripped turns in memory with `restoreNative()` for active post-last-user tool chains. That buys multi-provider portability, compact human/model-editable JSON, and fewer thinking-signature `400` rejections when earlier turns are edited—at the cost of losing stripped reasoning blocks across process restarts and documenting `@ai-patterns`'s canonical message shape in `freehandSystem()`.
3. **The "crutch-to-cage" boundary (frontier vs. smaller models):** A core finding of `arXiv:2612.02442` is that minimal scaffolding helps **frontier** models but hurts **smaller or lower-tier** models, which rely on dedicated tools and structured workflows. Our own smoke test on `openai/gpt-5.4-mini` in [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) reproduced this exact reversal: both Freehand harnesses dumped base64 screenshots to stdout instead of editing `transcript.json`, while the dedicated-tool `vercel-idiomatic` harness passed in 3 turns. For smaller models, prefer adding explicit tools (see the table above) over barebones Freehand.
4. **Minor production alignment (`422` rollback & per-turn meter footer):**
   - **HTTP `422` validation errors:** Strict API gateways or proxies sometimes return HTTP `422` instead of `400` when a model-edited transcript fails schema validation. If you run behind such a gateway, extend `isHttp400()` to match `status === 422 || statusCode === 422` (and `/\b(400|422)\b/`).
   - **One `[harness]` footer per turn:** Wrapping `bashIn()` with `meter.wrap()` keeps `run()` completely decoupled from `meter.ts`, but if a model emits multiple `bash` calls in a single turn, each `ToolResult` gets its own `[harness]` line with the same turn/token counts. To match the paper's single per-turn status footer, pass unwrapped `bashIn()` and append `meter.line()` once onto `results.at(-1)` right after the `for (const call of calls)` loop in `run()`.

## Benchmarks & Related Reading

- **Empirical benchmark:** See [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) in the repository for recorded 4-way terminal and desktop benchmark results comparing an `ai-patterns` Freehand harness against Vercel AI SDK and verbatim `microsoft/FreeHand`.
- **Foundations:** [Functional Core, Imperative Shell](/foundations/functional-core), [Decorators & Middleware](/foundations/decorators-and-middleware), [Deferred Wiring & Capability Passing](/foundations/deferred-wiring), and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
- **Related patterns:** [Custom Agent Loop](/patterns/agent-loop), [Middleware Around an Agent](/patterns/middleware), and [Writing a Custom Provider](/guide/custom-provider).
