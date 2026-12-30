# Using `@ai-patterns/cli`

`@ai-patterns/cli` is a thin, Unix-friendly CLI (`aip`), interactive TUI, and JSONL RPC stdio server (`--mode rpc`) built on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, and `@ai-patterns/provider-*`.

## Running the CLI

```sh
npx @ai-patterns/cli
npx @ai-patterns/cli -p -q --model openai "summarize git status"
npx @ai-patterns/cli --mode rpc
```

- Requires **Node 24+** on **macOS or Linux** (on Windows, run inside **WSL**).
- Loads `.env` from `--cwd` (default `process.cwd()`) for provider credentials only (host env is snapshotted before `.env` so project `.env` files cannot poison XDG paths or `bash` subprocesses) and merges optional provider/model overrides from `~/.config/ai-patterns/models.json`.
- Stores per-directory transcripts in `~/.local/share/ai-patterns/sessions/<cwd-slug>/`, re-reads external/model disk edits with validation and HTTP 400 rollback, and exposes `AIP_SESSION_FILE` and `AIP_*` usage metadata env vars to `bash`.
- Customize prompts and per-turn model-facing metering out-of-band with `--system`, `--append-system`, `--meter`, `--meter-format`, and `--meter-cmd`. For Unix/stdio composition recipes (custom RPC approval policies, audit logs, external `transcript.json` filters, `PATH` tools, custom frontends, and composition boundaries), see https://shovon.github.io/ai-patterns/packages/cli.

## Building Your Own Harness

Do not treat `@ai-patterns/cli` as a configurable harness SDK. If you want custom tools, different approval policies, SQLite storage, or custom loops, build directly on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, `@ai-patterns/resilience`, and `@ai-patterns/catalog`—read `node_modules/@ai-patterns/conversation/AGENTS.md` first and see the Freehand walkthrough at https://shovon.github.io/ai-patterns/patterns/freehand/.
