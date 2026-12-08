# @ai-patterns/fallback

Automatic provider failover on thrown errors (`fallback`) and model refusals (`unlessRefused`) for [`@ai-patterns/conversation`](https://shovon.github.io/ai-patterns/guide/). Depends only on `@ai-patterns/conversation`.

**Full documentation:** [shovon.github.io/ai-patterns/packages/fallback](https://shovon.github.io/ai-patterns/packages/fallback)

## Install

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

## Quick Example

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";

const resilient = fallback(primaryModel, backupModel);

const answer = await text(
  resilient({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

## Documentation

- [API reference, refusal failover, multi-vendor fallbacks, and invariants](https://shovon.github.io/ai-patterns/packages/fallback)
- [Fallbacks & multi-vendor routing pattern](https://shovon.github.io/ai-patterns/patterns/fallbacks)
