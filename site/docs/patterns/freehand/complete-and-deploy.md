# Complete Code, Deployment & Next Steps

Putting Chapters 1 through 6 together produces two small, copy-pasteable TypeScript files—`meter.ts` and `main.ts`—with every pure helper exported, zero hidden module globals, and all Anthropic/tool/meter wiring isolated in one visible `if (import.meta.main)` composition root.

## Complete Copy-Pasteable Code

### `meter.ts`

<<< ./meter.ts#meter

### `main.ts`

<<< ./main.ts#main

Run it with `ANTHROPIC_API_KEY=... node main.ts "What Node version is installed here?"`. Each run writes a fresh transcript under `./session/`; pass `FREEHAND_TRANSCRIPT=./session/<file>.json` to resume a previous session.

> [!TIP]
> **Enabling adaptive thinking:** `main.ts` leaves thinking off by default to keep quick runs cheap and fast, while `microsoft/FreeHand` defaults to high reasoning effort. To enable it, add `thinking: { type: "adaptive" }` and `output_config: { effort: "high" }` to `settings` in `main.ts` (`max_tokens: 64000`, `stripForDisc()`, `restoreThinking()`, `keepSendable()`, and HTTP `400` rollback are already wired for it; Anthropic includes thinking tokens in `usage.output`, so `meter.ts` prices them automatically).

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

## Benchmarks & Related Reading

- **Empirical benchmark:** See [`benchmarks/freehand-vs-vercel/RESULTS.md`](https://github.com/shovon/ai-patterns/blob/main/benchmarks/freehand-vs-vercel/RESULTS.md) in the repository for recorded 4-way terminal and desktop benchmark results comparing an `ai-patterns` Freehand harness against Vercel AI SDK and verbatim `microsoft/FreeHand`.
- **Foundations:** [Functional Core, Imperative Shell](/foundations/functional-core), [Decorators & Middleware](/foundations/decorators-and-middleware), [Deferred Wiring & Capability Passing](/foundations/deferred-wiring), and [Errors as Values & Boundary Parsing](/foundations/errors-as-values).
- **Related patterns:** [Custom Agent Loop](/patterns/agent-loop), [Middleware Around an Agent](/patterns/middleware), and [Writing a Custom Provider](/guide/custom-provider).
