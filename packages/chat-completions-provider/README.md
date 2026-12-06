# @ai-patterns/chat-completions-provider

The Chat Completions form of OpenAI's API as a provider for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md).

It is the form most other vendors serve. "An API like OpenAI's" almost always means this one. A provider here is made under the name of whoever serves it:

```sh
npm install @ai-patterns/conversation @ai-patterns/chat-completions-provider openai
```

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/chat-completions-provider";

// OpenAI's SDK, pointed at the vendor's address.
const client = new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey: process.env.ACME_API_KEY });

const acme = named("acme").provider(client);
const settings = { model: "acme-large" };

const said = await text(
  acme({ messages: [user(textPart("What is the capital of Peru?"))], settings }),
);
```

- **The SDK is yours to install.** It is OpenAI's, and it is what speaks this form. Where the vendor's API is, is the client's to say.
- **It is made with a client and nothing else.** The vendor's settings go on each request, in `settings`, as they are.
- **It fills nothing in, and keeps nothing** from one request to the next.
- **It makes nothing up.** Where the API needs what the library's parts do not have, you say it in `settings`. A request without it is refused before anything is sent, with an error that says where it goes: see [What is refused](#what-is-refused).

For OpenAI's own models, [`@ai-patterns/openai-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/openai-provider/README.md) is the one to use. It speaks OpenAI's Responses API, which reaches more of what those models do. One of them, tried here, [would not both reason and call a tool](#openais-own-api) through this API.

## Which API this is

OpenAI has two APIs that do this job. This is the older one: a list of messages goes in, and one message comes back. OpenAI advises the Responses API for new work, and still serves this one. Most other vendors serve this one and not the other.

- The call is the SDK's `client.chat.completions.create`, for a reply that streams.
- The two are different dialects. A request and a stream of one are not the other's, so each has a provider of its own.

## The name

A provider goes by one name. It is the one entry it reads in the `settings` of a file, a tool or a shape, and the one it writes in a `details`. A request's own `settings` are not under it.

`named("...")` gives the three things a provider is, under a name of your choosing:

```ts
const { provider, params, read } = named("acme");
```

- **There is no provider here under a name of its own.** No vendor that serves this form is this package's own, so the name is always yours to say.
- **Say the vendor's name.** Two vendors under two names can share one history: each reads what is under its own name and leaves the rest.
- **One name stands for one form.** A vendor that is reached through another package too, in another form, wants another name there. So do not say `openai` where `@ai-patterns/openai-provider` is used too: that is the name its parts are kept under, and this provider would read them as its own.
- With a name the compiler cannot see, such as one read from a setting and typed `string`, the types let go: any name, and anything under it. Hints and details then go unchecked. Give the name as a literal to have them checked.

## Settings

The vendor's settings go on each request, in `settings`, and are sent as they are. There is no name around them: a request is given to one provider.

```ts
const settings = {
  model: "acme-large",
  max_completion_tokens: 2000,
  // Ask for usage: see below.
  stream_options: { include_usage: true },
};
```

- They are everything `chat.completions.create` takes besides `messages` and `stream`, and `tools` for [the tools the API defines](#tools). It is the SDK's own type.
- A request with no settings is refused before anything is sent: there is no model to send it to.
- **Settings written for another vendor are sent as they are.** Nothing on them says whose they are, and every vendor of this form shares one type for them. So keep each vendor's with its provider, bound by a closure: `(request) => acme({ ...request, settings })`.
- A `shape` on the request is used in place of a `response_format` in the settings.
- **A vendor may take a setting OpenAI's types do not have.** It is sent as it is. The type has to be told of it where the settings are written, with a cast.

### Usage comes only if asked

This API says what a reply cost only when the request asks, with `stream_options: { include_usage: true }`. The provider fills nothing in, so:

- **Without that setting, a turn's `end` has no `usage`,** and `totalUsage` over the history counts nothing for it.
- **With it, `usage` is there.** `usage.input` is the API's `prompt_tokens`, and `usage.output` its `completion_tokens`. A count of tokens read from a cache, or spent reasoning, is taken where the vendor says one.

A vendor may refuse the setting. That is why the provider does not add it.

## Tools

A request's tools go as functions. A call comes back as a `tool_call`. Run it and answer with `toolResult`, as with any provider:

```ts
import { collect, pendingToolCalls, textPart, toolResult, user } from "@ai-patterns/conversation";

const messages = [user(textPart("What is the weather in Lima?"))];
for (;;) {
  messages.push(...(await collect(acme({ messages, tools: [weather], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: calls.map((call) => toolResult(call, [textPart("Sunny.")])) });
}
```

- **A call is told as it is written.** Its input arrives as `tool_input` parts, and then the call arrives whole and takes their place.
- **A tool's settings for this API** go in the tool's `settings`, under the name, such as `strict`. They are sent only if they are said.
- **A tool's result is text.** This API takes nothing else there: see [What is refused](#what-is-refused). And it has no place to say that a result is a failure, so the result's text is all the model is told.
- **A call left with no result is sent with none.** OpenAI's own API and Anthropic's endpoint of this form both refuse a history in which a call is never answered, and Ollama takes one. To have each given a result that says it was not run, put [`cleaned`](#a-history-a-vendor-will-not-take) before the provider.
- **A call's input that is no JSON is kept as the text it is.** That happens when a reply is cut short. The call is still there in the turn. `pendingToolCalls` does not give it, since the turn did not end as `stop`, so it is one of those left with no result.
- **Give each tool a name of its own.** Where a function of yours has the name of a tool in the settings, both are sent. Run against OpenAI's own API on 2026-12-05, both were taken, and a call by that name came as a call to the custom tool, with JSON as its text. Through OpenAI's Responses API the same pair gave a call to the function. So which of the two a call reaches is the vendor's to say, and differs.
- **A tool the API defines** goes in the settings, as `tools`, and is sent before the request's. In OpenAI's types that is a custom tool, which takes text where a function takes JSON. A call to one is a `tool_call` whose `input` is a string, with `{ type: "custom" }` in its `details` under the name, and it goes back as the kind it was.

### A call's id

The provider sends a call's id as it is. What an id may be is each vendor's to say, and they differ.

To send a history that holds another provider's ids to a vendor that would refuse them, fit them first with `fitToolIds`, from `@ai-patterns/conversation`:

```ts
import { fitToolIds } from "@ai-patterns/conversation";

const fits = (id: string) => /^[a-zA-Z0-9_-]+$/.test(id);
const sent = fitToolIds(messages, fits, (n) => `call_${n}`);
```

## Structured outputs

A request's `shape` is sent as the API's `json_schema` format, with the schema as you wrote it. The API asks for a name that a `shape` does not say. It goes in the shape's `settings`, under the name:

```ts
const reply = acme({
  messages,
  shape: { schema: triage, settings: { acme: { name: "triage", strict: true } } },
  settings,
});
```

- **`name`.** The provider makes none up: a shape with no name is refused before anything is sent.
- **`strict`** is whether the model is held to the schema. It is sent only if you say it.
- `parse` checks the answer either way.

## Files

In a user message:

- **A JPEG, PNG, GIF or WebP goes as an image,** by link or as its bytes. Its `settings` may say `detail`, for how closely it is looked at.
- **Any other file goes as its bytes, with a name.** A file part has no name, so say it in the file's `settings`, under the name, as `filename`:

  ```ts
  const report = { ...file("application/pdf", bytes), settings: { acme: { filename: "report.pdf" } } };
  ```

- Which kinds of file a vendor reads is its API's to say. One that reads none answers with an error of its own.

## What a vendor adds of its own

A vendor may put fields in a reply that OpenAI's API does not have, such as the text of a model's working, or how long the reply took. The provider reads nothing from a field it does not know, and loses none of it:

- **It is kept on the turn,** in `details` under the name, as `unread`, each field under the name the vendor gave it. Pieces of text are joined, and of anything else the last is kept.
- **It is kept wherever it sat:** on a chunk of the stream, on the chunk's choice, or in what the choice adds.
- **It is no part of the turn.** It is not text, and it is not shown as reasoning.
- **It is never sent back.**

Ollama, for one, sends a model's working as `reasoning`, a piece at a time, and how long the reply took as `timings`, once at the end:

```ts
const { reasoning, timings } = turn.details?.ollama?.unread ?? {};
```

What a vendor means by such a field, and whether it wants it back, is that vendor's to say. A provider that reads one is a few lines around `read`, which is exported.

## How a turn ends

| What the API says | `end` |
|---|---|
| `stop` | `stop` |
| `tool_calls` | `stop`: the turn ended on its calls, as the model meant it to |
| `length` | `length` |
| `content_filter` | `refusal` |
| The reply holds a refusal | `refusal` |
| A reason the SDK has no name for | `unknown` |

- A refusal is the model's own words for why it declined. They are text in the turn.
- A stream that stops before the API says how the reply ended throws. No `end` is made up.
- The turn's `id` and `model` are the reply's.
- The turn's `details`, under the name, hold what the stream said of the reply besides its words and calls: its `id`, `model` and `created`, the API's own word for how it ended, as `finish_reason`, and `usage` as the API counted it.

## What is refused

Each of these is refused before anything is sent, with an error that says why.

| | Why |
|---|---|
| A request with no settings | There is no model to send it to |
| A request that asks for several choices, with `n` | A reply is one turn. The rest would be dropped without a word |
| A shape with no name | The API takes none without, and none is made up |
| A file that is no image, sent as bytes, with no name | The same |
| A file that is no image, by link | The API's types have no place for the link |
| A file in a tool's result | A result is text here. The file is not moved anywhere else |
| A file in a model turn | The API takes none there |
| A function of your own among the settings' `tools` | It goes in the request's `tools` |

Three things in a stream make it throw: the stream ending before the reply does, a call that came with no id, and more of a call's input arriving after the next call has begun.

## A history a vendor will not take

The provider sends the history it is given. It adds nothing to it, and takes no turn out of it. Some of what a history may hold, a vendor of this form may refuse, and you meet that as the vendor's error:

| A history that holds | Sent as it is |
|---|---|
| A call with no result | Refused by OpenAI's own API and by Anthropic's endpoint. Taken by Ollama |
| A turn with neither words nor calls, such as one that is another provider's reasoning alone | Sent as a message from the assistant with nothing in it |
| A call's id from another vendor | Sent as it is: see [A call's id](#a-calls-id) |

To have the history changed, put `cleaned` before the provider. It comes from `named`, beside the provider:

```ts
const { provider, cleaned } = named("acme");
const acme = provider(client);

const tidy = (request: ChatCompletionsRequest<"acme">) =>
  acme({ ...request, messages: cleaned(request.messages) });
```

`tidy` is a provider, and goes wherever `acme` went. What `cleaned` does:

- **Leaves out a turn that would send nothing.**
- **Gives every call with no result one that says it was not run.**

And how:

- It gives back a copy, and leaves the history as it was. A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
- **It replaces no id.** What an id may be differs from vendor to vendor of this form, so the package has no rule to go by. `fitToolIds` is there for a vendor that refuses some.
- `notRun`, the result it gives a call that was never answered, is exported. With `answerToolCalls` from `@ai-patterns/conversation`, that one change alone is a line: `answerToolCalls(messages, notRun)`.

## One history, several providers

A history made with this provider goes to any other, and any other's comes here.

- **A turn made here is words and calls,** which every provider takes.
- **A turn another provider made** is sent as its words and its calls. What only that provider understands, such as its reasoning, is not sent: this API has no item of a vendor's own to take back. That follows from the form, and is no cleaning. A turn that held nothing else is then sent with nothing in it, unless `cleaned` is before the provider.

## Make the call yourself

The provider is two functions put together, and both are exported. `params` makes what the SDK is asked from a request. `read` makes the library's parts from the SDK's stream.

```ts
const { params, read } = named("acme");

// What `provider(client)` does with a request, once its stream is first read:
const parts = read(await client.chat.completions.create(params(request), { signal: request.signal }));
```

- `read` takes the stream's chunks and nothing else. So a caller who makes the call, and reads the chunks on the way, reaches what is not passed on here.
- **The client is the one call.** Anything with `chat.completions.create` is taken, so a client of your own that signs in another way, or reaches the API through another SDK, does as well as OpenAI's.

## What has been tried

Against three live APIs of this form, on 2026-12-04.

| | OpenAI's own API | Anthropic's endpoint for its own models | Ollama 0.40.21, on the machine |
|---|---|---|---|
| The model | `gpt-5.4-mini` and `gpt-4.1-mini` | `claude-haiku-5-5` | `qwen3:4b`, and `gemma3:4b` and `bonsai-2:4b` for pictures |
| The client | OpenAI's SDK, version 7.69.0 | Anthropic's SDK, as a client of the kind [above](#make-the-call-yourself) | OpenAI's SDK, pointed at Ollama's address |

With all three:

- A plain reply, with a system prompt of two parts.
- Usage: none with nothing asked for, and counted with `stream_options: { include_usage: true }`.
- The tool loop: a call told in pieces, its result, and an answer. Two calls in one turn came one after the other, each whole before the next began.
- A reply cut short by its token limit ended as `length`.
- A shape with a name and `strict`: the answer was the JSON asked for.

Where they differed, which is what a fourth may do any way:

| | OpenAI's own API | Anthropic's endpoint | Ollama |
|---|---|---|---|
| A history with a call left unanswered, sent as it is | Refused, with an error that named the call | Refused, with an error that named the call | Taken |
| A call's id | 64 characters at most: one of 73 was refused. One with a space, a slash and a colon was taken | Letters, digits, `_` and `-`. One of 73 characters was taken. One with a space, a slash and a colon was refused | Every one tried was taken |
| A setting that is not its own: `thinking`, which is Anthropic's | Refused | Taken | Taken |
| A field of its own in a reply | None | None | `reasoning` in each piece, and `timings` at the end. Both were kept as `unread`, and neither was a part of the turn |
| A count of tokens read from a cache | Given, and read as `usage.cacheRead` | None given | Given, and read as `usage.cacheRead` |
| A count of tokens spent reasoning | Given, and read as `usage.reasoning` | None given | None given |
| A picture as its bytes | Read | Read | Read by a model that sees them. One of two halves was told left from right, and two in one message in order |
| A picture by link | Read. OpenAI fetches it: a link whose host turned OpenAI away was refused, with an error of the API's | Not tried | Refused, with an error that says to send its bytes |
| A PDF sent as a `file` part | Read | Not tried | Not tried |
| A text file sent as a `file` part | Refused: a PDF is the one kind it takes there | Refused | Refused |

The provider's filling-in of an unanswered call is what the first two need, and the third takes it.

### OpenAI's own API

Its two models differed from each other, and one of the differences is a reason to use the Responses API for them:

| | `gpt-5.4-mini` | `gpt-4.1-mini` |
|---|---|---|
| `reasoning_effort` in a request with no tools | Taken, and the tokens spent reasoning were counted | Refused: the model has no such setting |
| `reasoning_effort` in a request that has tools of yours | Refused, with an error that says to use the Responses API | Not tried |
| `max_tokens`, the older name for how long a reply may be | Refused, with an error that says `max_completion_tokens` | Taken, as `max_completion_tokens` was |
| A custom tool | Called with a line of SQL as its input, which went back as the kind it was, and the model answered from the result | Refused: the model has none |
| A request the model would not answer, with a shape | Answered, with the shape's fields left empty | Ended as `refusal`, with the model's words as the turn's text |

One history was passed between this provider, [`@ai-patterns/openai-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/openai-provider/README.md) and [`@ai-patterns/anthropic-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md), each with a tool call in it:

- **One made here was taken by each of the other two,** which went on from it with a call of its own.
- **One made by each of the other two was taken here,** with the id its call was given: Anthropic's begins `toolu_`, and the Responses API's is 37 characters.
- **The Responses API's history held its reasoning,** which was left out on the way here, as [above](#one-history-several-providers).

### Ollama's other door

Ollama serves Anthropic's form as well, and [`@ai-patterns/anthropic-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md#ollama-a-vendor-that-needs-no-key) reaches it. Through that door the model's working is a `reasoning` part of the turn, and a `shape` is passed over.

### What has not

Checked only with the SDK's `fetch` replaced, never against a live API:

- A reply stopped by a content filter.

Not tried at all: any vendor but these three, and sound in or out, which the provider passes over.
