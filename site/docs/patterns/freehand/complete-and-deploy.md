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
| **Swapping providers or model catalogs** | Replace the Anthropic block inside `if (import.meta.main)` with OpenAI (`@ai-patterns/provider-openai`), Gemini (`@ai-patterns/provider-gemini`), Ollama/OpenAI-compatible servers (`@ai-patterns/provider-chat-completions`), a catalog resolver, or `fallback()`. Only three values in `main.ts` are vendor-specific: `settings` (no `cache_control` outside Anthropic), `createMeter()` pricing rates, and the optional `validate` hook (`parseMessages()` already validates shared structure with zero vendor SDKs). | [Pluggable Model Catalogs](/patterns/model-catalog), [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) |
| **Auto-continuing `max_tokens` cutoffs (`end === "length"`)** | The starter loop exits cleanly on `end === "length"` rather than encoding a continuation policy. If your tasks produce long single-shot outputs that hit `max_tokens`, branch on `tail.end === "length"`: fail loudly on context-window exhaustion (e.g., Anthropic's `details.anthropic.stop_reason === "model_context_window_exceeded"`), answer any cut-off `tool_call` parts with `toolFailure`, drop empty reasoning-only turns, append a continuation `user` turn (avoiding trailing assistant prefill `400`s), and accumulate answer text across continuation turns. | [Turn Endings](/guide/streaming#turn-endings-end), [Anthropic Provider](/providers/anthropic/) |
| **Adding local or approval tools** | Add more `tool()` definitions to `tools` (`specs = tools.map((t) => t.spec)`, `answer = answerWith(tools)`), or pass a runnerless `ToolSpec` in `specs` so the loop pauses on pending calls for user approval before resuming. | [Pending Tool Calls](/guide/pending-tool-calls), [Middleware Around an Agent](/patterns/middleware) |
| **Enabling vendor-hosted server tools** | Freehand omits hosted tools (`web_search`, server code execution) by design. If you add them on Anthropic/OpenAI/Gemini, note that `stripForDisc()` drops all `NativePart`s (so raw server-tool payloads are hidden from `transcript.json`, leaving text and `SourcePart` citations). `restoreNative()` restores unedited post-last-user turns verbatim (preserving interleaved part order); if the model edits visible text inside a turn containing interleaved server tools, prepend-restoration assumes native blocks precede text. | [Anthropic Tools](/providers/anthropic/tools-and-compatibility), [OpenAI Provider](/providers/openai/) |
| **Observability & HTTP / UI frontends** | Wrap `model` with `traced()` from `@ai-patterns/observer` for structured logs or OpenTelemetry spans, or expose a per-task worker over HTTP with `@ai-patterns/endpoint-vercel-ui`, `@ai-patterns/endpoint-anthropic`, `@ai-patterns/endpoint-openai`, or `@ai-patterns/endpoint-chat-completions`. | [Tracing Providers](/patterns/tracing), [Vercel AI SDK Endpoint](/endpoints/vercel-ui/) |
| **Sub-agents & database storage** | Spawn isolated child Freehand runs on their own `transcript.json` inside a tool runner (observing them out-of-band with `traced()`), or back `read()`/`write()` with SQLite/Postgres while projecting an editable JSON snapshot for `bash`. | [Sub-Agents](/patterns/sub-agents), [Observing Sub-Agents](/patterns/observing-sub-agents) |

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
