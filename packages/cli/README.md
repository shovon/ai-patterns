# @ai-patterns/cli

Interactive terminal UI, headless print CLI (`-p`), and bidirectional JSONL RPC stdio server (`--mode rpc`) built on [`@ai-patterns/*`](https://shovon.github.io/ai-patterns/) and `@earendil-works/pi-tui`.

**CLI reference & Unix/stdio composition recipes:** [shovon.github.io/ai-patterns/packages/cli](https://shovon.github.io/ai-patterns/packages/cli) · **Build-your-own harness guide:** [shovon.github.io/ai-patterns/patterns/freehand/](https://shovon.github.io/ai-patterns/patterns/freehand/)

## Requirements

- **Node.js 24+**
- **macOS or Linux** (on Windows, run inside **WSL**)
- A provider API key—enter it inside the TUI via `/model` (saved to `~/.config/ai-patterns/auth.json`, mode `0600`) or export an env var / `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY`)

## Quickstart

Run directly with `npx` (or install globally with `npm install -g @ai-patterns/cli` to get the `aip` command):

```sh
npx @ai-patterns/cli
npx @ai-patterns/cli --model openai/gpt-6-astra:high
npx @ai-patterns/cli --model gemini/gemini-4-carbon
npx @ai-patterns/cli --continue
```

Headless print mode (`-p` or piped stdin):

```sh
npx @ai-patterns/cli -p -q --model openai "summarize git status"
git diff | npx @ai-patterns/cli -p -q --no-session --model gemini "review this diff"

# Structured multimodal prompt parts on stdin (+ optional plain-text positional prompt)
jq -n --arg data "$(base64 < shot.png | tr -d '\n')" '[{type:"file",mediaType:"image/png",data:$data}]' \
  | aip --parts --emit-result "what is broken here?"

# Stateless AnyMessage[] Unix filter (ephemeral by default)
my-compactor < history.json \
  | aip --messages --emit-messages "keep going" \
  > history.tmp && mv history.tmp history.json

# One-shot live NDJSON event stream (e.g. VM/SSE passthrough + updated transcript on run_end)
cat history.json \
  | aip --messages --auto-approve --emit-events --emit-messages "fix the failing test"
```

Inspection flags (`--list-models`, `--list-sessions`, `--doctor`):

```sh
aip --list-models
aip --list-sessions
aip --doctor
```

## Custom System Prompts & `--post-turn` Hook

`aip` ships with a minimal, neutral default prompt (single `bash` tool + `cwd`) and keeps tool outputs clean by default. Bring custom prompts, metering, compaction, or stop guards out-of-band:

- `--system <text|@file>` — replace the default system prompt (inline text, existing file path, or strict `@path`).
- `--append-system <text|@file>` — append instructions to the system prompt.
- `--tool-server <cmd>` — attach a persistent local stdio MCP tool server (repeatable; replaces default `bash` when passed; wrap remote HTTP MCP servers with a stdio bridge such as `mcp-remote`). Speaks newline-delimited JSON-RPC 2.0 with zero external MCP SDK dependencies, forwards `params._meta.aip`, streams `notifications/progress`/`message` to `tool_output`, and stays alive across `/new` and `/resume`.
- `--post-turn <cmd>` — run an external hook after every completed model turn (tool turns, final non-tool turns, and `pause` turns; skipped on partial approval pauses). `aip` flushes `transcript.json` first, passes turn context JSON on `stdin` plus `AIP_*` env vars (including `AIP_WILL_CONTINUE`, `AIP_END_REASON`, `AIP_TOOL_COUNT`), and reconciles disk edits after exit `0` or `2`. Trimmed `stdout` is appended to the trailing `ToolResult` when `willContinue` is `true`, exit `2` stops the run cleanly (`HookStopError`), and other failures fail soft with a visible `stderr`/TUI/RPC notice.

Every `bash` invocation receives the 13 shared read-only `AIP_*` metadata env vars (`AIP_SESSION_FILE`, `AIP_TURN`, `AIP_SESSION_TURN`, `AIP_MAX_TURNS`, `AIP_CONTEXT_TOKENS`, `AIP_CONTEXT_WINDOW`, `AIP_IN_TOKENS`, `AIP_CACHED_TOKENS`, `AIP_OUT_TOKENS`, `AIP_DOLLARS`, `AIP_MAX_DOLLARS`, `AIP_ELAPSED_MS`, `AIP_MODEL`); `--tool-server` MCP servers receive the same metadata per call under `params._meta.aip`.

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
  --append-system ~/.config/ai-patterns/freehand.md \
  --post-turn ~/.config/ai-patterns/freehand-meter.mjs
```

*(Note: `$AIP_SESSION_FILE` lives under `~/.local/share/ai-patterns/sessions/…` outside `cwd` and uses `$` shell expansion, so reading or editing it via `bash` prompts for approval unless `--auto-approve` is enabled. With `--post-turn`, you can also compact `$AIP_SESSION_FILE` out-of-band directly in the hook script without spending a model turn or hitting approval prompts.)*

## JSONL RPC Mode (`aip --mode rpc`)

Run `aip` as a single-session, bidirectional **LF-delimited JSONL RPC** server over `stdin`/`stdout` (diagnostics go to `stderr`):

```sh
npx @ai-patterns/cli --mode rpc
npx @ai-patterns/cli --mode rpc --model openai/gpt-6-astra:high
npx @ai-patterns/cli --mode rpc --continue --auto-approve
```

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029`). Commands accept an optional string `id` echoed on the corresponding `{ "type": "response", "id"?, "command", "ok", "data"? | "error"? }` record.
- **Commands (`stdin`):** `prompt` (`input: string | (TextPart | FilePart)[]`), `resume` (`callId`, `reply`: `allow` | `allow_session` | `deny`), `cancel_pending`, `abort`, `get_state`, `get_messages`, `list_models`, `set_model` (process-scoped; does not overwrite `settings.json`), `set_auto_approve`, `new_session`, `load_session`, `list_sessions`.
- **Events (`stdout`):** `prompt` and `resume` return an immediate `ok: true` response ACK, then stream `run_start`, canonical `RunnerEvent`s (`turn_start`, `reasoning_delta`, `text_delta`, `tool_call`, `tool_start`, `tool_output`, `tool_done`, `approval_needed`, `notice`, `turn_end`), and a terminal `run_end` (`status`: `done` | `approval_needed` | `aborted` | `error`).
- **Approval flow:** Mutating tool calls pause with `approval_needed` followed by `run_end` (`status: "approval_needed"`); send `resume` or `cancel_pending` as the next command. Overlapping runs reject with `ok: false`. Sessions share the same XDG store (`~/.local/share/ai-patterns/sessions/<cwd-slug>/`) and `~/.config/ai-patterns/models.json` overlay as the TUI.

## Keybindings & Slash Commands

| Key / Command | Action |
|---|---|
| `Enter` / `Shift+Enter` | Submit prompt / insert newline (submitting while busy queues for the next turn) |
| `Esc` | Cancel active run (kills `bash` process group cleanly without bricking `transcript.json`) or close dialog |
| `Ctrl+L` | Open the searchable `/model` picker |
| `Shift+Tab` | Cycle active model's effort variant (`low` → `medium` → `high`) |
| `Ctrl+O` | Expand/collapse all tool output cards in the session |
| `Ctrl+T` | Expand/collapse all thinking blocks in the session |
| `↑` / `↓` | Recall prompt input history (persisted across runs in `~/.local/share/ai-patterns/history.json`) |
| `Ctrl+C` (twice when idle) / `Ctrl+D` | Exit cleanly |
| `/model [ref]` | Switch model (persisted as default), set up a missing API key inline, or open the searchable picker |
| `/login [provider]` | Save a provider API key to `~/.config/ai-patterns/auth.json` (`0600`) |
| `/logout [provider]` | Remove a saved provider API key from `~/.config/ai-patterns/auth.json` |
| `/resume` | Pick and load a previous session for this working directory |
| `/new` | Start a fresh session |
| `/auto-approve` (alias: `/yolo`) | Toggle auto-approval for mutating tool calls |

## XDG Storage & Custom `models.json`

- **Credentials:** `~/.config/ai-patterns/auth.json` (mode `0600`; env vars and `./.env` take precedence over saved keys).
- **Preferences:** `~/.config/ai-patterns/settings.json` (persists `defaultModel` selected in `/model`; `-m` and `AI_PATTERNS_MODEL` remain one-off overrides).
- **Models overlay:** `~/.config/ai-patterns/models.json` (merged over built-in Anthropic, OpenAI, and Gemini defaults using the [model catalog pattern](https://shovon.github.io/ai-patterns/patterns/model-catalog) — add Ollama, OpenRouter, or custom OpenAI-compatible gateways here).
- **Sessions:** `~/.local/share/ai-patterns/sessions/<cwd-slug>/*.json` (target repositories stay clean; pass `--no-session` for ephemeral runs).
- **Prompt history:** `~/.local/share/ai-patterns/history.json` (mode `0600`, Up-arrow TUI input history across runs).
- **Environment:** Reads `./.env` from `--cwd` for provider credentials only; `bash`, `--tool-server`, and `--post-turn` subprocesses inherit the pre-`./.env` host environment (with any inherited parent `AIP_*` vars stripped) so project `.env` files cannot alter XDG paths or child subprocesses. Use `/login` (`auth.json`) if you prefer not to export LLM keys in your shell, or wrap `aip` with `env -i` / a container for stricter env isolation.

## Build Your Own Harness

Each file under `src/` isolates one small, readable seam over `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, and `@ai-patterns/catalog`—treat this package as a reference shell you can study or replace with your own harness:

- `src/tools.ts` — Internal `HarnessTool` / `ToolAssessment` seam (`presentation`, `concern` levels `none` / `confirm` / `danger` + `reason`, opaque session `scope`, async `assess`, permissive `answer`, `HarnessToolRuntime` streaming/meter hooks, and generic `defaultPresentation`).
- `src/tool-server.ts` — Zero-dependency persistent local stdio MCP client (`--tool-server <cmd>`): `parseToolCommand`, `RollingByteBuffer`, JSON-RPC 2.0 `initialize`/`tools/list`/`tools/call`, `notifications/progress`/`message`/`tools/list_changed`/`cancelled`, `params._meta.aip`, optional `aip/assess`, multimodal content mapping, and `dispose()` teardown.
- `src/runner.ts` — Tool-agnostic internal `Runner` seam (`run`, `resume`, `cancelPending`, `describeCall`, `setAutoApprove`, `RunnerEvent` with flat `tool_output` and optional `assessment`) decoupling `cli.ts`, `rpc.ts`, and `tui.ts` from `createRunner()` built on `loopWith()`'s native `pendingToolCalls` stop-and-resume with dynamic tool-list support (zero `bash`/`catalog`/`store`/UI imports; not a public extension SDK).
- `src/bash.ts` & `src/bash-assess.ts` — Streaming `localExec` (`StringDecoder` + PGID cleanup + dynamic `env`), `BASH_TOOL_SPEC`, `bashWith`/`bashIn`, `createBashTool()`, and `assessBashCall()` (tool-owned `cwd`-scoped read-only checks, sensitive-path/symlink `danger` escalation, and opaque `scope` keys).
- `src/decorators.ts` — CLI `resilient()` / `capped()` presets and typed `HarnessNotice` / `NoticeSink` telemetry over `@ai-patterns/resilience` (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`) and `@ai-patterns/agent-loop` (`capped`, `withPromptGuard`).
- `src/session.ts` — Disk-backed live `transcript.json` (`diskSession`) and `commit()` outcomes over `@ai-patterns/conversation`'s `stripForStorage` / `restoreNative`.
- `src/store.ts` — XDG config/session/history paths, per-cwd session listing, ephemeral temp-session lifecycle, and persistent TUI prompt history.
- `src/io.ts` — Shared `(TextPart | FilePart)[]` prompt validation, `--parts`/`--messages` stdin parsers, shared `RunnerEvent`/`notice` serialization (`--mode rpc` & `--emit-events`), `PrintResult`/`PrintEvent` contracts, and `--list-models`/`--list-sessions`/`--doctor` formatters.
- `src/approval.ts` — Tool-agnostic `createTriage()` (`allow` / `ask` / `deny`, fail-safe on unassessed tools, opaque `scope.key` session allow, `autoApprove` override) and `strictSequential` unknown-tool guard.
- `src/meter.ts` — `AIP_*` metadata env vars (`meterEnvVars`, `postTurnEnvVars`), `defaultLine` status formatter, and `runPostTurnHook()` (`--post-turn`) over `@ai-patterns/catalog`'s `createMeter` / `addUsage`.
- `src/prompt.ts` — Neutral, tool-driven default system prompt and `--system`/`--append-system` composition.
- `src/rpc.ts` — Single-session bidirectional LF-delimited JSONL `stdio` RPC frontend (`createRpcServer`, `startRpc`) streaming `RunnerEvent`s directly over `stdin`/`stdout` with stop-and-resume approval commands (`prompt`, `resume`, `cancel_pending`, `abort`, session/model management).
- `src/tui-components.ts` & `src/tui.ts` — `@earendil-works/pi-tui` components (`ToolCard`, `ThinkingBlock`, `StatusBar`, concern-aware approval modals) and interactive frontend consuming `RunnerEvent`s with a local prompt queue.
- `src/cli.ts` & `src/bin.ts` — Single composition root wiring `createBashTool()`, argument parsing (`node:util` `parseArgs`), pre-`.env` host snapshotting, POSIX/WSL platform check, lazy dispatch to `startRpc(...)` / `startTui(...)`, and headless `-p` print mode on `createRunner()`.

## For Coding Agents

This package ships an `AGENTS.md` file inside its npm tarball. For building custom harnesses on `@ai-patterns/*`, point your coding agent at `node_modules/@ai-patterns/conversation/AGENTS.md` or install the repository skill with `npx skills add shovon/ai-patterns`.
