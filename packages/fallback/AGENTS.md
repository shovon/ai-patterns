# Using `@ai-patterns/fallback`

You are writing application or agent code with `@ai-patterns/fallback` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` and history invariants.

## Key Exports

- `fallback(...providers)` — returns a `Provider` that tries each provider in order when the previous one throws before completing.

## Canonical Pattern

```ts
import type { AnyMessage, Request } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";
import { anthropic, cleaned as cleanAnthropic } from "@ai-patterns/provider-anthropic";
import { openai, cleaned as cleanOpenAI } from "@ai-patterns/provider-openai";

const primary = (req: Request<AnyMessage>) =>
  anthropic(anthropicClient)({
    ...req,
    messages: cleanAnthropic(req.messages),
    settings: { model: "claude-sonnet-4-5", max_tokens: 4096 },
  });

const backup = (req: Request<AnyMessage>) =>
  openai(openaiClient)({
    ...req,
    messages: cleanOpenAI(req.messages),
    settings: { model: "gpt-4.1" },
  });

const resilient = fallback(primary, backup);
```

## Package-Specific Guardrails

- **Bind each provider's `settings` and `cleaned()` first:** `fallback()` passes the same `Request` to each provider; vendor-specific settings and multi-vendor history cleaning must be wrapped around each candidate provider via closures.
- **Fails over on thrown errors only:** `fallback()` does not switch on `End.reason === "refusal"` or `"length"` (those are valid completed streams). To retry on a refusal, wrap the provider in a small `Provider -> Provider` combinator that inspects `End.reason`.
- **Respects `request.signal`:** Aborting `signal` stops failover immediately instead of trying backup providers.
