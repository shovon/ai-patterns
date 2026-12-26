# @ai-patterns/freehand

Interactive terminal UI, headless print CLI (`-p`), and bidirectional JSONL RPC stdio server (`--mode rpc`) wrapping the Freehand harness (`agentWith`, `Session`, single `bash` tool, editable `transcript.json`, resource meter, stop-and-resume approval gating, and pluggable `models.json` catalog) on [`@ai-patterns/*`](https://shovon.github.io/ai-patterns/) and `@earendil-works/pi-tui`.

**Walkthrough & build-your-own guide:** [shovon.github.io/ai-patterns/patterns/freehand/](https://shovon.github.io/ai-patterns/patterns/freehand/)

## Requirements

- **Node.js 24+**
- **macOS or Linux** (on Windows, run inside **WSL**)
- A provider API key—enter it inside the TUI via `/model` (saved to `~/.config/freehand/auth.json`, mode `0600`) or export an env var / `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY`)

## Quickstart

Run directly with `npx` (or install globally with `npm install -g @ai-patterns/freehand` to get the `freehand` command):

```sh
npx @ai-patterns/freehand
npx @ai-patterns/freehand --model openai/gpt-6-astra:high
npx @ai-patterns/freehand --model gemini/gemini-4-carbon
npx @ai-patterns/freehand --continue
```

Headless print mode (`-p` or piped stdin):

```sh
npx @ai-patterns/freehand -p --model openai "summarize git status"
git diff | npx @ai-patterns/freehand -p --model gemini "review this diff"
```

## JSONL RPC Mode (`freehand --mode rpc`)

Run Freehand as a single-session, bidirectional **LF-delimited JSONL RPC** server over `stdin`/`stdout` (diagnostics go to `stderr`):

```sh
npx @ai-patterns/freehand --mode rpc
npx @ai-patterns/freehand --mode rpc --model openai/gpt-6-astra:high
npx @ai-patterns/freehand --mode rpc --continue --auto-approve
```

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029`). Commands accept an optional string `id` echoed on the corresponding `{ "type": "response", "id"?, "command", "ok", "data"? | "error"? }` record.
- **Commands (`stdin`):** `prompt` (`input: string | (TextPart | FilePart)[]`), `resume` (`callId`, `reply`: `allow` | `allow_session` | `deny`), `cancel_pending`, `abort`, `get_state`, `get_messages`, `list_models`, `set_model` (process-scoped; does not overwrite `settings.json`), `set_auto_approve`, `new_session`, `load_session`, `list_sessions`.
- **Events (`stdout`):** `prompt` and `resume` return an immediate `ok: true` response ACK, then stream `run_start`, canonical `RunnerEvent`s (`turn_start`, `reasoning_delta`, `text_delta`, `tool_call`, `tool_start`, `tool_output`, `tool_done`, `approval_needed`, `notice`, `turn_end`), and a terminal `run_end` (`status`: `done` | `approval_needed` | `aborted` | `error`).
- **Approval flow:** Mutating tool calls pause with `approval_needed` followed by `run_end` (`status: "approval_needed"`); send `resume` or `cancel_pending` as the next command. Overlapping runs reject with `ok: false`. Sessions share the same XDG store (`~/.local/share/freehand/sessions/<cwd-slug>/`) and `~/.config/freehand/models.json` overlay as the TUI.

## Keybindings & Slash Commands

| Key / Command | Action |
|---|---|
| `Enter` / `Shift+Enter` | Submit prompt / insert newline (submitting while busy queues for the next turn) |
| `Esc` | Cancel active run (kills `bash` process group cleanly without bricking `transcript.json`) or close dialog |
| `Ctrl+L` | Open the searchable `/model` picker |
| `Shift+Tab` | Cycle active model's effort variant (`low` → `medium` → `high`) |
| `Ctrl+O` | Expand/collapse the most recent `bash` output card or thinking block |
| `Ctrl+C` (twice when idle) / `Ctrl+D` | Exit cleanly |
| `/model [ref]` | Switch model (persisted as default), set up a missing API key inline, or open the searchable picker |
| `/login [provider]` | Save a provider API key to `~/.config/freehand/auth.json` (`0600`) |
| `/logout [provider]` | Remove a saved provider API key from `~/.config/freehand/auth.json` |
| `/resume` | Pick and load a previous session for this working directory |
| `/new` | Start a fresh session |
| `/auto-approve` (alias: `/yolo`) | Toggle auto-approval for mutating tool calls |

## XDG Storage & Custom `models.json`

- **Credentials:** `~/.config/freehand/auth.json` (mode `0600`; env vars and `./.env` take precedence over saved keys).
- **Preferences:** `~/.config/freehand/settings.json` (persists `defaultModel` selected in `/model`; `-m` and `FREEHAND_MODEL` remain one-off overrides).
- **Models overlay:** `~/.config/freehand/models.json` (merged over built-in Anthropic, OpenAI, and Gemini defaults using the [model catalog pattern](https://shovon.github.io/ai-patterns/patterns/model-catalog) — add Ollama, OpenRouter, or custom OpenAI-compatible gateways here).
- **Sessions:** `~/.local/share/freehand/sessions/<cwd-slug>/*.json` (target repositories stay clean).
- **Environment:** Reads `./.env` from the current working directory if present.

## Build Your Own Harness

Each file under `src/` isolates one small, readable seam over `@ai-patterns/conversation` and `@ai-patterns/agent-loop`—treat this package as a reference shell you can study or replace with your own harness:

- `src/runner.ts` — Internal `Runner` seam (`run`, `resume`, `cancelPending`, `setAutoApprove`, `RunnerEvent` with flat `tool_output`, `formatToolCall`) decoupling `cli.ts`, `rpc.ts`, and `tui.ts` from the concrete `createFreehandRunner()` implementation built on `agentWith()`'s native `pendingToolCalls` stop-and-resume (zero `catalog`/`store`/UI imports; not a public extension SDK).
- `src/bash.ts` — Streaming `localExec` (`StringDecoder` + PGID cleanup), `BASH_TOOL_SPEC`, and `bashWith`/`bashIn` tools with optional `onOutput` chunk callback.
- `src/decorators.ts` — Pure `Provider -> Provider` combinators (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`, `withMeter`, `resilient`, `capped`, `withPromptGuard`) and typed `HarnessNotice` / `NoticeSink` telemetry types.
- `src/session.ts` — Disk-backed editable `transcript.json`, `restoreNative`, `commit()` outcomes, and HTTP 400 rollback helpers.
- `src/store.ts` — XDG config/session paths and per-cwd session listing.
- `src/approval.ts` — Pure `createBashPolicy` command policy (`allow` / `ask` / `deny`) and `strictSequential` unknown-tool guard.
- `src/meter.ts` — Dynamic-pricing `createMeter` session usage tracker.
- `src/catalog.ts` — Built-in defaults + `models.json` overlay + `ProtocolFactory` bindings with per-provider `cleaned()`.
- `src/rpc.ts` — Single-session bidirectional LF-delimited JSONL `stdio` RPC frontend (`createRpcServer`, `startRpc`) streaming `RunnerEvent`s directly over `stdin`/`stdout` with stop-and-resume approval commands (`prompt`, `resume`, `cancel_pending`, `abort`, session/model management).
- `src/tui-components.ts` & `src/tui.ts` — `@earendil-works/pi-tui` components and interactive frontend consuming `RunnerEvent`s with a local prompt queue and stop-and-resume approval modals.
- `src/cli.ts` & `src/bin.ts` — Argument parsing, cwd `.env` loading, POSIX/WSL platform check, lazy dispatch to `startRpc(...)` / `startTui(...)`, and headless `-p` print mode on `createFreehandRunner()`.

## For Coding Agents

This package ships an `AGENTS.md` file inside its npm tarball. For building custom harnesses on `@ai-patterns/*`, point your coding agent at `node_modules/@ai-patterns/conversation/AGENTS.md` or install the repository skill with `npx skills add shovon/ai-patterns`.
