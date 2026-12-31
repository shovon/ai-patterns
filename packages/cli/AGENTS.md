# Using `@ai-patterns/cli`

`@ai-patterns/cli` is a headless, Unix-friendly multi-provider CLI (`aip`) and bidirectional JSONL RPC stdio server (`--mode rpc`) built on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, and `@ai-patterns/provider-*`.

## Running the CLI

```sh
git status | npx @ai-patterns/cli -q --model openai "summarize git status"
npx @ai-patterns/cli --tool-server aip-bash-mcp -q --auto-approve "run npm test"
npx @ai-patterns/cli --mode rpc
```

- Requires **Node 24+** on **macOS, Linux, or Windows**.
- Ships with **zero built-in tools** (`tools: []` by default) and **no built-in TUI**; attach external tools via repeatable `--tool-server <cmd>` (persistent local stdio MCP servers) and build interactive UIs or approval wrappers on `--mode rpc`.
- Loads `.env` from `--cwd` (default `process.cwd()`) for provider credentials only (host env is snapshotted before `.env` so project `.env` files cannot poison XDG paths or `--tool-server`/`--post-turn` subprocesses) and merges optional provider/model overrides from `~/.config/ai-patterns/models.json`.
- Stores per-directory transcripts in `~/.local/share/ai-patterns/sessions/<cwd-slug>/`, re-reads external/model disk edits with validation and HTTP 400 rollback, and exposes session/usage metadata (plus W3C `TRACEPARENT`) via `params._meta.aip` (`--tool-server`) and `AIP_*` env vars (`--post-turn`).
- Customize prompts, out-of-band telemetry/tracing, compaction, or stop guards with `--system`, `--append-system`, `--post-turn <cmd>`, and `--observer <cmd>` (or `AIP_OBSERVER`, disabled with `--no-observer`). For Unix/stdio composition recipes (custom RPC approval policies, zero-dep OTLP/HTTP JSON `aip-otel` monitor, audit logs, external `transcript.json` filters, `PATH` tools, custom frontends, and composition boundaries), see https://shovon.github.io/ai-patterns/packages/cli.

## Building Your Own Harness

Do not treat `@ai-patterns/cli` as a configurable harness SDK. If you want custom tools, different approval policies, SQLite storage, or custom loops, build directly on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, and `@ai-patterns/catalog`—read `node_modules/@ai-patterns/conversation/AGENTS.md` first and see the Freehand walkthrough at https://shovon.github.io/ai-patterns/patterns/freehand/.
