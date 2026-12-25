# Using `@ai-patterns/provider-anthropic`

You are writing application or agent code with `@ai-patterns/provider-anthropic` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, and history invariants.

## Key Exports

- `anthropic(client)` — stateless `Provider` wrapping `@anthropic-ai/sdk` (also works with Bedrock, Vertex, and Azure Foundry Anthropic SDK clients).
- `cleaned(messages)` — adapts multi-vendor or interrupted histories for Anthropic (strips foreign `NativePart`s, fits tool-call IDs via `fitsId`/`freshId`, answers unanswered tool calls via `notRun`).
- `fitted(schema)` (plus `boundsInWords`, `closed`) — transforms JSON Schema into Anthropic's structured-output dialect without rewriting model outputs.
- `named(name)` — creates a kit (`{ provider, cleaned, params, read }`) under a custom provider namespace.
- `params(request)`, `read(stream)` — low-level request builder and stream decoder.

## Canonical Pattern

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { anthropic, cleaned } from "@ai-patterns/provider-anthropic";

const raw = anthropic(new Anthropic());
const claude = (req: Request<AnyMessage>) =>
  raw({
    ...req,
    messages: cleaned(req.messages),
    settings: { model: "claude-sonnet-4-5", max_tokens: 4096 },
  });

const answer = await text(claude({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **`settings` requires both `model` and `max_tokens`:** Bind them in a closure before passing `claude` to `agentLoop()`, `fallback()`, or `endpoint-*`.
- **Use `cleaned(messages)` across vendors or after aborts:** Anthropic rejects foreign `NativePart`s, non-matching tool IDs (`^[a-zA-Z0-9_-]+$`), and unanswered tool calls.
- **Use `fitted(schema)` for `shape` schemas with bounds/open objects:** Anthropic's structured outputs require closed objects (`additionalProperties: false`) and reject some numeric/string bounds; pass `shape: { schema: fitted(mySchema) }` and validate the reply with `parse(mySchema, JSON.parse(raw))`.
- **Prompt caching / vendor hints:** Attach under `settings: { anthropic: { cache_control: { type: "ephemeral" } } }` on parts or tools—never add vendor fields directly on `Part` or `ToolSpec`.
