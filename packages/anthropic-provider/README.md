# @ai-patterns/anthropic-provider

Anthropic's API as a provider for [`@ai-patterns/conversation`](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md). Anthropic's SDK is yours to install, and the provider is made with a client from it: Anthropic's own, or one for [Bedrock, Vertex AI or Foundry](#claude-on-bedrock-vertex-ai-or-foundry). Another vendor's API that works like Anthropic's gets [a provider under its own name](#another-vendors-api-that-works-like-anthropics).

```sh
npm install @ai-patterns/conversation @ai-patterns/anthropic-provider @anthropic-ai/sdk
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());
```

How to use it is in the library's README, for now: [settings](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#settings), [files](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#files), [sources](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#sources), [caching](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#caching-with-anthropic), [tool settings](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#tool-settings-for-anthropic) and [Anthropic's own tools](https://github.com/shovon/ai-core/blob/main/packages/conversation/README.md#anthropics-own-tools). What follows is said only here.

## Claude on Bedrock, Vertex AI or Foundry

The provider asks a client for one thing: the call it makes, `client.beta.messages.stream`. So it takes Anthropic's client, and each client Anthropic's SDKs make for a cloud:

| Client | Package |
|---|---|
| `Anthropic` | `@anthropic-ai/sdk` |
| `AnthropicBedrock`, `AnthropicBedrockMantle` | `@anthropic-ai/bedrock-sdk` |
| `AnthropicVertex` | `@anthropic-ai/vertex-sdk` |
| `AnthropicFoundry` | `@anthropic-ai/foundry-sdk` |

```ts
import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import { anthropic } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new AnthropicBedrock());
```

- The cloud's SDK is yours to install, beside `@anthropic-ai/sdk`. How a client signs in is that SDK's business.
- Everything else is as it is with Anthropic's client. The settings are Anthropic's, and what comes back goes by the name `anthropic`: the model and its blocks are Anthropic's on every cloud.
- A model goes by the name its cloud gives it, in the settings' `model`.
- A cloud may not answer every beta or tool that Anthropic's API does. The provider sends what the request says, and the cloud reports what it does not take.
- The type is exported as `AnthropicClient`, for a provider of your own. Anything with that one call is one, such as a client of yours that wraps the SDK's.

Each client was checked with its `fetch` replaced: the request goes to that cloud's address, and the reply is read whole. None was run against a live cloud. Whether one cloud takes a history that another made was not tried.

## Another vendor's API that works like Anthropic's

Some vendors serve an API that takes and gives what Anthropic's does, for models of their own. Anthropic's SDK reaches one through a client's `baseURL`. The provider for it is made by `named`, under the vendor's name:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/anthropic-provider";

const { provider, params, read } = named("deepseek");

const deepseek = provider(
  new Anthropic({ baseURL: "https://api.deepseek.com/anthropic", apiKey: process.env.DEEPSEEK_API_KEY }),
);

const answer = await text(
  deepseek({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "deepseek-v4-pro", max_tokens: 8000 },
  }),
);
```

- The name is the vendor's, and yours to choose. What the provider yields goes by it: every `native` part, and the entry in a `details`. It reads the hints on a part, a tool or a result under it, and an error it throws begins with it. A request's own `settings` are not under it: they are the vendor's, as they are.
- `anthropic` is what `named("anthropic")` gives. Everything this README and the library's say of Anthropic's provider holds under another name, with that name where `anthropic` stands.
- `params` and `read` are the two halves under that name, for [making the call yourself](#make-the-call-yourself).
- The types take the name: `AnthropicRequest<"deepseek">`, `AnthropicMessage<"deepseek">`, `AnthropicOut<"deepseek">`. With no name given, a type is Anthropic's.
- With a name the compiler cannot see, such as one read from a setting and typed `string`, the types let go: any name, and anything under it. Hints and details then go unchecked. Give the name as a literal to have them checked.
- **One name stands for one form.** `cleaned` tells a provider's own kept parts by the name on them, and by nothing else. So a vendor that serves two forms, reached through two packages under one name, would have each take the other's kept parts for its own. In one history, give each form a name of its own.
- For Claude on a cloud, use `anthropic`. The model and its blocks are Anthropic's there, so the name is too.

### Why the name matters

One history can pass between the vendor's provider and Anthropic's. The name on each kept part says whose it is, and each provider's `cleaned` goes by it:

```ts
import { collect, textPart, user } from "@ai-patterns/conversation";
import { anthropic, cleaned, type AnthropicMessage } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());
// Each vendor's cleaning, before its own provider.
const forDeepseek = named("deepseek").cleaned;

// A history either may add to: each one's hints and details, by name.
const messages: AnthropicMessage<"anthropic" | "deepseek">[] = [user(textPart("Why is the sky blue?"))];
messages.push(...(await collect(deepseek({ messages: forDeepseek(messages), settings: { model: "deepseek-v4-pro", max_tokens: 8000 } }))));
messages.push(user(textPart("And at sunset?")));
messages.push(...(await collect(claude({ messages: cleaned(messages), settings: { model: "claude-opus-5-5", max_tokens: 64000 } }))));
```

- The vendor's thinking is a `native` part under the vendor's name. Anthropic's `cleaned` leaves it out, so Anthropic is sent the turn's words.
- **Without `cleaned`, it goes along.** A provider sends a `native` part as it is, under any name. Anthropic is then sent thinking with a signature it did not make, and what it makes of that is Anthropic's to say.
- With `anthropic(client)` pointed at the vendor, that thinking would be stored as Anthropic's, and no helper could tell the two apart.
- It holds the other way too: with its own `cleaned` before it, the vendor is never sent Anthropic's thinking, nor what Anthropic's own tools did.
- Sources, a call's toolset and every hint need no cleaning: each provider reads the entry under its own name and no other.
- **None of this holds of a request's settings.** They carry no name. Claude's and the vendor's are one type, so one given in place of the other compiles, and is sent. Keep each with its provider, bound by a closure, above all where the two stand behind one function: see [a fallback across two vendors](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors).

### What the vendor takes

- The provider sends what the request says, in Anthropic's form. A vendor may not take every setting, tool or beta that Anthropic does. Its API may report what it does not take, or may pass over it without a word, as [Ollama](#ollama-a-vendor-that-needs-no-key) does with a `shape`.
- The types are the SDK's under every name. So a setting is checked as one Anthropic defines, and a block reads as Anthropic's does. What the vendor's API puts in a block is the vendor's to say.
- The call is the SDK's `client.beta.messages.stream`, which posts to `/v1/messages` under the client's `baseURL`.

DeepSeek's documentation gives the address above. The provider was checked under another name with the SDK's `fetch` replaced: the request goes to that address, and a history crosses between the two names as described, with each one's `cleaned` before it. Nothing was run against DeepSeek's live API.

### Ollama: a vendor that needs no key

[Ollama](https://ollama.com) runs models on your own machine, and serves them in Anthropic's form. So this example can be run by anybody, with no key and no bill:

```sh
ollama pull qwen3:4b
ollama serve
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/anthropic-provider";

// Ollama, on this machine. It asks for no key, and the SDK asks for one: any text will do.
const ollama = named("ollama").provider(
  new Anthropic({ baseURL: "http://localhost:11434", apiKey: "any text will do" }),
);

const answer = await text(
  ollama({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "qwen3:4b", max_tokens: 2000 },
  }),
);
```

It was run on 2026-12-04, against Ollama 0.40.21 with `qwen3:4b`, a model that calls tools and thinks. What worked, as with Anthropic's own API:

- A plain reply, with a system prompt.
- A tool call told as it is written, its result, and an answer. Two calls in one turn both came.
- A request cancelled as it streamed threw at once.
- A reply cut short by `max_tokens` ended as `length`.
- The model's working is a `reasoning` part, and a `native` part under the name. It has no signature. Sent back in a history, it was taken.

What a model does is the model's, and not Ollama's. `qwen3:4b` reads no pictures, and a request that holds one is refused, with an error that says so. A model that calls no tools refuses a request that names one, the same way.

#### What Ollama passes over without a word

None of these gave an error. Each is something to check for yourself, and not to wait for an error about.

| Sent | What happened |
|---|---|
| A `shape` | The answer was prose, and no JSON |
| A `tool_choice` that named a tool | The model answered in words, and called nothing |
| A PDF | Not refused, and not read |
| A conversation longer than the model is loaded for | Cut short. See below |
| A setting that asks for more room, `num_ctx` | The model was loaded with as much room as before |

- **A long conversation is cut short, and nothing says so.** Ollama loads a model with room for so many tokens: 4,096 in what was tried. A conversation of about 7,500 tokens was sent, with a word to remember at its start. The turn ended as `stop`, and the model had lost the word. The only trace was the turn's `usage.input`, which said 3,787.
- **One of Anthropic's own tools is answered, and not passed over.** Web search came back as two `native` parts: the search the model asked for, and a result whose error is `unavailable`.
- **A cache breakpoint is taken.** What it did was not looked at.

#### Room for a longer conversation

No request can ask for it. Ollama's own API takes the length for one request, as `num_ctx`. Sent through this provider, in the settings, it was taken and passed over, by itself and inside `options`. So it is said where the model is, and not where the request is. Two ways were tried, and with each the conversation above was held whole: the model gave the word back, and `usage.input` said 7,557.

- **Make a model with more room, from the one you have.** Two lines in a file, and a name for what they make. Ask for it by that name:

  ```sh
  printf 'FROM qwen3:4b\nPARAMETER num_ctx 16384\n' > Modelfile
  ollama create qwen3-16k -f Modelfile
  ```

- **Or say it for every model, when Ollama starts:**

  ```sh
  OLLAMA_CONTEXT_LENGTH=16384 ollama serve
  ```

Either way the request is as it was. More room takes more memory, and how much a model can be given is the model's to say.

#### Pictures

Tried the same day with two models that see pictures: `gemma3:4b`, which calls no tools, and `bonsai-2:4b`, which does.

- **A picture as its bytes is read.** One of a single colour was named. One of two halves was told left from right, so the picture arrived as it was sent. Two in one message were told in order.
- **A picture costs tokens like any other input, and how many is the model's to say.** One of 64 by 64 added about 270 to the turn's `usage.input` with the first model, and about 11 with the second.
- **A picture by link is refused,** with an error that says so: "Only base64 images are supported." Send its bytes.
- **A picture in a tool's result is read too.** With the second model, a tool gave back a picture of two halves, and the model told left from right. Given the halves the other way round, it said so. Given a result with no picture, it said it could see none.

#### Its other door

Ollama serves the Chat Completions form too, and [`@ai-patterns/chat-completions-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/chat-completions-provider/README.md) reaches it. The two differ, for the same model on the same machine:

| | Through this provider | Through that one |
|---|---|---|
| The model's working | A `reasoning` part of the turn, as it is written | Kept on the turn, and not shown |
| A `shape` | Passed over | The answer was the JSON asked for |

Pictures went the same through both doors: read as bytes, and refused by link.

Ollama serves a third form too, that of OpenAI's Responses API, and [`@ai-patterns/openai-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/openai-provider/README.md#ollama-a-vendor-that-needs-no-key) reaches it. Its README makes that provider as `named("ollama")`, as this one does here. Each is right alone. In one history the two would take each other's kept thinking for their own, so there, give each form a name of its own: `ollama` for one, say, and `ollama-responses` for the other.

Not tried: Ollama's own servers.

## A history Anthropic will not take

The provider sends the history it is given. It adds nothing to it, takes nothing from it, and replaces no id in it. Some of what a history may hold, Anthropic refuses, and you meet that as Anthropic's error:

| A history that holds | Sent as it is |
|---|---|
| A call with no result, from a turn that was cut off or a call you did not run | Refused: every call has to be answered in the very next message |
| A call's id that holds anything but letters, digits, `_` and `-`, as another vendor's may | Refused |
| Another provider's `native` part | Sent as it came, for Anthropic to make what it will of |
| A turn with nothing to send, such as one that is reasoning alone | Sent empty, and refused |

To have the history changed so that Anthropic takes it, put `cleaned` before the provider:

```ts
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());

const tidy = (request: AnthropicRequest) =>
  claude({ ...request, messages: cleaned(request.messages) });
```

`tidy` is a provider, and goes wherever `claude` went. What `cleaned` does:

- **Leaves out another provider's `native` parts.**
- **Leaves out a message that would then send nothing.**
- **Gives every call with no result one that says it was not run,** marked as a failure.
- **Replaces an id Anthropic would refuse,** in the call and in its result.

And how:

- It gives back a copy, and leaves the history as it was. A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
- It is made of pieces you can use alone, all exported: `notRun`, the result for a call that was never answered, and `fitsId` and `freshId`, Anthropic's rule for an id and an id that fits. With `answerToolCalls` and `fitToolIds` from `@ai-patterns/conversation`, one change and not the others is a line: `answerToolCalls(messages, notRun)`.
- A provider made by `named` has its own, as `named("deepseek").cleaned`. It keeps the `native` parts under that name.
- Behind a [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors), each vendor's cleaning goes before its own provider.

What is refused before anything is sent is another matter, and is still refused: see the next section.

## A file in a model's turn

Claude writes no file into its own turns. Another provider's model may: OpenAI's draws pictures, and each arrives as a `file` part in its turn. A history that holds one is refused by this provider before anything is sent:

```
anthropic: cannot send a file in a model turn
```

- **Anthropic's API takes none there.** Sent as it was, on 2026-12-05, a picture that `gpt-5.4-mini` drew was refused by Anthropic with "'image' blocks are not permitted within assistant turns". The provider says so first, as `@ai-patterns/openai-provider` and `@ai-patterns/chat-completions-provider` do for a file their APIs do not take.
- **The file is not dropped, and not moved for you.** Either would change what the history says.
- **To let Claude see it, hand it over as the user's.** The library's README has [the few lines that do](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#files-a-model-makes). Tried the same day with `claude-haiku-5-5`: with the picture in a user message straight after the turn it was in, Claude named its shape and colour.

## A schema Anthropic will not take

The provider sends a `shape`'s schema as you wrote it. Anthropic takes a narrower schema than the library does, and refuses the rest. You meet that as Anthropic's error:

| A schema that holds | Sent as it is |
|---|---|
| `minimum` or `maximum` | Refused: "For 'integer' type, property 'maximum' is not supported" |
| `maxItems`, or a `minItems` above 1 | Refused: "For 'array' type, property 'maxItems' is not supported" |
| An object not closed with `additionalProperties: false` | Refused: "For 'object' type, 'additionalProperties' must be explicitly set to false" |
| `minLength` or `maxLength` | Taken. The model was not held to a `maxLength` of 5: asked for a sentence, it wrote 139 characters |
| A `minItems` of 0 or 1 | Taken |
| A closed object with no listed properties | Taken, and answered with `{}` |

Anthropic names the first thing it meets, and not all of them. Each row was sent to `claude-haiku-5-5` on 2026-12-06.

To have the schema changed so that Anthropic takes it, put `fitted` on it:

```ts
import { anthropic, fitted } from "@ai-patterns/anthropic-provider";
import { parse, text } from "@ai-patterns/conversation";

const reply = claude({ messages, shape: { schema: fitted(person) }, settings });

// The answer is checked against the schema as you wrote it.
const answer = parse(person, JSON.parse(await text(reply)));
```

What `fitted` does, at every depth of the schema:

- **Takes out `minimum`, `maximum`, `maxItems` and a `minItems` above 1,** and says each in the schema's `description`, after whatever was there: "Must be 150 or less."
  - Those are words in your prompt that you did not write.
  - The model is told of the bound and not held to it. `parse`, given the schema as you wrote it, is what holds the answer to it.
- **Closes every object.** The model then writes only the properties you listed.
- **Changes nothing else.** It does only what gets a schema taken, so `minLength` and `maxLength`, which Anthropic takes, go as you wrote them. To have a length said to the model in words, write it in the `description` yourself.
- **Throws for an open object with no listed properties,** saying where. Closed, it could only be answered with `{}`, which is not what a schema for any object asks for.

```
cannot close an object with no listed properties (rows[])
```

And how:

- It gives back a copy, and leaves the schema as it was. A schema that needs nothing is given back as it is, and fitted twice is fitted once.
- It is made of two rules you can use alone, both exported: `boundsInWords` and `closed`. Each takes one schema, and `fitSchema` from `@ai-patterns/conversation` takes it through every schema inside another. So the bounds said in words and the objects left as they are is a line: `fitSchema(person, boundsInWords)`.
- `named` does not give one. The rule needs no name, so the one function is for a provider under any name. What another vendor of Anthropic's form makes of a bound has not been tried.
- A tool's schema is not a shape's. The provider sends it as you wrote it too, and `fitted` was not made for one.

Where one request goes to two vendors, as behind a [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors), OpenAI takes a bound as written and Anthropic does not. So the fitting goes where Claude is bound to its settings, beside its cleaning:

```ts
import { anthropic, cleaned, fitted, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/anthropic-provider";

const claudeWith = (settings: AnthropicSettings) => (request: Omit<AnthropicRequest, "settings">) =>
  claude({
    ...request,
    shape: request.shape && { ...request.shape, schema: fitted(request.shape.schema) },
    messages: cleaned(request.messages),
    settings,
  });
```

The request keeps the schema as you wrote it, and so do you: the fitted one exists only inside that function.

## Betas

The provider calls the SDK's beta namespace, `client.beta.messages.stream`. A request that names no beta is answered as it is on the stable one. To reach what only a beta has, name the beta in the settings, as `betas`, beside the settings it brings.

Here Anthropic calls the tools of an MCP server itself:

```ts
import { collect, textPart, user } from "@ai-patterns/conversation";
import type { AnthropicMessage, AnthropicSettings } from "@ai-patterns/anthropic-provider";

const withDocs = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  betas: ["mcp-client-2026-09-15"],
  mcp_servers: [{ type: "url", name: "docs", url: "https://example.com/mcp" }],
  tools: [{ type: "mcp_toolset", mcp_server_name: "docs" }],
} satisfies AnthropicSettings;

const messages: AnthropicMessage[] = [user(textPart("What do the docs say about rain?"))];
for (;;) {
  messages.push(...(await collect(claude({ messages, settings: withDocs }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;
  break;
}
```

- `betas` is the SDK's own setting. The SDK sends the names as a header, never in the body.
- A beta's name is the one Anthropic's documentation gives it. A setting sent without its beta is refused by Anthropic's API.
- The settings are the SDK's own type for the beta namespace. So what a beta takes is typed, and a beta Anthropic adds later needs nothing but a newer SDK.
- What a beta puts in a reply arrives as `native` parts, in the order it happened, and goes back to Anthropic as it came.

### The MCP connector

- A server's tools are listed, called and answered on Anthropic's side. The listing, each call and what came of it are `native` parts. They are not yours to run: `pendingToolCalls` does not return them.
- A history in which a server was used can be sent to Anthropic only with that server still in the settings and the beta named. The listing in the turn names its server.
- A server's entry may hold an `authorization_token`. Settings are plain data, so a request that is stored holds the token.
- A toolset has no name of its own. So where a tool of yours has the name of one of a server's tools, both are sent. What Anthropic makes of that has not been tried.

### Compaction

A request with `compaction` in its settings asks for a summary of the conversation, and for nothing else.

```ts
const opus = { model: "claude-opus-5-5", max_tokens: 64000 } satisfies AnthropicSettings;
const compact = ["compact-2026-09-04"];
const summarising = { ...opus, betas: compact, compaction: { type: "summarize" } } satisfies AnthropicSettings;

// The summary takes the place of the messages it stands for.
const summary = await collect(claude({ messages, settings: summarising }));
const next: AnthropicMessage[] = [...summary, user(textPart("Where were we?"))];
next.push(...(await collect(claude({ messages: next, settings: { ...opus, betas: compact } }))));
```

- The reply is one turn that holds the summary, as a `native` part. It is no answer, so the turn ends as `unknown` and `text` throws on it. `turn.details?.anthropic?.stop_reason` says `"compaction"`.
- A history that starts with a summary can be sent to Anthropic only with the beta named.

### Context management

- `context_management` clears old tool results on Anthropic's side, for one request. Your history is yours and does not change.
- What was cleared is on the turn, as `turn.details?.anthropic?.context_management`.

### Threads

- With `thread: { type: "create" }` in the settings, Anthropic holds the conversation.
- The next request sends only its new messages, with `thread: { type: "continue", previous_message_id }`. The id is the last turn's `id`.

### Fallbacks

- `fallbacks` names the models to try when the one asked declines. Not every model takes them, and which models one may fall back to is on Anthropic's Models API.
- What each attempt cost is on the turn, in `turn.details?.anthropic?.usage.iterations`.
- Anthropic's guide says a fallback that happened is told by a block in the reply, which would arrive as a `native` part. That has not been tried: it needs a real refusal.
- This is for Anthropic's own models, and is done on Anthropic's side. For any two providers, `unlessRefused` in [`@ai-patterns/fallback`](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#when-the-first-declines) does it on yours, and shows nothing of the first until it has ended. `fallback`, beside it, is for a provider that fails.

### What has been tried

All of the above was tried against Anthropic's API on 2026-11-20, but for two things: a fallback that happened, and an MCP server that needs a token.

## The computer and browser toolsets

A toolset is one entry among the settings' `tools` that stands for a family of tools you run. It has no name of its own, and it needs no beta.

```ts
import { collect, file, pendingToolCalls, textPart, toolResult, user, type ToolCall, type ToolResult } from "@ai-patterns/conversation";
import type { AnthropicMessage, AnthropicSettings } from "@ai-patterns/anthropic-provider";

const withScreen = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "computer_toolset_20260801" }],
} satisfies AnthropicSettings;

// Yours: do on a real screen what the call asks, and say what came of it.
const act = async (call: ToolCall): Promise<ToolResult> =>
  call.name === "screenshot" ? toolResult(call, [file("image/png", await screenshot())]) : toolResult(call, [textPart("OK")]);

const messages: AnthropicMessage[] = [user(textPart("What is on the screen?"))];
for (;;) {
  messages.push(...(await collect(claude({ messages, settings: withScreen }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: await Promise.all(calls.map(act)) });
}
```

- A call to a member of a toolset is a `tool_call` like any other. Its name is the member's, such as `screenshot`, `left_click` or `navigate`. Run it and answer with `toolResult`.
- The call says which toolset it belongs to, in its `details`. The provider sends that back on the call and on the call's result. You write it nowhere. It has to stay on the call in your history.
- Typed as `AnthropicToolCall`, a call's toolset reads as `call.details?.anthropic?.toolset_name`. Both toolsets have a `screenshot` and a `left_click`, so with both in one request it is how you tell whose a call is.
- A screenshot is a file in the result, like any tool's picture.
- A turn may hold several calls. Answer each.
- A call with no toolset in its `details` is sent with none, and so is its result. Anthropic takes the two as an ordinary tool's.

### The browser's state

The result of a call to a member of the browser toolset may carry the browser as the call left it. It goes in the result's `settings`, under Anthropic's name:

```ts
import type { AnthropicResultHints } from "@ai-patterns/anthropic-provider";

const withBrowser = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "browser_toolset_20260801" }],
} satisfies AnthropicSettings;

// All the open tabs, and which one is active.
const tabs = [
  { tab_id: "t1", title: "Example Domain", url: "https://example.com/" },
  { tab_id: "t2", title: "Notes", url: "https://example.org/notes", active: true },
];

const answer = (call: ToolCall): ToolResult & AnthropicResultHints => {
  switch (call.name) {
    // The state is the whole result.
    case "list_tabs":
    case "switch_tab":
    case "close_tab":
      return { ...toolResult(call, []), settings: { anthropic: { browser_state: { tabs } } } };
    // And it says which tab the call opened.
    case "new_tab": {
      const state_changes = [{ type: "tab_opened" as const, tab_id: "t2" }];
      return { ...toolResult(call, []), settings: { anthropic: { browser_state: { tabs, state_changes } } } };
    }
    // What the call gave, and the state after it.
    default:
      return { ...toolResult(call, [textPart("Done.")]), settings: { anthropic: { browser_state: { tabs } } } };
  }
};
```

- `browser_state` is the SDK's own block without its `type`: every open tab, which one is active, and in `state_changes` the tabs the call opened and what became of its downloads.
- Anthropic writes what the model reads from it: the list of tabs, with the active one marked. The provider sends it after the result's other parts.
- `list_tabs`, `new_tab`, `switch_tab` and `close_tab` take the state and nothing else, so the result's content is empty. Anthropic refuses text or a picture in one. The state of `new_tab` has exactly one `tab_opened` among its `state_changes`.
- Every other member takes text or a picture, with the state or without.
- A result that is an error takes text only, and Anthropic refuses the state in one. An error is how a member is answered when there is no state to give.
- Anthropic refuses the state on the result of any other call, and of a call with no toolset in its `details`.
- Every other provider ignores the entry and is given the result's content, which for those four members is empty.

### What has been tried

Both toolsets were tried against Anthropic's API on 2026-11-20, with `claude-opus-5-5`. Every call was answered with made-up results: no real screen or browser was driven. What each member's result takes was tried with calls written by hand.

## Make the call yourself

The Anthropic provider is two functions put together, and both are exported. `params` makes what Anthropic's SDK is asked from a request. `read` makes the library's parts from the SDK's stream.

```ts
import { params, read } from "@ai-patterns/anthropic-provider";

// What `anthropic(client)` does with a request, once its stream is first read:
const parts = read(client.beta.messages.stream(params(request), { signal: request.signal }));
```

The provider does not pass on everything Anthropic says. To reach the rest, make the call and keep hold of the SDK's stream:

```ts
import { append, type Reply } from "@ai-patterns/conversation";
import { params, read, type AnthropicOut } from "@ai-patterns/anthropic-provider";

const stream = client.beta.messages.stream(params(request), { signal, timeout: 30_000 });
stream.on("streamEvent", (event) => {
  if (event.type === "message_start") console.log(event.message.id); // known before the first word
});

let reply: Reply<AnthropicOut> = [];
for await (const chunk of read(stream)) reply = append<AnthropicOut>(reply, chunk);

stream.response?.headers.get("anthropic-ratelimit-requests-remaining");
```

- Every event reaches a `streamEvent` listener as Anthropic sent it, whether or not `read` makes a part of it. Listening takes nothing from what `read` yields.
- `stream.response` is the HTTP response, headers and all. It is there once the response has begun.
- The second argument is the SDK's own options for one request: headers, a timeout, retries. A request's `signal` goes there too, since `params` leaves it out.
- The SDK sends the request when the stream is made. The provider sends nothing until its own stream is first read.
- `read` yields one turn, closed by one `end`, exactly as the provider does. It takes anything that has the stream's events, its `currentMessage`, its `finalMessage()` and its `request_id`.
- Make the call on the SDK's beta namespace, as the provider does. The stable one's stream is not one `read` takes: it joins only the pieces of a reply it knows, so a block only a beta writes would come out of it incomplete.
- This is code written against Anthropic's SDK. Code that is handed a provider cannot do it, because it never sees the client.

## Set a timeout or a header for one request

A timeout, a header and retries are the SDK's own options for one request. They are no part of a request's settings, and the provider passes none of them. A provider of your own that does is a few lines around the two halves:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type Takes } from "@ai-patterns/conversation";
import { params, read, type AnthropicClient, type AnthropicOut, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

const withOptions = (client: AnthropicClient, options: Anthropic.RequestOptions): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    yield* read(client.beta.messages.stream(params(request), { ...options, signal: request.signal }));
  };

const client = new Anthropic();
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

// The options every request shares: a provider made with them.
const claude = withOptions(client, { timeout: 30_000, maxRetries: 0 });

// One request that differs: a provider made for it, from the same client.
const title = await text(
  withOptions(client, { timeout: 5_000, headers: { "x-trace": "t1" } })({
    messages: [user(textPart("Give this conversation a title."))],
    settings,
  }),
);
```

- The options are the SDK's own type: `headers`, `timeout`, `maxRetries`, `idempotencyKey` and the rest. One the SDK adds later needs nothing but a newer SDK.
- One client serves every provider made this way, and `anthropic(client)` beside them. Different options never need a second client.
- The client may be any the provider takes, a cloud's among them.
- They are not on the request, so a request stays plain data even where an option is not, such as `middleware`, which holds functions.
- Cancelling is the request's own. Its `signal` comes after the options, so a `signal` among them is not used.
- It is a provider like the one it is made from. It fits wherever `anthropic(client)` does, and sends nothing until its stream is first read.
- Code that is handed a provider cannot set these. Hand it one that has them already, or one whose requests carry them, as below.

### Options on the request

To say the options request by request, make a provider whose request carries them. The field is your own, on a request type of your own:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { text, textPart, user, type Takes } from "@ai-patterns/conversation";
import { params, read, type AnthropicClient, type AnthropicOut, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

// A request for Anthropic, with the SDK's options for it beside the rest.
type RequestWithOptions = AnthropicRequest & { options?: Anthropic.RequestOptions };

const takingOptions = (client: AnthropicClient): Takes<RequestWithOptions, AnthropicOut> =>
  async function* (request) {
    yield* read(client.beta.messages.stream(params(request), { ...request.options, signal: request.signal }));
  };

const claude = takingOptions(new Anthropic());
const settings = { model: "claude-opus-5-5", max_tokens: 64000 };

const title = await text(
  claude({
    messages: [user(textPart("Give this conversation a title."))],
    settings,
    options: { timeout: 5_000, headers: { "x-trace": "t1" } },
  }),
);
```

- `params` reads only the fields of a request that it knows, so `options` is never sent to Anthropic. The name is yours to choose, and the library gives it no meaning: another provider handed such a request ignores the field.
- One provider serves every request, whatever its options. Code that is handed it can set them, and a wrapper that holds state around it, such as a budget, sees every call.
- A request with no options is an `AnthropicRequest`, so this provider fits wherever `anthropic(client)` does.
- A request that is stored keeps the options that are plain data, such as a timeout and headers. `middleware` holds functions, which do not survive JSON.
- A header may hold a secret, and on a request it goes wherever the request goes.
- Cancelling is still the request's own. Its `signal` comes after the options, so a `signal` among them is not used.

## Keep a response's headers

The provider does not keep a response's headers. A provider of your own that does is a few lines around the two halves:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { isEnd, type Takes } from "@ai-patterns/conversation";
import { params, read, type AnthropicClient, type AnthropicMessage, type AnthropicOut, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

// Which headers are kept is yours to say. Here: what Anthropic says of the rate limits.
const rateLimits = (headers: Headers | undefined) =>
  Object.fromEntries([...(headers ?? [])].filter(([name]) => name.startsWith("anthropic-ratelimit-")));

const keepingHeaders = (client: AnthropicClient): Takes<AnthropicRequest, AnthropicOut> =>
  async function* (request) {
    const stream = client.beta.messages.stream(params(request), { signal: request.signal });
    for await (const chunk of read(stream))
      yield isEnd(chunk)
        ? {
            ...chunk,
            details: {
              ...chunk.details,
              anthropic: { ...chunk.details?.anthropic, headers: rateLimits(stream.response?.headers) },
            },
          }
        : chunk;
  };

const claude = keepingHeaders(new Anthropic());
```

To read them from a turn, say that your history may hold them:

```ts
import { collect, textPart, user } from "@ai-patterns/conversation";

type KeepingHeaders = AnthropicMessage & { details?: { anthropic?: { headers?: Record<string, string> } } };

const settings = { model: "claude-opus-5-5", max_tokens: 64000 };
const messages: KeepingHeaders[] = [user(textPart("Hello."))];
messages.push(...(await collect(claude({ messages, settings }))));

const turn = messages.at(-1);
if (turn?.from === "model") turn.details?.anthropic?.headers?.["anthropic-ratelimit-requests-remaining"];
```

- `append` keeps whatever an `end` carries. So the headers are in the turn's `details`, beside the rest of Anthropic's account of the response, and in a stored history as plain JSON. They are never sent.
- It is a provider like the one it is made from. It fits wherever `anthropic(client)` does, and sends nothing until its stream is first read.
- The headers come with the `end`, so a stream that is cut off leaves none on its turn. To read them sooner, hold the SDK's stream as in [Make the call yourself](#make-the-call-yourself).
- Kept whole, the headers hold everything the response carries, such as Anthropic's id for your organisation, and all of it goes wherever the history goes. That is why the example names the ones it keeps.
- The headers of a request that failed need none of this. They are on the error the SDK throws.
