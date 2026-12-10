---
"@ai-patterns/conversation": minor
"@ai-patterns/provider-anthropic": minor
"@ai-patterns/fallback": patch
---

The Anthropic provider sends a `shape`'s schema as it was written. Where it changed the schema so that Anthropic would take it, it has stopped, and the change is a helper that the caller applies: `fitted`.

```ts
import { anthropic, fitted } from "@ai-patterns/provider-anthropic";

// Before: the provider did this without a word.
// Now: say so.
const reply = claude({ messages, shape: { schema: fitted(person) }, settings });

// The answer is checked against the schema as written, as before.
const answer = parse(person, JSON.parse(await text(reply)));
```

What the provider did to a schema, and no longer does:

- **Took out `minimum`, `maximum`, `minLength`, `maxLength`, `maxItems` and a `minItems` above 1,** and said each in the schema's description: "Must be 40 or fewer characters long."
- **Closed every object** with `additionalProperties: false`.
- **Refused an open object with no listed properties** before anything was sent.

The provider now sends the schema as it is and refuses none. `fitted` does what gets a schema taken, and no more: it closes every object, and it moves `minimum`, `maximum`, `maxItems` and a `minItems` above 1 into words, which are the bounds Anthropic refuses. It leaves `minLength` and `maxLength` as they were written, since Anthropic takes them. The OpenAI and Chat Completions providers always sent a schema as written, and have not changed.

- **`fitted` is exported from `@ai-patterns/provider-anthropic`.** `named(name)` does not give one: the rule needs no name.
- **It gives back a copy and leaves the schema as it was.** A schema that needs nothing is given back as it is, and fitted twice is fitted once.
- **It throws for an open object with no listed properties,** saying where: `cannot close an object with no listed properties (rows[])`. The error no longer begins with a provider's name.
- **Its two rules are exported too:** `boundsInWords` and `closed`. Each takes one schema, and `fitSchema` takes it through every schema inside another, so one change and not the other is a line: `fitSchema(person, boundsInWords)`.
- **Behind a fallback of two vendors, the fitting goes in the function that binds Claude,** beside its settings and its cleaning. The `fallback` README shows it, and `fallback` itself has not changed.

What the caller now bears. Each of these worked with no word from the caller, and now needs `fitted`, or meets Anthropic's own error:

- **A schema with `minimum`, `maximum`, `maxItems` or a `minItems` above 1.** Anthropic refuses it. OpenAI takes it as written.
- **A schema with an object that is not closed.** Anthropic refuses it. So does OpenAI's Responses API, unless `strict: false` is said.
- **Behind a `fallback`, with Claude first, nothing fails.** Anthropic's refusal is a failure before a word, so the fallback gives way every time and Claude never answers.

A length is the one thing that changes with no way back in `fitted`. The provider used to say a `minLength` or `maxLength` in the description. Now it reaches Anthropic as written, fitted or not, and nothing says it in words. Under a `maxLength` of 5, one model was seen to write 139 characters, so `parse` is still what holds an answer to a length. To have it said in words, write it in the schema's `description`.

In `@ai-patterns/conversation` only the README and comments change: a provider sends a schema as it was written, and `fitSchema` is for a helper and not for what makes a provider's request.
