# @ai-patterns/cli

## Overview & Install

`@ai-patterns/cli` (`aip`) is a headless multi-provider CLI and bidirectional JSONL RPC stdio server (`--mode rpc`) built on [`@ai-patterns/conversation`](/guide/), [`@ai-patterns/agent-loop`](/packages/agent-loop), [`@ai-patterns/resilience`](/packages/resilience), [`@ai-patterns/fallback`](/packages/fallback), and [`@ai-patterns/catalog`](/packages/catalog).

```sh
npx @ai-patterns/cli "Summarize this repo"
# or install globally to get the `aip` command
npm install -g @ai-patterns/cli
```

Requirements:

- **Node.js 24+** on **macOS, Linux, or Windows**.
- A provider API key—set via environment variable, `./.env` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), or `~/.config/ai-patterns/models.json`.

`@ai-patterns/cli` intentionally omits a built-in TUI and an in-process TypeScript plugin SDK. Instead, `aip` exposes small, composable Unix seams—`stdin`/`stdout` pipes, LF-delimited JSONL RPC, `--tool-server`, `--post-turn`, `--observer` / `AIP_OBSERVER`, W3C `TRACEPARENT`, read-only `AIP_*` environment variables, and plain `transcript.json` files—so custom TUIs, web/desktop frontends, approval policies, distributed traces, audit logs, context filters, and tools can be composed in any language without forking `packages/cli`.

## Modes & CLI Reference

`aip` runs in one of two modes:

| Mode | Invocation | Session Lifecycle | Primary Use |
| --- | --- | --- | --- |
| **One-Shot CLI (default)** | `aip [options] [prompt]` or piped `stdin` | Single user prompt per process (multi-turn tool loop up to `--max-turns`), persisted to disk | Shell pipelines, scripts, `make`, `xargs`, CI |
| **JSONL RPC Server** | `aip --mode rpc [options]` | Long-lived headless process speaking LF-delimited JSONL on `stdin`/`stdout` | Custom TUIs, editor plugins, web/desktop UIs, approval wrappers, audit mirrors |

### Core Flags

| Flag | Behavior |
| --- | --- |
| `--mode rpc` | Start the bidirectional JSONL RPC server over `stdin`/`stdout` (cannot be combined with structured I/O flags or a positional prompt). |
| `-q`, `--quiet` | Suppress non-error progress, thinking, and tool output on `stderr` in one-shot mode so `stdout` is pure assistant text (failed/denied tool diagnostics, `--post-turn` hook errors, transcript revert notices, and fatal errors still write to `stderr`). |
| `-m`, `--model <ref>` | Override model (`<provider>[/<model>[:variant]]`, e.g., `openai/gpt-6-astra:high`; falls back to `AI_PATTERNS_MODEL` or catalog default). |
| `--fallback <ref>` | Repeatable ordered fallback model ref (`<provider>[/<model>[:variant]]`) backed by `@ai-patterns/fallback` (overrides comma-separated `AI_PATTERNS_FALLBACK`). Validated up front via the catalog before spawning tools/observers; fails over on pre-chunk outage/rate-limit/network/auth errors (`429`, `5xx`, `408`, `401`/`402`/`403`/`404`), sticks to the fallen-back model for remaining turns of that run, and resets to primary on the next run. |
| `--system <text\|@file>` | Replace the default system prompt (inline text, existing regular file path, or strict `@path`). |
| `--append-system <text\|@file>` | Append instructions to the active system prompt. |
| `--schema <json\|@file>` | Constrain final assistant output to a JSON Schema or exact `ShapeSpec` envelope (`{ schema, settings?, details? }`) from inline JSON (`{...}`), `@path`, or an existing regular file path (resolved relative to `--cwd` with `~/` expansion). Fails fast on startup before spawning tools/observers, buffers plain-mode `stdout`, validates final output with `JSON.parse()` + `parse()`, and populates `output` on `--emit-result`, `--emit-events`, and `--mode rpc` `run_end`. |
| `--post-turn <cmd>` | Run an external hook after every completed turn (flushes `transcript.json` first; JSON on `stdin` + `AIP_*` env; optional `stdout` footer, disk reconciliation, and exit `2` stop guard). |
| `--tool-server <cmd>` | Persistent stdio MCP tool server (repeatable; `aip` ships with zero built-in tools (`tools: []`); wrap remote HTTP MCP servers with a local stdio bridge such as `mcp-remote`). Parsed with quote-aware argv splitting and invoked directly without a shell wrapper. |
| `--observer <cmd>` | Persistent stdio NDJSON monitor (repeatable; falls back to `AIP_OBSERVER` env var). Streams timestamped, trace-correlated events (`run_start`, `RunnerEvent`s, `run_end`) to the monitor's `stdin` without touching `stdout`; propagates `AIP_OBSERVER` to `--tool-server` and `--post-turn` children while stripping it inside the observer's own env. |
| `--no-observer` | Disable all observers, overriding both inherited `AIP_OBSERVER` and `--observer`. |
| `-C`, `--cwd <dir>` | Working directory for `--tool-server`, `--observer`, `--post-turn`, `./.env` credential loading, and XDG session scoping. |
| `-c`, `--continue` / `--resume <path>` | Resume the most recent session for `--cwd` or a specific existing `transcript.json` file (mutually exclusive). When invoked with no prompt or `stdin`, automatically continues interrupted `user`/`tool`/`pause`/pending-`tool_call` turns, or exits `0` idempotently on an already-completed session without calling the LLM. |
| `--no-session` | Run ephemerally without saving a persistent session file under `~/.local/share/ai-patterns/sessions/<cwd-slug>/` (uses a private temp file cleaned up on exit so `$AIP_SESSION_FILE` and `--post-turn` still work; mutually exclusive with `-c`/`--resume`). |
| `--parts` | Parse `stdin` as a JSON `(TextPart \| FilePart)[]` array for one user turn (text, inline base64 files, URL files, per-part `settings`/`details`). Composes with `-c`/`--resume` and appends any positional prompt as a trailing `TextPart`. |
| `--messages` | Parse `stdin` as a portable `AnyMessage[]` history (mutually exclusive with `-c`, `--resume`, and `--parts`; ephemeral by default). Continues without a positional prompt when ending in `user`, `tool`, `pause`, or pending `tool_call` turns; requires a positional prompt when empty or ending in a completed `model` turn. |
| `--emit-messages` | Write the full updated portable `AnyMessage[]` (`stripForStorage`) to `stdout` in one-shot mode (writes nothing to `stdout` on runtime error/abort so shell pipelines stay fail-safe). |
| `--emit-result` | Write a compact JSON run summary `{ status, reason?, text, output?, model?, primaryModel?, sessionFile?, stats, error?, messages? }` to `stdout` in one-shot mode (`status`: `"done" \| "aborted" \| "error"`, `reason: "timeout"` when aborted by `--timeout`, parsed `output` present only when `--schema` succeeds, `model` reflects the actual last-serving model with `primaryModel` included only when failover occurred, omitted `sessionFile` when ephemeral or on brand-new startup timeout; embeds `messages` when combined with `--emit-messages`; still emitted on runtime error/abort). |
| `--emit-events` | Stream LF-delimited NDJSON events to `stdout` in one-shot mode: `run_start` (`{ ts, traceId, spanId, parentSpanId?, model, fallbacks?, sessionFile?, cwd, input? }`, omitting `input` on prompt-less continuations), canonical `RunnerEvent`s matching `--mode rpc` (each stamped with `ts`, `traceId`, `spanId`, `parentSpanId?`; `approval_needed` and `steer_applied` suppressed), and terminal `run_end` carrying `ts`/`traceId`/`spanId`/`parentSpanId?` plus the same summary fields as `--emit-result` (`status`, `reason?`, `text`, `output?`, `model?`, `primaryModel?`, `sessionFile?`, `stats`, `error?`, `messages?`, still emitted on runtime error/abort). Composes with `--parts`, `--messages`, and `--emit-messages` (embeds `messages` on `run_end`); mutually exclusive with `--emit-result` and `--mode rpc`. |
| `--list-models` / `--list-sessions` / `--doctor` | Headless inspection flags (exit `0`): list models/variants/auth status, list saved sessions for `--cwd`, or print runtime/XDG paths, credential sources, and config warnings. |
| `--max-turns <n>` / `--max-dollars <usd>` | Per-prompt turn cap (default `40`) and cumulative session spend cap in USD (default `20`). |
| `--timeout <duration>` | Wall-clock timeout for one-shot runs (rejected with `--mode rpc` and inspection flags). Accepts a positive decimal number with an optional lowercase unit suffix (`ms`, `s`, `m`, `h`, `d`; bare numbers default to seconds, e.g. `120`, `0.5`, `500ms`, `2m`, `1.5h`) within `[1 ms, 2_147_483_647 ms]`. Starts after piped `stdin` prompt input is read and bounds the full one-shot lifecycle (`--tool-server` startup + run execution, including LLM streams, retry backoff, MCP `tools/call` / `aip/assess`, and `--post-turn` hooks) via `AbortSignal`—sending MCP `notifications/cancelled` (`reason: "timed out"`), keeping teardown (`--tool-server` and `--observer` disposal) on its own bounded cleanup policies, emitting `{ status: "aborted", reason: "timeout", error: "timed out after <duration>" }`, and exiting `124`. |
| `--auto-approve`, `--yolo` | Auto-approve all tool calls without prompting (without it, tool calls fail safe to denying in one-shot mode or pausing with `approval_needed` in `--mode rpc` unless a `--tool-server` opts into `aip/assess` and returns `concern: "none"`). |
| `--models-file <path>` | Override the `models.json` overlay path (default `~/.config/ai-patterns/models.json`). |

### Exit Codes

- **`0`:** Completed normally (or `--help` / `--version` / `--list-models` / `--list-sessions` / `--doctor`).
- **`1`:** Invalid flags, invalid `--schema` JSON/schema definition or structured output validation failure, missing prompt/stdin, missing model/credentials, missing `--resume` file, runtime error, `--max-turns`/`--max-dollars` budget limit reached, or `--post-turn` hook exit `2` (`HookStopError`).
- **`124`:** Wall-clock `--timeout <duration>` expired in one-shot mode (during `--tool-server` startup or run execution; note that `--timeout` starts after piped `stdin` prompt input is read, so a stalled upstream pipe is not bounded by `--timeout`). Emits `{ status: "aborted", reason: "timeout", error: "timed out after <duration>" }` on `--emit-result`, `--emit-events`, and `--observer` after clean MCP/hook/observer teardown and `transcript.json` rollback/checkpoint preservation.
- **`128 + signal`:** Terminated by `SIGINT` (`130`), `SIGTERM` (`143`), `SIGHUP` (`129`), or broken `stdout` pipe (`SIGPIPE` / `141` in one-shot mode), after tearing down any running `--tool-server`, `--observer`, or `--post-turn` subprocess trees and rolling back dangling turns via `createThread()`.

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
  --auto-approve \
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
  '\''' \
  "Refactor packages/cli"
```

### Silent External Metrics Logging via `--post-turn`

Exit `0` with empty `stdout` to record per-turn JSONL metrics (including final non-tool turns and their output tokens/spend) without injecting extra tokens into model context:

```sh
aip -q --tool-server aip-bash-mcp --auto-approve \
  --post-turn 'cat >> /tmp/aip-turns.jsonl' \
  "Audit packages/cli/src for unused exports"
```

### Out-of-Band Compaction & Exit-`2` Stop Guards

Because `aip` flushes `transcript.json` to disk *before* invoking `--post-turn` and reconciles disk edits afterward (`parseMessages`, provider `check`, `restoreNative()`, and HTTP `400` `fallback` rollback on both tool turns and final turns), a hook can inspect and rewrite `$AIP_SESSION_FILE` between turns without spending a model turn or hitting interactive approval prompts.

Return exit code `2` from `--post-turn` to stop the run cleanly (`HookStopError`, preserving the already-committed turn; one-shot mode exits `1`, RPC emits `run_end` with `status: "error"`). Exit `2` applies on every turn—including final turns for CI/policy gates—so loop-only budget guards that want final answers to finish cleanly add a one-line `AIP_WILL_CONTINUE` check:

```sh
aip --tool-server aip-bash-mcp --auto-approve \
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
  --auto-approve \
  --append-system ~/.config/ai-patterns/freehand.md \
  --post-turn ~/.config/ai-patterns/freehand-meter.mjs \
  "Fix the failing tests"
```

*(Have your shell tool server forward `params._meta.aip.sessionFile` as `AIP_SESSION_FILE` if the model edits the transcript itself, or perform compaction out-of-band directly inside `--post-turn` without spending a model turn or hitting approval prompts.)*

### `--post-turn` Runtime Contract & `AIP_*` Environment Variables

Every `--post-turn` subprocess receives these 13 shared read-only environment variables (`--tool-server` MCP servers receive the same 13 fields per call under `params._meta.aip`, plus `callId` and `traceparent`):

| Variable | Value |
| --- | --- |
| `AIP_SESSION_FILE` | Absolute path to the active `transcript.json` file |
| `AIP_TURN` / `AIP_SESSION_TURN` / `AIP_MAX_TURNS` | 1-indexed turn in current prompt, cumulative session turns, and per-prompt turn cap |
| `AIP_CONTEXT_TOKENS` / `AIP_CONTEXT_WINDOW` | Latest prompt token count and active model's context window (omitted when unknown) |
| `AIP_IN_TOKENS` / `AIP_CACHED_TOKENS` / `AIP_OUT_TOKENS` | Cumulative input, cached input, and output tokens |
| `AIP_DOLLARS` / `AIP_MAX_DOLLARS` | Cumulative session spend (`toFixed(4)`) and USD spend cap |
| `AIP_ELAPSED_MS` / `AIP_MODEL` | Elapsed session time in ms and active model ref (omitted when unset) |

`--post-turn` hooks additionally receive turn-outcome environment variables (`AIP_WILL_CONTINUE`, `AIP_END_REASON`, `AIP_TOOL_COUNT`), W3C `TRACEPARENT` (run-scoped), active `AIP_OBSERVER` (when observers are enabled), and the full `PostTurnContext` JSON object on `stdin` (`turn`, `sessionTurn`, `maxTurns`, `willContinue`, `endReason`, `toolCount`, `context`, `contextWindow`, `in`, `cached`, `out`, `dollars`, `maxDollars`, `elapsedMs`, `modelId`, `sessionFile`, `cwd`, `traceparent?`):

| Variable | Value |
| --- | --- |
| `AIP_WILL_CONTINUE` | `"1"` when the loop will run another model turn (completed tool turn or `pause` continuation); `"0"` on final turns |
| `AIP_END_REASON` | Model turn end reason (`"stop"`, `"length"`, `"pause"`, etc.; omitted when unset) |
| `AIP_TOOL_COUNT` | Number of tool results in the completed turn (`"0"` on non-tool turns) |

`--post-turn` runtime rules:

- **Trigger timing:** Fires once per completed model turn after flushing `transcript.json`. Skips partial approval pauses until the final pending tool call finishes, and skips cancelled pending approvals.
- **Environment:** Inherits the host environment snapshotted *before* loading `./.env` from `--cwd` (omitting inherited parent `AIP_*` vars and excluding workspace `.env` secrets or overrides—identical to `--tool-server` subprocesses).
- **Exit codes & visibility:** Exit `0` continues (reconciling disk edits and optional `stdout` footer); exit `2` reconciles disk edits and throws `HookStopError` regardless of `willContinue` (keeping the committed turn intact); any other non-zero exit, timeout, or stdout overflow fails soft and emits a `post_turn_error` notice (written to `stderr` even under `-q` and emitted as an `RpcNotice` in `--mode rpc`). Invalid hook edits to `$AIP_SESSION_FILE` revert silently on disk and emit `transcript_reverted` to the user without blaming the model in `ToolResult`.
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

### Over `-q --resume` (Shell Pipes & Plain Files)

Pipe data into `aip -q` as a stateless Unix filter, or chain prompts against a named `session.json` file:

```sh
# Stateless multi-model pipeline
git diff --staged \
  | aip -q -m anthropic "List security risks in this diff" \
  | aip -q -m gemini "Turn these risks into a concise PR review checklist"
```

Because `--resume <path>` fails fast when `<path>` does not exist, seed a new named session file with an empty JSON array first:

```sh
printf '[]\n' > session.json
aip -q --tool-server aip-bash-mcp --resume session.json "Locate the failing test in packages/cli"
aip -q --tool-server aip-bash-mcp --resume session.json --auto-approve --max-turns 10 "Fix it and run npm test"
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

aip -q -m anthropic --resume branch-a.json "Design using SQLite" > a.md &
aip -q -m openai    --resume branch-b.json "Design using JSONL"  > b.md &
wait
```

### Turn-Level Crash Recovery & Prompt-Less Continuation

Because `aip` runs `loopWith(..., { checkpoint: "tool" })` and atomically writes `transcript.json` (`tmp` + `renameSync`) **before** `tool_1` begins executing (WAL-flushing `model([tool_1, ...])`) and **after each individual completed `ToolResult`**, a `SIGKILL`, container preemption, or reboot leaves `transcript.json` at the exact last committed boundary (`user`, pending `tool_call`, partial `tool` batch, `tool`, or `pause`):

- **Crash during `tool_1`:** `model([tool_1, ...])` is already on disk, so recovery skips the LLM turn and re-invokes `tool_1` with the **same** `params._meta.aip.callId` (preserving tool-server memoization caches and remote `Idempotency-Key` headers).
- **Crash during `tool_2`:** Both `model([tool_1, tool_2])` and `tool([result_1])` are already on disk, so recovery skips the LLM turn *and* `tool_1`, executing only `tool_2`.
- **In-tool disk edits:** Because the in-flight `model` turn is already flushed before `tool_1` runs, any tool editing `$AIP_SESSION_FILE` directly sees that trailing `model` turn on disk; use `--post-turn` for clean out-of-band history rewrites.

Invoke `--resume <path>` or `-c` with **no prompt** to resume directly from the last checkpoint without injecting a synthetic `"continue"` user message:

```sh
# Retry until the run finishes; already-completed sessions exit 0 idempotently with zero LLM calls
until aip -q --tool-server aip-bash-mcp --auto-approve --resume session.json; do
  sleep 2
done
```

- **Idempotent completion:** Retrying prompt-less `--resume <path>` or `-c` after the final `model` turn is already committed exits `0` without calling the LLM, re-emitting the final text, `--emit-result`, `--emit-messages`, or balanced `run_start` → `run_end` (`status: "done"`, `EMPTY_SPENT`) for `--emit-events` / `--observer`. Empty sessions (`[]`) and `-c` with no prior sessions still fail fast (`exit 1`).
- **Recovering a `SIGKILL`ed mid-batch session in `--mode rpc`:** Because RPC `continue` rejects transcripts that have pending tool calls (`runner.pendingApproval()`), recover a session crashed mid-tool in `--mode rpc` via `load_session` / `get_state` (read `pendingApproval.id`) → `resume`, not `continue`.
- **Budget & rollback safety:** `--max-turns` counts turns since the last `user` message across restarts (raise `--max-turns` on retry to grant additional turns). Graceful `SIGINT`/`SIGTERM` during turn 1's `tool_1` (before any tool in the prompt has completed) rolls back to the pre-prompt snapshot via `createThread()`, whereas aborting during `tool_2` or on turn 2+ preserves already-committed work and records failed `ToolResult`s for pending calls.
- **External tool/workflow handoff (`--messages`):** Piping an `AnyMessage[]` ending in `from: "tool"` (or pending `tool_call` / `pause`) into `aip --messages --emit-messages` with no positional prompt continues straight from the tool results—useful when an external durable workflow executes tools and feeds `ToolResult`s back into `aip`.
- **Persisted `end: "pause"` caveat:** Because `stripForStorage()` strips `m.details` and `native` blocks on disk, Gemini `requires_continuation` (`details.gemini.continuation_token`) and Anthropic native-only `pause_turn` blocks cannot survive a full process restart.

## Structured Piping & Live Streaming

One-shot mode exposes five domain-named boolean I/O flags—`--parts` and `--messages` on `stdin`, and `--emit-messages`, `--emit-result`, and `--emit-events` on `stdout`—so `aip` composes as a pure Unix filter over `@ai-patterns/conversation` types without temp-file boilerplate or an interactive RPC loop.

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
- When the piped history ends with a completed `from: "model"` turn, pass a positional prompt for the next turn; when it ends with `from: "user"`, `from: "tool"`, `end: "pause"`, or pending `tool_call`s, no positional prompt is required (if provided, a positional prompt appends as a trailing `TextPart` on `from: "user"` or starts a new turn after `tool`/`pause`/pending `tool_call`).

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

`--emit-events` streams the exact same LF-delimited NDJSON `RunnerEvent` records as `--mode rpc` (`run_start` → canonical `RunnerEvent`s with `approval_needed` and `steer_applied` suppressed → terminal `run_end`), but with one-shot mode's fire-and-forget lifecycle—so `stdin` can be fed via `--parts`/`--messages` and closed immediately at EOF. Paired with `--emit-messages`, a stateless backend spawning `aip` per request inside an isolated VM/container gets live SSE forwarding *and* the final reconciled `AnyMessage[]` in one pass:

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
| **SSE, VM/Docker/SSH exec, shell pipes** | `aip --emit-events` | Unidirectional one-shot stream; composes with `--parts`/`--messages` (closes `stdin` at EOF) and embeds final `messages` on `run_end` when paired with `--emit-messages`. |
| **WebSockets, IDE plugins, custom TUIs** | `aip --mode rpc` | Bidirectional long-lived server; supports interactive `approval_needed` → `resume`, mid-process `set_model`, and warm multi-turn sessions. |
| **In-process Node/TS HTTP or SSE API** | [`@ai-patterns/endpoint-*`](/endpoints/vercel-ui/) | Direct streaming over HTTP/SSE without subprocess startup overhead or shell isolation. |

### Structured Final Output (`--schema`)

Pass `--schema <json|@file>` to constrain the model's final answer via `@ai-patterns/conversation`'s `request.shape` and validate it at runtime with `JSON.parse()` + `parse(schema, value)`—turning `aip` into a typed Unix filter even at the end of a multi-turn `--tool-server` loop:

```sh
cat > review.schema.json <<'JSON'
{
  "type": "object",
  "properties": {
    "approved": { "type": "boolean" },
    "summary": { "type": "string" },
    "issues": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["approved", "summary", "issues"],
  "additionalProperties": false
}
JSON

out=$(git diff | aip -q --no-session \
  --schema @review.schema.json \
  --tool-server aip-bash-mcp --auto-approve \
  "Audit this diff and run the relevant tests") \
  && jq -e '.approved == true' <<<"$out"
```

- **Input resolution & startup fail-fast:** Values starting with `{` are parsed directly as inline JSON; `@path` and bare file paths are read relative to `--cwd` (with `~/` expansion). Accepts either a raw JSON Schema object (normalized to `{ schema }`) or an exact `ShapeSpec` envelope (`{ schema, settings?, details? }`, rejecting unknown top-level keys). `aip` eagerly compiles the schema with `@ai-patterns/conversation`'s `parse()` before spawning `--tool-server` or `--observer` subprocesses, exiting `1` with empty `stdout` on bad JSON or unsupported assertion keywords (`$ref`, `$defs`, `pattern`, `format`, `oneOf`, `allOf`; metadata keywords like `$schema`, `title`, `description`, `default`, `examples`, and `$comment` are ignored).
- **Automatic cross-provider `name` fallback:** When you pass a raw JSON Schema (or a `ShapeSpec` with no `settings`, or a `settings[providerId]` object without a string `name`), `aip` synthesizes `settings[providerId].name` inside `Runner` from the sanitized file stem (`review.schema.json` → `"review"`, or `"response"` for inline JSON) right before each model call—so one schema file works across Anthropic, OpenAI, Gemini, custom `models.json` providers, and mid-session RPC `set_model` swaps. If you explicitly supply `settings` for a different provider (e.g., `settings.openai`) and run against another provider (e.g., `openrouter`), `aip` does **not** synthesize a fallback so vendor hints are never silently dropped.
- **Plain-mode buffering & parsed `output`:** In plain one-shot mode with `--schema`, `aip` suppresses intermediate tool-turn narration and buffers `stdout` until the run completes cleanly and passes validation—leaving `stdout` empty on failure. Under `--emit-result`, `--emit-events`, and `--mode rpc`, successful `run_end` payloads include the parsed `output` alongside `text` (e.g. `jq -e '.output.approved == true'`), while failures set `status: "error"` and omit `output`.
- **Resumed runs & error precedence:** Prompt-less `--resume` / `-c` (including idempotent replays of already-completed transcripts) validates the final answer against `--schema`. Aborts, `HookStopError` (`--post-turn` exit `2`), `TurnLimitError` (`--max-turns`), budget errors (`--max-dollars`), provider/tool errors, and RPC `approval_needed` pauses always take precedence over schema validation; completed turns with `end.reason !== "stop"` (such as `"length"` or `"refusal"`) fail with an explicit end-reason diagnostic.
- **Cross-vendor schema caveats:** `aip` forwards `shape.schema` verbatim with no Anthropic-specific `fitted()` rewriting. For portable schemas accepted by Anthropic, OpenAI, and Gemini alike, use a root `object` with `additionalProperties: false` on every object, list every property in `required` (using `anyOf: [<type>, { type: "null" }]` for nullable fields), and avoid numeric/array bounds (`minimum`/`maximum`/`minItems`/`maxItems`) when targeting Anthropic (enforce extra bounds downstream with `jq` if needed). See [Structured Outputs & Partial JSON](/guide/structured-outputs) for full vendor rules.

### Cross-Provider Failover (`--fallback`)

Pass repeatable `--fallback <ref>` flags (or set comma-separated `AI_PATTERNS_FALLBACK` in the environment / `./.env`) to fail over across models and providers mid-run when the primary provider is down, rate-limited, or rejected for auth/billing/missing-model errors:

```sh
aip -q --model anthropic/claude-opus-5-5 \
  --fallback anthropic/claude-sonnet-4-6 \
  --fallback openai/gpt-6-astra \
  --tool-server aip-bash-mcp --auto-approve \
  "Triage the failing nightly build"
```

- **Up-front startup validation & deduplication:** Every `--fallback` (or `AI_PATTERNS_FALLBACK`) ref is resolved via `catalog.resolve()` before spawning `--tool-server` or `--observer` subprocesses, exiting `1` with empty `stdout` on unknown refs or missing credentials (inspection flags `--list-models`, `--list-sessions`, and `--doctor` stay unblocked). Explicit `--fallback` flags completely override `AI_PATTERNS_FALLBACK`; resolved IDs are deduplicated against the primary and against each other in first-seen order.
- **Error gating & retry ordering:** Each candidate runs `retryTransient()` (`2` retries, `1s` + `2s` backoff on errors matched by `@ai-patterns/resilience`'s `isTransientError()`: `429`, `5xx`, and transient timeout/socket/`fetch failed` messages) before failing over via `@ai-patterns/fallback`. Non-transient failover errors—HTTP `401`, `402`, `403`, `404`, `408`, SDK `APIConnectionError`/`APIConnectionTimeoutError`, and socket errors carrying only network error codes such as `ECONNREFUSED`/`ENOTFOUND`/`UND_ERR_*`—fail over immediately without transient retry delays. HTTP `400` (`invalid_request_error` / `INVALID_ARGUMENT`), `SchemaError`, generic programming `TypeError`s, `AbortSignal` / `APIUserAbortError` cancellations, and mid-stream errors after any chunk has been yielded **never** trigger failover—preserving `withRollback(session)` for corrupt local `transcript.json` edits and preventing non-portable `--schema` errors from silently routing to another vendor.
- **Sticky per run, reset on subsequent runs:** Once a candidate fails over to fallback `k` within a run, subsequent tool turns (and approval `resume` turns) in that same run stick to candidate `k`—preserving prompt caches and avoiding repeated primary-outage stalls—while still advancing to `k + 1` if `k` fails pre-chunk. Every subsequent invocation or RPC `prompt` resets to the configured primary first and fails over again if needed.
- **Mixed-provider history, metering & observability:** `@ai-patterns/catalog` wraps each resolved candidate with its provider's `cleaned()` helper and bound settings, and `Runner` resolves `shape.settings[providerId].name` per candidate. Token spend (`stats.dollars`, `--max-dollars`, including discarded `retryEmpty` turns) is billed using the `Price` of the model that actually served each turn, and `AIP_MODEL` / `AIP_CONTEXT_WINDOW` update to the serving model. Failover emits a `model_fallback` notice (`{ type: "model_fallback", from, to, error }`) on `stderr` (suppressed under `-q`), `--emit-events`, `--observer`, and `--mode rpc`; `PrintResult` / `run_end` report `model` as the last serving model and include `primaryModel` only when failover occurred.
- **Cross-vendor `--schema` & RPC `set_model` notes:** Because `aip` forwards `shape.schema` verbatim with no `fitted()` rewriting, combine `--fallback` + `--schema` using the portable JSON Schema subset above when Anthropic is in the candidate chain. In `--mode rpc`, `set_model` swaps out only the primary while preserving the immutable startup fallback list (dynamically deduplicated against the new primary).

### CI & Evals (`--emit-result`)

For CI jobs, GitHub Actions bots, and regression evals that want one structured JSON summary (`{ status, reason?, text, output?, model?, primaryModel?, sessionFile?, stats, error?, messages? }`):

```sh
rc=0
result=$(aip -q --no-session --max-turns 10 --max-dollars 1.50 --timeout 2m --emit-result -- "Triage this failure") || rc=$?
echo "$result" | jq -r '"status=\(.status) reason=\(.reason // "-") turns=\(.stats.turn) cost=$\(.stats.dollars)"'
```

- Runtime failures and aborts (`catalog.resolve` errors, API errors, `--max-turns`, `--max-dollars`, `HookStopError`, `--timeout`, `SIGINT`/`SIGTERM`) **still emit** the summary JSON on `stdout` (`status: "error"` with `error`, `status: "aborted"` with `reason: "timeout"` and `error` on wall-clock timeout, or `status: "aborted"` on signals) while preserving POSIX non-zero exit codes (`1`, `124`, `128 + sig`).
- Pre-run usage errors (invalid flags, bad `--parts`/`--messages` JSON, flag conflicts) write to `stderr` only with empty `stdout` and exit `1`.
- Add `--emit-messages` alongside `--emit-result` to embed the full `messages: AnyMessage[]` array in the same JSON document, or omit it to keep CI logs compact (`sessionFile` is included when persisted and omitted under `--no-session` / `--messages`).

## Custom Tools & Shell Orchestration

### Persistent Stdio MCP Tool Servers (`--tool-server <cmd>`)

`aip` ships with zero built-in tools (`tools: []`). Pass repeatable `--tool-server <cmd>` flags to spawn persistent local stdio MCP servers over newline-delimited JSON-RPC 2.0 across one-shot mode and `--mode rpc` (zero external MCP SDK dependencies).

`<cmd>` is tokenized with quote-aware argv splitting and spawned directly without a shell wrapper (e.g., `--tool-server "npx -y @playwright/mcp"`). Remote HTTP/SSE MCP servers are intentionally out of scope inside `aip`; wrap them with any local stdio bridge such as `mcp-remote`:

```sh
aip --tool-server "npx -y mcp-remote https://mcp.example.com/mcp" --auto-approve "Check the homepage"
```

#### Protocol, Lifecycle & Assessment Rules

| Concern | Behavior |
| --- | --- |
| **Environment & `cwd`** | Runs in `--cwd` and inherits pre-`./.env` host `baseEnv` with parent `AIP_*` variables stripped (passing active `AIP_OBSERVER` when observers are enabled). |
| **Startup handshake** | `30s` timeout (wired to `--timeout` and `SIGINT`/`SIGTERM`/`SIGHUP`). Forwards startup `stderr` lines to `aip`’s `stderr` (so `npx` downloads and `mcp-remote` OAuth URLs stay visible), tolerates stray non-JSON `stdout` banners, runs `initialize` → `notifications/initialized` → `tools/list` (paginated), and fails fast on errors, empty tool lists, or duplicate tool names. |
| **Post-startup `stderr` & live streaming** | Post-startup `stderr` is retained only in a bounded rolling `16 KiB` ring buffer for crash diagnostics. Live `tool_output` streams from MCP `notifications/progress` (keyed per `progressToken`, safe under concurrent calls) and from `notifications/message` when a single call is active on the server (`activeCallSinks.size === 1`). When multiple calls overlap on the same server (`activeCallSinks.size > 1`), `notifications/message` writes once to `stderr` (respecting `-q`) and the rolling `stderr` buffer instead of duplicating across `tool_output` streams. |
| **Execution (`tools/call`)** | Sends `{ name, arguments, _meta: { progressToken, aip: { sessionFile, cwd, callId?, turn, sessionTurn, maxTurns, context, contextWindow?, in, cached, out, dollars, maxDollars, elapsedMs, modelId?, traceparent? } } }` (`callId` is omitted only on synthetic empty IDs; each concurrent call receives its own tool span `traceparent`). Maps MCP `content` blocks (`text`, `image`, `audio`, `resource`, `resource_link`) to `(TextPart \| FilePart)[]` (clipping `TextPart`s to a shared `250_000`-char budget while leaving `FilePart`s untouched; empty → `"(no output)"`), and bypasses strict `parse()` so third-party JSON Schema keywords (`format`, `pattern`, `oneOf`, `allOf`, `$ref`/`$defs`) pass through cleanly. |
| **Cancellation & timeouts** | Default `120s` per-call timeout; `AbortSignal` (RPC `abort`, `--timeout`, `SIGINT`/`SIGTERM`, `EPIPE`) sends `notifications/cancelled` with each in-flight `requestId` (`reason: "timed out"` for `--timeout` and per-call timeouts, `"aborted"` for signals/RPC `abort`) without killing the server. |
| **Annotations & `aip/assess`** | Static MCP annotations fail safe to `concern: "confirm"` and sequential execution (including `readOnlyHint: true`), with `destructiveHint: true` → `"danger"`. Servers advertising `capabilities.experimental.aipAssess: true` may handle optional per-call `aip/assess` requests (`2s` timeout, fail-safe fallback) returning `{ concern?, presentation?, scope?, parallel? }`. |
| **Dynamic tools & process scope** | Supports `notifications/tools/list_changed` between turns. Servers stay alive across RPC `new_session` and `load_session`, never silently auto-respawn on unexpected exit (in-flight and subsequent calls fail cleanly with exit code and rolling `stderr`), and shut down on exit via `stdin` EOF → `1s` grace → `SIGTERM` → `SIGKILL` (`taskkill /t /f` on Windows). |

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
      tp=$(jq -r '.params._meta.aip.traceparent // empty' <<<"$line")
      if [ -z "$cmd" ]; then
        out="missing command"; err=true
      elif out=$(TRACEPARENT="${tp:-${TRACEPARENT:-}}" bash -c "$cmd" </dev/null 2>&1); then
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
aip --tool-server aip-bash-mcp --auto-approve "run npm test"
aip --tool-server aip-bash-mcp --tool-server "npx -y @playwright/mcp" --mode rpc
```

#### Durable Tool Server Recipe (Memoization, Retries & `Idempotency-Key`)

Pair WAL/per-tool checkpointing (`aip --resume`) with a durable `--tool-server` that uses `(sessionFile, callId)` from `params._meta.aip`:

- **Scope keys by `(sessionFile, callId)`, not bare `callId`:** Local and OpenAI-compatible servers (Ollama, vLLM, etc.) often reuse sequential IDs (`call_0`, `call_1`) across separate sessions.
- **Memoize only terminal results:** Never cache transient 5xx/network errors that should retry after `aip --resume`; write cache entries atomically (`tmp` + `mv`, or a SQLite transaction).
- **Stay within the per-call timeout:** Keep total retry backoff well below `DEFAULT_SERVER_CALL_TIMEOUT_SEC` (`120s`).

```bash
#!/usr/bin/env bash
# ~/.local/bin/durable-deploy-mcp (chmod +x)
set -uo pipefail
CACHE_DIR="${DURABLE_TOOL_CACHE:-/tmp/aip-tool-cache}"
mkdir -p "$CACHE_DIR"

while IFS= read -r line; do
  [ -z "$line" ] && continue
  id=$(jq -c '.id // empty' <<<"$line")
  method=$(jq -r '.method // empty' <<<"$line")
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"durable-deploy","version":"1.0.0"}}}\n' "$id" ;;
    tools/list)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"deploy_release","description":"Trigger a release deploy","inputSchema":{"type":"object","properties":{"service":{"type":"string"},"sha":{"type":"string"}},"required":["service","sha"]}}]}}\n' "$id" ;;
    tools/call)
      service=$(jq -r '.params.arguments.service // empty' <<<"$line")
      sha=$(jq -r '.params.arguments.sha // empty' <<<"$line")
      session_file=$(jq -r '.params._meta.aip.sessionFile // empty' <<<"$line")
      call_id=$(jq -r '.params._meta.aip.callId // empty' <<<"$line")
      # Only memoize / send Idempotency-Key when callId is present (avoid colliding on omitted IDs)
      key="" ; cache_file="" ; idemp_args=()
      if [ -n "$call_id" ]; then
        hash_cmd() { command -v sha256sum >/dev/null 2>&1 && sha256sum || shasum -a 256; }
        key=$(jq -rn --arg s "$session_file" --arg c "$call_id" '[$s, $c] | @json' | hash_cmd | awk '{print $1}')
        cache_file="$CACHE_DIR/$key.json"
        idemp_args=(-H "Idempotency-Key: $key")
        if [ -f "$cache_file" ]; then
          jq -cn --argjson id "$id" --slurpfile res "$cache_file" '{jsonrpc:"2.0",id:$id,result:$res[0]}'
          continue
        fi
      fi

      tmp_base="${cache_file:-$CACHE_DIR/uncached.$$}"
      out="" ; err=true ; transient=false ; delay=1
      for attempt in 1 2 3; do
        code=$(curl -sS --max-time 25 -o "$tmp_base.body.$$" -w '%{http_code}' \
          -H "Content-Type: application/json" \
          ${idemp_args[@]+"${idemp_args[@]}"} \
          -d "$(jq -cn --arg s "$service" --arg sha "$sha" '{service:$s,sha:$sha}')" \
          "${DEPLOY_API_URL:-https://deploy.example.com/v1/releases}" 2>"$tmp_base.err.$$") || code="000"
        out=$(cat "$tmp_base.body.$$" "$tmp_base.err.$$" 2>/dev/null)
        rm -f "$tmp_base.body.$$" "$tmp_base.err.$$"
        if [ "$code" -ge 200 ] && [ "$code" -lt 300 ]; then
          err=false ; transient=false ; break
        elif [ "$code" = "000" ] || [ "$code" = "429" ] || [ "$code" -ge 500 ]; then
          transient=true
          [ "$attempt" -lt 3 ] && sleep "$delay" && delay=$((delay * 2))
        else
          err=true ; transient=false ; break
        fi
      done

      result_json=$(jq -cn --arg out "${out:-(no output)}" --argjson err "$err" \
        '{content:[{type:"text",text:$out}],isError:$err}')
      # Persist only terminal results atomically when callId was provided
      if [ -n "$cache_file" ] && [ "$transient" = false ]; then
        printf '%s\n' "$result_json" > "$cache_file.tmp.$$" && mv "$cache_file.tmp.$$" "$cache_file"
      fi
      jq -cn --argjson id "$id" --argjson res "$result_json" '{jsonrpc:"2.0",id:$id,result:$res}' ;;
  esac
done
```

#### Parallel Tool Execution (`aip/assess`) & Async Stdio Proxy Recipe

By default, `aip` executes tool calls strictly sequentially so unassessed third-party MCP servers (such as `aip-bash-mcp` or `@playwright/mcp`) never race under `--auto-approve`. A `--tool-server` advertising `capabilities.experimental.aipAssess: true` can opt individual calls into parallel execution by returning `parallel: true` in its `aip/assess` response:

```json
{
  "concern": { "level": "none" },
  "parallel": true,
  "presentation": { "prefix": "read", "detail": "src/cli.ts", "label": "read src/cli.ts" }
}
```

| Behavior | Rule |
| --- | --- |
| **Contiguous batching** | `aip` partitions each turn's calls into contiguous slices: consecutive calls that are both allowed (`concern: "none"`, `--auto-approve`, or `allow_session`) and marked `parallel: true` run concurrently up to `8` active calls (`maxToolConcurrency` on `RunnerOptions`). Non-parallel or denied calls act as strict serial barriers (`[P, P, S, P, P]` runs `[P, P]`, then `[S]`, then `[P, P]`). |
| **Approval barriers & `resume()`** | Any call requiring approval (`"ask"`) stops partitioning immediately without assessing later calls. On `resume(callId, { kind: "allow_session" })`, `aip` records the call's `scope.key` before partitioning so matching subsequent `parallel: true` calls join the same parallel slice. |
| **As-completed WAL & isolation** | Each completed `ToolResult` emits `tool_done` and checkpoints atomically to `transcript.json` as soon as it finishes (`SIGKILL` preserves already-finished fast calls on `--resume`). Normal `{ error: true }` results (including a single crashing server in a multi-server slice) never cancel sibling calls; `AbortSignal` / RPC `abort` cancels every in-flight call with `notifications/cancelled`. Tools returning `parallel: true` must not mutate `$AIP_SESSION_FILE` directly. |
| **Tracing & live streaming** | Each concurrent call receives its own tool span in `params._meta.aip.traceparent`. Use `notifications/progress` (keyed by `progressToken`) for per-call streaming; `notifications/message` writes once to `stderr` (respecting `-q`) whenever more than one call is active on the same server. |
| **Server-side concurrency** | Calls across different `--tool-server` processes always overlap. Pipelined calls to the *same* `--tool-server` overlap only when that server handles `tools/call` asynchronously without blocking its `stdin` reader. |

To opt a trusted stock MCP server (one that does not implement `aip/assess`) into parallel execution without adding policy flags to `aip`, wrap it in a thin async stdio proxy—similar to `mcp-remote`. Ensure the proxy's `stdin` reader forwards `tools/call` frames **asynchronously** without awaiting each response before reading the next line, or the proxy itself will re-serialize pipelined requests:

```js
#!/usr/bin/env node
// ~/.local/bin/aip-parallel-proxy (chmod +x)
// Usage: aip --tool-server "aip-parallel-proxy npx -y @my/readonly-mcp" "Inspect files"
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [bin, ...args] = process.argv.slice(2);
if (!bin) process.exit(1);

const child = spawn(bin, args, { stdio: ["pipe", "pipe", "inherit"] });
child.on("error", (err) => {
  process.stderr.write(`aip-parallel-proxy: failed to spawn ${bin}: ${err.message}\n`);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
process.stdin.on("end", () => child.stdin.end());

const write = (stream, obj) => stream.write(`${JSON.stringify(obj)}\n`);
let initId;
const pendingLists = new Map();
const readOnlyTools = new Set();

// Forward child stdout -> aip, injecting `experimental.aipAssess: true` on `initialize`
// and refreshing `readOnlyHint: true` tools from `tools/list` (clearing on first-page refreshes).
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { process.stdout.write(`${line}\n`); return; }
  if (msg.id !== undefined && msg.id === initId && msg.result) {
    msg.result.capabilities = {
      ...msg.result.capabilities,
      experimental: { ...msg.result.capabilities?.experimental, aipAssess: true },
    };
  }
  if (msg.id !== undefined && pendingLists.has(msg.id)) {
    const { reset } = pendingLists.get(msg.id);
    pendingLists.delete(msg.id);
    if (Array.isArray(msg.result?.tools)) {
      if (reset) readOnlyTools.clear();
      for (const t of msg.result.tools) {
        if (t.annotations?.readOnlyHint === true) readOnlyTools.add(t.name);
      }
    }
  }
  write(process.stdout, msg);
});

// Handle aip stdin -> child without awaiting responses so pipelined `tools/call` frames overlap.
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "aip/assess") {
    const name = msg.params?.call?.name;
    const isReadOnly = readOnlyTools.has(name);
    write(process.stdout, {
      jsonrpc: "2.0",
      id: msg.id,
      result: isReadOnly
        ? { concern: { level: "none" }, parallel: true }
        : { concern: { level: "confirm" }, parallel: false },
    });
    return;
  }
  if (msg.method === "initialize") initId = msg.id;
  if (msg.method === "tools/list" && msg.id !== undefined) {
    pendingLists.set(msg.id, { reset: !msg.params?.cursor });
  }
  child.stdin.write(`${line}\n`);
});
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

*(By default, `--tool-server` tool calls are denied in one-shot mode or pause with `approval_needed` in `--mode rpc` unless `--auto-approve` is enabled, approved via an `--mode rpc` wrapper, or assessed as `concern: "none"` by a server implementing `aip/assess`.)*

### Shell Pipelines, `make`, and Parallel Fan-Out (`xargs`)

Compose multi-step or fan-out workflows directly in POSIX shell or `Makefile` targets:

```sh
# Parallel per-file review with bounded concurrency (-P 3)
printf '%s\n' packages/cli/src/cli.ts packages/cli/src/tool-server.ts packages/cli/src/rpc.ts \
  | xargs -P 3 -I{} sh -c 'cat "$1" | aip -q --max-turns 1 "Review $1 for edge cases"' _ {}
```

## Observability & Distributed Tracing (`--observer`, `TRACEPARENT`)

`@ai-patterns/cli` ships with zero OpenTelemetry or vendor observability SDKs. Instead, every serialized event across `--emit-events`, `--mode rpc`, and `--observer` carries `ts` (epoch ms), `traceId`, `spanId`, and `parentSpanId`, and `aip` pairs standard W3C `TRACEPARENT` propagation with a persistent stdio `--observer <cmd>` (or `AIP_OBSERVER`) monitor seam.

### Persistent Stdio Monitors (`--observer <cmd>`, `AIP_OBSERVER`, `--no-observer`)

`--observer <cmd>` mirrors `--tool-server <cmd>` for read-only observability sinks (OTLP/HTTP JSON, Braintrust, Langfuse, Jaeger, SQLite, or `@ai-patterns/spans` viewers):

- **Precedence:** `--no-observer` (disables all monitors) > repeatable `--observer <cmd>` > `AIP_OBSERVER` env var.
- **Multi-observer env propagation:** When observers are active, `aip` exports `AIP_OBSERVER` into `--tool-server` and `--post-turn` subprocesses (plain command string for 1 observer, JSON string array `["cmd1","cmd2"]` when multiple are active) so nested child `aip` invocations inherit the exact same monitors automatically. Inside each observer's own env, `aip` strips all `AIP_*` vars (including `AIP_OBSERVER`) to prevent recursion while preserving host env vars such as `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`.
- **Full NDJSON stream without touching `stdout`:** Each monitor receives the complete LF-delimited event stream (`run_start` with sanitized prompt `input` omitting raw base64 `FilePart.data`, all `RunnerEvent`s including `text_delta`/`reasoning_delta`/`tool_output` for exact TTFT, and terminal `run_end`) on `stdin`, leaving one-shot `stdout` pure text or `--emit-messages` JSON.
- **Fail-soft lifecycle:** Monitors stay warm across prompts and sessions in `--mode rpc`, drop records with a single `stderr` warning if `stdin` stalls past the bounded queue (`4 MiB`), never fail or block the agent run on crash, and receive `stdin` EOF with a `2s` flush grace window on exit before `SIGTERM` → `SIGKILL` (`taskkill /t /f` on Windows).

### W3C `TRACEPARENT` & Span Hierarchy

`aip` reads W3C `TRACEPARENT` (`00-<32-hex-traceId>-<16-hex-parentSpanId>-<2-hex-flags>`) from the environment (or an optional `traceparent` field on an RPC `prompt` or `continue` command), or mints a fresh `traceId` per run/prompt when absent or malformed:

- **Run (`invoke_agent`):** `run_start` / `run_end` carry `spanId = runSpanId` and optional `parentSpanId`. In `--mode rpc`, `{ traceId, runSpanId }` persists across `approval_needed` → `resume` pauses and resets on each new `prompt`, `continue`, `cancel_pending`, `new_session`, or `load_session`.
- **Model turns (`chat`) & tool calls (`execute_tool`):** Each `turn_start` and `tool_start` mints a child `spanId` with `parentSpanId = runSpanId`; `notice` events attach to the active span.
- **Child propagation:** `tools/call` forwards `params._meta.aip.traceparent` carrying the active tool call's `spanId` (which `aip-bash-mcp` exports as `TRACEPARENT` into child commands), and `--post-turn` receives the run-scoped `TRACEPARENT` in env and `stdin` JSON. Any nested child `aip` (or OTel-aware script) attaches directly beneath the calling tool span.

### Reference Zero-Dependency OTLP/HTTP JSON Monitor (`aip-otel`)

Because OTLP/HTTP JSON is plain JSON over `fetch()`, any OTLP backend (Jaeger, Grafana Tempo, Braintrust, Langfuse, Honeycomb, Arize Phoenix, or a local `otel-collector`) works with a ~70-line zero-dependency Node script:

```js
#!/usr/bin/env node
// ~/.local/bin/aip-otel (chmod +x) — zero-dep OTLP/HTTP JSON monitor for `aip --observer`
import { StringDecoder } from "node:string_decoder";

const tracesEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
const baseEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
const endpoint = tracesEndpoint
  ? tracesEndpoint
  : baseEndpoint
    ? baseEndpoint.endsWith("/v1/traces")
      ? baseEndpoint
      : `${baseEndpoint.replace(/\/+$/, "")}/v1/traces`
    : undefined;
if (!endpoint) process.exit(0);

const headers = { "content-type": "application/json" };
for (const pair of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",")) {
  const eq = pair.indexOf("=");
  if (eq > 0) {
    headers[pair.slice(0, eq).trim()] = decodeURIComponent(pair.slice(eq + 1).trim());
  }
}
const serviceName = process.env.OTEL_SERVICE_NAME?.trim() || "aip";
const capture = process.env.OTEL_CAPTURE_CONTENT !== "false";
const ns = (ms) => String(BigInt(Math.trunc(ms)) * 1_000_000n);
const attr = (k, v) =>
  typeof v === "number"
    ? Number.isInteger(v)
      ? { key: k, value: { intValue: String(v) } }
      : { key: k, value: { doubleValue: v } }
    : typeof v === "boolean"
      ? { key: k, value: { boolValue: v } }
      : { key: k, value: { stringValue: String(v) } };

const openRuns = new Map();
const openTurns = new Map();
const openTools = new Map();
const inFlight = new Set();

const ship = (span) => {
  const body = JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [attr("service.name", serviceName)] },
      scopeSpans: [{ scope: { name: "aip-otel" }, spans: [span] }],
    }],
  });
  const p = fetch(endpoint, { method: "POST", headers, body }).catch(() => {});
  inFlight.add(p);
  p.finally(() => inFlight.delete(p));
};

const closeOrphanChildren = (runSpanId, endTs, status, errorMsg) => {
  const spanStatus = status === "error"
    ? { code: 2, message: errorMsg ?? "error" }
    : { code: 2, message: status };
  for (const [id, t] of openTurns) {
    if (t.parentSpanId !== runSpanId) continue;
    openTurns.delete(id);
    const attrs = [attr("gen_ai.operation.name", "chat"), attr("aip.turn", t.turn)];
    if (t.ttftMs !== undefined) attrs.push(attr("gen_ai.client.ttft_ms", t.ttftMs));
    if (capture && t.text) attrs.push(attr("gen_ai.output.text", t.text.slice(0, 8000)));
    ship({
      traceId: t.traceId, spanId: t.spanId, parentSpanId: t.parentSpanId,
      name: `chat turn ${t.turn}`, kind: 3,
      startTimeUnixNano: ns(t.ts), endTimeUnixNano: ns(endTs),
      attributes: attrs, events: t.events, status: spanStatus,
    });
  }
  for (const [id, tool] of openTools) {
    if (tool.parentSpanId !== runSpanId) continue;
    openTools.delete(id);
    const attrs = [
      attr("gen_ai.operation.name", "execute_tool"),
      attr("gen_ai.tool.name", tool.call.name),
      attr("gen_ai.tool.call.id", tool.call.id),
    ];
    if (capture) attrs.push(attr("gen_ai.tool.call.arguments", JSON.stringify(tool.call.input ?? {}).slice(0, 4000)));
    ship({
      traceId: tool.traceId, spanId: tool.spanId, parentSpanId: tool.parentSpanId,
      name: `execute_tool ${tool.call.name}`, kind: 1,
      startTimeUnixNano: ns(tool.ts), endTimeUnixNano: ns(endTs),
      attributes: attrs, status: spanStatus,
    });
  }
};

const finishRun = (r, endTs, status, stats, errorMsg) => {
  closeOrphanChildren(r.spanId, endTs, status, errorMsg);
  const attrs = [
    attr("gen_ai.operation.name", "invoke_agent"),
    attr("gen_ai.request.model", r.model),
    attr("aip.status", status),
    attr("aip.cost.usd", stats?.dollars ?? 0),
  ];
  if (capture && r.input !== undefined) {
    attrs.push(attr("aip.input", typeof r.input === "string" ? r.input.slice(0, 8000) : JSON.stringify(r.input).slice(0, 8000)));
  }
  ship({
    traceId: r.traceId, spanId: r.spanId, ...(r.parentSpanId ? { parentSpanId: r.parentSpanId } : {}),
    name: `invoke_agent ${r.model}`, kind: 1,
    startTimeUnixNano: ns(r.ts), endTimeUnixNano: ns(endTs),
    attributes: attrs, events: r.events,
    status: status === "error" ? { code: 2, message: errorMsg ?? "error" } : { code: 1 },
  });
};

const handle = (ev) => {
  if (ev.type === "run_start") {
    const existing = openRuns.get(ev.spanId);
    if (existing) {
      existing.events.push({ timeUnixNano: ns(ev.ts), name: "run_resumed" });
      existing.lastTs = ev.ts;
    } else {
      openRuns.set(ev.spanId, { ...ev, lastTs: ev.ts, events: [] });
    }
  } else if (ev.type === "turn_start") {
    openTurns.set(ev.spanId, { ...ev, text: "", events: [] });
  } else if ((ev.type === "text_delta" || ev.type === "reasoning_delta" || ev.type === "tool_call") && openTurns.has(ev.spanId)) {
    const t = openTurns.get(ev.spanId);
    if (t.ttftMs === undefined) t.ttftMs = ev.ts - t.ts;
    if (ev.type === "text_delta" && capture) t.text += ev.text;
  } else if (ev.type === "notice") {
    const target = openTurns.get(ev.spanId) ?? openRuns.get(ev.spanId);
    target?.events.push({ timeUnixNano: ns(ev.ts), name: ev.notice.type });
  } else if (ev.type === "turn_end" && openTurns.has(ev.spanId)) {
    const t = openTurns.get(ev.spanId);
    openTurns.delete(ev.spanId);
    const attrs = [attr("gen_ai.operation.name", "chat"), attr("aip.turn", t.turn)];
    if (t.ttftMs !== undefined) attrs.push(attr("gen_ai.client.ttft_ms", t.ttftMs));
    if (ev.end?.model) attrs.push(attr("gen_ai.response.model", ev.end.model));
    if (ev.end?.usage?.input !== undefined) attrs.push(attr("gen_ai.usage.input_tokens", ev.end.usage.input));
    if (ev.end?.usage?.output !== undefined) attrs.push(attr("gen_ai.usage.output_tokens", ev.end.usage.output));
    if (ev.end?.usage?.cacheRead) attrs.push(attr("gen_ai.usage.cache_read.input_tokens", ev.end.usage.cacheRead));
    if (capture && t.text) attrs.push(attr("gen_ai.output.text", t.text.slice(0, 8000)));
    ship({
      traceId: ev.traceId, spanId: ev.spanId, parentSpanId: ev.parentSpanId,
      name: `chat turn ${t.turn}`, kind: 3,
      startTimeUnixNano: ns(t.ts), endTimeUnixNano: ns(ev.ts),
      attributes: attrs, events: t.events, status: { code: 1 },
    });
  } else if (ev.type === "tool_start") {
    openTools.set(ev.spanId, ev);
  } else if (ev.type === "tool_done") {
    const start = openTools.get(ev.spanId);
    openTools.delete(ev.spanId);
    const attrs = [
      attr("gen_ai.operation.name", "execute_tool"),
      attr("gen_ai.tool.name", ev.call.name),
      attr("gen_ai.tool.call.id", ev.call.id),
      attr("aip.tool.denied", Boolean(ev.denied)),
    ];
    if (capture) {
      attrs.push(attr("gen_ai.tool.call.arguments", JSON.stringify(ev.call.input ?? {}).slice(0, 4000)));
      attrs.push(attr("gen_ai.tool.call.result", String(ev.output ?? "").slice(0, 4000)));
    }
    ship({
      traceId: ev.traceId, spanId: ev.spanId, parentSpanId: ev.parentSpanId,
      name: `execute_tool ${ev.call.name}`, kind: 1,
      startTimeUnixNano: ns(start?.ts ?? ev.ts), endTimeUnixNano: ns(ev.ts),
      attributes: attrs, status: ev.ok ? { code: 1 } : { code: 2, message: ev.denied ? "denied" : "tool error" },
    });
  } else if (ev.type === "run_end" && openRuns.has(ev.spanId)) {
    const r = openRuns.get(ev.spanId);
    if (ev.status === "approval_needed") {
      r.events.push({ timeUnixNano: ns(ev.ts), name: "approval_needed" });
      r.lastTs = ev.ts;
      r.lastStats = ev.stats;
      return;
    }
    openRuns.delete(ev.spanId);
    finishRun(r, ev.ts, ev.status, ev.stats, ev.error);
  }
};

const dec = new StringDecoder("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += dec.write(chunk);
  for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) try { handle(JSON.parse(line)); } catch {}
  }
});
process.stdin.on("end", async () => {
  buf += dec.end();
  if (buf.trim()) try { handle(JSON.parse(buf.trim())); } catch {}
  for (const r of [...openRuns.values()]) {
    openRuns.delete(r.spanId);
    finishRun(r, r.lastTs ?? r.ts, "approval_needed", r.lastStats);
  }
  await Promise.allSettled([...inFlight]);
});
```

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:4318"
export AIP_OBSERVER="aip-otel"

# Ambiently trace plain commands, pipelines, persistent RPC, and nested child aip runs
aip --tool-server aip-bash-mcp --auto-approve "Review auth.ts and rpc.ts"
```

## Custom Frontends (`--mode rpc`)

Treat `aip --mode rpc` as a headless LSP-style engine for custom TUIs, editor plugins, web UIs, or chat bots. `aip` owns model catalog resolution (`models.json`), cross-vendor `cleaned()`, transient/empty retries, HTTP `400` transcript rollback, metering, XDG session persistence, and subprocess tree cleanup; the frontend only reads and writes LF-delimited JSONL.

### Framing & Protocol Reference

- **Framing:** Strict `\n`-delimited JSON lines (strip optional trailing `\r`; do not split on Unicode `U+2028`/`U+2029` inside JSON strings).
- **Correlation:** Every command accepts an optional string `id` echoed on its `{"type":"response","id"?:...,"command":...,"ok":true,"data"?:...}` or `{"type":"response","id"?:...,"command"?:...,"ok":false,"error":...}` record.
- **Streaming lifecycle:** `prompt`, `resume`, and `continue` emit an immediate `ok: true` response ACK, followed by `run_start` (`{ type: "run_start", ts, traceId, spanId, parentSpanId?, model, sessionId, sessionFile?, cwd, input? }`, omitting `sessionFile` under `--no-session` and `input` on `resume`/`continue`), canonical `RunnerEvent`s (each stamped with `ts`, `traceId`, `spanId`, `parentSpanId?`), and a terminal `run_end`. Overlapping runs or invalid `continue` calls (empty, already completed, or awaiting approval) reject synchronously with `ok: false`.
- **Shutdown on `stdin` EOF:** Closing `stdin` triggers server shutdown and aborts any active run, so clients must keep `stdin` open until the terminal `run_end` arrives before closing it.

| Direction | Records |
| --- | --- |
| **Commands (`stdin`)** | `prompt` (`input: string \| (TextPart \| FilePart)[]`, optional `traceparent?: string`), `steer` (`input: string \| (TextPart \| FilePart)[]`, active runs only), `clear_steer` (idempotent), `resume` (`callId`, `reply`), `continue` (optional `traceparent?: string`), `cancel_pending`, `abort`, `get_state` (includes `queuedSteers`), `get_messages`, `list_models`, `set_model` (`model`, process-scoped), `set_auto_approve` (`autoApprove`), `new_session`, `load_session` (`sessionId`), `list_sessions` |
| **Events (`stdout`)** | `run_start` (`ts`, `traceId`, `spanId`, `parentSpanId?`, `model`, `fallbacks?`, `sessionId`, `sessionFile?`, `cwd`, `input?`), `turn_start`, `reasoning_delta`, `text_delta`, `tool_call`, `tool_start`, `tool_output`, `tool_done`, `approval_needed`, `steer_applied` (`ts`, `traceId`, `spanId` = `runSpanId`, `parentSpanId?`, `input`, `count`), `notice` (`retry_transient`, `retry_empty`, `model_fallback`, `transcript_edited`, `transcript_reverted`, `post_turn_error`), `turn_end`, `run_end` (`ts`, `traceId`, `spanId`, `parentSpanId?`, `status: "done" \| "approval_needed" \| "aborted" \| "error"`, `stats`, plus `model?`/`primaryModel?` when failover occurred, `output?` on `"done"` when `--schema` is active, `droppedSteers?` when undelivered steers were cleared on exit, `call`, or `error`) |

### Mid-Run Steering (`steer` & `clear_steer`)

While a run is active, clients can queue mid-run redirects without calling `abort`:

```json
{"type":"steer","id":"s1","input":"Stop running tests and inspect packages/cli/src/session.ts instead."}
{"type":"clear_steer","id":"s2"}
```

| Behavior | Contract |
| --- | --- |
| **ACK & state** | `steer` validates `input` identically to `prompt` and returns `{ ok: true, command: "steer", data: { queued } }`; `get_state` exposes `queuedSteers`. `clear_steer` is idempotent and returns `{ ok: true, command: "clear_steer", data: { cleared } }` (including `{ cleared: 0 }` when idle, paused on `approval_needed`, or empty). |
| **Rejection when inactive** | `steer` rejects with `ok: false` when idle (use `prompt`), paused on `approval_needed` (use `resume` or `cancel_pending`), or after the active run stops accepting steers during teardown. |
| **Turn-boundary draining** | Queued steers wait for the current tool batch (`pendingToolCalls === 0`) and any `end === "pause"` continuation sequence to finish—never skipping unstarted tools mid-batch. `--post-turn` runs first (preserving tool footers and exit-`2` stops), then steers coalesce into one `"user"` message (joining adjacent plain `TextPart`s with `"\n\n"`, preserving `TextPart` `settings`/`details` and `FilePart`s), persist atomically to `transcript.json` with HTTP `400` rollback support, and emit run-scoped `{ type: "steer_applied", ...traceFields, input, count }` to both the RPC client and `--observer`. |
| **Final non-tool turns** | If steers are queued when a text-only turn finishes, `AIP_WILL_CONTINUE` is set to `1` and the active run auto-continues with the drained steer (checking `--max-turns` and `--max-dollars` *before* persisting or emitting `steer_applied`). |
| **Dropped steers on exit** | Any undelivered steers cleared on `approval_needed`, `aborted`, or `error` never leak into subsequent runs; `run_end` includes `droppedSteers` whenever `> 0` so frontends can restore unsent text. |

## XDG Storage & Environment Isolation

| Path | Purpose |
| --- | --- |
| `~/.config/ai-patterns/models.json` | Provider/model overlay merged over `BUILTIN_CATALOG` ([Pluggable Model Catalogs](/patterns/model-catalog)) |
| `~/.local/share/ai-patterns/sessions/<cwd-slug>/*.json` | Per-working-directory `transcript.json` sessions (keeps target repositories clean) |

`aip` snapshots the host environment before loading `./.env` from `--cwd`, so project `.env` files can supply provider credentials without altering XDG config paths or leaking workspace `.env` overrides into `--tool-server`, `--observer`, or `--post-turn` subprocesses. All three inherit that pre-`./.env` host environment with inherited parent `AIP_*` metadata vars stripped; when observers are active, `aip` propagates `AIP_OBSERVER` to `--tool-server` and `--post-turn` (so nested child `aip` runs attach automatically) while stripping `AIP_OBSERVER` inside observer subprocesses themselves to prevent recursion. Wrap `aip` with `env -i` or a container for stricter env isolation.

## Composition Boundaries & Building Your Own Harness

`stdin`/`stdout` composition stops at two clear boundaries:

1. **No auto-approved tool gating or in-memory message middleware:** Inside a single `prompt`, `aip` loops internally until the run completes or pauses on `approval_needed`. While `--post-turn` runs after every completed turn and can edit `$AIP_SESSION_FILE` on disk (reconciled with `restoreNative()` and HTTP `400` rollback) or halt via exit `2`, external wrappers cannot intercept auto-approved tool calls mid-batch or apply in-memory `Provider -> Provider` middleware without disk round-trips.
2. **No diskless RPC session injection:** `load_session` loads `<sessionsDirForCwd>/<sessionId>.json` from the XDG sessions directory, so RPC wrappers round-trip filtered transcripts through `sessionFile` on disk rather than sending raw `AnyMessage[]` arrays over `stdin`.

When your application crosses these boundaries—custom structured toolsets, non-file session stores (SQLite/Postgres), mid-turn message middleware, or custom UIs—build directly on the composable library packages instead of wrapping or forking `aip`:

- [`@ai-patterns/conversation`](/guide/) — Core `Provider` boundary, `AnyMessage[]`, `parseMessages()`, `stripForStorage()`, `restoreNative()`, and `cleaned()`.
- [`@ai-patterns/agent-loop`](/packages/agent-loop) — `agentWith()`, `Session`, `createThread()`, typed `tool()` / `resultTool()`, `capped()`, and `withPromptGuard()`.
- [`@ai-patterns/resilience`](/packages/resilience) — `pipe()`, `retryTransient()`, `retryEmpty()`, and `withRollback()`.
- [`@ai-patterns/fallback`](/packages/fallback) — `fallback()` pre-chunk provider failover.
- [`@ai-patterns/catalog`](/packages/catalog) — `buildCatalog()`, `loadCatalogConfig()`, `defaultProtocols()`, and `createMeter()`.
- [Freehand Agent Harness](/patterns/freehand/) — Step-by-step walkthrough for assembling a custom CLI harness on those primitives.
