# @ai-patterns/fallback

A second provider for when the first cannot answer, for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md).

A provider can let you down in two ways. It can fail, which throws. Or it can decline, which does not: its turn ends with `refusal`. There is a function for each, and what either gives back is a provider.

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";

const steady = fallback(first, second);

const said = await text(
  steady({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

- **`first` and `second` are any two providers.** Two models, two agents, or one of each, and of one vendor or [of two](#two-vendors).
- **It keeps nothing.** Each request is tried from the start, with `first`.
- **It knows no vendor.** The request reaches whichever is asked as it was given.
- **It has no options.** [What each decides](#what-each-decides) lists every rule there is. For another rule, copy the few lines from [A fallback](https://shovon.github.io/ai-patterns/patterns/a-fallback), which shows them whole.

## When the first fails

`fallback(first, second)` is `first`, or `second` when `first` fails before it has said anything.

```ts
import { fallback } from "@ai-patterns/fallback";

const steady = fallback(first, second);
```

- **Once a chunk has come it has been shown, and cannot be taken back.** A failure after that is thrown to whoever is reading.
- **A request you cancelled is not tried again.** It throws, as it would have.
- **What it gives back is a provider, so it can be either half of another.** A list of them folds into one, tried in order:

  ```ts
  const any = [first, second, third].reduce(fallback);
  ```

## When the first declines

`unlessRefused(first, second)` is `first`, or `second` when `first` declines.

```ts
import { unlessRefused } from "@ai-patterns/fallback";

const careful = unlessRefused(first, second);
```

A refusal is only known when the turn ends, after whatever was said on the way. So this one holds everything `first` gives until it has ended.

- **Nothing arrives piece by piece.** While `first` works, its reader is shown nothing. That is the price of being able to take a refusal back.
- **What is kept comes out as the chunks that came,** so the reader gets what `first` gave.

Anthropic can do this on its side, for its own models, and then nothing is held back. See [Fallbacks](https://shovon.github.io/ai-patterns/anthropic/betas#fallbacks).

## Both at once

Each is a provider made from providers, so one goes inside the other. This gives way when `first` fails or declines:

```ts
const either = fallback(unlessRefused(first, second), second);
```

## Two vendors

The two need not be alike. So one vendor's model can stand behind another's. Each provider is first put in a closure that binds it to its own settings and puts its own cleaning before it. The request then carries no settings, and each vendor is sent a history it will take:

```ts
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { anthropic, cleaned as forClaude, type AnthropicRequest } from "@ai-patterns/anthropic-provider";
import { openai, cleaned as forGpt, type OpenAIRequest } from "@ai-patterns/openai-provider";
import { fallback, unlessRefused } from "@ai-patterns/fallback";

const claude = anthropic(new Anthropic());
const gpt = openai(new OpenAI());

// Each vendor's provider, with its own cleaning before it and its own settings bound.
const opus = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    messages: forClaude(request.messages),
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });
const gpt55 = (request: Omit<OpenAIRequest, "settings">) =>
  gpt({ ...request, messages: forGpt(request.messages), settings: { model: "gpt-5.5" } });

// Claude, or GPT when Claude fails or declines.
const either = fallback(unlessRefused(opus, gpt55), gpt55);

const said = await text(either({ messages: [user(textPart("What is the capital of Peru?"))] }));
```

- **A fallback hands both the request as it was given.** It knows nothing of settings, and changes nothing in a history. So what each vendor needs is put with its provider before the two are put together.
- **The stream gives the parts of whichever answered.** It is folded as any stream is, and what was folded goes back through the same fallback. The history then holds both vendors' turns, and each vendor's `cleaned` leaves out what only the other understands.
- **A vendor's cleaning goes inside the fallback, around its own provider.** Around the whole fallback, one vendor's cleaning would be applied to both.
- **An edit that knows no vendor can go around the whole fallback,** such as cutting a long history down.
- **Nothing in `fallback` names a vendor.** It holds of any two providers, whatever each one's request and parts are.

### If a vendor's cleaning is left out

A provider sends the history it is given. Behind a fallback of two vendors, that history comes to hold the other vendor's turns, and without `cleaned` they are sent as they are:

- **The other vendor's `native` parts go along,** such as its kept reasoning. A vendor may refuse them. One that passes over what it does not know may say nothing.
- **An id one vendor made may be refused by the other.**
- **A call with no result is refused by both,** as it is with one vendor alone.

Each is met as the vendor's own error. See [A history a vendor will not take](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#a-history-a-vendor-will-not-take).

The first was run against both APIs on 2026-12-05. A turn GPT made, with its reasoning kept, was sent to Claude as it is, and Anthropic refused it: "Input tag 'reasoning' found using 'type' does not match any of the expected tags". With `cleaned` before the provider, the same history was taken, and Claude went on from it. The other way about was not seen: Claude did not think in the turn it made, so there was nothing of its own to send to OpenAI.

### A shape with a bound in it

A provider sends a `shape`'s schema as it was written, and the two vendors do not take the same one. OpenAI takes a `maximum`. Anthropic refuses it. So a request whose schema has a bound is taken by `gpt55` and refused by `opus`, until Claude's function fits it:

```ts
import { cleaned as forClaude, fitted } from "@ai-patterns/anthropic-provider";

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    shape: request.shape && { ...request.shape, schema: fitted(request.shape.schema) },
    messages: forClaude(request.messages),
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  });
```

- **The request keeps the schema as you wrote it.** GPT is sent the bound, and `parse` is given the same schema whoever answered.
- **A schema with closed objects and no bounds needs none of this.** Both vendors take it as it is.
- **Left out, nothing fails, and Claude never answers.** Anthropic's refusal is a failure before a word, so `fallback` gives way to GPT every time. Only [watching](#watching-a-bound-provider) shows it.
  - Run against both APIs on 2026-12-06, with a `maximum` in the schema. Fitted, Claude answered. As written, Anthropic refused it with a 400, GPT was asked, and GPT answered.
- See [A schema Anthropic will not take](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md#a-schema-anthropic-will-not-take).

### If the two are not bound

Two providers of two vendors can be put in a fallback as they are, and the settings said on the request:

```ts
const unbound = fallback(claude, gpt);

unbound({ messages, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
```

It compiles, since that value fits both vendors' types for settings. It is not what you want:

- **Both are handed the one `settings`.** A request's settings carry no name, so the second vendor is sent everything written for the first: its model, and whatever else is there.
- **Settings can hold a secret,** such as the `authorization_token` of an entry in Anthropic's `mcp_servers`. It goes to the second vendor too.
- **What happens next is each vendor's to say, and may not show.** Both ways were run on 2026-12-05:
  - With Claude's settings, and Claude failing: OpenAI was asked for `claude-haiku-5-5`, and refused with "Unknown parameter: 'max_tokens'". The caller is thrown that.
  - With GPT's settings: Anthropic was asked for `gpt-5.4-mini`, and refused. The fallback then asked GPT, which answered. Nothing told the caller that Claude was never going to answer.

`fallback` does not guard against this. The library is the plain layer, and a guard is yours to build on it. Binding each provider first is the whole of the cure.

Two clients of one vendor are another matter. They may share their settings through the request, and nothing is wrong with that.

### Watching a bound provider

A function put around a bound provider is shown a request with no `settings`. To see what was asked, watch the vendor's provider before it is bound:

```ts
import { traced } from "@ai-patterns/observer";

const watched = traced(claude, see);

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  watched({ ...request, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
```

It is the same closure, with one more function inside it.

### Run against both APIs

The fallback above was run against Anthropic's API and OpenAI's on 2026-12-05, with `claude-haiku-5-5` first and `gpt-5.4-mini` second, each bound to its settings with its own cleaning before it, as shown. Who was asked, and how each ended, was seen with a tracer around each vendor's provider, put there before it was bound. It was first run on 2026-12-04, in an earlier form, and did the same then.

| | What happened |
|---|---|
| Claude answered | Its reply was given, and GPT was not asked |
| Claude failed before a word | GPT was asked, and its reply was given |
| Both failed | GPT's failure was thrown |
| The request was cancelled, before it was sent and while Claude was answering | The cancellation was thrown, and GPT was not asked |
| The first declined | The second was asked, and nothing of the first's turn was shown. This was seen with the two the other way about: `gpt-4.1-mini` first, and Claude second |
| One conversation, across a failure | A turn GPT made, with its reasoning, and then one Claude made. And the other way about. Each went on from what the other had said |
| An agent whose model is the fallback | Claude made a turn's two calls and then failed. GPT answered from those calls and their results |

Not seen: Claude declining, so that GPT is asked. None of three of Claude's models ended a turn as `refusal` in what was tried.

## What each decides

| | `fallback` | `unlessRefused` |
|---|---|---|
| **When `second` is asked** | `first` threw, had given no chunk, and the request's `signal` is not aborted | The last chunk `first` gave is an `end` whose reason is `refusal` |
| **What `second` is asked with** | The request as it was given | The same |
| **What is shown of `first`** | Every chunk, as it comes | Nothing until it has ended. Then all of it, or none |
| **`first` fails after a chunk** | The failure is thrown | The failure is thrown, and nothing was shown |
| **`first` fails before any chunk** | `second` is asked | The failure is thrown |
| **What becomes of `first`'s failure, when `second` is asked** | It is dropped | — |
| **`second` fails** | Its failure is thrown | Its failure is thrown |
| **`first` ends having given nothing** | That is its answer, and `second` is not asked | The same |
| **A turn of `first`'s that declined on the way, with more after it** | — | It is kept: only the last chunk counts |

Two of these are worth a second look:

- **`fallback` drops the first one's failure.** Nobody is told why `second` was asked. To be told, put a tracer around `first`: `traced` in [`@ai-patterns/observer`](https://github.com/shovon/ai-patterns/blob/main/packages/observer/README.md) hands the failure to a function of yours.
- **`unlessRefused` reads one thing, the last chunk.** A stream that ends on a tool's result, or with no `end` at all, is passed on as it came.

## What holds

These are tested, for providers that answer, fail at once, and fail after they have begun.

- **A first that answers is read as it is.** `fallback(first, second)` gives `first`'s chunks, one for one, and `second` is never asked. So does `unlessRefused`, for a first that does not decline.
- **A provider that fails at once changes nothing.** `fallback(failing, other)` is read as `other` is.
- **Two that are not alike go behind one.** With providers that take different requests and give different parts, the fallback takes a request both take and gives the parts of either.
- **Three fall back the same way however they are paired.** `fallback(fallback(a, b), c)` is read as `fallback(a, fallback(b, c))` is. So the order of a list is all that matters.

## Limits

- **A fallback does not know why the first failed.** A request that is refused for what it holds, such as one that is too long, is sent to `second` as it was, and may fail there too.
- **The request has to be one both take.** For [two vendors](#two-vendors), each is bound to its settings first, so that the request both take carries none. That pairing has been [run against both APIs](#run-against-both-apis), with Anthropic's provider and OpenAI's. One path of it has not: Claude first, and declining.
- **Nothing is retried.** `first` is asked once. Asking it again after a wait is a function of your own.
