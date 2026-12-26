# Using `@ai-patterns/freehand`

`@ai-patterns/freehand` is a thin CLI, interactive TUI, and JSONL RPC stdio server (`--mode rpc`) wrapping the Freehand harness on `@ai-patterns/conversation`, `@ai-patterns/agent-loop`, and `@ai-patterns/provider-*`.

## Running the CLI

```sh
npx @ai-patterns/freehand
npx @ai-patterns/freehand -p --model openai "summarize git status"
npx @ai-patterns/freehand --mode rpc
```

- Requires **Node 24+** on **macOS or Linux** (on Windows, run inside **WSL**).
- Loads `.env` from the current working directory (`process.cwd()`) and merges optional provider/model overrides from `~/.config/freehand/models.json`.
- Stores per-directory transcripts in `~/.local/share/freehand/sessions/<cwd-slug>/`.

## Building Your Own Harness

Do not treat `@ai-patterns/freehand` as a configurable harness SDK. If you want custom tools, different approval policies, SQLite storage, or custom loops, build directly on `@ai-patterns/conversation` and `@ai-patterns/agent-loop`—read `node_modules/@ai-patterns/conversation/AGENTS.md` first and see the Freehand walkthrough at https://shovon.github.io/ai-patterns/patterns/freehand/.
