# Using `@ai-patterns/observer`

You are writing application or agent code with `@ai-patterns/observer` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` and stream invariants.

## Key Exports

- `traced(provider, observe)` — wraps any `Provider` (model, `agentLoop`, `agentWith`, `fallback`, sub-agent) without altering its yielded chunks or errors.
- `Seen` — discriminated event union delivered to `observe` (`asked`, `chunk`, `ended`, `failed`).

## Canonical Pattern

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const watched = traced(agent, (event) => {
  if (event.type === "asked") console.info("request started");
  if (event.type === "failed") console.error("request failed", event.error);
});

const answer = await text(watched({ messages: [user(textPart("Hello"))] }));
```

## Package-Specific Guardrails

- **Non-invasive boundary:** `traced()` preserves `Provider` closure—compose it outside `agentLoop()` / `agentWith()` or around individual model calls or sub-agent providers.
- **Keep `observe` side-effect-safe:** Do not yield custom chunks or mutate the request/chunk objects passed to `observe`.
- **Nested sub-agents (depth ≥ 2) with parent-child trees or interactive prompts:** Use `@ai-patterns/spans` instead of flat `traced()` callbacks.
