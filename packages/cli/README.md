# @ai-patterns/cli

Headless multi-provider CLI (`aip`) and bidirectional JSONL RPC stdio server (`--mode rpc`) built on [`@ai-patterns/*`](https://shovon.github.io/ai-patterns/).

**CLI reference & Unix/stdio composition recipes:** [shovon.github.io/ai-patterns/packages/cli](https://shovon.github.io/ai-patterns/packages/cli) · **Build-your-own harness guide:** [shovon.github.io/ai-patterns/patterns/freehand/](https://shovon.github.io/ai-patterns/patterns/freehand/)

## Requirements

- **Node.js 24+** on **macOS, Linux, or Windows**
- A provider API key via environment variable, `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY`), or `~/.config/ai-patterns/models.json`

## Quickstart

Run directly with `npx` (or install globally with `npm install -g @ai-patterns/cli` to get the `aip` command):

```sh
git status | npx @ai-patterns/cli -q --model openai "summarize git status"
git diff | npx @ai-patterns/cli -q --no-session --model gemini "review this diff"

# Structured multimodal prompt parts on stdin (+ optional plain-text positional prompt)
jq -n --arg data "$(base64 < shot.png | tr -d '\n')" '[{type:"file",mediaType:"image/png",data:$data}]' \
  | aip --parts --emit-result "what is broken here?"

# Stateless AnyMessage[] Unix filter (ephemeral by default; omit prompt to continue a trailing tool/pause history)
my-compactor < history.json \
  | aip --messages --emit-messages "keep going" \
  > history.tmp && mv history.tmp history.json

# Turn-level crash recovery: prompt-less --resume / -c continues interrupted turns and exits 0 idempotently once done
until aip -q --tool-server aip-bash-mcp --auto-approve --resume session.json; do sleep 2; done

# One-shot live NDJSON event stream (e.g. VM/SSE passthrough + updated transcript on run_end)
cat history.json \
  | aip --messages --tool-server aip-bash-mcp --auto-approve --emit-events --emit-messages "fix the failing test"

# Schema-validated structured JSON output at the end of a multi-turn tool loop
out=$(git diff | aip -q --no-session --schema @review.schema.json \
  --tool-server aip-bash-mcp --auto-approve "Audit this diff") && jq -e '.approved == true' <<<"$out"

# Cross-provider failover + wall-clock timeout for unattended cron/CI tool loops (exits 124 on timeout)
aip -q --model anthropic --fallback openai --fallback gemini --timeout 2m --emit-result \
  --tool-server aip-bash-mcp --auto-approve "Triage the failing nightly build"
```

Inspection flags (`--list-models`, `--list-sessions`, `--doctor`):

```sh
aip --list-models
aip --list-sessions
aip --doctor
```

## Custom System Prompts, Tools & `--post-turn` Hook

`aip` ships with zero built-in tools (`tools: []`), a minimal neutral default prompt, and clean tool outputs by default. Bring tools, custom prompts, metering, compaction, or stop guards out-of-band:

- `--timeout <duration>` — wall-clock budget for one-shot runs (rejected with `--mode rpc` and inspection flags). Accepts positive decimals with optional lowercase suffixes (`ms`, `s`, `m`, `h`, `d`; bare numbers default to seconds) up to `2_147_483_647 ms`. Starts after piped `stdin` is read, aborts `--tool-server` startup, LLM streams, retry backoff, MCP `tools/call` / `aip/assess` (sending `notifications/cancelled` with `reason: "timed out"`), and `--post-turn` hooks cleanly via `AbortSignal` while keeping teardown on its own bounded cleanup policies, emits `{ status: "aborted", reason: "timeout", error: "timed out after <duration>" }` on `--emit-result` / `--emit-events` / `--observer`, and exits **`124`**.
- `--fallback <ref>` (or comma-separated `AI_PATTERNS_FALLBACK`) — repeatable ordered fallback model ref backed by `@ai-patterns/fallback`; validates refs and credentials at startup, fails over on pre-chunk outage/quota/auth errors (`429`, `5xx`, `408`, `401`/`402`/`403`/`404`) while letting HTTP `400` rollback/schema errors fail fast, sticks to the serving fallback for remaining turns of that run, resets to primary on the next run, meters spend per serving model, and emits `model_fallback` notices (see [cross-provider failover & caveats](https://shovon.github.io/ai-patterns/packages/cli#cross-provider-failover-fallback)).
- `--system <text|@file>` — replace the default system prompt (inline text, existing file path, or strict `@path`).
- `--append-system <text|@file>` — append instructions to the system prompt.
- `--schema <json|@file>` — constrain final output to a JSON Schema or `ShapeSpec` envelope (inline JSON, `@path`, or file path), buffering plain `stdout`, validating via `JSON.parse()` + `parse()`, and populating `output` on `--emit-result` / `--emit-events` / `--mode rpc` `run_end` (see [structured final output & cross-vendor caveats](https://shovon.github.io/ai-patterns/packages/cli#structured-final-output-schema)).
- `--tool-server <cmd>` — attach a persistent local stdio MCP tool server (repeatable; wrap remote HTTP MCP servers with a stdio bridge such as `mcp-remote`). Speaks newline-delimited JSON-RPC 2.0 with zero external MCP SDK dependencies, forwards `params._meta.aip` (including per-call `callId` and `traceparent`), streams `notifications/progress` to `tool_output`, checkpoints each tool result atomically to `transcript.json` for `SIGKILL`-safe `--resume` recovery, supports opt-in contiguous parallel batches via `aip/assess` (`parallel: true`, failing safe to sequential), and stays alive across RPC `new_session` and `load_session` (see [durable tool server](https://shovon.github.io/ai-patterns/packages/cli#durable-tool-server-recipe-memoization-retries-idempotency-key) and [parallel execution / async proxy](https://shovon.github.io/ai-patterns/packages/cli#parallel-tool-execution-aip-assess-async-stdio-proxy-recipe) recipes).
- `--observer <cmd>` (or `AIP_OBSERVER` env var; `--no-observer` to opt out) — attach a persistent local stdio NDJSON monitor (repeatable) receiving timestamped, W3C `TRACEPARENT`-correlated events (`run_start`, `RunnerEvent`s, `run_end`) on `stdin` without touching `stdout`. Propagates `AIP_OBSERVER` to `--tool-server` and `--post-turn` children for automatic nested trace trees while stripping it inside observer subprocesses to prevent recursion.
- `--post-turn <cmd>` — run an external hook after every completed model turn (tool turns, final non-tool turns, and `pause` turns; skipped on partial approval pauses). `aip` flushes `transcript.json` first, passes turn context JSON on `stdin` plus `AIP_*` env vars (including `AIP_WILL_CONTINUE`, `AIP_END_REASON`, `AIP_TOOL_COUNT`) and `TRACEPARENT`, and reconciles disk edits after exit `0` or `2`. Trimmed `stdout` is appended to the trailing `ToolResult` when `willContinue` is `true`, exit `2` stops the run cleanly (`HookStopError`), and other failures fail soft with a visible `stderr`/RPC notice.

`--post-turn` hooks receive the 13 shared read-only `AIP_*` metadata env vars (`AIP_SESSION_FILE`, `AIP_TURN`, `AIP_SESSION_TURN`, `AIP_MAX_TURNS`, `AIP_CONTEXT_TOKENS`, `AIP_CONTEXT_WINDOW`, `AIP_IN_TOKENS`, `AIP_CACHED_TOKENS`, `AIP_OUT_TOKENS`, `AIP_DOLLARS`, `AIP_MAX_DOLLARS`, `AIP_ELAPSED_MS`, `AIP_MODEL`) plus turn-outcome vars; `--tool-server` MCP servers receive those 13 fields plus `callId` and `traceparent` per call under `params._meta.aip`.

### Recreating Freehand Out-of-Band

Because `aip` persists `transcript.json` as a live disk file (re-reading valid edits, restoring provider `native` signatures, and rolling back invalid or HTTP 400 edits automatically), you can recreate [Freehand’s self-managed memory](https://shovon.github.io/ai-patterns/patterns/freehand/) out-of-band with `--append-system` and `--post-turn`—no built-in meter flags required:

```markdown
<!-- ~/.config/ai-patterns/freehand.md -->
Your conversation history is stored in `$AIP_SESSION_FILE` and re-read before every turn; you may edit it with `bash` to compact or reorganize context. Invalid edits or edits the API rejects are automatically reverted and reported back to you.

Rules for editing `$AIP_SESSION_FILE`:
- Never redirect directly into `$AIP_SESSION_FILE` (`> "$AIP_SESSION_FILE"`); write to a temp file and `mv` it into place, or read then write with `node`/`python3`.
- Keep the message shape: `{ from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }`. To inspect an image, add a `"user"` message with `{ type: "file", mediaType: "image/png", data: "<base64>" }`.
- Always remove a `"model"` message containing `tool_call` parts together with its following `"tool"` message (never leave one half behind).

After each turn, a line beginning `[harness]` reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.
```

Pair it with a small `--post-turn` meter script (or a 4-line shell script reading `$AIP_*`):

```js
#!/usr/bin/env node
// ~/.config/ai-patterns/freehand-meter.mjs (chmod +x)
import { readFileSync } from "node:fs";
const c = JSON.parse(readFileSync(0, "utf8"));
if (!c.willContinue) process.exit(0);
const cachePct = c.in > 0 ? Math.round((c.cached / c.in) * 100) : 0;
const ctx = c.contextWindow
  ? `${c.context}/${c.contextWindow} (${Math.min(100, Math.round((c.context / c.contextWindow) * 100))}%)`
  : `${c.context} tokens`;
console.log(
  `[harness] turn ${c.turn}/${c.maxTurns} | context ${ctx} | ` +
    `in ${c.in} (cached ${cachePct}%) out ${c.out} | ` +
    `$${c.dollars.toFixed(2)}/$${c.maxDollars.toFixed(2)} | ${(c.elapsedMs / 60_000).toFixed(1)} min`,
);
```

Then run:

```sh
aip \
  --tool-server aip-bash-mcp \
  --auto-approve \
  --append-system ~/.config/ai-patterns/freehand.md \
  --post-turn ~/.config/ai-patterns/freehand-meter.mjs \
  "Fix the failing tests"
```

*(Note: have your shell tool server forward `params._meta.aip.sessionFile` as `AIP_SESSION_FILE` if the model edits the transcript itself, or compact `$AIP_SESSION_FILE` out-of-band directly inside `--post-turn` without spending a model turn or hitting approval prompts.)*

## JSONL RPC Mode (`aip --mode rpc`)

Run `aip` as a single-session, bidirectional **LF-delimited JSONL RPC** server over `stdin`/`stdout` (diagnostics go to `stderr`) to drive custom TUIs, editor plugins, web/desktop UIs, approval wrappers, or audit mirrors:

```sh
npx @ai-patterns/cli --mode rpc
npx @ai-patterns/cli --mode rpc --model openai/gpt-6-astra:high
npx @ai-patterns/cli --mode rpc --continue --auto-approve
```

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029`). Commands accept an optional string `id` echoed on the corresponding `{ "type": "response", "id"?, "command", "ok", "data"? | "error"? }` record.
- **Commands (`stdin`):** `prompt` (`input: string | (TextPart | FilePart)[]`, optional `traceparent`), `steer` (`input: string | (TextPart | FilePart)[]`, active runs only), `clear_steer` (idempotent), `resume` (`callId`, `reply`: `allow` | `allow_session` | `deny`), `continue` (resume an interrupted `user`/`tool`/`pause` session, optional `traceparent`), `cancel_pending`, `abort`, `get_state` (includes `queuedSteers`), `get_messages`, `list_models`, `set_model` (process-scoped), `set_auto_approve`, `new_session`, `load_session`, `list_sessions`.
- **Events (`stdout`):** `prompt`, `resume`, and `continue` return an immediate `ok: true` response ACK, then stream `run_start` (`{ type: "run_start", ts, traceId, spanId, parentSpanId?, model, sessionId, sessionFile?, cwd, input? }`, omitting `sessionFile` under `--no-session` and `input` on `resume`/`continue`), canonical `RunnerEvent`s stamped with `ts`/`traceId`/`spanId`/`parentSpanId?` (including `steer_applied` with sanitized `input` and `count` when queued steers drain at turn boundaries), and a terminal `run_end` (`status`: `done` | `approval_needed` | `aborted` | `error`, plus optional `droppedSteers` when undelivered steers were cleared on exit).
- **Approval flow:** Tool calls pause with `approval_needed` followed by `run_end` (`status: "approval_needed"`) unless `--auto-approve` is enabled or a `--tool-server` opts into `aip/assess` and returns `concern: "none"`; send `resume` or `cancel_pending` as the next command. Overlapping runs reject with `ok: false`.

## XDG Storage & Custom `models.json`

- **Models overlay:** `~/.config/ai-patterns/models.json` (merged over built-in Anthropic, OpenAI, and Gemini defaults using the [model catalog pattern](https://shovon.github.io/ai-patterns/patterns/model-catalog) — add Ollama, OpenRouter, or custom OpenAI-compatible gateways here).
- **Sessions:** `~/.local/share/ai-patterns/sessions/<cwd-slug>/*.json` (target repositories stay clean; pass `--no-session` for ephemeral runs).
- **Environment:** Reads `./.env` from `--cwd` for provider credentials only; `--tool-server` and `--post-turn` subprocesses inherit the pre-`./.env` host environment (with any inherited parent `AIP_*` vars stripped) so project `.env` files cannot alter XDG paths or child subprocesses. Wrap `aip` with `env -i` or a container for stricter env isolation.

## Build Your Own Harness

Each file under `src/` isolates one small, readable seam over `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, and `@ai-patterns/catalog`—treat this package as a reference shell you can study or replace with your own harness:

- `src/tools.ts` — Internal `HarnessTool` / `ToolAssessment` seam (`presentation`, `concern` levels `none` / `confirm` / `danger` + `reason`, opaque session `scope`, opt-in `parallel`, async `assess`, permissive `answer`, `HarnessToolRuntime` streaming/per-call meter hooks, and generic `defaultPresentation`).
- `src/tool-server.ts` — Zero-dependency persistent local stdio MCP client (`--tool-server <cmd>`): `parseToolCommand`, `RollingByteBuffer`, JSON-RPC 2.0 `initialize`/`tools/list`/`tools/call`, `notifications/progress`/`message`/`tools/list_changed`/`cancelled`, `params._meta.aip` (including `traceparent`), optional `aip/assess`, multimodal content mapping, and `dispose()` teardown.
- `src/trace.ts` — W3C `TRACEPARENT` parser/formatter, run/turn/tool span correlation (`createRunTrace`), monotonic epoch-ms `ts` stamping, and sanitized `run_start.input` serialization.
- `src/observer.ts` — Persistent local stdio NDJSON monitor (`--observer <cmd>`, `AIP_OBSERVER`, `--no-observer`): command/env resolution, recursion-safe env stripping, fail-soft bounded backpressure streaming, and `2s` EOF flush teardown.
- `src/runner.ts` — Tool-agnostic internal `Runner` seam (`run`, `resume`, `continue`, `steer`, `clearSteers`, `consumeDroppedSteers`, `classifyTranscript`, `cancelPending`, `describeCall`, `setAutoApprove`, `RunnerEvent` with flat `tool_output`, `steer_applied`, and optional `assessment`) decoupling `cli.ts` and `rpc.ts` from `createRunner()` built on `loopWith()`'s native `pendingToolCalls` stop-and-resume with dynamic tool-list support (zero `bash`/`catalog`/`store`/UI imports; not a public extension SDK).
- `src/process.ts` — Shared output clipping (`clipOutput`, `MAX_OUTPUT_CHARS`) and cross-platform process-tree teardown (`killProcessGroup`, `terminateProcessTree` with POSIX PGID signals and Windows `taskkill /t /f`).
- `src/decorators.ts` — CLI `resilient()` / `resilientWithFallbacks()` / `capped()` presets, `isFailoverError()` error gating, and typed `HarnessNotice` / `NoticeSink` telemetry over `@ai-patterns/resilience` (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`), `@ai-patterns/fallback` (`fallback`), and `@ai-patterns/agent-loop` (`capped`, `withPromptGuard`).
- `src/session.ts` — Disk-backed live `transcript.json` (`diskSession`) and `commit()` outcomes over `@ai-patterns/conversation`'s `stripForStorage` / `restoreNative`.
- `src/store.ts` — XDG `models.json` and session paths, per-cwd session listing, and ephemeral temp-session lifecycle.
- `src/io.ts` — Shared `(TextPart | FilePart)[]` prompt validation, `--parts`/`--messages` stdin parsers, shared `RunnerEvent`/`notice` serialization (`--mode rpc` & `--emit-events`), `PrintResult`/`PrintEvent` contracts, and `--list-models`/`--list-sessions`/`--doctor` formatters.
- `src/approval.ts` — Tool-agnostic `createTriage()` (`allow` / `ask` / `deny`, fail-safe on unassessed tools, opaque `scope.key` session allow, `autoApprove` override) and `strictSequential` unknown-tool guard.
- `src/meter.ts` — `AIP_*` metadata env vars (`meterEnvVars`, `postTurnEnvVars`), `defaultLine` status formatter, and `runPostTurnHook()` (`--post-turn`) over `@ai-patterns/catalog`'s `createMeter` / `addUsage`.
- `src/prompt.ts` — Neutral, tool-driven default system prompt and `--system`/`--append-system` composition.
- `src/rpc.ts` — Single-session bidirectional LF-delimited JSONL `stdio` RPC frontend (`createRpcServer`, `startRpc`) streaming `RunnerEvent`s directly over `stdin`/`stdout` with stop-and-resume approval and mid-run steering commands (`prompt`, `steer`, `clear_steer`, `resume`, `continue`, `cancel_pending`, `abort`, session/model management).
- `src/cli.ts` & `src/bin.ts` — Single composition root wiring `--tool-server` MCP servers (zero built-in tools by default), argument parsing (`node:util` `parseArgs`), pre-`.env` host snapshotting, lazy dispatch to `startRpc(...)`, and default one-shot mode on `createRunner()`.

## For Coding Agents

This package ships an `AGENTS.md` file inside its npm tarball. For building custom harnesses on `@ai-patterns/*`, point your coding agent at `node_modules/@ai-patterns/conversation/AGENTS.md` or install the repository skill with `npx skills add shovon/ai-patterns`.
