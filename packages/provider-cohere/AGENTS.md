# Using `@ai-patterns/provider-cohere`

You are writing application or agent code with `@ai-patterns/provider-cohere` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, and history invariants.

## Key Exports

- `cohere(client)` — stateless `Provider` wrapping Cohere's **v2 Chat API** (`cohere-ai`). Supports native document grounding, inline streaming `SourcePart` citations, reasoning, tools, and vision.
- `cleaned(messages)` — adapts multi-vendor or interrupted histories for Cohere (strips foreign `NativePart`s and answers unanswered tool calls via `notRun`).
- `named(name)` — creates an isolated kit (`{ provider, cleaned, params, read }`) under a custom provider namespace.
- `params(request)`, `read(stream)` — low-level request builder and stream decoder.

## Canonical Pattern

```ts
import { CohereClientV2 } from "cohere-ai";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { cohere, cleaned } from "@ai-patterns/provider-cohere";

const raw = cohere(new CohereClientV2({ token: process.env.COHERE_API_KEY }));
const command = (req: Request<AnyMessage>) =>
  raw({
    ...req,
    messages: cleaned(req.messages),
    settings: { model: "command-a-03-2025" },
  });

const answer = await text(command({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **Bind `settings: { model }` via closure** before passing `command` to `agentLoop()`, `fallback()`, or `endpoint-*`.
- **Use `cleaned(messages)` for cross-vendor histories** so foreign `NativePart`s and unanswered tool calls are handled cleanly.
- **Reading inline citations:** Cohere emits standard `SourcePart`s directly after supported text; use `supported(turn.content, index)` from `@ai-patterns/conversation` to extract the exact cited span.
