# Prompt Rules & Boundary Parsing

Once a model is invited to edit `transcript.json` through `bash`, two failure modes appear quickly:

1. **Corrupt JSON or truncated files:** Commands like `jq '...' transcript.json > transcript.json` truncate the file to zero bytes before `jq` opens it, crashing `JSON.parse` on the next read.
2. **Valid JSON with broken conversation structure:** Models frequently guess OpenAI/Anthropic wire fields (`from: "assistant"`, string `content`) or delete a `model` turn containing a `tool_call` while leaving its `tool` message behind.

The fix splits cleanly into two halves: prevent most mistakes with short rules in `system`, and catch everything else synchronously at the `read()` boundary before making an HTTP request.

## Prompt Mitigations (`system`)

First expand the imports at the top of `transcript.ts` for the validation and revert helpers added in this chapter:

```ts
// transcript.ts (updated imports)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  isToolCall,
  textPart,
  type AnyMessage,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
```

Document the file location and exact editing rules directly in `system` so the model does not have to guess the schema or shell redirect traps:

<<< ./transcript.ts#system-ch4

## Pure Tool-Pair Validation (`checkToolPairs`)

Anthropic, OpenAI, and Gemini all reject histories where a `"tool"` message does not immediately follow a `"model"` turn, contains a `tool_result` whose `id` does not match a distinct `tool_call.id` in that preceding turn, or leaves an earlier `"model"` turn's `tool_call` unanswered.

`checkToolPairs()` checks both directions across any vendor's history:
- Every `"tool"` message's `tool_result` IDs must delete a distinct `tool_call.id` from `messages[i - 1]` (catching orphans, duplicates, and consecutive `"tool"` messages).
- Every non-trailing `"model"` message containing `tool_call` parts must be immediately followed by a `"tool"` message answering all of them.

<<< ./transcript.ts#check-tool-pairs

## Boundary Parsing (`parseHistory` & `read`)

Instead of letting `read()` blindly cast `JSON.parse(...) as AnyMessage[]` and validating scattered places later, run all local checks at the read boundary (see [Errors as Values & Boundary Parsing](/foundations/errors-as-values)). Pass `required = true` on post-tool reads so deleting `transcript.json` (`rm transcript.json`) fails immediately instead of silently reading as `[]`:

<<< ./transcript.ts#parse-history

When wired with `@ai-patterns/provider-anthropic`, pass a `validate` callback that runs Anthropic's `params()` serializer synchronously without sending an HTTP request—catching malformed roles, missing `content` arrays, and invalid parts locally with clear named errors (and without silently auto-repairing edits):

```ts
// Inside `if (import.meta.main)` with `@ai-patterns/provider-anthropic`:
validate: (req) =>
  params({ ...(req as Omit<AnthropicRequest, "settings">), settings }),
```

## Reverting Invalid Edits (`revert`)

When a tool leaves `transcript.json` unreadable or invalid, do not attempt to auto-repair half-written JSON (which silently loses messages). Restore the pre-tool snapshot `before` and attach a `[harness]` notice to the last `ToolResult` so the model reads what went wrong and retries cleanly:

<<< ./transcript.ts#revert

## Loop With Local Guardrails (`step-4.ts`)

Snapshot `const before = read(file, check)` before running tools, then wrap the post-tool read and write in `try/catch` calling `revert()`:

<<< ./step-4.ts#run

Notice that startup `read(file, check)` stays *outside* the `try/catch`: if a human broke `transcript.json` before starting the script, failing loudly on startup is better than silently overwriting their file.

## Sanity Checks

Verify `parseHistory` and `checkToolPairs` directly in memory with zero files or network calls:

<<< ./freehand.test.ts#test-ch4-parse

Then verify that a broken edit written by `bash` is automatically reverted and reported back to the model:

<<< ./freehand.test.ts#test-ch4-revert

Next: [Hardening the Transcript](/patterns/freehand/hardening).
