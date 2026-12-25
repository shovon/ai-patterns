# Multi-Agent Composition, Fallbacks & Observability (`@ai-patterns/*`)

## 1. Sub-Agents as Tools

Because every `agentLoop()` / `agentWith()` is a `Provider`, wrapping a sub-agent inside a `tool()` requires no special multi-agent framework. Forward `context.signal` so cancelling the lead agent cancels all running workers, and keep each worker's history isolated:

```ts
import { text, textPart, user, type AnyMessage, type Part, type Provider } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const makeResearchTool = (workerModel: Provider<AnyMessage, Part>) => {
  const worker = agentLoop(workerModel, [lookupTool]);
  return tool(
    {
      name: "research",
      description: "Delegate a focused research question to a worker agent.",
      schema: {
        type: "object",
        properties: { question: { type: "string" } },
        required: ["question"],
      },
    },
    async ({ question }, { signal }) => {
      const answer = await text(
        worker({
          system: [textPart("Return a concise factual summary.")],
          messages: [user(textPart(question))],
          ...(signal && { signal }),
        }),
      );
      return [textPart(answer)];
    },
  );
};

// `agentLoop` executes multiple `research` calls in parallel by default.
const lead = agentLoop(leadModel, [makeResearchTool(fastModel)]);
```

- Sub-agents called via `tool()` have isolated tool namespaces—a child agent may reuse a tool name from the parent without collision.
- For dynamic per-call customization (different model, tighter turn cap, per-worker logging), compose the child `agentLoop()` / `agentWith()` directly inside the `tool()` runner.

## 2. Failover and Multi-Vendor Routing (`@ai-patterns/fallback`)

`fallback(primary, secondary, ...)` returns a standard `Provider` that tries providers in order when a provider throws before completing.

**Rules:**
- Bind each provider's `settings` via a closure first—`fallback` forwards one `Request` without vendor settings.
- Pass history through each provider's `cleaned(request.messages)` so vendor-specific `NativePart`s and incompatible tool-call IDs from earlier turns are adapted cleanly.
- `fallback()` triggers on **thrown errors** (network failures, 429/5xx, stream errors), NOT on `end: "refusal"` or `end: "length"`. To fall back on a refusal, inspect the `End` reason in a small `Provider -> Provider` wrapper.

```ts
import { fallback } from "@ai-patterns/fallback";
import { anthropic, cleaned as cleanAnthropic } from "@ai-patterns/provider-anthropic";
import { openai, cleaned as cleanOpenAI } from "@ai-patterns/provider-openai";
import type { AnyMessage, Request } from "@ai-patterns/conversation";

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

const resilientModel = fallback(primary, backup);
```

## 3. Non-Invasive Tracing (`@ai-patterns/observer`)

`traced(provider, onEvent)` wraps any `Provider` (bare model, `agentLoop`, `fallback`, or sub-agent) without changing its chunks or return values:

```ts
import { traced } from "@ai-patterns/observer";

const watched = traced(agent, (event) => {
  // event.type: "asked" | "chunk" | "ended" | "failed"
  if (event.type === "failed") console.error("Provider failed:", event.error);
});
```

## 4. Nested Agents & Interactive Prompts (`@ai-patterns/spans`)

When tools spawn nested child `Provider`s (depth ≥ 2) and you need a live tree of execution spans plus bi-directional user approvals/forms from deep inside nested tools, use `@ai-patterns/spans`:

- Import core primitives (`createSpans`, `foldSpan`, `toRoseTree`, `createAskChannel`, `askSchema`) from `@ai-patterns/spans` (runtime-agnostic, zero Node imports).
- Import `nodeAmbient` from `@ai-patterns/spans/node` in Node/Bun/Deno/Workers (`AsyncLocalStorage`-backed parent span propagation).

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import {
  createAskChannel,
  createSpans,
  foldSpan,
  toRoseTree,
  type SpanForest,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";

type Interactions = { approve: { req: { cmd: string }; res: boolean } };

let forest: SpanForest<string> = new Map();
const spans = createSpans<string>(nodeAmbient(), (ev) => {
  forest = foldSpan(forest, ev);
});
const asks = createAskChannel<Interactions>(
  () => spans.currentId(),
  (ev) => {
    if (ev.type === "ask_open") asks.respond(ev.askId, true);
  },
);

const watched = spans.provider("lead", leadAgent);
await text(watched({ messages: [user(textPart("Check repo"))] }));
const tree = toRoseTree(forest);
```
