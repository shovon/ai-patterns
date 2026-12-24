# Files, Sources & Usage

`@ai-patterns/conversation` represents attachments (`FilePart`), citations (`SourcePart`), reasoning text (`ReasoningPart`), token usage (`Usage`), and provider response metadata as plain JSON fields.

## Files (`file`)

Use `file(mediaType, bytesOrUrl)` to construct a `FilePart`. Raw `Uint8Array` bytes are encoded as standard base64 so the message stays plain JSON.

```ts
import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { file, text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const description = await text(
  claude({
    messages: [
      user(
        textPart("What is in this picture?"),
        file("image/png", await readFile("cat.png")),
      ),
    ],
    settings,
  }),
);
```

Supported media types and URL handling vary by vendor (see each provider's Capabilities section). Unsupported media types throw before a request is sent—files are never silently dropped.

### Fetching Private or Local URLs Yourself

URL-based `FilePart`s are fetched by the vendor's servers, which fails for private/local URLs or media types a vendor only accepts inline (such as Anthropic plain text files). Fetch and inline the bytes yourself:

```ts
import { file, textPart, user, type FilePart, type TextPart, type UserMessage } from "@ai-patterns/conversation";

const fetchToInline = async (part: FilePart & { url: string }, fetcher: typeof fetch): Promise<FilePart> => {
  const response = await fetcher(part.url);
  if (!response.ok) throw new Error(`Failed to fetch ${part.url}: ${response.status}`);
  const { url: _url, ...rest } = part;
  return { ...rest, ...file(part.mediaType, new Uint8Array(await response.arrayBuffer())) };
};

const inlineFiles = async (
  message: UserMessage<TextPart | FilePart>,
  fetcher: typeof fetch = fetch,
): Promise<UserMessage<TextPart | FilePart>> => ({
  ...message,
  content: await Promise.all(
    message.content.map((part) => (part.type === "file" && "url" in part ? fetchToInline(part, fetcher) : part)),
  ),
});

const msg = await inlineFiles(
  user(file("application/pdf", new URL("http://localhost:8080/report.pdf")), textPart("Summarize.")),
);
```

- Inlining once when building the message avoids repeated fetches but increases stored history size.
- Inlining inside a wrapper before calling the provider keeps URLs in stored history while fetching on each call.

### Model-Generated Files Across Providers

Models that generate files (such as images) emit a complete `FilePart` inside their `"model"` turn. If you later pass that history to a provider whose API forbids files inside assistant turns (such as Anthropic or Chat Completions), that provider throws instead of silently dropping or moving the file.

To forward a model-generated file to such a provider, transform the history to move model files into a following user message:

```ts
import { user, type PortableMessage } from "@ai-patterns/conversation";

const moveModelFilesToUser = (messages: readonly PortableMessage[]): PortableMessage[] =>
  messages.flatMap((message): PortableMessage[] => {
    if (message.from !== "model") return [message];
    const files = message.content.filter((part) => part.type === "file");
    if (files.length === 0) return [message];
    return [
      { ...message, content: message.content.filter((part) => part.type !== "file") },
      user(...files),
    ];
  });
```

- Only apply this after a turn has finished (never between a model turn with pending tool calls and its `"tool"` results).
- Keep your original history unmodified so providers that support model-turn files receive them in place.

## Sources & Citations (`SourcePart` & `supported`)

When a provider reports citations, each citation arrives as a `SourcePart` immediately after the text it supports:

```ts
import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { collect, file, isSource, isText, supported, textPart, user } from "@ai-patterns/conversation";
import { anthropic, type AnthropicMessage } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const report = {
  ...file("application/pdf", await readFile("report.pdf")),
  settings: { anthropic: { citations: { enabled: true }, title: "Q3 report" } },
};

const messages: AnthropicMessage[] = [user(report, textPart("What drove the margin change?"))];
messages.push(...(await collect(claude({ messages, settings }))));

const turn = messages.at(-1);
if (turn?.from === "model") {
  for (const [index, part] of turn.content.entries()) {
    if (isText(part)) process.stdout.write(part.text);
    if (isSource(part)) {
      console.log(`\n[Source: ${part.title}] "${part.quote}" -> supports: "${supported(turn.content, index)}"`);
    }
  }
}
```

### How `SourcePart` Spans Work

- **Attachment rule:** A `SourcePart` applies to the contiguous run of `TextPart`s immediately preceding it (stopping at the first non-text part). Multiple consecutive `SourcePart`s apply to that same preceding text run.
- **`inset`:** Optional count of trailing UTF-16 code units (matching `string.length`) after the cited passage and before the `SourcePart`—for example, trailing punctuation or a newline streamed before the citation arrived, or later text in a post-announced batch. When omitted or `<= 0`, the passage ends at the end of the preceding text run; when `>= text.length`, the source supports `""`.
- **`span`:** The length in UTF-16 code units of the cited passage ending `inset` code units before the end of the preceding text run. If `span` is omitted, `0`, or exceeds the remaining text before `inset`, the source applies to all text up to `inset`.
- **`supported(content, index)`:** Extracts the exact supported substring for the `SourcePart` at `index`, regardless of how the preceding text was split across `TextPart` chunks. Returns `""` if no text immediately precedes the source or `inset >= text.length`.
- **Metadata fields:** Shared fields are `quote`, `title`, and `url`. Vendor-specific citation payloads (such as Anthropic page numbers or raw vendor byte/code-point offsets) live in `part.details.<provider>`.
- **Excluded from `text()`:** `text()` ignores `SourcePart`s.
- **Round-tripping:** Providers forward their own sources back if supported by their API and ignore other providers' sources.

## Reasoning & Token Usage (`ReasoningPart` & `totalUsage`)

- **`ReasoningPart` (`type: "reasoning"`):** Display-only model reasoning text, filtered with `isReasoning()`. Never sent back to vendors (vendor-required reasoning state travels as `NativePart`, filtered with `isNative()`). For Anthropic, enable summarized thinking text with `thinking: { type: "adaptive", display: "summarized" }` in `settings`.
- **`totalUsage(messages)`:** Sums token usage across all model turns in a history: `{ input, output, cacheRead, cacheWrite, reasoning }`.
- **`reasoning` tokens are a subset of `output`:** `usage.output` already includes reasoning tokens; `usage.reasoning` breaks them out separately when reported by the provider (turns that omit `reasoning` contribute `0` to the sum).
- **Vendor-specific billing fields:** Additional counters (such as Anthropic's cache breakdown by TTL, server tool use, or service tier) live in `turn.details.<provider>.usage`.

## Response Metadata (`id`, `model`, `details`)

Completed model turns retain metadata from their closing `End` chunk:

```ts
const turn = messages.at(-1);
if (turn?.from === "model") {
  turn.id;                                  // Provider response ID (e.g., "msg_01...")
  turn.model;                               // Exact model version that answered
  turn.details?.anthropic?.request_id;      // Vendor request ID for support/debugging
  turn.details?.anthropic?.stop_sequence;   // Matched stop sequence, if any
  turn.details?.anthropic?.usage;           // Full raw vendor usage object
}
```

- `id` and `model` are top-level fields shared across all providers.
- Provider-specific response fields live under `turn.details.<provider>` (for Anthropic, the final message payload minus `content`, plus `request_id`).
- All metadata is plain JSON preserved by `append()` and `collect()`, and is never sent back on subsequent requests (providers read only `turn.content`).
- HTTP response headers are not stored on turns by default; see [Capturing Response Headers](/providers/anthropic/betas-and-options#capturing-response-headers) for how to intercept them at the SDK layer.
