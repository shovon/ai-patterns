# Prompt Rules & Boundary Parsing

Once a model is invited to edit `transcript.json` through `bash`, two failure modes appear quickly:

1. **Corrupt JSON or truncated files:** Commands like `jq '...' transcript.json > transcript.json` truncate the file to zero bytes before `jq` opens it, crashing `JSON.parse` on the next read.
2. **Valid JSON with broken conversation structure:** Models frequently guess OpenAI/Anthropic wire fields (`from: "assistant"`, string `content`) or delete a `model` turn containing a `tool_call` while leaving its `tool` message behind.

The fix splits cleanly into two halves: prevent most mistakes with short rules in `system`, and catch everything else synchronously at the `read()` boundary inside `Session.commitTurn()` before making an HTTP request.

## Prompt Mitigations (`system`)

Expand the imports at the top of `transcript.ts` to bring in `parseMessages` from `@ai-patterns/conversation` alongside the file and type imports for this chapter:

```ts
// transcript.ts (updated imports)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  parseMessages,
  textPart,
  type AnyMessage,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
```

Document the file location and exact editing rules directly in `system` so the model does not have to guess the schema or shell redirect traps:

<<< ./transcript.ts#system-ch4

## Boundary Parsing (`parseMessages` & `read`)

Instead of letting `read()` blindly cast `JSON.parse(...) as AnyMessage[]` or hand-rolling message and tool-pair checks, call [`parseMessages()`](/guide/settings-and-history#boundary-parsing-validation-parsemessages) from `@ai-patterns/conversation` directly at the read boundary (see [Errors as Values & Boundary Parsing](/foundations/errors-as-values)).

`parseMessages()` enforces all vendor-agnostic structural invariants out of the box—valid message envelopes (`from`, `content`), built-in `Part` shapes, non-empty `tool_result`-only `"tool"` messages, and bidirectional `tool_call` ↔ `tool_result` pairing—with zero vendor SDK dependencies. Pass `required = true` on post-tool reads so deleting `transcript.json` (`rm transcript.json`) fails immediately instead of silently reading as `[]`:

<<< ./transcript.ts#parse-history

For vendor-specific wire constraints beyond `@ai-patterns/conversation`'s shared structure (for example, Anthropic-specific block rules), pass an optional `check` callback that runs `@ai-patterns/provider-anthropic`'s synchronous `params()` serializer without sending an HTTP request:

```ts
// Optional vendor-level check inside `if (import.meta.main)`:
check: (messages) =>
  params({
    system,
    messages: messages as AnthropicRequest["messages"],
    tools: specs,
    settings,
  }),
```

## Reverting Invalid Edits (`withFooter` & `appendRevertNotice`)

When a tool leaves `transcript.json` unreadable or invalid, do not attempt to auto-repair half-written JSON (which silently loses messages). Restore the pre-tool snapshot and attach a `[harness]` notice onto a new copy of the trailing `ToolResult` so the model reads what went wrong and retries cleanly (without mutating the `ToolResult` already yielded to the stream):

<<< ./transcript.ts#revert

## Validated Disk Session (`validatedDiskSession`)

Replace `naiveDiskSession` with `validatedDiskSession(file, check)`—still with zero changes to `agentWith()`:

<<< ./step-4.ts#run

Notice that startup `read(file, check)` stays *outside* the `try/catch`: if a human broke `transcript.json` before starting the script, failing loudly on startup is better than silently overwriting their file.

## Sanity Checks

Verify `parseHistory` (backed by `parseMessages`) directly in memory with zero files or network calls:

<<< ./freehand.test.ts#test-ch4-parse

Then verify that a broken edit written by `bash` is automatically reverted and reported back to the model:

<<< ./freehand.test.ts#test-ch4-revert

Next: [Hardening the Transcript](/patterns/freehand/hardening).
