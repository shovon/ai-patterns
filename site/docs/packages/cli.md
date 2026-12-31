# @ai-patterns/cli

## Overview & Install

`@ai-patterns/cli` (`aip`) is a multi-provider terminal UI, headless print CLI (`-p`), and bidirectional JSONL RPC stdio server (`--mode rpc`) built on [`@ai-patterns/conversation`](/guide/), [`@ai-patterns/agent-loop`](/packages/agent-loop), [`@ai-patterns/resilience`](/packages/resilience), [`@ai-patterns/catalog`](/packages/catalog), and `@earendil-works/pi-tui`.

```sh
npx @ai-patterns/cli
# or install globally to get the `aip` command
npm install -g @ai-patterns/cli
```

Requirements:

- **Node.js 24+** on **macOS, Linux, or Windows**.
- A provider API key—set via environment variable or `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), or saved inside the TUI via `/model` or `/login` (`~/.config/ai-patterns/auth.json`, mode `0600`).

`@ai-patterns/cli` intentionally omits an in-process TypeScript plugin SDK. Instead, `aip` exposes small, composable Unix seams—`stdin`/`stdout` pipes, LF-delimited JSONL RPC, `--post-turn`, read-only `AIP_*` environment variables, and plain `transcript.json` files—so custom approval policies, audit logs, context filters, tools, and frontends can be composed in any language without forking `packages/cli`.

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
| `-q`, `--quiet` | Suppress non-error progress, thinking, and tool output on `stderr` in `-p` mode so `stdout` is pure assistant text (failed/denied tool diagnostics, `--post-turn` hook errors, transcript revert notices, and fatal errors still write to `stderr`). |
| `-m`, `--model <ref>` | Override model (`<provider>[/<model>[:variant]]`, e.g., `openai/gpt-6-astra:high`; falls back to `AI_PATTERNS_MODEL`, saved default, or catalog default). |
| `--system <text\|@file>` | Replace the default system prompt (inline text, existing regular file path, or strict `@path`). |
| `--append-system <text\|@file>` | Append instructions to the active system prompt. |
| `--post-turn <cmd>` | Run an external hook after every completed turn (flushes `transcript.json` first; JSON on `stdin` + `AIP_*` env; optional `stdout` footer, disk reconciliation, and exit `2` stop guard). |
| `--tool-server <cmd>` | Persistent stdio MCP tool server (repeatable; `aip` ships with zero built-in tools (`tools: []`); wrap remote HTTP MCP servers with a local stdio bridge such as `mcp-remote`). Parsed with quote-aware argv splitting and invoked directly without a shell wrapper. |
| `-C`, `--cwd <dir>` | Working directory for `--tool-server`, `--post-turn`, `./.env` credential loading, and XDG session scoping. |
| `-c`, `--continue` / `--resume <path>` | Resume the most recent session for `--cwd` or a specific existing `transcript.json` file (mutually exclusive). |
| `--no-session` | Run ephemerally without saving a persistent session file under `~/.local/share/ai-patterns/sessions/<cwd-slug>/` (uses a private temp file cleaned up on exit so `$AIP_SESSION_FILE` and `--post-turn` still work; mutually exclusive with `-c`/`--resume`). |
| `--parts` | Parse `stdin` as a JSON `(TextPart \| FilePart)[]` array for one user turn (text, inline base64 files, URL files, per-part `settings`/`details`). Composes with `-c`/`--resume` and appends any positional prompt as a trailing `TextPart`. |
| `--messages` | Parse `stdin` as a portable `AnyMessage[]` history (mutually exclusive with `-c`, `--resume`, and `--parts`; ephemeral by default). Accepts a trailing `user` message or a trailing `model` message plus a positional prompt. |
| `--emit-messages` | Write the full updated portable `AnyMessage[]` (`stripForStorage`) to `stdout` in `-p` mode (writes nothing to `stdout` on runtime error/abort so shell pipelines stay fail-safe). |
| `--emit-result` | Write a compact JSON run summary `{ status, text, model?, sessionFile?, stats, error?, messages? }` to `stdout` in `-p` mode (`status`: `"done" \| "aborted" \| "error"`, omitted `sessionFile` when ephemeral; embeds `messages` when combined with `--emit-messages`; still emitted on runtime error/abort). |
| `--emit-events` | Stream LF-delimited NDJSON events to `stdout` in `-p` mode: `run_start` (`{ model, sessionFile? }`), canonical `RunnerEvent`s matching `--mode rpc` (with `approval_needed` suppressed), and terminal `run_end` carrying the same summary fields as `--emit-result` (`status`, `text`, `model?`, `sessionFile?`, `stats`, `error?`, `messages?`, still emitted on runtime error/abort). Composes with `--parts`, `--messages`, and `--emit-messages` (embeds `messages` on `run_end`); mutually exclusive with `--emit-result` and `--mode rpc`. |
| `--list-models` / `--list-sessions` / `--doctor` | Headless inspection flags (exit `0`): list models/variants/auth status, list saved sessions for `--cwd`, or print runtime/XDG paths, credential sources, and config warnings. |
| `--max-turns <n>` / `--max-dollars <usd>` | Per-prompt turn cap (default `40`) and cumulative session spend cap in USD (default `20`). |
| `--auto-approve`, `--yolo` | Auto-approve all tool calls without prompting (without it, tool calls fail safe to prompting/denying unless a `--tool-server` opts into `aip/assess` and returns `concern: "none"`). |
| `--models-file <path>` | Override the `models.json` overlay path (default `~/.config/ai-patterns/models.json`). |

### Exit Codes

- **`0`:** Completed normally (or `--help` / `--version` / `--list-models` / `--list-sessions` / `--doctor`).
- **`1`:** Invalid flags, missing model/credentials, missing `--resume` file, runtime error, `--max-turns`/`--max-dollars` budget limit reached, or `--post-turn` hook exit `2` (`HookStopError`).
- **`128 + signal`:** Terminated by `SIGINT` (`130`), `SIGTERM` (`143`), `SIGHUP` (`129`), or broken `stdout` pipe (`SIGPIPE` / `141` in `-p`), after tearing down any running `--tool-server` or `--post-turn` subprocess trees and rolling back dangling turns via `withPromptGuard()`.

## Custom Approval Policies (`--mode rpc`)

Without `--auto-approve`, `aip --mode rpc` fails safe by pausing before tool calls (`approval_needed` followed by `run_end` with `status: "approval_needed"`), unless a `--tool-server` opts into `aip/assess` and returns `concern: "none"`. An outer wrapper can evaluate the pending call with any external policy engine (shell rules, Python, OPA, repository allowlists) and send `resume` back on `stdin`.

```js
// approve-policy.mjs — spawn `aip --mode rpc` with a shell tool server and custom policy
import { spawn } from "node:child_process";

const child = spawn(
  "aip",
  ["--mode", "rpc", "--tool-server", "aip-bash-mcp", "--model", "anthropic"],
  {
    stdio: ["pipe", "pipe", "inherit"],
  },
);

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

## Per-Turn Hooks, Telemetry, Compaction & Out-of-Band Prompts (`--post-turn`, `--append-system`, `AIP_*`)

`aip` ships with zero built-in tools (`tools: []`), starts with a neutral default system prompt (`cwd` only when no tools are attached), and leaves tool results clean by default. Combine `--tool-server`, `--system` / `--append-system`, and `--post-turn <cmd>` to compose tools, per-turn telemetry, logging, out-of-band compaction, and stop guards in any language.

### Dynamic Compaction Nudge via `--post-turn`

`--post-turn <cmd>` runs `<cmd>` via the platform shell (`shell: true` — `/bin/sh` on POSIX, `cmd.exe` on Windows; on Linux distributions where `/bin/sh` is `dash`, wrap bash-specific syntax such as `[[ ... ]]`, `<<<`, arrays, or `pipefail` in a `#!/usr/bin/env bash` script or explicit `bash -c ...`) after every completed model turn—tool turns (once all tool calls in the batch complete), non-tool final turns, and server-side `pause` turns—after flushing `transcript.json` to disk. It pipes `PostTurnContext` JSON onto `stdin` and exports `AIP_*` environment variables. When `willContinue` is `true` and the trailing message is a `tool` message, non-empty trimmed `stdout` is appended to the final `ToolResult`; otherwise nothing is injected.

```sh
aip \
  --tool-server aip-bash-mcp \
  --append-system ~/.config/ai-patterns/freehand.md \
  --post-turn 'node -e '\''
    const ctx = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (!ctx.willContinue) process.exit(0);
    const pct = ctx.contextWindow ? Math.round((ctx.context / ctx.contextWindow) * 100) : 0;
    const base = `[meter] turn ${ctx.turn}/${ctx.maxTurns} | ${pct}% ctx | $${ctx.dollars.toFixed(2)}`;
    if (pct >= 75) {
      console.log(`${base} — context >= 75%; prune bulky old tool outputs in $AIP_SESSION_FILE.`);
    } else {
      console.log(base);
    }
  '\'''
```

### Silent External Metrics Logging via `--post-turn`

Exit `0` with empty `stdout` to record per-turn JSONL metrics (including final non-tool turns and their output tokens/spend) without injecting extra tokens into model context:

```sh
aip -p -q --tool-server aip-bash-mcp --auto-approve \
  --post-turn 'cat >> /tmp/aip-turns.jsonl' \
  "Audit packages/cli/src for unused exports"
```

### Out-of-Band Compaction & Exit-`2` Stop Guards

Because `aip` flushes `transcript.json` to disk *before* invoking `--post-turn` and reconciles disk edits afterward (`parseMessages`, provider `check`, `restoreNative()`, and HTTP `400` `fallback` rollback on both tool turns and final turns), a hook can inspect and rewrite `$AIP_SESSION_FILE` between turns without spending a model turn or hitting interactive approval prompts.

Return exit code `2` from `--post-turn` to stop the run cleanly (`HookStopError`, preserving the already-committed turn; `-p` exits `1`, RPC emits `run_end` with `status: "error"`). Exit `2` applies on every turn—including final turns for CI/policy gates—so loop-only budget guards that want final answers to finish cleanly add a one-line `AIP_WILL_CONTINUE` check:

```sh
aip -p --tool-server aip-bash-mcp --auto-approve \
  --post-turn '[ "$AIP_WILL_CONTINUE" = 0 ] && exit 0; [ "$AIP_CONTEXT_TOKENS" -gt 150000 ] && { echo "context cap exceeded" >&2; exit 2; }; exit 0' \
  "Refactor packages/cli"
```

### Out-of-Band Freehand Self-Managed Memory

Because `aip` persists `transcript.json` as a live disk file—re-reading valid edits, restoring provider `native` signatures via `restoreNative()`, and rolling back invalid or HTTP `400` edits automatically—[Freehand's self-managed memory pattern](/patterns/freehand/) works purely as a prompt file plus a ~10-line `--post-turn` script:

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

```sh
aip \
  --tool-server aip-bash-mcp \
  --append-system ~/.config/ai-patterns/freehand.md \
  --post-turn ~/.config/ai-patterns/freehand-meter.mjs
```

*(Have your shell tool server forward `params._meta.aip.sessionFile` as `AIP_SESSION_FILE` if the model edits the transcript itself, or perform compaction out-of-band directly inside `--post-turn` without spending a model turn or hitting approval prompts.)*

### `--post-turn` Runtime Contract & `AIP_*` Environment Variables

Every `--post-turn` subprocess receives these 13 shared read-only environment variables (`--tool-server` MCP servers receive the same 13 fields per call under `params._meta.aip`):

| Variable | Value |
| --- | --- |
| `AIP_SESSION_FILE` | Absolute path to the active `transcript.json` file |
| `AIP_TURN` / `AIP_SESSION_TURN` / `AIP_MAX_TURNS` | 1-indexed turn in current prompt, cumulative session turns, and per-prompt turn cap |
| `AIP_CONTEXT_TOKENS` / `AIP_CONTEXT_WINDOW` | Latest prompt token count and active model's context window (omitted when unknown) |
| `AIP_IN_TOKENS` / `AIP_CACHED_TOKENS` / `AIP_OUT_TOKENS` | Cumulative input, cached input, and output tokens |
| `AIP_DOLLARS` / `AIP_MAX_DOLLARS` | Cumulative session spend (`toFixed(4)`) and USD spend cap |
| `AIP_ELAPSED_MS` / `AIP_MODEL` | Elapsed session time in ms and active model ref (omitted when unset) |

`--post-turn` hooks additionally receive three turn-outcome environment variables plus the full `PostTurnContext` JSON object on `stdin` (`turn`, `sessionTurn`, `maxTurns`, `willContinue`, `endReason`, `toolCount`, `context`, `contextWindow`, `in`, `cached`, `out`, `dollars`, `maxDollars`, `elapsedMs`, `modelId`, `sessionFile`, `cwd`):

| Variable | Value |
| --- | --- |
| `AIP_WILL_CONTINUE` | `"1"` when the loop will run another model turn (completed tool turn or `pause` continuation); `"0"` on final turns |
| `AIP_END_REASON` | Model turn end reason (`"stop"`, `"length"`, `"pause"`, etc.; omitted when unset) |
| `AIP_TOOL_COUNT` | Number of tool results in the completed turn (`"0"` on non-tool turns) |

`--post-turn` runtime rules:

- **Trigger timing:** Fires once per completed model turn after flushing `transcript.json`. Skips partial approval pauses until the final pending tool call finishes, and skips cancelled pending approvals.
- **Environment:** Inherits the host environment snapshotted *before* loading `./.env` from `--cwd` (omitting inherited parent `AIP_*` vars and excluding workspace `.env` secrets or overrides—identical to `--tool-server` subprocesses).
- **Exit codes & visibility:** Exit `0` continues (reconciling disk edits and optional `stdout` footer); exit `2` reconciles disk edits and throws `HookStopError` regardless of `willContinue` (keeping the committed turn intact); any other non-zero exit, timeout, or stdout overflow fails soft and emits a `post_turn_error` notice (written to `stderr` even under `-q`, rendered yellow in TUI, and emitted as an `RpcNotice` in `--mode rpc`). Invalid hook edits to `$AIP_SESSION_FILE` revert silently on disk and emit `transcript_reverted` to the user without blaming the model in `ToolResult`.
- **Resource caps & cancellation:** `5000 ms` timeout (with process-tree `SIGTERM` → `SIGKILL` teardown on POSIX or `taskkill /t /f` on Windows), `16 KiB` stdout cap (trimmed output truncated at `4096` characters), `4 KiB` stderr cap, and immediate process-tree teardown on `SIGINT`/`SIGTERM`/RPC `abort` (skipping reconciliation and suppressing `post_turn_error`).

## Lossless Audit Logs & External DB Mirrors (`--mode rpc`)

`transcript.json` holds the mutable context sent to the model. To keep an immutable audit trail, full TUI scrollback, or SQLite analytics mirror even when `transcript.json` is compacted or pruned, tap `aip --mode rpc`'s `stdout` stream externally.

### Append-Only `events.jsonl` Mirror

Because `aip --mode rpc` treats `stdin` EOF as a shutdown signal and aborts any in-flight run, keep `stdin` open until the terminal `run_end` event arrives before closing it (avoid piping a finite file directly via `< commands.jsonl`):

```js
// audit-mirror.mjs — stream every RPC record to events.jsonl until run_end
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

const audit = createWriteStream("events.jsonl", { flags: "a" });
const child = spawn(
  "aip",
  ["--mode", "rpc", "--tool-server", "aip-bash-mcp", "--auto-approve"],
  {
    stdio: ["pipe", "pipe", "inherit"],
  },
);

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
aip -p -q --tool-server aip-bash-mcp --resume session.json "Locate the failing test in packages/cli"
aip -p -q --tool-server aip-bash-mcp --resume session.json --auto-approve --max-turns 10 "Fix it and run npm test"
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

## Structured Piping & Live Streaming (`-p`)

Headless print mode exposes five domain-named boolean I/O flags—`--parts` and `--messages` on `stdin`, and `--emit-messages`, `--emit-result`, and `--emit-events` on `stdout`—so `aip` composes as a pure Unix filter over `@ai-patterns/conversation` types without temp-file boilerplate or an interactive RPC loop.

### Multi-Stage `AnyMessage[]` Chaining & Stateless Compaction

Pair `--emit-messages` with `--messages` to pass a full portable `AnyMessage[]` transcript (`stripForStorage`) directly from one `aip` process (or external compactor) into the next:

```sh
# Cross-vendor multi-stage history chain (catalog `cleaned()` runs automatically)
aip -q --no-session --emit-messages -m anthropic "Draft an architecture" \
  | my-compactor \
  | aip -q --messages --emit-messages -m openai "Critique this architecture" \
  | aip -q --messages -m gemini "Synthesize the final decision"
```

- `--messages` is **ephemeral by default** (backed by a temp file inside a private `0700` temp directory removed on exit, so `$AIP_SESSION_FILE` and `--post-turn` still work mid-run without cluttering `~/.local/share/ai-patterns/sessions/`).
- `--emit-messages` alone writes **nothing** to `stdout` on runtime error or abort, keeping downstream stages and atomic file updates fail-safe.
- When the piped history ends with a `from: "model"` turn, pass a positional prompt for the next turn; when it already ends with a `from: "user"` turn, no positional prompt is required (if provided, it appends as a trailing `TextPart`).

You can also drive an iterative bash-loop TUI with custom compaction over a single `history.json` file (write to a temp file and `mv` rather than redirecting straight into `history.json`, which truncates before reading, and pass `--` before `"$prompt"` so prompts starting with `-` are never parsed as flags):

```sh
set -o pipefail
printf '[]\n' > history.json
while IFS= read -r -p "> " prompt; do
  [ -n "$prompt" ] || continue
  if my-naive-compactor < history.json \
    | aip --messages --emit-messages -- "$prompt" \
    > history.tmp; then
    mv history.tmp history.json
    jq -r 'last.content[] | select(.type == "text") | .text' history.json
  else
    rm -f history.tmp
  fi
done
```

### Multimodal & Single-Turn Structured Input (`--parts`)

`--parts` parses `stdin` as `(TextPart | FilePart)[]`—supporting inline base64 files, URL-referenced files, and per-part `settings`/`details`—while keeping the positional CLI argument plain text (appended as a trailing `TextPart`). Unlike `--messages`, `--parts` composes cleanly with `-c` and `--resume`:

```sh
# Attach a local screenshot to an existing session (portable across macOS & Linux)
jq -n --arg data "$(base64 < shot.png | tr -d '\n')" \
  '[{type:"file", mediaType:"image/png", data:$data}]' \
  | aip -c --parts "Why is this button misaligned?"

# Or reference a remote file by URL via a here-string
aip --no-session --parts "Summarize this diagram" \
  <<< '[{"type":"file","mediaType":"image/png","url":"https://example.com/arch.png"}]'
```

To hand off **only** Stage 1's final reply parts (including any generated `FilePart`s) into Stage 2 without carrying Stage 1's intermediate tool history:

```sh
aip -q --no-session --emit-messages "Generate a diagram" \
  | jq '[last.content[] | select(.type == "text" or .type == "file")]' \
  | aip -c --parts "Check this against our spec"
```

### Peering Into a Running Stage Live + Final History Handoff

Because `--post-turn` hooks and model edits can compact or rewrite earlier messages mid-run, `aip` emits the reconciled `AnyMessage[]` once at the end rather than per turn. You still have three ways to watch Stage 1 live while handing its complete final history to Stage 2:

1. **Human-readable live logs + pure `AnyMessage[]` pipe** — omit `-q` on Stage 1 so live thinking, tool calls, tool output, and turn stats stream to `stderr` while `stdout` stays pure `AnyMessage[]`:

   ```sh
   aip --no-session --emit-messages -m anthropic "Step 1" \
     | aip --messages -m openai "Step 2"
   ```

2. **Structured NDJSON live viewer + full history handoff** — combine `--emit-events --emit-messages` with `tee` and `jq -se` (which fails fast if Stage 1 did not finish with `status == "done"`):

   ```sh
   aip -q --no-session --emit-events --emit-messages -m anthropic "Step 1" \
     | tee >(my-live-viewer) \
     | jq -se 'last | select(.status == "done") | .messages' \
     | aip --messages -m openai "Step 2"
   ```

3. **Full `AnyMessage[]` snapshot after every intermediate turn + final handoff** — attach `--post-turn` to Stage 1 while piping `--emit-messages` to Stage 2. Because `--post-turn` injects non-empty `stdout` into the trailing `ToolResult` on continuing turns (>16 KiB triggers `post_turn_error`) and captures/discards `stderr` on exit `0`, write observer snapshots out-of-band (e.g., to a file, FIFO, socket, or `/dev/tty`) and silence `stdout` with `>/dev/null`:

   ```sh
   aip -q --no-session \
     --post-turn 'my-turn-observer < "$AIP_SESSION_FILE" >/dev/null' \
     --emit-messages -m anthropic "Step 1" \
     | aip --messages -m openai "Step 2"
   ```

### One-Shot VM / SSE Streaming (`--emit-events`) vs. `--mode rpc`

`--emit-events` streams the exact same LF-delimited NDJSON `RunnerEvent` records as `--mode rpc` (`run_start` → canonical `RunnerEvent`s with `approval_needed` suppressed → terminal `run_end`), but with `-p`'s fire-and-forget lifecycle—so `stdin` can be fed via `--parts`/`--messages` and closed immediately at EOF. Paired with `--emit-messages`, a stateless backend spawning `aip` per request inside an isolated VM/container gets live SSE forwarding *and* the final reconciled `AnyMessage[]` in one pass:

```js
// One-shot SSE handler forwarding `aip --messages --auto-approve --emit-events --emit-messages`
import { spawn } from "node:child_process";

export async function handleChatRequest(_req, res, historyMessages, userPrompt, saveHistory) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });

  const child = spawn(
    "aip",
    ["-q", "--messages", "--auto-approve", "--emit-events", "--emit-messages", "--", userPrompt],
    { stdio: ["pipe", "pipe", "inherit"] },
  );

  // Tear down the model call and any active tool-server / --post-turn subprocesses if the HTTP client disconnects mid-stream
  res.on("close", () => {
    if (!res.writableEnded && !child.killed) child.kill("SIGTERM");
  });

  child.stdin.on("error", () => {}); // Ignore EPIPE if `aip` exits before reading stdin
  child.stdin.end(JSON.stringify(historyMessages));

  // Split strictly on `\n` (not `node:readline`, which splits on U+2028/U+2029 inside JSON strings)
  child.stdout.setEncoding("utf8");
  let buf = "";
  const handleLine = async (raw) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line.trim()) return;
    res.write(`data: ${line}\n\n`);
    const ev = JSON.parse(line);
    if (ev.type === "run_end" && ev.status === "done" && Array.isArray(ev.messages)) {
      await saveHistory(ev.messages);
    }
  };

  for await (const chunk of child.stdout) {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      await handleLine(line);
    }
  }
  if (buf.length > 0) await handleLine(buf);
  res.end();
}
```

If the downstream pipe closes early (e.g. `| head` or a dropped consumer), `aip` handles `EPIPE`, aborts the active run, tears down any active tool-server or `--post-turn` subprocess trees, and exits with `141` (`128 + SIGPIPE`).

| Transport / Use Case | Recommended Surface | Why |
| --- | --- | --- |
| **SSE, VM/Docker/SSH exec, shell pipes** | `aip --emit-events` (`-p`) | Unidirectional one-shot stream; composes with `--parts`/`--messages` (closes `stdin` at EOF) and embeds final `messages` on `run_end` when paired with `--emit-messages`. |
| **WebSockets, IDE plugins, custom TUIs** | `aip --mode rpc` | Bidirectional long-lived server; supports interactive `approval_needed` → `resume`, mid-process `set_model`, and warm multi-turn sessions. |
| **In-process Node/TS HTTP or SSE API** | [`@ai-patterns/endpoint-*`](/endpoints/vercel-ui/) | Direct streaming over HTTP/SSE without subprocess startup overhead or shell isolation. |

### CI & Evals (`--emit-result`)

For CI jobs, GitHub Actions bots, and regression evals that want one structured JSON summary (`{ status, text, model?, sessionFile?, stats, error?, messages? }`):

```sh
rc=0
result=$(aip -q --no-session --max-turns 10 --max-dollars 1.50 --emit-result -- "Triage this failure") || rc=$?
echo "$result" | jq -r '"status=\(.status) turns=\(.stats.turn) cost=$\(.stats.dollars)"'
```

- Runtime failures (`catalog.resolve` errors, API errors, `--max-turns`, `--max-dollars`, `HookStopError`, `SIGINT`/`SIGTERM`) **still emit** the summary JSON on `stdout` (`status: "error"` with `error`, or `status: "aborted"`) while preserving POSIX non-zero exit codes (`1`, `128 + sig`).
- Pre-run usage errors (invalid flags, bad `--parts`/`--messages` JSON, flag conflicts) write to `stderr` only with empty `stdout` and exit `1`.
- Add `--emit-messages` alongside `--emit-result` to embed the full `messages: AnyMessage[]` array in the same JSON document, or omit it to keep CI logs compact (`sessionFile` is included when persisted and omitted under `--no-session` / `--messages`).

## Custom Tools & Shell Orchestration

### Persistent Stdio MCP Tool Servers (`--tool-server <cmd>`)

`aip` ships with zero built-in tools (`tools: []`). Pass repeatable `--tool-server <cmd>` flags to spawn persistent local stdio MCP servers over newline-delimited JSON-RPC 2.0 across **TUI**, **`-p`**, and **`--mode rpc`** (zero external MCP SDK dependencies).

`<cmd>` is tokenized with quote-aware argv splitting and spawned directly without a shell wrapper (e.g., `--tool-server "npx -y @playwright/mcp"`). Remote HTTP/SSE MCP servers are intentionally out of scope inside `aip`; wrap them with any local stdio bridge such as `mcp-remote`:

```sh
aip --tool-server "npx -y mcp-remote https://mcp.example.com/mcp"
```

#### Protocol, Lifecycle & Assessment Rules

| Concern | Behavior |
| --- | --- |
| **Environment & `cwd`** | Runs in `--cwd` and inherits pre-`./.env` host `baseEnv` with parent `AIP_*` variables stripped. |
| **Startup handshake** | `30s` timeout (wired to `SIGINT`/`SIGTERM`/`SIGHUP`). Forwards startup `stderr` lines to `aip`’s `stderr` (so `npx` downloads and `mcp-remote` OAuth URLs stay visible), tolerates stray non-JSON `stdout` banners, runs `initialize` → `notifications/initialized` → `tools/list` (paginated), and fails fast on errors, empty tool lists, or duplicate tool names. |
| **Post-startup `stderr` & live streaming** | Post-startup `stderr` is retained only in a bounded rolling `16 KiB` ring buffer for crash diagnostics. Live `tool_output` streams exclusively from MCP `notifications/progress` and `notifications/message`. |
| **Execution (`tools/call`)** | Sends `{ name, arguments, _meta: { progressToken, aip: { sessionFile, cwd, turn, sessionTurn, maxTurns, context, contextWindow?, in, cached, out, dollars, maxDollars, elapsedMs, modelId? } } }`. Maps MCP `content` blocks (`text`, `image`, `audio`, `resource`, `resource_link`) to `(TextPart \| FilePart)[]` (clipping `TextPart`s to a shared `250_000`-char budget while leaving `FilePart`s untouched; empty → `"(no output)"`), and bypasses strict `parse()` so third-party JSON Schema keywords (`format`, `pattern`, `oneOf`, `allOf`, `$ref`/`$defs`) pass through cleanly. |
| **Cancellation & timeouts** | Default `120s` per-call timeout; `AbortSignal` (`Esc`, `SIGINT`/`SIGTERM`, `EPIPE`) sends `notifications/cancelled` with the in-flight `requestId` without killing the server. |
| **Annotations & `aip/assess`** | Static MCP annotations fail safe to `"confirm"` (including `readOnlyHint: true`), with `destructiveHint: true` → `"danger"`. Servers advertising `capabilities.experimental.aipAssess: true` may handle optional per-call `aip/assess` requests (`2s` timeout, fail-safe fallback). |
| **Dynamic tools & process scope** | Supports `notifications/tools/list_changed` between turns. Servers stay alive across TUI `/new` and `/resume` (and RPC `new_session` / `load_session`), never silently auto-respawn on unexpected exit (in-flight and subsequent calls fail cleanly with exit code and rolling `stderr`), and shut down on exit via `stdin` EOF → `1s` grace → `SIGTERM` → `SIGKILL` (`taskkill /t /f` on Windows). |

#### Reference Zero-SDK `bash` MCP Server (`aip-bash-mcp`)

Writing a custom stdio MCP server requires no SDK—here is a ~18-line pure Bash + `jq` server (works on macOS Bash 3.2 and Linux):

```bash
#!/usr/bin/env bash
# ~/.local/bin/aip-bash-mcp (chmod +x)
while IFS= read -r line; do
  [ -z "$line" ] && continue
  id=$(jq -c '.id // empty' <<<"$line")
  method=$(jq -r '.method // empty' <<<"$line")
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"bash","version":"1.0.0"}}}\n' "$id" ;;
    tools/list)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"bash","description":"Run a bash command","inputSchema":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}]}}\n' "$id" ;;
    tools/call)
      cmd=$(jq -r '.params.arguments.command // empty' <<<"$line")
      if [ -z "$cmd" ]; then
        out="missing command"; err=true
      elif out=$(bash -c "$cmd" </dev/null 2>&1); then
        err=false
      else
        err=true
      fi
      jq -cn --argjson id "$id" --arg out "${out:-(no output)}" --argjson err "$err" \
        '{jsonrpc:"2.0",id:$id,result:{content:[{type:"text",text:$out}],isError:$err}}' ;;
  esac
done
```

```sh
aip --tool-server aip-bash-mcp
aip --tool-server aip-bash-mcp --tool-server "npx -y @playwright/mcp"
aip -p --tool-server aip-bash-mcp --auto-approve "run npm test"
```

### Adding Tools on `PATH` (with a Shell Tool Server)

When you attach a shell tool server such as `aip-bash-mcp`, extra command-line tools require zero additional MCP registration. Place small, self-documenting executables on `PATH` with `--help`, standard exit codes, and `stdin`/`stdout` I/O, and mention them in `--append-system`:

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

*(By default, `--tool-server` tool calls prompt for approval unless `--auto-approve` is enabled, approved via an `--mode rpc` wrapper, or assessed as `concern: "none"` by a server implementing `aip/assess`.)*

### Shell Pipelines, `make`, and Parallel Fan-Out (`xargs`)

Compose multi-step or fan-out workflows directly in POSIX shell or `Makefile` targets:

```sh
# Parallel per-file review with bounded concurrency (-P 3)
printf '%s\n' packages/cli/src/cli.ts packages/cli/src/tool-server.ts packages/cli/src/rpc.ts \
  | xargs -P 3 -I{} sh -c 'cat "$1" | aip -p -q --max-turns 1 "Review $1 for edge cases"' _ {}
```

## Custom Frontends (`--mode rpc`)

Treat `aip --mode rpc` as a headless LSP-style engine for editor plugins, web UIs, chat bots, or custom TUIs. `aip` owns model catalog resolution (`models.json`, `auth.json`), cross-vendor `cleaned()`, transient/empty retries, HTTP `400` transcript rollback, metering, XDG session persistence, and subprocess tree cleanup; the frontend only reads and writes LF-delimited JSONL.

### Framing & Protocol Reference

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029` inside JSON strings).
- **Correlation:** Every command accepts an optional string `id` echoed on its `{"type":"response","id"?:...,"command":...,"ok":true,"data"?:...}` or `{"type":"response","id"?:...,"command"?:...,"ok":false,"error":...}` record.
- **Streaming lifecycle:** `prompt` and `resume` emit an immediate `ok: true` response ACK, followed by `run_start`, canonical `RunnerEvent`s, and a terminal `run_end`. Overlapping runs reject with `ok: false`.
- **Shutdown on `stdin` EOF:** Closing `stdin` triggers server shutdown and aborts any active run, so clients must keep `stdin` open until the terminal `run_end` arrives before closing it.

| Direction | Records |
| --- | --- |
| **Commands (`stdin`)** | `prompt` (`input: string \| (TextPart \| FilePart)[]`), `resume` (`callId`, `reply`), `cancel_pending`, `abort`, `get_state`, `get_messages`, `list_models`, `set_model` (`model`, process-scoped), `set_auto_approve` (`autoApprove`), `new_session`, `load_session` (`sessionId`), `list_sessions` |
| **Events (`stdout`)** | `run_start`, `turn_start`, `reasoning_delta`, `text_delta`, `tool_call`, `tool_start`, `tool_output`, `tool_done`, `approval_needed`, `notice` (`retry_transient`, `retry_empty`, `transcript_edited`, `transcript_reverted`, `post_turn_error`), `turn_end`, `run_end` (`status: "done" \| "approval_needed" \| "aborted" \| "error"`, `stats`, plus `call` or `error`) |

## XDG Storage & Environment Isolation

| Path | Purpose |
| --- | --- |
| `~/.config/ai-patterns/auth.json` | Saved provider API keys (directory `0700`, file `0600`; env vars and `./.env` take precedence) |
| `~/.config/ai-patterns/settings.json` | Persisted interactive defaults (`defaultModel` selected in `/model`) |
| `~/.config/ai-patterns/models.json` | Provider/model overlay merged over `BUILTIN_CATALOG` ([Pluggable Model Catalogs](/patterns/model-catalog)) |
| `~/.local/share/ai-patterns/sessions/<cwd-slug>/*.json` | Per-working-directory `transcript.json` sessions (keeps target repositories clean) |
| `~/.local/share/ai-patterns/history.json` | Persistent TUI Up-arrow prompt input history (`0600`) |

`aip` snapshots the host environment before loading `./.env` from `--cwd`, so project `.env` files can supply provider credentials without altering XDG config paths or leaking workspace `.env` overrides into `--tool-server` or `--post-turn` subprocesses. Both inherit that pre-`./.env` host environment directly with any inherited parent `AIP_*` metadata vars stripped (matching standard Unix process inheritance; save LLM keys via `/login` into `~/.config/ai-patterns/auth.json` if you prefer not to export them in your shell, or wrap `aip` with `env -i` / a container for stricter env isolation).

## Composition Boundaries & Building Your Own Harness

`stdin`/`stdout` composition stops at three clear boundaries:

1. **No auto-approved tool gating or in-memory message middleware:** Inside a single `prompt`, `aip` loops internally until the run completes or pauses on `approval_needed`. While `--post-turn` runs after every completed turn and can edit `$AIP_SESSION_FILE` on disk (reconciled with `restoreNative()` and HTTP `400` rollback) or halt via exit `2`, external wrappers cannot intercept auto-approved tool calls mid-batch or apply in-memory `Provider -> Provider` middleware without disk round-trips.
2. **No diskless RPC session injection:** `load_session` loads `<sessionsDirForCwd>/<sessionId>.json` from the XDG sessions directory, so RPC wrappers round-trip filtered transcripts through `sessionFile` on disk rather than sending raw `AnyMessage[]` arrays over `stdin`.
3. **No drop-in widgets inside `aip`'s built-in TUI:** Custom TUI panes, modals, or chrome require building a frontend over `--mode rpc` or directly on `@ai-patterns/*`.

When your application crosses these boundaries—custom structured toolsets, non-file session stores (SQLite/Postgres), mid-turn message middleware, or custom UIs—build directly on the composable library packages instead of wrapping or forking `aip`:

- [`@ai-patterns/conversation`](/guide/) — Core `Provider` boundary, `AnyMessage[]`, `parseMessages()`, `stripForStorage()`, `restoreNative()`, and `cleaned()`.
- [`@ai-patterns/agent-loop`](/packages/agent-loop) — `agentWith()`, `Session`, `createThread()`, typed `tool()` / `resultTool()`, `capped()`, and `withPromptGuard()`.
- [`@ai-patterns/resilience`](/packages/resilience) — `pipe()`, `retryTransient()`, `retryEmpty()`, and `withRollback()`.
- [`@ai-patterns/catalog`](/packages/catalog) — `buildCatalog()`, `loadCatalogConfig()`, `defaultProtocols()`, and `createMeter()`.
- [Freehand Agent Harness](/patterns/freehand/) — Step-by-step walkthrough for assembling a custom CLI harness on those primitives.
