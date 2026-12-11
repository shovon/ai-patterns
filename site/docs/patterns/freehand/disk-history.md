# Disk-Backed History

In Chapter 2, `messages` lived in a local array that vanished when the process exited and was invisible to `bash`. Moving `messages` into a JSON file on disk gives you two properties immediately: runs resume across restarts, and the model can inspect or edit its own history through `bash`.

## Explicit File Helpers (`transcript.ts`)

Start with two four-line helpers taking `file` explicitly (no hidden module global):

```ts
// transcript.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AnyMessage } from "@ai-patterns/conversation";
```

<<< ./transcript.ts#naive-io

Because `@ai-patterns/conversation` represents every message and part as plain JSON, `JSON.stringify` and `JSON.parse` round-trip conversation history losslessly with no custom serializer.

## Strict Disk-Backed Loop (`run`)

Replace the in-memory `messages` array in `run()` with `readNaive(file)` and `writeNaive(file, ...)`. There is no in-memory copy of history anywhere in the loop—every `model(...)` call and `pendingToolCalls(...)` check reads directly from `file`:

<<< ./step-3.ts#run

Update the `if (import.meta.main)` call in `main.ts` to pass `file: "./transcript.json"`.

## Why Self-Editing Already Works on the Happy Path

Look closely at the three lines around tool execution in `step-3.ts`:

1. `claude` emits a `bash` call that edits `transcript.json` (for example, summarizing or dropping earlier turns).
2. `bash` finishes and returns its stdout as a `ToolResult`.
3. `writeNaive(file, [...readNaive(file), { from: "tool", content: results }])` **re-reads the edited file** from disk and appends the tool result to it.
4. On the next loop iteration, `model({ ..., messages: readNaive(file) })` sends the model's edited history directly to the API.

Zero extra plumbing is required for the happy path. What fails in practice is **unhappy-path editing**: truncated files, invalid JSON, invented message roles, or deleted `tool_call` pairs.

Next: [Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing).
