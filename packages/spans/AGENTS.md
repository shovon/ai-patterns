# Using `@ai-patterns/spans`

You are writing application or agent code with `@ai-patterns/spans` (not modifying this library). **Read `node_modules/@ai-patterns/conversation/AGENTS.md` first** for core `Provider` and harness invariants.

## Key Exports

- **Root entry (`@ai-patterns/spans` — zero Node imports, browser/edge safe):**
  - `createSpans(ambient, onEvent, onSpanClose?, options?)` — creates a `SpanScope` (`spans.scope(name, provider)`, `spans.provider(name, provider)`, `spans.answer(answer)`, `spans.emit(detail, spanId?)`, `spans.currentId()`).
  - `foldSpan(forest, event)`, `toRoseTree(forest, opts?)`, `agentDepth(forest, id)`, `breadcrumb(forest, id)`, `spanResult(node)`, `spanEnd(node)`.
  - `createAskChannel<I, Meta = unknown>(getSpanId, onEvent?, options?)`, `askSchema` — bi-directional interactive prompt/approval channel scoped to active spans, supporting injectable `options.now`, `openedAt`/`closedAt` timing, portable `AskCancelCause`, and non-secret settlement `meta` on `respond` / `cancel` / `cancelBySpan` / `cancelAll`.
- **Node/Bun/Deno/Workers entry (`@ai-patterns/spans/node`):**
  - `nodeAmbient()` — `AsyncLocalStorage`-backed `Ambient` context for automatic parent-span propagation across async tool and sub-agent calls.

## Canonical Pattern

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

const watched = spans.provider("root", agent);
await text(watched({ messages: [user(textPart("Hello"))] }));
const tree = toRoseTree(forest);
```

## Package-Specific Guardrails

- **Keep `@ai-patterns/spans` browser-clean:** Only import `nodeAmbient` from `@ai-patterns/spans/node` in server/CLI runtimes; never import `node:async_hooks` in shared UI code.
- **When to use `@ai-patterns/spans`:** Reach for `createSpans` + `createAskChannel` when tools spawn nested child `Provider`s (depth ≥ 2) needing parented span trees or nested interactive approvals. For single-level harnesses, flat keyed `call.id` handles are simpler.
