# Structured Outputs & Partial JSON

Request JSON conforming to a schema by passing `shape: { schema }` on a `Request`. The model's response still streams as ordinary text; parse it with `JSON.parse()` and validate/type it with `parse(schema, value)`.

## Requesting Structured Output (`shape` & `parse`)

```ts
import Anthropic from "@anthropic-ai/sdk";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { anthropic } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const triageSchema = {
  type: "object",
  properties: {
    category: { enum: ["billing", "bug", "other"] },
    urgent: { type: "boolean" },
    orderId: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["category", "urgent", "orderId"],
  additionalProperties: false,
} as const;

const raw = await text(
  claude({
    system: [textPart("Triage the support ticket.")],
    messages: [user(textPart("Charged twice for order #4821."))],
    shape: { schema: triageSchema },
    settings,
  }),
);

const ticket = parse(triageSchema, JSON.parse(raw));
// ticket: { category: "billing" | "bug" | "other"; urgent: boolean; orderId: string | null }
```

### Key Behaviors

- **Ordinary text turns:** Structured output arrives, streams, and serializes in history just like any other text reply.
- **Strict validation:** `parse()` validates against the exact schema you passed (including strict `null` checking) and lists every violation on failure. Use `as const` on the schema for TypeScript inference.
- **Same keyword subset as tools:** Unsupported assertion keywords throw a schema error (`isSchemaError(error)`).
- **Combinable with tools:** You can pass both `tools` and `shape` in one request; the model runs tools first and formats its final answer to match `shape`.
- **Three failure points:**
  1. The stream throws if the request fails (e.g., vendor rejects the schema).
  2. `text()` throws if the final turn did not end with `"stop"` or still has pending tool calls.
  3. `JSON.parse()` or `parse()` throws if the output is invalid JSON or violates the schema.

## Cross-Vendor Schema Compatibility

Every provider forwards your schema verbatim without silent rewriting. To write schemas accepted across all major vendors:

- Make the root schema an `object`.
- List all `properties` and set `additionalProperties: false` on every object.
- List every property in `required`; represent optional fields as `{ anyOf: [<type>, { type: "null" }] }`.

### Required Format Name on OpenAI & Chat Completions

Anthropic, native Gemini (`@ai-patterns/provider-gemini`), and Cohere accept `shape: { schema }` directly. `@ai-patterns/provider-openai` (Responses API) and `@ai-patterns/provider-chat-completions` (including `@ai-patterns/catalog`'s built-in `openai` and `gemini` models) do not fabricate a schema format name and throw before sending unless `shape.settings[providerName].name` is set.

Pass the name directly on `request.shape.settings`, or attach a default inside your portable `Provider` closure when callers omit it:

```ts
import OpenAI from "openai";
import type { PortableMessage, Provider } from "@ai-patterns/conversation";
import { cleaned, openai, type OpenAIOut } from "@ai-patterns/provider-openai";

const gpt = openai(new OpenAI());

const portableGpt: Provider<PortableMessage, OpenAIOut> = (request) => {
  const own = request.shape?.settings?.openai;
  const ownShape =
    typeof own === "object" && own !== null && !Array.isArray(own)
      ? own
      : undefined;
  return gpt({
    ...request,
    messages: cleaned(request.messages),
    ...(request.shape && {
      shape: {
        ...request.shape,
        settings: {
          ...request.shape.settings,
          openai: {
            ...ownShape,
            name:
              ownShape && "name" in ownShape && typeof ownShape.name === "string"
                ? ownShape.name
                : "answer",
          },
        },
      },
    }),
    settings: { model: "gpt-5.5" },
  });
};
```

See [OpenAI Structured Output Rules](/providers/openai/#structured-output-rules) and [Chat Completions Structured Outputs](/providers/chat-completions/#structured-outputs) for provider-specific options such as `strict` and `description`.

### Vendor Enforcement Differences

| Schema form | Anthropic | OpenAI (Responses) | OpenAI (Chat Completions) |
| --- | --- | --- | --- |
| Closed objects, no numeric/array bounds | Accepted | Accepted | Accepted |
| Closed objects with `minimum`/`maximum`/`maxItems`/`minItems > 1` | **Refused** | Accepted | Accepted |
| Open objects (`additionalProperties` omitted) | **Refused** | **Refused** unless `strict: false` | Accepted unless `strict: true` |

- Anthropic accepts `minLength` and `maxLength`, though models may still exceed them—keep calling `parse()` to enforce bounds at runtime.
- For Anthropic, use `fitted(schema)` from `@ai-patterns/provider-anthropic` to strip unsupported bounds into property descriptions and close open objects while still validating the response against your original schema:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { parse, text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, fitted } from "@ai-patterns/provider-anthropic";

const claude = anthropic(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const personSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    age: { type: "number", minimum: 0, maximum: 150 },
  },
  required: ["name", "age"],
} as const;

const reply = claude({
  messages: [user(textPart("Extract name and age: Ada, 36."))],
  shape: { schema: fitted(personSchema) },
  settings,
});

// Validate against the original schema so bounds are still enforced
const person = parse(personSchema, JSON.parse(await text(reply)));
```

See [Anthropic Schema Fitting (`fitted`)](/providers/anthropic/tools-and-compatibility#schema-fitting-fitted) for full details.

<details>
<summary>Live API verification note (2026-12-06)</summary>

Tested schema acceptance on 2026-12-06 with `claude-haiku-5-5` and `gpt-5.4-mini`. Anthropic reported only the first unsupported keyword per error and wrote 139 characters under a `maxLength: 5` constraint, confirming that runtime validation with `parse()` remains necessary.

</details>

## Parsing Partial JSON While Streaming (`partial`)

Both structured outputs (`shape`) and streaming tool inputs (`tool_input`) arrive as incomplete JSON fragments. `partial(text)` parses whatever complete structure exists so far without throwing until the document finishes.

### Streaming Structured Output

```ts
import { isText, partial, parse, textPart, user } from "@ai-patterns/conversation";

let buffer = "";
for await (const chunk of provider({ messages: [user(textPart(email))], shape: { schema: triageSchema } })) {
  if (!isText(chunk)) continue;
  buffer += chunk.text;
  renderPreview(partial(buffer)); // {} -> { category: "bil" } -> { category: "billing", urgent: true }
}

const ticket = parse(triageSchema, JSON.parse(buffer));
```

### Streaming Tool Call Input

Fold chunks with `append()` and pass the growing `ToolInputPart.text` to `partial()`:

```ts
import { append, isToolInput, partial, type Reply } from "@ai-patterns/conversation";
import type { AnthropicOut } from "@ai-patterns/provider-anthropic";

let reply: Reply<AnthropicOut> = [];
for await (const chunk of provider({ messages, tools })) {
  reply = append(reply, chunk);
  const lastPart = reply.at(-1)?.content.at(-1);
  if (lastPart && isToolInput(lastPart)) {
    renderToolPreview(lastPart.name, partial(lastPart.text));
  }
}
```

### `partial()` Guarantees and Caveats

- **Matches `JSON.parse()` on complete JSON.**
- **Monotonic growth:** In-progress strings are returned with their characters received so far; incomplete tokens (keys without values, partial booleans like `tru`, or numbers inside objects/arrays that may gain digits) are omitted until complete. Returns `undefined` when nothing is parseable yet. *(Exception: a top-level bare number is returned as-is.)*
- **Invalid prefixes throw `SyntaxError`:** Text that cannot begin valid JSON throws just like `JSON.parse()`.
- **Untyped display helper:** `partial()` returns `unknown` without schema validation. Always validate the finished output with `JSON.parse()` and `parse()`.
- **Reparses from index 0:** Fast for typical payloads, but throttle calls on very large streaming documents.
