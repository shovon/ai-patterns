# Pending Tool Calls (`pendingToolCalls`)

`pendingToolCalls(history)` inspects a conversation history and returns the `ToolCall` parts that still need a `ToolResult`. Every example on this page is backed by an automated test against `@ai-patterns/conversation`.

## Rules

`pendingToolCalls(history)` follows three rules:

1. **Inspects only the trailing model turn** (either the last message, or the message immediately before a trailing `"tool"` message).
2. **Requires `turn.end === "stop"`.** Calls from paused, truncated, refused, unknown, or incomplete turns are never returned.
3. **Excludes calls already answered** in the single `"tool"` message directly after that model turn.

If any rule is not met, `pendingToolCalls()` returns `[]`. Because an empty array does not guarantee the model gave a final answer, see [Why an Empty Array Is Not Always an Answer](#why-an-empty-array-is-not-always-an-answer).

## Example History

The examples below start with a user asking about three cities and the model emitting three parallel tool calls in one turn:

<<< ./pending-tool-calls.test.ts#history

## Unanswered Calls

When the history ends on that completed model turn with no results yet, all three calls are returned in the order the model emitted them:

<<< ./pending-tool-calls.test.ts#waiting

## Partially Answered Calls

Use `append()` to add `ToolResult` entries safely. When the history ends on a model turn, the first result creates a `"tool"` message; calling `pendingToolCalls()` again returns only the remaining unanswered calls:

<<< ./pending-tool-calls.test.ts#some

This lets you persist a history mid-execution (for example, while waiting on human approval) and resume cleanly later. See [Durable Workflows](/patterns/durable-workflows) for full end-to-end recipes using `agentWith()` or external orchestrators such as Temporal, Cloudflare Workflows, and Restate.

## All Calls Answered

Subsequent results merge into the existing `"tool"` message. Once every call has a matching result, `pendingToolCalls()` returns `[]` and the history is ready to send back to the model:

<<< ./pending-tool-calls.test.ts#all

## Non-`stop` Turn Endings

Calls in a turn that ended for any reason other than `"stop"` are ignored:

<<< ./pending-tool-calls.test.ts#ended

| `turn.end` | Meaning | `pendingToolCalls()` result |
| --- | --- | --- |
| `"stop"` | Model finished its turn. | Returns unanswered calls. |
| `"pause"` | Turn paused mid-run; resend history unchanged. | `[]` |
| `"length"` | Truncated at token limit; do not execute calls. | `[]` |
| `"refusal"` | Model declined. | `[]` |
| `"unknown"` | Unmapped provider stop reason. | `[]` |
| `undefined` | Turn is still streaming or threw before ending. | `[]` |

See [Turn Endings](/guide/streaming#turn-endings-end) for full details.

## Earlier Turns Are Ignored

Unanswered tool calls from earlier turns in the history are never returned:

<<< ./pending-tool-calls.test.ts#last-turn

While valid as an in-memory record, some vendors reject histories containing unanswered historical calls. Pass the history through the provider's `cleaned()` helper before sending (see [History Cleanup (`cleaned`)](/guide/settings-and-history#history-cleanup-cleaned)).

## Single `"tool"` Message Requirement

All results for a turn must sit in **one** `"tool"` message directly after that turn. Pushing a second consecutive `"tool"` message breaks lookup:

<<< ./pending-tool-calls.test.ts#second-message

Because the history ends on a `"tool"` message, `pendingToolCalls()` checks the message immediately before it—finds another `"tool"` message instead of a `"model"` turn—and returns `[]`. Providers look in the same position and will miss results split across multiple `"tool"` messages.

Using `append()` prevents this mistake because it always appends into an existing trailing `"tool"` message rather than creating a second one.

## Vendor-Native Tool Calls

Server-side vendor tools (such as Anthropic's web search) appear as `NativePart` entries rather than `ToolCall` parts and are never returned by `pendingToolCalls()`:

<<< ./pending-tool-calls.test.ts#not-yours

## Why an Empty Array Is Not Always an Answer

`pendingToolCalls(history)` returning `[]` can mean six different states:

| History ends with | Status |
| --- | --- |
| Model turn (`end: "stop"`) with no tool calls | **Completed answer** |
| `"tool"` message answering all calls from the prior turn | Not finished — resend to model |
| Model turn (`end: "pause"`) | Not finished — resend to model |
| Model turn (`end: "length" \| "refusal" \| "unknown"`) | Failed / incomplete — not an answer |
| Model turn (`end: undefined`) | Still streaming or threw — not an answer |
| User message or empty history | Model has not been called yet |

In a standard loop (see [Tool Calling & Agent Loop](/guide/tools-and-loop)), you only break on `pendingToolCalls(messages).length === 0` after collecting a full reply and continuing past `"pause"` turns—leaving one final check for `final.end === "stop"`:

<<< ./pending-tool-calls.test.ts#answer

## Summary Matrix

| History ends with | `pendingToolCalls()` returns |
| --- | --- |
| Empty history | `[]` |
| User message | `[]` |
| Model turn (`stop`) with no calls | `[]` (completed answer) |
| Model turn (`stop`) calling Toronto, Paris, Lima | `[Toronto, Paris, Lima]` |
| Turn + `"tool"` message with Paris | `[Toronto, Lima]` |
| Turn + `"tool"` message with all three | `[]` (ready to resend) |
| Turn + empty `"tool"` message | `[Toronto, Paris, Lima]` |
| Turn + `"tool"` message with unrelated call id | `[Toronto, Paris, Lima]` |
| Turn + `"tool"` message (Paris) + second `"tool"` message (Lima) | `[]` (invalid split) |
| Model turn (`length`, `pause`, `refusal`, `unknown`) with calls | `[]` |
| Model turn (`end: undefined`) with calls | `[]` |
| Model turn (`stop`) with only `native` tool parts | `[]` |
| Earlier unanswered call → user message → model turn calling `add` | `[add]` |
