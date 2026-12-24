# Cohere Provider

`@ai-patterns/provider-cohere` adapts Cohere's native v2 Chat API (`CohereClientV2.chatStream` at `https://api.cohere.com/v2/chat`) into a `@ai-patterns/conversation` provider. Use it when you want Cohere's native `documents` grounding, inline streaming citations (for both documents and tool results), native `thinking.tokenBudget`, image inputs (including images inside tool results), and direct prompt-cache metrics.

For non-RAG access via OpenAI-compatible endpoints without installing `cohere-ai`, see [Cohere Compatibility API](/providers/chat-completions/compatibility#cohere-compatibility-api) (`@ai-patterns/provider-chat-completions`) or [OpenRouter](/providers/openai/compatibility-and-hosts#openrouter).

## Setup, Settings & Hosts

Install `@ai-patterns/conversation`, `@ai-patterns/provider-cohere`, and the official `cohere-ai` SDK:

```sh
npm install @ai-patterns/conversation @ai-patterns/provider-cohere cohere-ai
```

Construct a provider from a `CohereClientV2` instance (`CO_API_KEY` or explicit `token`):

```ts
import { CohereClientV2 } from "cohere-ai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { cohere } from "@ai-patterns/provider-cohere";

const model = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));

const answer = await text(
  model({
    messages: [user(textPart("What is 17 * 23? Answer with just the number."))],
    settings: { model: "command-a-plus-05-2026" },
  }),
);
```

### Settings Rules (`request.settings`)

`CohereSettings` accepts every parameter of `Cohere.V2ChatStreamRequest` except `messages` and user-defined function `tools` (which belong on `request.tools`):

- **Required:** Omitting `request.settings` throws before making an HTTP request.
- **Native parameters pass through:** Pass `model`, `documents`, `citationOptions`, `thinking`, `maxTokens`, `temperature`, `safetyMode`, `seed`, `stopSequences`, `logprobs`, and `toolChoice` directly on `request.settings`.
- **Thinking budget constraint:** On `command-a-plus-05-2026`, `thinking` is always enabled (`thinking: { type: "disabled" }` returns HTTP 400) and `thinking.tokenBudget` must be less than or equal to `maxTokens`.
- **Custom namespaces (`named`):** Use `named("cohere-eu")` (or `named<"cohere-eu", CustomSettings>("cohere-eu")`) when targeting another Cohere-compatible host or isolating namespaces across dialects.

## Capabilities

### Documents & Inline Citations (`SourcePart`)

Pass structured RAG documents in `request.settings.documents`. Cohere streams inline `citation-start`/`citation-end` events as text is generated, which `@ai-patterns/provider-cohere` translates into `SourcePart` chunks:

```ts
import { CohereClientV2 } from "cohere-ai";
import { collect, isSource, supported, textPart, user } from "@ai-patterns/conversation";
import { cohere } from "@ai-patterns/provider-cohere";

const model = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));

const [turn] = await collect(
  model({
    messages: [user(textPart("When does Rocket Café open and how much is espresso?"))],
    settings: {
      model: "command-a-plus-05-2026",
      documents: [
        {
          id: "doc-rocket",
          data: {
            title: "Rocket Café Menu",
            url: "https://example.com/rocket",
            snippet: "Rocket Café opens at 07:30 daily. House espresso costs 5.50 CHF.",
          },
        },
      ],
    },
  }),
);

if (turn?.from === "model") {
  for (const [index, part] of turn.content.entries()) {
    if (isSource(part)) {
      console.log(part.title, "->", supported(turn.content, index));
    }
  }
}
```

- **Unicode code-point conversion & `inset`:** Cohere reports citation `start`/`end` offsets in Unicode code points and may stream trailing punctuation (such as `,`) before `citation-start`. `@ai-patterns/provider-cohere` converts offsets into UTF-16 `span` and `inset` so `supported(turn.content, index)` matches Cohere's cited passage (`part.quote`) even across non-BMP emoji and trailing punctuation.
- **Multiple sources per citation:** Each entry in `citation.sources` is yielded as its own `SourcePart` sharing the same `span` and `inset`, with `title`/`url` extracted from document metadata (or `source.id` fallback) and the raw `{ citation, source }` payload preserved in `part.details.cohere`.
- **Citation modes:** Default and `citationOptions: { mode: "FAST" }` stream inline. `citationOptions: { mode: "ACCURATE" }` is rejected with HTTP 400 on `command-a-plus-05-2026` and `command-a-03-2025`.
- **Outbound serialization:** `SourcePart`s are never sent back to Cohere.

### Tools & Tool-Result Citations

Define function tools on `request.tools` and run a standard loop with `pendingToolCalls()` and `toolResult()`:

```ts
import { CohereClientV2 } from "cohere-ai";
import {
  collect,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { cohere, type CohereMessage } from "@ai-patterns/provider-cohere";

const model = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));
const settings = { model: "command-a-plus-05-2026" };

const weather = {
  name: "get_weather",
  description: "Returns current weather for a city.",
  schema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
} as const satisfies ToolSpec;

const messages: CohereMessage[] = [user(textPart("What is the weather in Zurich?"))];

for (;;) {
  messages.push(...(await collect(model({ messages, tools: [weather], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({
    from: "tool",
    content: calls.map((call) =>
      toolResult(call, [textPart(JSON.stringify({ city: "Zurich", temp_c: 4, condition: "Light snow" }))]),
    ),
  });
}
```

- **Streamed tool input:** `tool-call-start` and `tool-call-delta` emit incremental `tool_input` parts before the final parsed `tool_call` on `tool-call-end`.
- **Automatic tool-result citations:** Cohere grounds answers from `role: "tool"` turns automatically, emitting `SourcePart`s whose `title` is `<toolCallId>:<index>` and whose `details.cohere.source` carries `toolOutput`.
- **Images in tool results (`tool_images`):** `command-a-plus-05-2026` accepts `image/*` `FilePart`s inside `toolResult()`.
- **Tool call IDs:** Cohere v2 accepts foreign tool call IDs (`toolu_...`, `call_...`, spaces, and long IDs) verbatim without rewriting.

### Structured Outputs (`request.shape`)

Pass a JSON Schema on `request.shape` to set `responseFormat: { type: "json_object", jsonSchema: shape.schema }`:

```ts
import { CohereClientV2 } from "cohere-ai";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { cohere } from "@ai-patterns/provider-cohere";

const model = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));

const capitalSchema = {
  type: "object",
  properties: {
    capital: { type: "string" },
    country: { type: "string" },
  },
  required: ["capital", "country"],
} as const;

const raw = await text(
  model({
    messages: [user(textPart("What is the capital of Switzerland? Return JSON."))],
    shape: { schema: capitalSchema },
    settings: { model: "command-a-plus-05-2026" },
  }),
);
const result = parse(capitalSchema, JSON.parse(raw));
```

- **Cohere API limitation:** Cohere's `responseFormat` cannot be combined with `documents` or `tools` in the same request.

### Files & Vision

- **User messages:** Accepts `image/*` `FilePart`s (inline bytes as base64 data URIs or URLs), with optional `detail` hint under `file.settings.cohere.detail`.
- **Tool results:** Accepts `image/*` `FilePart`s alongside text.
- **Non-image files:** Non-image `FilePart`s (such as PDFs) throw pre-request—pass structured RAG records via `request.settings.documents` instead. Model-turn `FilePart`s also throw pre-request.

### Reasoning & Thinking

- **`command-a-plus-05-2026`:** Streams thinking via `content-delta` (`type: "thinking"`), emitted as display-only `reasoning` parts followed by a `native` `{ type: "thinking", thinking }` part on `content-end` for exact same-provider replay. `usage.reasoning` is populated from `tokens.reasoning_tokens`.
- **Older Command A models (`command-a-03-2025`):** Stream `tool-plan-delta` before tool calls, mapped to display-only `reasoning` parts. `toolPlan` is never sent back on outbound assistant messages (`command-a-plus-05-2026` rejects `toolPlan` with HTTP 400 and `command-a-03-2025` accepts omitting it).

### Turn Endings, Usage & Cancellation

| Cohere `finishReason` | `turn.end` |
|---|---|
| `"COMPLETE"`, `"STOP_SEQUENCE"`, `"TOOL_CALL"` | `"stop"` |
| `"MAX_TOKENS"` | `"length"` |
| `"TIMEOUT"` or unrecognized | `"unknown"` |
| `"ERROR"` or `delta.error` | Throws error |
| Stream closes before `message-end` | Throws error |

- **Usage:** `usage.input` and `usage.output` read from `usage.tokens` (falling back to `usage.billedUnits`), `usage.cacheRead` reads `usage.cachedTokens`, and `usage.reasoning` reads `usage.tokens.reasoning_tokens`. Full raw usage (including `billedUnits` and `image_tokens`) is preserved in `turn.details.cohere.usage`.
- **Cancellation:** `request.signal` is forwarded as `{ abortSignal: request.signal }` to `client.chatStream()`.

## Compatibility & History Cleanup (`cleaned`, `params` & `read`)

Wrap `cohere(client)` with `cleaned()` when forwarding interrupted or multi-vendor histories:

```ts
import { CohereClientV2 } from "cohere-ai";
import { cleaned, cohere, type CohereRequest } from "@ai-patterns/provider-cohere";

const raw = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));
const tidy = (request: CohereRequest) =>
  raw({ ...request, messages: cleaned(request.messages) });
```

| History Condition | Sent Unchanged | After `cleaned()` |
|---|---|---|
| Unanswered `tool_call` | Rejected (`400 TOOL_CALLS_MISSING_RESULTS`) | Inserts `notRun` `tool_result` via `answerToolCalls()` |
| Foreign `NativePart` (e.g., Anthropic or OpenAI thinking) | Omitted during serialization (empty turn rejected) | Stripped; empty model turns removed |
| Foreign tool call ID (`toolu_...`, `call_...`) | Accepted by Cohere v2 | Left unchanged |
| `user` directly after `tool`, or trailing model turn | Accepted by Cohere v2 | Left unchanged |

For custom SDK options (timeouts, headers, raw event inspection), compose the exported `params()` and `read()` directly:

```ts
import { CohereClientV2 } from "cohere-ai";
import { collect, textPart, user } from "@ai-patterns/conversation";
import { params, read, type CohereRequest } from "@ai-patterns/provider-cohere";

const client = new CohereClientV2({ token: process.env.COHERE_API_KEY });
const request: CohereRequest = {
  messages: [user(textPart("Write a haiku about rain."))],
  settings: { model: "command-a-plus-05-2026" },
};

const stream = await client.chatStream(params(request), {
  abortSignal: request.signal,
  timeoutInSeconds: 30,
});
const turns = await collect(read(stream, request.settings.model));
```

## Live API Verification Notes

<details>
<summary>Cohere v2 live verification log (2026-12-22 to 2026-12-23, cohere-ai 8.3.1)</summary>

- **Models tested (`https://api.cohere.com/v2/chat`):** `command-a-plus-05-2026` (`contextLength: 436000`) and `command-a-03-2025`.
- **Documents & citations:** Verified `documents` with non-BMP emoji (`🚀`, U+1F680) and trailing commas streamed before `citation-start`; `supported(turn.content, index)` matched `part.quote` on 100% of document citations (2/2 in `@ai-patterns/provider-cohere` end-to-end check; 15/15 code-point matches across `#61` probes). Confirmed `citationOptions: { mode: "ACCURATE" }` returns `400` on both models while default and `FAST` stream inline with zero overlaps/re-emissions.
- **Tools & tool-result citations:** Verified streamed `tool_input` → `tool_call` + `tool_result` round-trips with native thinking replay via `cleaned()`, automatic tool-result citations (`<toolCallId>:0`, 2/2 matched `supported() === part.quote`), and `image/png` inside `role: "tool"` (`"red"`, `image_tokens: 259`).
- **Thinking & `toolPlan`:** Confirmed `thinking: { type: "disabled" }` returns `400` on `command-a-plus-05-2026`, `thinking.tokenBudget > maxTokens` returns `400`, `command-a-plus-05-2026` rejects `toolPlan` on replay (`400`), and `command-a-03-2025` emits `tool-plan-delta` and succeeds when `toolPlan` is omitted.
- **Vision, `shape`, truncation & cancellation:** Verified 32×32 PNG user image (`"Red"`, `image_tokens: 259`), `request.shape` JSON schema (`{"capital":"Bern","country":"Switzerland"}`), `maxTokens: 16` + `tokenBudget: 8` ending with `end: "length"`, and mid-stream `AbortSignal` throwing `AbortError`.
- **History & ID compatibility:** Confirmed Cohere v2 accepts Anthropic `toolu_...`, OpenAI `call_...`, spaces, and 70-char tool call IDs, accepts `user`-after-`tool` and trailing assistant turns, and rejects unanswered `tool_call`s (`400 TOOL_CALLS_MISSING_RESULTS`) and empty assistant turns (`400`).

</details>
