# Using `@ai-patterns/provider-openai`

You are writing application or agent code with `@ai-patterns/provider-openai` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, and history invariants.

## Key Exports

- `openai(client)` — stateless `Provider` wrapping OpenAI's **Responses API** (`openai` SDK, including Azure OpenAI).
- `cleaned(messages)` — adapts multi-vendor or interrupted histories for OpenAI Responses (strips foreign `NativePart`s, fits tool-call IDs via `fitsId`/`freshId`, answers unanswered calls via `notRun`).
- `named(name)` — creates an isolated kit (`{ provider, cleaned, params, read }`) under a custom provider namespace (e.g. `"azure-openai"`).
- `params(request)`, `read(stream)` — low-level request builder and stream decoder.

## Canonical Pattern

```ts
import OpenAI from "openai";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { openai, cleaned } from "@ai-patterns/provider-openai";

const raw = openai(new OpenAI());
const gpt = (req: Request<AnyMessage>) =>
  raw({
    ...req,
    messages: cleaned(req.messages),
    settings: { model: "gpt-4.1" },
  });

const answer = await text(gpt({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **Responses API, not Chat Completions:** For OpenAI-compatible Chat Completions hosts (OpenRouter, Groq, vLLM, Ollama, Fireworks), use `@ai-patterns/provider-chat-completions` instead.
- **Bind `settings: { model }` via a closure:** `openai(client)` takes no constructor options and rejects requests missing `settings`.
- **Use `cleaned(messages)` for multi-vendor or interrupted histories:** Ensures foreign `NativePart`s are stripped and tool-call IDs fit OpenAI's 64-character limit.
- **Vendor-specific hints** belong under `settings: { openai: ... }` on parts, tools, or shapes—never as top-level properties.
- **Structured outputs require `shape.settings.openai.name`** (or `settings[name]` when using `named(name)`): `openai(client)` does not fabricate a schema format name—omitting `shape.settings.openai.name` throws before sending. Pass `shape: { schema, settings: { openai: { name: "triage" } } }` directly, or default `name` inside a `Request<PortableMessage>` wrapper closure when callers pass plain `{ schema }`:
  ```ts
  import type { PortableMessage, Request } from "@ai-patterns/conversation";

  const portableGpt = (req: Request<PortableMessage>) => {
    const own = req.shape?.settings?.openai;
    const ownShape =
      typeof own === "object" && own !== null && !Array.isArray(own)
        ? own
        : undefined;
    return raw({
      ...req,
      messages: cleaned(req.messages),
      ...(req.shape && {
        shape: {
          ...req.shape,
          settings: {
            ...req.shape.settings,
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
      settings: { model: "gpt-4.1" },
    });
  };
  ```
  Verify structured-output requests with `params()` in unit tests, because `standIn()` does not enforce OpenAI's `name` requirement.
- **Non-image file bytes require `file.settings.openai.filename`** (or `settings[name]` when using `named(name)`): Uploading non-image bytes (such as PDFs or plain text) in user messages or tool results throws before sending unless `file.settings.openai.filename` is set. Images and URL-linked files do not require `filename`.
