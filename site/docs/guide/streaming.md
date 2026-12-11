# Streaming & Folding

Every provider returns an `AsyncIterable` of chunks (`Part | End`). You can iterate chunks directly for real-time output, fold them incrementally with `append()`, or consume the entire stream with `collect()`.

## Reading Chunks Directly

```ts
import Anthropic from "@anthropic-ai/sdk";
import { isText, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

for await (const chunk of claude({ messages: [user(textPart("Tell me a story."))], settings })) {
  if (isText(chunk)) process.stdout.write(chunk.text);
}
```

### Stream Lifecycle

- **Lazy execution:** Calling a provider returns a stream without sending a network request. The request starts only when the stream is first iterated.
- **Early termination:** Exiting a `for await` loop early via `break` or `return` closes the generator and cancels the underlying API request.
- **Error propagation:** Network failures, vendor errors, and aborts cause the stream to throw.

## Folding Streams with `append` and `collect`

To render an in-progress reply as chunks arrive, fold each chunk with `append()`. `append()` is pure—it returns a new array without mutating the previous state—and marks an in-progress model turn with `end: undefined` until the `End` chunk arrives.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { append, textPart, user, type Reply } from "@ai-patterns/conversation";
import { anthropic, type AnthropicOut } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

let reply: Reply<AnthropicOut> = [];
for await (const chunk of claude({ messages: [user(textPart("Tell me a story."))], settings })) {
  reply = append(reply, chunk);
  // render `reply` here
}
```

- `collect(stream)` runs `append()` over an entire stream and returns the resulting `Reply` array.
- `append()` also folds directly onto a full conversation history array. Because it only inspects the last message, earlier messages remain untouched.

## Streaming Tool Inputs (`tool_input`)

Providers that stream tool arguments emit `ToolInputPart` chunks (`type: "tool_input"`) while the model writes a tool call's JSON input. Use `isToolInput()` to filter them:

```ts
import { isText, isToolInput, textPart, user, type ToolSpec } from "@ai-patterns/conversation";
import type { AnthropicOut, AnthropicRequest } from "@ai-patterns/provider-anthropic";

async function streamToolCall(
  provider: (request: Omit<AnthropicRequest, "settings">) => AsyncIterable<AnthropicOut | import("@ai-patterns/conversation").End>,
  tools: readonly ToolSpec[],
) {
  for await (const chunk of provider({ messages: [user(textPart("What does package.json depend on?"))], tools })) {
    if (isText(chunk)) process.stdout.write(chunk.text);
    if (isToolInput(chunk)) {
      process.stdout.write(chunk.text === "" ? `\n${chunk.name}: ` : chunk.text);
    }
  }
}
```

- **Structure:** Each `ToolInputPart` carries `id`, `name`, and a `text` fragment of raw JSON. The first chunk has `text: ""` to signal that the tool call has started.
- **Partial JSON display:** The accumulated `text` may be incomplete JSON; pass it to `partial()` to parse displayable fields as they arrive (see [Structured Outputs & Partial JSON](/guide/structured-outputs#parsing-partial-json-while-streaming-partial)).
- **Replacement on completion:** The complete `ToolCall` arrives immediately after its `tool_input` chunks. `append()` concatenates consecutive `tool_input` chunks for the same call, then replaces them with the complete `ToolCall`. As a result, `collect()` produces identical histories regardless of whether a provider streams tool inputs.
- **Interrupted calls:** If a stream stops mid-call, the partial `ToolInputPart` remains in the turn for display, and providers omit it when sending the history back.
- **Anthropic eager streaming:** Anthropic may buffer tool input deltas unless `eager_input_streaming: true` is set in the tool's provider settings (see [Anthropic Tools, Caching & Compatibility](/providers/anthropic/tools-and-compatibility#per-tool-settings-anthropictool)).

## Turn Endings (`end`)

Every completed model turn ends with an `End` chunk whose `reason` is stored on `turn.end`:

| `turn.end` | Meaning | Recommended action |
| --- | --- | --- |
| `"stop"` | Model finished its turn. | Run pending tool calls if any exist; otherwise, read the answer. |
| `"pause"` | Turn paused mid-run (e.g., server-side tool loop or long decode) with no error. | Resend the history to continue. |
| `"length"` | Output hit a token limit. | Not a complete answer. Do not run tool calls from this turn. |
| `"refusal"` | Model declined to answer. | Not an answer. Handle or route to a fallback. |
| `"unknown"` | Provider returned an unmapped stop reason. | Not an answer. Inspect `turn.details`. |
| `undefined` | Turn is still streaming, or the stream threw before closing. | Incomplete; exclude before retrying. |

If a history contains unanswered tool calls from a truncated (`"length"`) or skipped turn, some vendors will reject it on subsequent requests. Use the provider's `cleaned()` helper to synthesize skipped-call results (see [Settings & History Cleanup](/guide/settings-and-history#history-cleanup-cleaned)).

## Handling Stream Errors and Retries

A stream can fail or be cancelled after partial chunks have already been yielded:

- `collect()` rethrows the error and returns nothing. Folding manually with `append()` preserves the partial turn received so far for UI display.
- A partial turn has `end: undefined` and is not a valid answer.
- **Exclude partial turns before retrying:** Providers serialize a trailing model turn with `end: undefined` as-is (which some APIs treat as assistant prefill and others reject). Drop the incomplete turn from `messages` before retrying.
- **Reset the reply buffer before retrying:** Folding new chunks onto a reply or history whose last model turn has `end: undefined` appends to that open turn instead of starting a new one, duplicating text.
- **Immediate errors:** If the request fails before any chunks arrive, the stream throws on the first read and leaves no partial turn behind.

## Cancellation (`AbortSignal`)

Pass the same `AbortSignal` to both the provider request and your tool runners. Re-throw aborts inside your tool wrapper so a user-initiated cancellation is not sent back to the model as a tool error:

```ts
import {
  collect,
  isSchemaError,
  pendingToolCalls,
  toolFailure,
  toolResult,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";

const controller = new AbortController();
const { signal } = controller;

const answer = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await runTool(call, signal));
  } catch (error) {
    if (isSchemaError(error)) throw error;
    signal.throwIfAborted();
    return toolFailure(call, error);
  }
};

messages.push(...(await collect(provider({ messages, tools, signal }))));
const results = await Promise.all(pendingToolCalls(messages).map(answer));
```

## Custom Streaming Part Types (`appendWith` & `collectWith`)

`append()` and `collect()` use the built-in `join` reducer to merge incremental `text`, `reasoning`, and `tool_input` chunks. If a custom provider streams a new part type in pieces (such as audio chunks), define a custom `Join` reducer and build tailored `appendWith(rule)` / `collectWith(rule)` helpers:

```ts
import { appendWith, collectWith, join, type Join, type Part, type TextPart } from "@ai-patterns/conversation";

type AudioPart = { type: "audio"; pieces: readonly string[] };
const isAudio = (part: Part): part is AudioPart => part.type === "audio";

const audioToo: Join<TextPart | AudioPart> = (parts, part) => {
  const last = parts.at(-1);
  return last && isAudio(last) && isAudio(part)
    ? [...parts.slice(0, -1), { ...last, pieces: [...last.pieces, ...part.pieces] }]
    : join(parts, part);
};

export const appendWithAudio = appendWith(audioToo);
export const collectWithAudio = collectWith(audioToo);
```

### Custom `Join` Rules

- **Delegate unknown parts to `join()`:** Custom reducers handle their own part types and forward everything else to `join()` (or another custom reducer for stacking).
- **Pure and associative:** Return a new array without mutating `parts`. Folding two chunks sequentially must produce the same result as folding one combined chunk.
- **Full-turn visibility:** The reducer receives all parts of the current turn (including the first chunk), so it can merge chunks into non-trailing parts when two parts stream concurrently. `End` chunks and `ToolResult` entries bypass the reducer.
- **Graceful fallback:** Folding a stream without its custom reducer preserves every chunk as a separate part without data loss. `text()` ignores non-text parts and requires no custom reducer.
