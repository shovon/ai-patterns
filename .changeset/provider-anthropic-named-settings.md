---
"@ai-patterns/provider-anthropic": minor
---

Parameterize `Settings` on `named()` and `AnthropicRequest`, and relax `thinking.signature` for non-Anthropic vendors:

- `named<Name, Settings = AnthropicSettings>(name)` and `AnthropicRequest<Name, Settings = AnthropicSettings>` now accept an optional `Settings extends object` type parameter so composition roots can extend or narrow vendor-specific `request.settings` (such as DeepSeek's `deepseek_web_search` / `deepseek_read_url` tools or OpenRouter's `provider` / `models` routing fields) without casts, while keeping `AnthropicSettings` itself strict and non-generic.
- `AnthropicNative<Name>` now relaxes `BetaThinkingBlock.signature` to `signature?: string` whenever `[Name] extends ["anthropic"]` is false (matching Anthropic-compatible endpoints such as Ollama that omit thinking signatures), while keeping `signature: string` required under direct `anthropic()`.
