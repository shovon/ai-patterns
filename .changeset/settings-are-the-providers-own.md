---
"@ai-patterns/conversation": minor
"@ai-patterns/provider-anthropic": minor
"@ai-patterns/provider-openai": minor
"@ai-patterns/provider-chat-completions": minor
"@ai-patterns/fallback": patch
"@ai-patterns/observer": patch
---

A request's `settings` are the provider's own, as they are. They are no longer kept under the provider's name.

```ts
// Before
claude({ messages, settings: { anthropic: { model: "claude-opus-5-5", max_tokens: 64000 } } });

// Now
claude({ messages, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
```

The same holds for every provider, and for one made by `named`: `named("deepseek").provider(client)` takes `settings: { model, max_tokens }`.

- **What to change:** wherever a request is written, take its settings out from under the name. Nothing else moves.
- **What stays under a name:** everything in a history that more than one provider may read. A native part's `provider`, every `details`, a hint on a part, and the settings of a tool, a result and a shape are as they were. So one history still passes between vendors as it did.
- **In the types,** `Request.settings` in `@ai-patterns/conversation` is `unknown`, and each provider's request type says the rest: `AnthropicRequest["settings"]` is `AnthropicSettings`.
- **Two vendors behind one function are each bound first.** A fallback hands both the request it was given. So each provider is bound to its own settings with a closure, and the request carries none. The `fallback` README shows it, and `fallback` itself has not changed.

What the caller now bears, where the name used to stand guard:

- **Settings written for one vendor and given to another are sent.** Nothing on them says whose they are. Before, a request with nothing under a provider's name was refused before anything was sent. A request with no settings at all is still refused.
- **Two vendors of one form share one type for their settings,** so Claude's given in place of DeepSeek's compiles.
- **Two unbound providers of two vendors in one fallback are both handed the one `settings`,** secrets included. Bind each first.

`@ai-patterns/fallback` and `@ai-patterns/observer` change in their READMEs alone. Both show a provider bound to its settings, and the observer's shows where a tracer goes to see what was asked.
