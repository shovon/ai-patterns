# Disk-Backed History

In Chapter 2, `memorySession()` kept conversation history in a local array that vanished when the process exited and was invisible to `bash`. Swapping `memorySession()` for a disk-backed `Session` gives you two properties immediately with zero changes to `agentWith()`: runs resume across restarts, and the model can inspect or edit its own history through `bash`.

## Explicit File Helpers (`transcript.ts`)

Start with two four-line helpers taking `file` explicitly (no hidden module global):

```ts
// transcript.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AnyMessage } from "@ai-patterns/conversation";
```

<<< ./transcript.ts#naive-io

Because `@ai-patterns/conversation` represents every message and part as plain JSON, `JSON.stringify` and `JSON.parse` round-trip conversation history losslessly with no custom serializer.

## Disk-Backed Session (`naiveDiskSession`)

Implement `Session` directly over `readNaive(file)` and `writeNaive(file, ...)`. There is no in-memory copy of history and no loop rewrite—pass `naiveDiskSession(file)` straight into Chapter 2's `createAgent()` (or `agentWith()`):

<<< ./step-3.ts#run

Update `main.ts` to replace `memorySession()` with `naiveDiskSession("./transcript.json")`.

## Why Self-Editing Already Works on the Happy Path

Look at how `loopWith()` (inside `agentWith()`) interacts with `naiveDiskSession(file)`:

1. On entry, `loopWith()` calls `session.set(request.messages)`, writing the initial history to `transcript.json`.
2. When `claude` emits a `bash` call, `loopWith()` intentionally keeps the in-flight `model(tool_call)` turn **off `session`** while `bash` runs—so `transcript.json` holds only completed turns while the command executes.
3. `bash` edits `transcript.json` (for example, summarizing earlier turns or appending a screenshot `user` message).
4. Once `bash` finishes, `loopWith()` calls `session.commitTurn(reply, results)`. `naiveDiskSession` **re-reads the edited file** from disk (`readNaive(file)`), folds the active `reply` and `results` onto it with `attachTurn()`, and writes it back.
5. On the next turn, `loopWith()` reads `session.messages()` and sends the model's edited history directly to the API.

Zero loop changes are required for the happy path. What fails in practice is **unhappy-path editing**: truncated files, invalid JSON, invented message roles, or deleted `tool_call` pairs.

Next: [Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing).
