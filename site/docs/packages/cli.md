# @ai-patterns/cli

## Overview & Install

`@ai-patterns/cli` (`aip`) is a multi-provider terminal UI, headless print CLI (`-p`), and bidirectional JSONL RPC stdio server (`--mode rpc`) built on [`@ai-patterns/conversation`](/guide/), [`@ai-patterns/agent-loop`](/packages/agent-loop), [`@ai-patterns/resilience`](/packages/resilience), [`@ai-patterns/catalog`](/packages/catalog), and `@earendil-works/pi-tui`.

```sh
npx @ai-patterns/cli
# or install globally to get the `aip` command
npm install -g @ai-patterns/cli
```

Requirements:

- **Node.js 24+** on **macOS or Linux** (on Windows, run inside **WSL**).
- A provider API key—set via environment variable or `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), or saved inside the TUI via `/model` or `/login` (`~/.config/ai-patterns/auth.json`, mode `0600`).

`@ai-patterns/cli` intentionally omits an in-process TypeScript plugin SDK. Instead, `aip` exposes small, composable Unix seams—`stdin`/`stdout` pipes, LF-delimited JSONL RPC, `--meter-cmd`, read-only `AIP_*` environment variables, and plain `transcript.json` files—so custom approval policies, audit logs, context filters, tools, and frontends can be composed in any language without forking `packages/cli`.

## Modes & CLI Reference

`aip` runs in one of three modes depending on flags and whether `stdin` is a TTY:

| Mode | Invocation | Session Lifecycle | Primary Use |
| --- | --- | --- | --- |
| **Interactive TUI** | `aip [options] [prompt]` (TTY `stdin`) | Long-lived interactive session (`/resume`, `/new`, `/model`, `/auto-approve`) | Daily interactive terminal use |
| **Headless Print** | `aip -p [options] [prompt]` or piped `stdin` | Single user prompt per process (multi-turn tool loop up to `--max-turns`), persisted to disk | Shell pipelines, scripts, `make`, `xargs`, CI |
| **JSONL RPC Server** | `aip --mode rpc [options]` | Long-lived headless process speaking LF-delimited JSONL on `stdin`/`stdout` | Custom approval wrappers, audit mirrors, editor plugins, custom UIs |

### Core Flags

| Flag | Behavior |
| --- | --- |
| `--mode rpc` | Start the bidirectional JSONL RPC server over `stdin`/`stdout` (cannot be combined with `-p` or a positional prompt). |
| `-p`, `--print` | Run headless single-shot print mode (also auto-enabled when `stdin` is not a TTY; piped `stdin` and positional `[prompt]` join with `\n\n`). |
| `-q`, `--quiet` | Suppress non-error progress, thinking, and tool output on `stderr` in `-p` mode so `stdout` is pure assistant text (failed/denied tool diagnostics and fatal errors still write to `stderr`). |
| `-m`, `--model <ref>` | Override model (`<provider>[/<model>[:variant]]`, e.g., `openai/gpt-6-astra:high`; falls back to `AI_PATTERNS_MODEL`, saved default, or catalog default). |
| `--system <text\|@file>` | Replace the default system prompt (inline text, existing regular file path, or strict `@path`). |
| `--append-system <text\|@file>` | Append instructions to the active system prompt. |
| `--meter` / `--meter-format <tpl>` / `--meter-cmd <cmd>` | Mutually exclusive opt-in model-facing telemetry appended to the last tool result each turn. |
| `-C`, `--cwd <dir>` | Working directory for `bash`, `./.env` credential loading, and XDG session scoping. |
| `-c`, `--continue` / `--resume <path>` | Resume the most recent session for `--cwd` or a specific existing `transcript.json` file (mutually exclusive). |
| `--max-turns <n>` / `--max-dollars <usd>` | Per-prompt turn cap (default `40`) and cumulative session spend cap in USD (default `20`). |
| `--auto-approve`, `--yolo` | Auto-approve all tool calls without prompting (default policy allows strict `cwd`-scoped read-only commands and asks/denies mutating ones). |
| `--models-file <path>` | Override the `models.json` overlay path (default `~/.config/ai-patterns/models.json`). |

### Exit Codes

- **`0`:** Completed normally (or `--help` / `--version`).
- **`1`:** Invalid flags, missing model/credentials, missing `--resume` file, runtime error, or `--max-turns`/`--max-dollars` budget limit reached.
- **`128 + signal`:** Terminated by `SIGINT` (`130`), `SIGTERM` (`143`), or `SIGHUP` (`129`), after tearing down any running `bash` child process group (`SIGTERM` → `SIGKILL`) and rolling back dangling turns via `withPromptGuard()`.

## Custom Approval Policies (`--mode rpc`)

Without `--auto-approve`, `aip --mode rpc` auto-allows its built-in `cwd`-scoped read-only commands and pauses before every other `bash` call by emitting an `approval_needed` event followed by `run_end` (`status: "approval_needed"`). An outer wrapper can evaluate the command with any external policy engine (shell rules, Python, OPA, repository allowlists) and send `resume` back on `stdin`.

```js
// approve-policy.mjs — spawn `aip --mode rpc` with a custom command policy
import { spawn } from "node:child_process";

const child = spawn("aip", ["--mode", "rpc", "--model", "anthropic"], {
  stdio: ["pipe", "pipe", "inherit"],
});

const send = (cmd) => child.stdin.write(`${JSON.stringify(cmd)}\n`);

const SHELL_META = /[;&|`$<>()\n\r]/;
const ALLOWED_COMMANDS = new Set([
  "npm test",
  "npm run lint",
  "npm run typecheck",
  "pnpm test",
  "pnpm run lint",
  "pnpm run typecheck",
]);

function evaluateCommand(command) {
  const trimmed = command.trim();
  if (/\brm\s+-rf\b|\bgit\s+push\s+--force\b/.test(trimmed)) {
    return {
      kind: "deny",
      reason: "Destructive command blocked by repo policy.",
    };
  }
  if (!SHELL_META.test(trimmed) && ALLOWED_COMMANDS.has(trimmed)) {
    return { kind: "allow_session" };
  }
  return {
    kind: "deny",
    reason: `Command not in automated allowlist: ${trimmed}`,
  };
}

let buf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
    const line = buf.slice(0, nl).replace(/\r$/, "");
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;

    const msg = JSON.parse(line);
    if (msg.type === "response" && !msg.ok) {
      console.error(msg.error);
      child.stdin.end();
      return;
    }
    if (msg.type === "text_delta") process.stdout.write(msg.text);

    if (msg.type === "run_end" && msg.status === "approval_needed") {
      const command = String(msg.call.input?.command ?? "");
      send({
        type: "resume",
        callId: msg.call.id,
        reply: evaluateCommand(command),
      });
    } else if (msg.type === "run_end") {
      process.stdout.write("\n");
      child.stdin.end();
    }
  }
});

send({ type: "prompt", id: "p1", input: "Run npm test and report any failures." });
```

Valid `resume.reply` values:

| Reply | Effect |
| --- | --- |
| `{ "kind": "allow" }` | Execute this single `ToolCall` and continue the run. |
| `{ "kind": "allow_session" }` | Execute this `ToolCall` and allow identical commands for the rest of the session. |
| `{ "kind": "deny", "reason": "..." }` | Return a `toolFailure` with `reason` to the model so the model can adjust its plan. |

Send `{"type":"cancel_pending"}` instead of `resume` to cancel the paused tool call without starting another model turn.

## Per-Turn Telemetry, Dynamic Nudges & Out-of-Band Prompts (`--meter-cmd`, `--append-system`, `AIP_*`)

`aip` starts with a neutral default system prompt (single `bash` tool + `cwd`) and leaves tool results clean unless metering is enabled. Combine `--system` / `--append-system` with `--meter`, `--meter-format`, or `--meter-cmd` to compose prompts and per-turn model-facing signals out-of-band.

### Dynamic Compaction Nudge via `--meter-cmd`

`--meter-cmd <cmd>` runs `<cmd>` via `bash -c` after each tool turn, piping the turn's `MeterContext` JSON onto `stdin` and setting all `AIP_*` environment variables. Non-empty trimmed `stdout` is appended to the final `ToolResult` of that turn; empty `stdout` appends nothing.

```sh
aip \
  --append-system ~/.config/ai-patterns/freehand.md \
  --meter-cmd 'node -e '\''
    const ctx = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const pct = ctx.contextWindow ? Math.round((ctx.context / ctx.contextWindow) * 100) : 0;
    const base = `[meter] turn ${ctx.promptTurn}/${ctx.maxTurns} | ${pct}% ctx | $${ctx.dollars.toFixed(2)}`;
    if (pct >= 75) {
      console.log(`${base} — context >= 75%; prune bulky old tool outputs in $AIP_SESSION_FILE.`);
    } else {
      console.log(base);
    }
  '\'''
```

### Silent External Metrics Logging via `--meter-cmd`

Exit `0` with empty `stdout` to record per-turn JSONL metrics as a side effect without injecting extra tokens into model context:

```sh
aip -p -q --auto-approve \
  --meter-cmd 'cat >> /tmp/aip-turns.jsonl' \
  "Audit packages/cli/src for unused exports"
```

### Out-of-Band Freehand Self-Managed Memory

Because `aip` persists `transcript.json` as a live disk file—re-reading valid edits, restoring provider `native` signatures via `restoreNative()`, and rolling back invalid or HTTP `400` edits automatically—[Freehand's self-managed memory pattern](/patterns/freehand/) works purely as a prompt file plus `--meter`:

```sh
aip --meter --append-system ~/.config/ai-patterns/freehand.md
```

*(Because `$AIP_SESSION_FILE` lives under `~/.local/share/ai-patterns/sessions/…` outside `--cwd` and uses `$` shell expansion, `bash` commands touching it prompt for approval unless `--auto-approve` is enabled or approved over `--mode rpc`.)*

### `--meter-cmd` Runtime Contract & `AIP_*` Environment Variables

Every `bash` tool call and `--meter-cmd` subprocess receives these read-only environment variables:

| Variable | Value |
| --- | --- |
| `AIP_SESSION_FILE` | Absolute path to the active `transcript.json` file |
| `AIP_TURN` / `AIP_SESSION_TURN` / `AIP_MAX_TURNS` | 1-indexed turn in current prompt, cumulative session turns, and per-prompt turn cap |
| `AIP_CONTEXT_TOKENS` / `AIP_CONTEXT_WINDOW` | Latest prompt token count and active model's context window (omitted when unknown) |
| `AIP_IN_TOKENS` / `AIP_CACHED_TOKENS` / `AIP_OUT_TOKENS` | Cumulative input, cached input, and output tokens |
| `AIP_DOLLARS` / `AIP_MAX_DOLLARS` | Cumulative session spend (`toFixed(4)`) and USD spend cap |
| `AIP_ELAPSED_MS` / `AIP_MODEL` | Elapsed session time in ms and active model ref (omitted when unset) |

`--meter-cmd` safety bounds:

- **Fail-soft execution:** Non-zero exit codes, timeouts, stdout overflow, or empty `stdout` skip the footer cleanly without failing the agent turn.
- **Resource caps:** `2000 ms` timeout (with detached process-group `SIGTERM` → `SIGKILL` teardown), `16 KiB` stdout buffer cap, and trimmed output truncated at `4096` characters.
- **`--meter-format <tpl>` alternative:** For zero-subprocess formatting, pass a template using `{turn}`, `{sessionTurn}`, `{maxTurns}`, `{context}`, `{contextWindow}`, `{contextPct}`, `{in}`, `{cached}`, `{cachePct}`, `{out}`, `{dollars}`, `{maxDollars}`, `{elapsedMin}`, `{elapsedMs}`, `{model}`, `{sessionFile}`, or `{cwd}`.

## Lossless Audit Logs & External DB Mirrors (`--mode rpc`)

`transcript.json` holds the mutable context sent to the model. To keep an immutable audit trail, full TUI scrollback, or SQLite analytics mirror even when `transcript.json` is compacted or pruned, tap `aip --mode rpc`'s `stdout` stream externally.

### Append-Only `events.jsonl` Mirror

Because `aip --mode rpc` treats `stdin` EOF as a shutdown signal and aborts any in-flight run, keep `stdin` open until the terminal `run_end` event arrives before closing it (avoid piping a finite file directly via `< commands.jsonl`):

```js
// audit-mirror.mjs — stream every RPC record to events.jsonl until run_end
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

const audit = createWriteStream("events.jsonl", { flags: "a" });
const child = spawn("aip", ["--mode", "rpc", "--auto-approve"], {
  stdio: ["pipe", "pipe", "inherit"],
});

let buf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
    const line = buf.slice(0, nl).replace(/\r$/, "");
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;

    audit.write(`${line}\n`);
    const msg = JSON.parse(line);
    if (msg.type === "response" && !msg.ok) {
      console.error(msg.error);
      child.stdin.end();
      return;
    }
    if (msg.type === "text_delta") process.stdout.write(msg.text);
    if (msg.type === "run_end") {
      process.stdout.write("\n");
      child.stdin.end();
    }
  }
});

child.on("close", () => audit.end());
child.stdin.write(
  `${JSON.stringify({ type: "prompt", id: "p1", input: "Summarize git log -n 5" })}\n`,
);
```

### Mirroring `run_end` & `get_messages` Into SQLite

An RPC supervisor can write each `RunnerEvent` and terminal `run_end` (`status`, `stats`) into SQLite as records arrive on `stdout`, and call `{"type":"get_messages"}` after `run_end` whenever a full post-turn snapshot is required. Because `aip` clears its active run lock before emitting `run_end`, sending `get_messages`, `get_state`, or `load_session` immediately upon receiving `run_end` never races.

## External Context Filtering, Compaction & Branching

Because `transcript.json` is a plain `AnyMessage[]` JSON array at rest, external tools can filter, redact, compact, snapshot, or branch conversations between prompts.

### Over `--mode rpc` (`get_state` → Atomic Filter → `load_session`)

1. Read `sessionId`, `sessionFile`, `contextWindow`, and `stats` from `get_state` (or `stats` on `run_end`).
2. When `stats.context` exceeds your threshold (or before any prompt), pipe `sessionFile` through your filter (`jq`, secret scrubber, custom summarizer) and write atomically (`tmp` + `mv`) back to `sessionFile`.
3. Send `{"type":"load_session","sessionId":"<sessionId>"}` on `stdin` before the next `prompt` so `aip` reloads the filtered `transcript.json` into a fresh `Runner`.

```js
// Between prompts after receiving `run_end`:
// 1. Rewrite `state.sessionFile` atomically (write `${file}.tmp`, then renameSync).
// 2. Reload the session in the running RPC server:
send({ type: "load_session", id: "reload-1", sessionId: state.sessionId });
// 3. Wait for the `load_session` response ACK, then send the next `prompt`.
```

### Over `-p -q --resume` (Shell Pipes & Plain Files)

Pipe data into `aip -p -q` as a stateless Unix filter, or chain prompts against a named `session.json` file:

```sh
# Stateless multi-model pipeline
git diff --staged \
  | aip -p -q -m anthropic "List security risks in this diff" \
  | aip -p -q -m gemini "Turn these risks into a concise PR review checklist"
```

Because `--resume <path>` fails fast when `<path>` does not exist, seed a new named session file with an empty JSON array first:

```sh
printf '[]\n' > session.json
aip -p -q --resume session.json "Locate the failing test in packages/cli"
aip -p -q --resume session.json --auto-approve --max-turns 10 "Fix it and run npm test"
```

When filtering `session.json` between prompts, **preserve message-boundary invariants**: never use naive slicing like `jq '.[-20:]'`, which can orphan a `tool` message from its preceding `model` `tool_call` or start the history on a `model` turn. Use provider-safe transforms and atomic rewrites (`tmp` + `mv`):

```sh
# 1. Prune bulky old tool outputs in place (keeps tool_call/tool pairing intact)
jq '.[0:-4] |= map(
  if .from == "tool" then
    .content |= map(
      .content |= map(
        if .type == "text" and (.text | length) > 500
        then .text = (.text[:500] + "\n...[pruned]")
        else . end
      )
    )
  else . end
)' session.json > session.json.tmp && mv session.json.tmp session.json

# 2. Keep only the last 6 user turns (always slices on a `from == "user"` boundary)
jq '
  . as $m
  | [range(length) as $i | select($m[$i].from == "user") | $i] as $u
  | if ($u | length) > 6 then $m[$u[-6]:] else $m end
' session.json > session.json.tmp && mv session.json.tmp session.json
```

Snapshot before destructive compaction, or fork/branch sessions with plain file copies:

```sh
cp session.json "snapshots/turn-$(date +%s).json"

# Parallel A/B branching from the same conversation state
cp session.json branch-a.json
cp session.json branch-b.json

aip -p -q -m anthropic --resume branch-a.json "Design using SQLite" > a.md &
aip -p -q -m openai    --resume branch-b.json "Design using JSONL"  > b.md &
wait
```

## Custom Tools & Shell Orchestration

### Adding Tools on `PATH`

`aip` gives the model one tool—`bash(command, timeout_s?)`—so custom tools require zero SDK registration. Place small, self-documenting executables on `PATH` with `--help`, standard exit codes, and `stdin`/`stdout` I/O, and mention them in `--append-system`. Executables invoked by `bash` inherit all `AIP_*` variables, so a tool can inspect `$AIP_SESSION_FILE`, `$AIP_DOLLARS`, or `$AIP_CONTEXT_TOKENS` directly:

```sh
#!/usr/bin/env bash
# ~/.local/bin/repo-search (chmod +x)
set -euo pipefail
if [[ "${1:-}" == "--help" || $# -eq 0 ]]; then
  echo "Usage: repo-search <pattern>  — search workspace source files"
  exit 0
fi
rg --no-heading --line-number -- "$1" src/
```

*(Note: `aip`'s default approval policy only auto-approves built-in `cwd`-scoped read-only commands such as `ls`, `cat`, `rg`, and read-only `git` subcommands. Custom executables on `PATH` prompt for approval unless `--auto-approve` is enabled or approved via an `--mode rpc` wrapper.)*

### Shell Pipelines, `make`, and Parallel Fan-Out (`xargs`)

Compose multi-step or fan-out workflows directly in POSIX shell or `Makefile` targets:

```sh
# Parallel per-file review with bounded concurrency (-P 3)
printf '%s\n' packages/cli/src/cli.ts packages/cli/src/bash.ts packages/cli/src/rpc.ts \
  | xargs -P 3 -I{} sh -c 'cat "$1" | aip -p -q --max-turns 1 "Review $1 for edge cases"' _ {}
```

## Custom Frontends (`--mode rpc`)

Treat `aip --mode rpc` as a headless LSP-style engine for editor plugins, web UIs, chat bots, or custom TUIs. `aip` owns model catalog resolution (`models.json`, `auth.json`), cross-vendor `cleaned()`, transient/empty retries, HTTP `400` transcript rollback, metering, XDG session persistence, and detached PGID subprocess cleanup; the frontend only reads and writes LF-delimited JSONL.

### Framing & Protocol Reference

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029` inside JSON strings).
- **Correlation:** Every command accepts an optional string `id` echoed on its `{"type":"response","id"?:...,"command":...,"ok":true,"data"?:...}` or `{"type":"response","id"?:...,"command"?:...,"ok":false,"error":...}` record.
- **Streaming lifecycle:** `prompt` and `resume` emit an immediate `ok: true` response ACK, followed by `run_start`, canonical `RunnerEvent`s, and a terminal `run_end`. Overlapping runs reject with `ok: false`.
- **Shutdown on `stdin` EOF:** Closing `stdin` triggers server shutdown and aborts any active run, so clients must keep `stdin` open until the terminal `run_end` arrives before closing it.

| Direction | Records |
| --- | --- |
| **Commands (`stdin`)** | `prompt` (`input: string \| (TextPart \| FilePart)[]`), `resume` (`callId`, `reply`), `cancel_pending`, `abort`, `get_state`, `get_messages`, `list_models`, `set_model` (`model`, process-scoped), `set_auto_approve` (`autoApprove`), `new_session`, `load_session` (`sessionId`), `list_sessions` |
| **Events (`stdout`)** | `run_start`, `turn_start`, `reasoning_delta`, `text_delta`, `tool_call`, `tool_start`, `tool_output`, `tool_done`, `approval_needed`, `notice` (`retry_transient`, `retry_empty`, `transcript_edited`, `transcript_reverted`), `turn_end`, `run_end` (`status: "done" \| "approval_needed" \| "aborted" \| "error"`, `stats`, plus `call` or `error`) |

## XDG Storage & Environment Isolation

| Path | Purpose |
| --- | --- |
| `~/.config/ai-patterns/auth.json` | Saved provider API keys (directory `0700`, file `0600`; env vars and `./.env` take precedence) |
| `~/.config/ai-patterns/settings.json` | Persisted interactive defaults (`defaultModel` selected in `/model`) |
| `~/.config/ai-patterns/models.json` | Provider/model overlay merged over `BUILTIN_CATALOG` ([Pluggable Model Catalogs](/patterns/model-catalog)) |
| `~/.local/share/ai-patterns/sessions/<cwd-slug>/*.json` | Per-working-directory `transcript.json` sessions (keeps target repositories clean) |

`aip` snapshots the host environment before loading `./.env` from `--cwd`, so project `.env` files can supply provider credentials without altering XDG config paths or leaking secrets/overrides into `bash` subprocesses (`cleanEnv`).

## Composition Boundaries & Building Your Own Harness

`stdin`/`stdout` composition stops at three clear boundaries:

1. **No mid-run message rewriting or auto-approved tool gating:** Inside a single `prompt`, `aip` loops internally until the run completes or pauses on `approval_needed`. While `--meter-cmd` runs after every tool turn (for telemetry, nudges, or side-effect logging) and the model itself can edit `$AIP_SESSION_FILE` via `bash`, external wrappers cannot transform `AnyMessage[]` or intercept auto-approved tool calls between consecutive tool turns.
2. **No diskless RPC session injection:** `load_session` loads `<sessionsDirForCwd>/<sessionId>.json` from the XDG sessions directory, so RPC wrappers round-trip filtered transcripts through `sessionFile` on disk rather than sending raw `AnyMessage[]` arrays over `stdin`.
3. **No drop-in widgets inside `aip`'s built-in TUI:** Custom TUI panes, modals, or chrome require building a frontend over `--mode rpc` or directly on `@ai-patterns/*`.

When your application crosses these boundaries—custom structured toolsets, non-file session stores (SQLite/Postgres), mid-turn message middleware, or custom UIs—build directly on the composable library packages instead of wrapping or forking `aip`:

- [`@ai-patterns/conversation`](/guide/) — Core `Provider` boundary, `AnyMessage[]`, `parseMessages()`, `stripForStorage()`, `restoreNative()`, and `cleaned()`.
- [`@ai-patterns/agent-loop`](/packages/agent-loop) — `agentWith()`, `Session`, `createThread()`, typed `tool()` / `resultTool()`, `capped()`, and `withPromptGuard()`.
- [`@ai-patterns/resilience`](/packages/resilience) — `pipe()`, `retryTransient()`, `retryEmpty()`, and `withRollback()`.
- [`@ai-patterns/catalog`](/packages/catalog) — `buildCatalog()`, `loadCatalogConfig()`, `defaultProtocols()`, and `createMeter()`.
- [Freehand Agent Harness](/patterns/freehand/) — Step-by-step walkthrough for assembling a custom CLI harness on those primitives.
