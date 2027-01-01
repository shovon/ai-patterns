# Testing Without API Keys, Schemas & History Parsing (`@ai-patterns/*`)

## 1. Test Every Agent with a Pure `standIn` Provider

Never require live API keys to test agent loops, tool error recovery, approvals, fallbacks, or interactive threads. A test stand-in is a plain `Provider<AnyMessage, Part>`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
} from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const stop: End = { type: "end", reason: "stop", usage: { input: 10, output: 5 } };

const standIn = (
  turn: (messages: readonly AnyMessage[]) => readonly Part[],
): Provider<AnyMessage, Part> =>
  async function* ({ messages }) {
    yield* turn(messages);
    yield stop;
  };

const calls = (id: string, name: string, input: unknown): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const toldSince = (messages: readonly AnyMessage[]): string[] =>
  messages
    .slice(messages.findLastIndex((m) => m.from === "user") + 1)
    .flatMap((m) =>
      m.from === "tool"
        ? m.content.map((r) =>
            r.content
              .filter((p): p is TextPart => p.type === "text")
              .map((p) => p.text)
              .join(""),
          )
        : [],
    );

test("researcher calls lookup tool and returns answer", async () => {
  const model = standIn((messages) => {
    const seen = toldSince(messages);
    return seen.length === 0
      ? [calls("c1", "lookup", { country: "Peru" })]
      : [textPart(`The capital is ${seen[0]}.`)];
  });

  const lookup = tool(
    {
      name: "lookup",
      description: "Returns a capital city.",
      schema: {
        type: "object",
        properties: { country: { type: "string" } },
        required: ["country"],
      },
    },
    async ({ country }) => [textPart(country === "Peru" ? "Lima" : "unknown")],
  );

  const agent = agentLoop(model, [lookup]);
  const answer = await text(
    agent({ messages: [user(textPart("Capital of Peru?"))] }),
  );
  assert.equal(answer, "The capital is Lima.");
});
```

### Scripted Multi-Turn Stand-In

For fixed turn sequences (e.g., empty reply retry, refusal fallback, or multi-step tool chains):

```ts
const scripted = (...turns: readonly (readonly Part[])[]): Provider<AnyMessage, Part> => {
  let i = 0;
  return standIn(() => turns[i++] ?? [textPart("done")]);
};
```

## 2. Enforced JSON Schema Subset (`parse`, `Infer`, `isSchemaError`)

`@ai-patterns/conversation` uses plain JSON Schema objects for both `ToolSpec.schema` and `ShapeSpec.schema`.

- **Enforced assertion keywords:** `type`, `properties`, `required`, `additionalProperties` (`true` or `false`), `items`, `enum`, `const`, `anyOf`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, `maxItems`.
- **Ignored annotation keywords:** `description`, `title`, `default`, `examples`, `$schema`, `$comment`.
- **Any other assertion keyword** (such as `pattern`, `format`, `oneOf`, `allOf`, `$ref`) throws a `SchemaError` (`isSchemaError(error) === true`), regardless of input. Validate extra constraints inside your tool `run()` function or after `parse()`.
- When defining a schema in a separate variable before passing it to `parse()`, add `as const` so `Infer<S>` preserves literal types (`tool()` and `resultTool()` use `const` type parameters so inline schemas don't need `as const`).

### Structured Outputs (`shape` + `partial`)

```ts
import { parse, partial, text, textPart, user } from "@ai-patterns/conversation";

const ticketSchema = {
  type: "object",
  properties: {
    category: { enum: ["billing", "technical", "general"] },
    summary: { type: "string" },
  },
  required: ["category", "summary"],
  additionalProperties: false,
} as const;

const raw = await text(
  model({
    messages: [user(textPart("My card was charged twice."))],
    shape: { schema: ticketSchema },
  }),
);
const ticket = parse(ticketSchema, JSON.parse(raw));
// While streaming text chunks, `partial(accumulatedText)` safely parses incomplete JSON for live UI display.
```

- **OpenAI & Chat Completions require `shape.settings.<provider>.name`:** Anthropic, native Gemini, and Cohere accept `{ schema }` directly, but `@ai-patterns/provider-openai` and `@ai-patterns/provider-chat-completions` (including `@ai-patterns/catalog`'s built-in `openai` and `gemini` models) throw before sending unless `shape.settings[providerName].name` is set. Pass `settings: { [providerName]: { name: "ticket" } }` on `shape`, or attach a default `name` inside your portable `Provider` wrapper closure.
- **Verify vendor requirements with `params()`:** `standIn()` does not enforce vendor-specific metadata such as `shape.settings.<provider>.name` or non-image `file.settings.<provider>.filename`; test with the target provider's `params(request)` when writing cross-vendor structured-output or file-upload code.

## 3. History Boundary Validation & Cleaning (`parseMessages`, `stripped`)

- **`parseMessages(json)`:** Always validate untrusted conversation histories loaded from disk, databases, or HTTP bodies before passing them to a `Provider` or `Session`. Checks envelopes, built-in `Part` shapes, non-empty `ToolMessage`s, and bidirectional `tool_call` / `tool_result` pairing (while preserving trailing pending calls for stop-and-resume).
- **`stripped(messages)`:** Returns a vendor-neutral copy with `native`, `reasoning`, `tool_input`, `settings`, `details`, `usage`, `id`, `model`, and `end` removed—useful for snapshot tests, logging, or compacting histories across vendors.
