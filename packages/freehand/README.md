# @ai-patterns/freehand (Deprecated)

`@ai-patterns/freehand` has been renamed to [`@ai-patterns/cli`](https://www.npmjs.com/package/@ai-patterns/cli).

This release is a thin forwarding shim that prints a deprecation notice to `stderr` and delegates directly to `@ai-patterns/cli`.

## Migrate

```sh
npx @ai-patterns/cli "Summarize this repo"
npx @ai-patterns/cli --mode rpc
# or install globally to get the `aip` command:
npm install -g @ai-patterns/cli
```

Note that `@ai-patterns/cli` uses `~/.config/ai-patterns/`, `~/.local/share/ai-patterns/`, and `AI_PATTERNS_MODEL`.

## For Coding Agents

This shim ships an `AGENTS.md` pointing agents to `@ai-patterns/cli`. For building custom harnesses on `@ai-patterns/*`, point your coding agent at `node_modules/@ai-patterns/conversation/AGENTS.md` or install the repository skill with `npx skills add shovon/ai-patterns`.
