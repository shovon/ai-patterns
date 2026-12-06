---
"@ai-patterns/observer": minor
"@ai-patterns/fallback": minor
---

Two packages are new. Each holds patterns that the site's pages teach, for once you know how they work. Each needs `@ai-patterns/conversation` and nothing else, and what either gives back is a provider.

`@ai-patterns/observer` is what lets you see what a provider does, with the provider left as it was.

```ts
import { traced, heard, inView, isWork, open } from "@ai-patterns/observer";

// Everything that happens to one provider, handed to a function of yours.
const watched = traced(model, (seen) => {
  if (seen.type === "failed") console.log(seen.error);
});

// A sub-agent's work, in the stream of a reader that asks for it.
const lead = open((say) => leadWith(heard(() => "the researcher", researcher, say)));
for await (const chunk of inView(lead)({ messages })) {
  if (isWork(chunk)) console.log(chunk.by, chunk.part.type);
  else messages = append(messages, chunk);
}
```

- `traced(provider, see)` hands `see` plain values: what was asked, each chunk, and how the run ended. Every run ends once, as `finished`, `failed` or `left`. It decides no wording.
- `open`, `heard` and `inView` bring what is done inside an agent's tools into view, and change no agent to do it. A reader that asks for nothing reads the agent as it was.

`@ai-patterns/fallback` is a second provider for when the first cannot answer.

```ts
import { fallback, unlessRefused } from "@ai-patterns/fallback";

const steady = fallback(first, second);
const careful = unlessRefused(first, second);
```

- `fallback(first, second)` is `first`, or `second` when `first` fails before it has said anything. A request you cancelled is not tried again.
- `unlessRefused(first, second)` is `first`, or `second` when `first` declines. It shows nothing of `first` until `first` has ended.
- The two need not be alike, so one vendor's model can stand behind another's. Each is bound to its own settings first, so the request both take carries none, and what comes back gives the parts of either.
