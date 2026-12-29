# @ai-patterns/resilience

Pure `Provider -> Provider` resilience combinators (`retryTransient`, `retryEmpty`, `withRollback`, `pipe`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/). Zero filesystem, Node-specific, or provider SDK dependencies.

## Usage

```ts
import {
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";

const model = pipe(
  rawModel,
  retryTransient({ maxRetries: 2, baseDelayMs: 1000 }),
  retryEmpty({ maxRetries: 2, onDiscard: (end) => meter.record(end.usage, false) }),
  withRollback(rollbackHandle),
);
```

## Exports

- `pipe` — endomorphic `<T>(initial: T, ...fns: ReadonlyArray<(value: T) => T>): T`
- `retryTransient`, `isTransientError`
- `retryEmpty`
- `withRollback`, `isRevertable`, `RollbackHandle`

## For Coding Agents

This package ships an `AGENTS.md` file inside its npm tarball. Start from `node_modules/@ai-patterns/conversation/AGENTS.md` (or install the repository skill with `npx skills add shovon/ai-patterns`).
