# `@ai-patterns/freehand` (Deprecated)

`@ai-patterns/freehand` has been renamed to `@ai-patterns/cli` (binary: `aip`). This package is a final forwarding shim that prints a deprecation notice to `stderr` and delegates to `@ai-patterns/cli`.

## Running the CLI

Use `npx @ai-patterns/cli` (or install globally with `npm install -g @ai-patterns/cli` for `aip`) instead of `npx @ai-patterns/freehand`.

## Building Your Own Harness

Do not depend on `@ai-patterns/freehand` for new code. To build a custom harness on `@ai-patterns/*`, read `node_modules/@ai-patterns/conversation/AGENTS.md` first and see `node_modules/@ai-patterns/cli/AGENTS.md` or https://shovon.github.io/ai-patterns/patterns/freehand/.
