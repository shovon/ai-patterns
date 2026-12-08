# @ai-patterns/observer

Non-invasive provider tracing (`traced`) and sub-agent stream observation (`open`, `heard`, `inView`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/packages/observer](https://shovon.github.io/ai-patterns/packages/observer)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const watched = traced(model, (event) => {
  if (event.type === "asked") console.log("request started");
  if (event.type === "failed") console.error("request failed", event.error);
});

const answer = await text(
  watched({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

## Documentation

- [API reference, event shapes, limits, and invariants](https://shovon.github.io/ai-patterns/packages/observer)
- [Tracing providers pattern](https://shovon.github.io/ai-patterns/patterns/tracing)
- [Observing sub-agents pattern](https://shovon.github.io/ai-patterns/patterns/observing-sub-agents)
