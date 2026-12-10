---
"@ai-patterns/provider-anthropic": patch
---

New: `named`, for another vendor's API that works like Anthropic's. `named("deepseek")` gives `params`, `read` and `provider`, under that vendor's name. `anthropic`, `params` and `read` are what `named("anthropic")` gives.

Before, a client pointed at such a vendor worked, but everything went by the name `anthropic`. The vendor's thinking was stored as Anthropic's, and sent to Anthropic later with a signature Anthropic did not make. Under its own name, each provider's native parts can be told from the other's, and each one's `cleaned` keeps its own.

The types that hold the name now take it: `AnthropicRequest<"deepseek">`, `AnthropicMessage<"deepseek">`, `AnthropicOut<"deepseek">` and the rest. With no name given, each is Anthropic's, as before.

Nothing breaks. One error reads differently: a request with no settings is now told it "needs this provider's settings", where it said "Anthropic's settings".
