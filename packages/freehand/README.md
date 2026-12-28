# @ai-patterns/freehand (Deprecated)

`@ai-patterns/freehand` has been renamed to [`@ai-patterns/cli`](https://www.npmjs.com/package/@ai-patterns/cli).

This release is a thin forwarding shim that prints a deprecation notice to `stderr` and delegates directly to `@ai-patterns/cli`.

## Migrate

```sh
npx @ai-patterns/cli
# or install globally to get the `aip` command:
npm install -g @ai-patterns/cli
```

Note that `@ai-patterns/cli` uses `~/.config/ai-patterns/`, `~/.local/share/ai-patterns/`, and `AI_PATTERNS_MODEL`.
