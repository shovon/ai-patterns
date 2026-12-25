# Using `@ai-patterns/provider-gemini`

You are writing application or agent code with `@ai-patterns/provider-gemini` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider`, `append()`, and history invariants.

## Key Exports

- `gemini(client)` — stateless `Provider` wrapping Google's `@google/genai` **Interactions API** (AI Studio and Vertex AI).
- `cleaned(messages)` — adapts multi-vendor or interrupted histories for Gemini.
- `resumed(client, id, opts?)` and `joined(stream, resume)` — recover and stitch long-running or disconnected Gemini Interactions streams.
- `named(name)` — creates an isolated kit (`{ provider, cleaned, resumed, params, read }`) under a custom namespace (e.g. `"vertex"`).
- `params(request)`, `read(stream)` — low-level request builder and stream decoder.

## Canonical Pattern

```ts
import { GoogleGenAI } from "@google/genai";
import { text, textPart, user, type AnyMessage, type Request } from "@ai-patterns/conversation";
import { gemini, cleaned } from "@ai-patterns/provider-gemini";

const raw = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
const model = (req: Request<AnyMessage>) =>
  raw({
    ...req,
    messages: cleaned(req.messages),
    settings: { model: "gemini-2.5-flash" },
  });

const answer = await text(model({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **Uses the Interactions API (`@google/genai`), not legacy `generateContent`:** Pass a `GoogleGenAI` client; bind `settings: { model }` via closure.
- **Long decodes and disconnects:** For background or long-running decodes that may drop mid-stream, combine `joined()` with `resumed()` so the stream resumes transparently without breaking `append()`.
- **Multi-vendor histories:** Pass `messages` through `cleaned(req.messages)` before calling Gemini so foreign `NativePart`s and unanswered tool calls are normalized.
