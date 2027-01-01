# Using `@ai-patterns/provider-chat-completions`

You are writing application or agent code with `@ai-patterns/provider-chat-completions` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, and history invariants.

## Key Exports

- `named(vendorName)` — builds a named Chat Completions kit `{ provider, cleaned, params, read }` for any OpenAI-compatible host (OpenRouter, Groq, Fireworks, Together, vLLM, Ollama, LiteLLM, etc.).
- `notRun(call)` — helper `ToolResult` for unanswered tool calls.

## Canonical Pattern

```ts
import OpenAI from "openai";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/provider-chat-completions";

const groqKit = named("groq");
const rawGroq = groqKit.provider(
  new OpenAI({
    baseURL: "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
  }),
);

const groq = (req: Request<AnyMessage>) =>
  rawGroq({
    ...req,
    messages: groqKit.cleaned(req.messages),
    settings: { model: "llama-3.3-70b-versatile" },
  });

const answer = await text(groq({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **Always instantiate via `named("<vendor>")`:** Unlike single-vendor providers, Chat Completions targets many distinct hosts. Giving each host its own name keeps `NativePart`s, `settings`, and `details` isolated when mixing multiple OpenAI-compatible vendors in one history.
- **Use `kit.cleaned(messages)` when switching vendors:** Strips foreign `NativePart`s and answers dangling tool calls so Chat Completions APIs accept cross-vendor histories.
- **For OpenAI's native Responses API**, prefer `@ai-patterns/provider-openai`.
- **Structured outputs require `shape.settings[vendorName].name`:** The adapter does not fabricate a schema format name—omitting `shape.settings[vendorName].name` throws before sending. Pass `shape: { schema, settings: { groq: { name: "triage" } } }` directly, or default `name` inside a `Request<PortableMessage>` wrapper closure when callers pass plain `{ schema }`:
  ```ts
  import type { PortableMessage, Request } from "@ai-patterns/conversation";

  const portableGroq = (req: Request<PortableMessage>) => {
    const own = req.shape?.settings?.groq;
    const ownShape =
      typeof own === "object" && own !== null && !Array.isArray(own)
        ? own
        : undefined;
    return rawGroq({
      ...req,
      messages: groqKit.cleaned(req.messages),
      ...(req.shape && {
        shape: {
          ...req.shape,
          settings: {
            ...req.shape.settings,
            groq: {
              ...ownShape,
              name:
                ownShape && "name" in ownShape && typeof ownShape.name === "string"
                  ? ownShape.name
                  : "answer",
            },
          },
        },
      }),
      settings: { model: "llama-3.3-70b-versatile" },
    });
  };
  ```
  Verify structured-output requests with `groqKit.params()` in unit tests, because `standIn()` does not enforce the `name` requirement.
- **Non-image file bytes require `file.settings[vendorName].filename`:** Uploading non-image bytes (such as PDFs) in user messages throws before sending unless `file.settings[vendorName].filename` is set. Unlike OpenAI Responses, Chat Completions also rejects non-image URLs and any files inside tool results before sending.
