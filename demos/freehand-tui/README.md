# Freehand TUI (`demos/freehand-tui`)

Interactive terminal UI demo wrapping the Freehand harness (`agentWith`, `Session`, single `bash` tool, editable `transcript.json`, resource meter, handle-backed approval gating, and pluggable `models.json` catalog) on `@ai-patterns/*` and `@earendil-works/pi-tui`.

## Quickstart

From the repo root (after `npm install`):

```sh
./demos/freehand-tui/freehand
./demos/freehand-tui/freehand --model openai/gpt-6-astra:high
./demos/freehand-tui/freehand --model gemini/gemini-4-carbon
./demos/freehand-tui/freehand --continue
```

Headless print mode (`-p` or piped stdin):

```sh
./demos/freehand-tui/freehand -p --model openai "summarize git status"
git diff | ./demos/freehand-tui/freehand -p --model gemini "review this diff"
```

## ACP Server Mode (`freehand acp`)

Run Freehand as an **Agent Client Protocol (ACP) v1** server over `stdio` for ACP-compatible editors (Zed, JetBrains IDEs, Neovim):

```sh
./demos/freehand-tui/freehand acp
./demos/freehand-tui/freehand acp --model openai/gpt-6-astra:high
./demos/freehand-tui/freehand --acp --yolo
```

Example Zed `settings.json` entry:

```json
{
  "agent_servers": {
    "Freehand": {
      "type": "custom",
      "command": "/path/to/ai-agent-library/demos/freehand-tui/freehand",
      "args": ["acp"]
    }
  }
}
```

Supported ACP v1 surface: `initialize`, `session/new`, `session/list`, `session/load` (history replay), `session/close`, `session/prompt` (text, image, embedded resource, and resource link blocks), `session/cancel`, `session/request_permission` (`allow_once`, `allow_session`, `deny`), `session/set_mode`, `session/set_config_option` (`model`, `thought_level`, `mode`), and streaming `session/update` notifications (`agent_thought_chunk`, `agent_message_chunk`, `tool_call`, `tool_call_update`, `usage_update`). Sessions share the same XDG store (`~/.local/share/freehand/sessions/<cwd-slug>/`) and `~/.config/freehand/models.json` overlay as the TUI.

## Keybindings & Slash Commands

| Key / Command | Action |
|---|---|
| `Enter` / `Shift+Enter` | Submit prompt / insert newline (submitting while busy queues for the next turn) |
| `Esc` | Cancel active run (kills `bash` process group cleanly without bricking `transcript.json`) or close dialog |
| `Shift+Tab` | Cycle active model's effort variant (`low` → `medium` → `high`) |
| `Ctrl+O` | Expand/collapse the most recent `bash` output card or thinking block |
| `Ctrl+C` (twice when idle) / `Ctrl+D` | Exit cleanly |
| `/model [ref]` | Switch model/variant mid-session (including cross-vendor) or open picker |
| `/resume` | Pick and load a previous session for this working directory |
| `/new` | Start a fresh session |
| `/yolo` | Toggle auto-approval for mutating `bash` commands |

## XDG Storage & Custom `models.json`

- **Models overlay:** `~/.config/freehand/models.json` (merged over built-in Anthropic, OpenAI, and Gemini defaults using the `/patterns/model-catalog` schema — add Ollama, OpenRouter, or custom OpenAI-compatible gateways here).
- **Sessions:** `~/.local/share/freehand/sessions/<cwd-slug>/*.json` (target repositories stay clean).

## Module Seams

Each file under `src/` isolates one swappable responsibility:

- `bash.ts` — Streaming `localExec` (`StringDecoder` + PGID cleanup), `BASH_TOOL_SPEC`, and `bash` tool publishing live output to process handles.
- `handles.ts` — Generic replayable `createHandleRegistry<S, Delta>` plus Freehand's `createCallProcesses()` call-lifecycle handles keyed by `call.id`.
- `notices.ts` — Lightweight typed `createNoticeChannel()` pub/sub sink for non-tool harness telemetry (`turn_start`, retries, transcript edits/reverts).
- `decorators.ts` — Pure `Provider -> Provider` combinators (`pipe`, `retryTransient`, `retryEmpty`, `withRollback`, `withMeter`, `resilient`, `capped`, `withPromptGuard`).
- `session.ts` — Disk-backed editable `transcript.json`, `restoreNative`, and HTTP 400 rollback helpers.
- `store.ts` — XDG config/session paths and per-cwd session listing.
- `approval.ts` — Pure `createBashPolicy` command policy plus `strictSequential` and handle-backed `withApproval` `Execute` gates.
- `meter.ts` — Dynamic-pricing `createMeter` session usage tracker.
- `catalog.ts` — Built-in defaults + `models.json` overlay + `ProtocolFactory` bindings with per-provider `cleaned()`.
- `thread.ts` — Agent-agnostic FIFO prompt queue (`createThread`) over any `(Provider, Session)` pair with `AbortController` cancellation, prompt restoration, session swapping, and `await using` disposal.
- `acp.ts` — ACP v1 `stdio` server frontend (`createAcpServer`, `startAcp`) composing `agentWith()` directly and latching onto call handles over JSON-RPC 2.0 NDJSON.
- `tui-components.ts` & `tui.ts` — `@earendil-works/pi-tui` components and interactive frontend composing `agentWith()` behind `createThread()` and latching onto call handles on `ToolCall`.
- `cli.ts` — Argument parsing, `.env` loading, lazy dispatch to `startAcp(...)` / `startTui(...)`, and headless `-p` print mode composing `agentWith()` directly.
