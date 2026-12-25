# @ai-patterns/spans

Rose Tree execution spans (`createSpans`, `foldSpan`, `toRoseTree`) and bi-directional interactive prompt channel (`createAskChannel`, `askSchema`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`; the root entry has zero Node-specific imports.

**Full documentation:** [shovon.github.io/ai-patterns/packages/spans](https://shovon.github.io/ai-patterns/packages/spans)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/spans
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { createAskChannel, createSpans, foldSpan, toRoseTree, type SpanForest } from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";

type Interactions = { approve: { req: { cmd: string }; res: boolean } };

let forest: SpanForest<string> = new Map();
const spans = createSpans<string>(nodeAmbient(), (ev) => {
  forest = foldSpan(forest, ev);
});
const asks = createAskChannel<Interactions>(() => spans.currentId(), (ev) => {
  if (ev.type === "ask_open") asks.respond(ev.askId, true);
});

const watchedModel = spans.provider("chat", model);
const reply = await text(watchedModel({ messages: [user(textPart("Hello"))] }));
const tree = toRoseTree(forest);
```

## Documentation

- [API reference, event shapes, and invariants](https://shovon.github.io/ai-patterns/packages/spans)
- [Nested Agents, Span Trees & Leaf Invariants](https://shovon.github.io/ai-patterns/patterns/nested-agents)
- [Mathematical Model & Architecture](https://shovon.github.io/ai-patterns/foundations/mathematical-model)

## For Coding Agents

Add these lines to your project's `AGENTS.md` or `CLAUDE.md` so coding agents read the installed version's rules before writing code:

```md
When using @ai-patterns/*, read node_modules/@ai-patterns/conversation/AGENTS.md and node_modules/@ai-patterns/spans/AGENTS.md first.
```

Or install the skill (`npx skills add shovon/ai-patterns`) or point your agent at [shovon.github.io/ai-patterns/llms.txt](https://shovon.github.io/ai-patterns/llms.txt).
