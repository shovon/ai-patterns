# Sharing Agents as Plain Data

`agentLoop(model, tools)` returns a closure bound to a specific `model`, tool list, and `loop()` implementation. That closure is convenient at an application entrypoint, but inflexible as a reusable module export because consumers cannot swap the model, wrap individual tool runners, or substitute a custom loop.

When sharing an agent across modules or packages, export its instructions and tools as plain data and let the caller wire them together.

## Exporting Plain Definitions

Export a factory function that returns `{ system, tools }` rather than a pre-bound `Provider`:

```ts
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";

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

At the call site, bind `def.system` onto the provider closure (the same way vendor `settings` are bound) and wrap it with `agentLoop()`:

```ts
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import { agentLoop } from "@ai-patterns/agent-loop";
import { researcherIn } from "./researcher-def.ts";

export const createResearcher = (
  model: Provider<AnyMessage, Part>,
  capitals: Record<string, string>,
) => {
  const def = researcherIn(capitals);
  const withSystem: Provider<AnyMessage, Part> = (request) =>
    model({
      ...request,
      system: [...def.system, ...(request.system ?? [])],
    });
  return agentLoop(withSystem, def.tools);
};
```

## Extension Points Enabled by Plain Data

Keeping `system` and `tools` accessible before `agentLoop()` closes over them preserves four key extension points for callers:

| Extension Point | How Callers Use Plain Definitions |
|---|---|
| Model middleware | Swap vendors, add a [fallback](/patterns/fallbacks), choose how `def.system` combines with `request.system`, or transform per-turn requests by wrapping `model` before passing it to `agentLoop()`. |
| Tool middleware | Log raw `Error` objects, enforce approval guards, serialize concurrent tool calls, or inspect side effects by wrapping each tool's `run` function before passing `def.tools` to `agentLoop()`. See [Middleware Around an Agent](/patterns/middleware). |
| Custom loop control | When conversation history is persisted externally (for example, a file mutated mid-run by a shell tool) or requires custom stopping rules, pass `def.system`, `def.tools.map((t) => t.spec)`, and `answerWith(def.tools)` to a custom [`loop()`](/patterns/agent-loop) implementation. |
| Open stream contracts | Return the `Provider` stream rather than calling `text()` inside a shared helper. Calling `text()` buffers the run and drops tool calls, reasoning chunks, and usage metadata. Leaving the stream open lets callers fold with `append()`, observe with [`@ai-patterns/observer`](/packages/observer), or call `text()` themselves when they only need the final string. |

For full details on `agentLoop()`, `tool()`, and `answerWith()`, see [`@ai-patterns/agent-loop`](/packages/agent-loop). For the general pattern behind plain-data factories and avoiding premature closures, see [Deferred Wiring & Capability Passing](/foundations/deferred-wiring). For how to keep library seams open while choosing between flat composition, imperative loops, and shared app-local runners at application entrypoints, see [Composition Roots & Anti-Patterns](/foundations/composition-roots-and-anti-patterns).
