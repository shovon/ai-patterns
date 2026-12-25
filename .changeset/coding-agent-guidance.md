---
"@ai-patterns/conversation": minor
"@ai-patterns/agent-loop": minor
"@ai-patterns/fallback": minor
"@ai-patterns/observer": minor
"@ai-patterns/spans": minor
"@ai-patterns/provider-anthropic": minor
"@ai-patterns/provider-openai": minor
"@ai-patterns/provider-chat-completions": minor
"@ai-patterns/provider-gemini": minor
"@ai-patterns/provider-cohere": minor
"@ai-patterns/endpoint-anthropic": minor
"@ai-patterns/endpoint-openai": minor
"@ai-patterns/endpoint-chat-completions": minor
"@ai-patterns/endpoint-vercel-ui": minor
---

Add coding-agent guidance and zero-discovery guardrails across all packages:

- Ship version-locked `AGENTS.md` files inside every npm package tarball (`packages/*/package.json` `"files"`), including the canonical guide and focused `agents/` slices in `@ai-patterns/conversation`, plus 1-line discovery pointers in every package `README.md`.
- Upgrade JSDoc with `@example` blocks and explicit anti-pattern warnings on core `@ai-patterns/conversation` and `@ai-patterns/agent-loop` exports so compiled `.d.ts` files guide agents automatically.
- Make `SchemaError` messages in `@ai-patterns/conversation` self-correcting by listing the enforced JSON Schema keyword subset and recommending runner-side validation for extra constraints.
