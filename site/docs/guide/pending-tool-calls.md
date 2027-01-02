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

## Ephemeral Side Questions (`answerToolCalls`)

When a conversation is paused on pending tool calls (for example, awaiting human approval), a user often wants to ask a clarifying question such as *"What do these calls do?"* before approving or denying them.

Appending a `"user"` message directly after an unanswered `"model"` turn breaks two invariants:

- **`parseMessages()` rejects it:** Mid-history `"model"` turns with unanswered `tool_call` parts violate bidirectional tool pairing. Unlike `pendingToolCalls()` in [Earlier Turns Are Ignored](#earlier-turns-are-ignored) (which accepts `[question, asked, user(textPart("Never mind."))]` in memory and returns `[]`), `parseMessages()` requires every non-trailing `tool_call` to be answered immediately.
- **Strict vendor APIs reject it (HTTP `400`):** Anthropic, OpenAI (Responses and Chat Completions), and Cohere require every `tool_call` to be followed immediately by a matching `tool_result` before any subsequent `"user"` turn. *(Gemini and Ollama on Chat Completions accept unanswered tool calls as-is, and `@ai-patterns/provider-gemini`'s `cleaned()` intentionally leaves them untouched without exporting `notRun`.)*

To ask a side question without mutating the paused history or closing any pending `call.id`, build a throwaway copy with `answerToolCalls()` from `@ai-patterns/conversation`, append the clarifying `"user"` turn, send that copy to the `Provider`, and discard the side branch once the user decides:

<<< ./pending-tool-calls.test.ts#side-question

### `answerToolCalls()` vs. `cleaned()`

Call `answerToolCalls()` directly rather than treating a provider's `cleaned()` helper as a drop-in substitute:

- **Gemini:** `@ai-patterns/provider-gemini`'s `cleaned()` leaves unanswered calls untouched, so `[...cleaned(history), user(...)]` still fails `parseMessages()` and gives the model no pending-approval placeholder.
- **Anthropic, OpenAI, Chat Completions, and Cohere:** `cleaned()` fills missing calls with `notRun`, which sets `error: true` (`"Not run: this call was never given a result."`) and frames the pending call as failed or skipped rather than awaiting approval.

Compose `cleaned()` alongside `answerToolCalls()` only when cross-vendor normalization (dropping foreign `native` parts or fitting tool-call IDs) is also needed.

### Prompt Caching, `tools`, and `tool_choice`

Leaving the stored `history` untouched preserves the prompt-cache prefix when the **main loop** resumes after approval. To keep the **side-question call itself** on the warm cache—and avoid HTTP `400` rejections on Anthropic Messages and compatible hosts that reject `tool_use` / `tool_result` histories when `tools` is omitted—pass the same `system` and `tools` as the paused agent and disable tool execution via provider `tool_choice`:

| Provider | Setting to disable tool calls on the side request |
| --- | --- |
| Anthropic (`@ai-patterns/provider-anthropic`) | `settings: { tool_choice: { type: "none" } }` |
| OpenAI Responses (`@ai-patterns/provider-openai`) | `settings: { tool_choice: "none" }` |
| Chat Completions (`@ai-patterns/provider-chat-completions`) | `settings: { tool_choice: "none" }` |
| Gemini (`@ai-patterns/provider-gemini`) | `settings: { generation_config: { tool_choice: "none" } }` |
| Cohere (`@ai-patterns/provider-cohere`) | `settings: { toolChoice: "NONE" }` |

Omitting `tools` (or passing `tools: []`) invalidates the side call's own prompt cache because tool definitions sit ahead of `system` and `messages` in the cached prefix. Conversely, if `tools` are sent without disabling tool choice and the reply is collected with `text()`, `text()` throws `"no final answer: pending tool calls (...)"` whenever the model emits a `tool_call` instead of plain text.

### Multi-Turn Side Q&A and Stateful Server IDs

- **Follow-up clarifying questions:** Keep appending the model's reply and subsequent `"user"` turns to the throwaway `sideHistory` array. Discard the entire side branch once the user approves or denies the original pending `call.id` on `history`.
- **Stateful server-side IDs (`conversation`, `previous_response_id`, `previous_interaction_id`):**
  - **Safest default — send full `sideHistory` statelessly:** Pass `store: false` **and omit** `conversation`, `previous_response_id`, and `previous_interaction_id`. OpenAI's `conversation` cannot be combined with `store: false` (and mutates the server-managed thread), while OpenAI's `previous_response_id` and Gemini's `previous_interaction_id` treat `messages` as delta inputs on top of the stored turn, duplicating context and tokens.
  - **Delta-only branching caveat (`previous_response_id` / `previous_interaction_id`):** Only use delta branching for standard function calls when you send the **entire trailing `"tool"` message** produced by `answerToolCalls(history, pendingApproval)` (both already-answered unsent results and placeholders—with `result.settings.gemini.name` on every entry for Gemini—not placeholders alone, which would omit real results and trigger HTTP `400`) plus the clarifying `"user"` turn, pass `store: false`, and discard the returned ID without overwriting the main conversation's pointer. Because `store: false` disables server-side retention (and omits `turn.id` on Gemini), multi-turn follow-up side questions must resend the accumulated delta (`[toolMsg, userQ1, modelA1, userQ2]`) against the original main pointer; on OpenAI, `@ai-patterns/provider-openai` requires the preceding `"model"` turn in `request.messages` to infer non-function result types (`custom_tool_call`, `shell_call`, `apply_patch_call`, `computer_call`) instead of falling back to `function_call_output`; and on Gemini, combining `previous_interaction_id` with `store: false` is untested live (Google's Interactions docs state `store: false` disables `previous_interaction_id` chaining), so sending full `sideHistory` with `store: false` and stateful IDs omitted is preferred when in doubt.

### Ephemeral Side Call vs. In-Transcript Q&A

| Approach | Stored `history` | Pending `call.id` | Trade-off |
| --- | --- | --- | --- |
| **Ephemeral side call** (`answerToolCalls()` on a copy) | Unchanged | Remains pending for approve/deny | Best for *"what does this call do?"* checks; side Q&A is discarded after the decision. |
| **In-transcript Q&A** (`toolResult` / `toolFailure` + `user(...)` on `history`) | Persists the Q&A | Closed/consumed | Keeps the Q&A in the transcript, but the model must emit a new `tool_call` afterward if the user wants it to run. |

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
