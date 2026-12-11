# Sharing Agents as Plain Data

`agent(model, system, tools)` returns a closure bound to a specific `model`, tool list, and `looping()` implementation. That closure is convenient at an application entrypoint, but inflexible as a reusable module export because consumers cannot swap the model, wrap individual tool runners, or substitute a custom loop.

When sharing an agent across modules or packages, export its instructions and tools as plain data and let the caller wire them together.

## Exporting Plain Definitions

Export a factory function that returns `{ system, tools }` rather than a pre-bound `Provider`:

```ts
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent";

export const lookUpIn = (capitals: Record<string, string>) =>
  tool(
    {
      name: "look_up",
      description: "Look up the capital of a country.",
      schema: {
        type: "object",
        properties: { country: { type: "string" } },
        required: ["country"],
      },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );

export const researcherIn = (capitals: Record<string, string>) => ({
  system: [textPart("You are a researcher.")] as const,
  tools: [lookUpIn(capitals)] as const,
});
```

## Wiring at the Application Entrypoint

At the call site, assembling the default agent remains a single call to `agent()`:

```ts
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import { agent } from "@ai-patterns/agent";
import { researcherIn } from "./researcher-def.ts";

export const createResearcher = (
  model: Provider<AnyMessage, Part>,
  capitals: Record<string, string>,
) => {
  const def = researcherIn(capitals);
  return agent(model, def.system, def.tools);
};
```

## Extension Points Enabled by Plain Data

Keeping `system` and `tools` accessible before `agent()` closes over them preserves four key extension points for callers:

| Extension Point | How Callers Use Plain Definitions |
|---|---|
| Model middleware | Swap vendors, add a [fallback](/patterns/fallbacks), or transform per-turn requests by wrapping `model` before passing it to `agent()`. |
| Tool middleware | Log raw `Error` objects, enforce approval guards, serialize concurrent tool calls, or inspect side effects by wrapping each tool's `run` function before passing `def.tools` to `agent()`. See [Middleware Around an Agent](/patterns/middleware). |
| Custom loop control | When conversation history is persisted externally (for example, a file mutated mid-run by a shell tool) or requires custom stopping rules, pass `def.system`, `specsOf(def.tools)`, and `answerWith(specsOf(def.tools), runnersOf(def.tools))` to a custom [`looping()`](/patterns/agent-loop) implementation. |
| Open stream contracts | Return the `Provider` stream rather than calling `text()` inside a shared helper. Calling `text()` buffers the run and drops tool calls, reasoning chunks, and usage metadata. Leaving the stream open lets callers fold with `append()`, observe with [`@ai-patterns/observer`](/packages/observer), or call `text()` themselves when they only need the final string. |

For full details on `agent()`, `specsOf()`, `runnersOf()`, and `answerWith()`, see [`@ai-patterns/agent`](/packages/agent). For the general pattern behind plain-data factories and avoiding premature closures, see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring).
