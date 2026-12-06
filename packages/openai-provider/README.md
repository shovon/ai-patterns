# @ai-patterns/openai-provider

OpenAI's API as a provider for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md). OpenAI's SDK is yours to install, and the provider is made with a client from it: OpenAI's own, or the one for [Azure](#openai-on-azure). Another vendor's API that works like OpenAI's gets [a provider under its own name](#another-vendors-api-that-works-like-openais).

```sh
npm install @ai-patterns/conversation @ai-patterns/openai-provider openai
```

```ts
import OpenAI from "openai";
import { collect, pendingToolCalls, textPart, toolResult, user, type ToolSpec } from "@ai-patterns/conversation";
import { openai, type OpenAIMessage } from "@ai-patterns/openai-provider";

// A provider is a function. This one is OpenAI's.
const gpt = openai(new OpenAI());
const settings = { model: "gpt-5.5" };

const clock = {
  name: "clock",
  description: "The current time, as ISO 8601.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

const messages: OpenAIMessage[] = [user(textPart("What time is it?"))];

for (;;) {
  messages.push(...(await collect(gpt({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])) });
}
```

Everything the library's README says of a provider holds for this one: streaming, the loop, structured outputs, files, sources and cancelling. What follows is what is OpenAI's own.

## Which of OpenAI's APIs

OpenAI has two APIs that do this job. The provider speaks the Responses API, which is the one OpenAI advises for new work, and the one where all its API can do is in reach.

- The call is the SDK's `client.responses.create`, for a reply that streams.
- Chat Completions is another dialect, and is not read here. Most other vendors that serve "an API like OpenAI's" serve that one. [`@ai-patterns/chat-completions-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/chat-completions-provider/README.md) is the provider for it.

## Settings

The provider is made with a client and nothing else. OpenAI's settings go on each request, in `settings`, as they are. There is no name around them: a request is given to one provider.

```ts
const answer = await text(
  gpt({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "gpt-5.5", reasoning: { effort: "low" }, max_output_tokens: 2000 },
  }),
);
```

- They are everything `responses.create` takes besides `input`, `instructions` and `stream`. Among them are `model`, `reasoning`, `include`, `store`, `previous_response_id`, `tool_choice` and `max_output_tokens`, and `tools` for [the tools OpenAI defines](#openais-own-tools). It is the SDK's own type, so a setting OpenAI adds later needs nothing but a newer SDK.
- They are sent as they are. The provider fills nothing in, and keeps nothing from one request to the next.
- A request with no settings is refused before anything is sent: there is no model to send it to.
- **Settings written for another vendor are sent as they are.** Nothing on them says whose they are. So keep each vendor's with its provider, bound by a closure, above all where two vendors stand behind one function: see [a fallback across two vendors](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors).
- What the request is comes from the request: its messages, its system prompt and a function you define cannot be set there. A `shape` on the request is used in place of a `format` in `text`.
- The system prompt goes as OpenAI's `instructions`, which is one string. Its parts are joined exactly. No hint is read on a system part, since `instructions` has nowhere to put one.

Sharing settings is ordinary TypeScript, as [the library's README shows](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#settings).

## Reasoning, and what OpenAI keeps

- What the model says of its working is a `reasoning` part, for showing. To receive its text, ask for a summary: `reasoning: { summary: "auto" }`.
- The reasoning item itself is a `native` part under OpenAI's name. It goes back to OpenAI as it came. Another provider's [`cleaned`](#a-history-openai-will-not-take) leaves it out of what that provider is sent.
- OpenAI stores each response unless told not to, with `store: false`. The provider says neither: what a request does not say is OpenAI's default.
- A history can be sent whole with `store: false`. In what was tried, a reasoning item came with its `encrypted_content` whether or not `include: ["reasoning.encrypted_content"]` asked for it, and went back without complaint.
- To let OpenAI hold the conversation instead, pass `previous_response_id` or `conversation`, and send only the new messages. The id is the last turn's `id`. The library holds no state for this: both are settings.

## Tools

A tool you define goes in the request's `tools`, as with any provider. It may carry OpenAI's own settings for it, in its `settings`, under OpenAI's name.

```ts
import type { OpenAITool } from "@ai-patterns/openai-provider";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
  settings: { openai: { strict: true } },
} as const satisfies OpenAITool;
```

- The entry takes every setting OpenAI's API has for a function, such as `strict` and `defer_loading`. It is sent as it is. What the tool is, its name, description and schema, comes from the tool.
- With no `strict` said, the field is left out and OpenAI decides. It took a schema that its strict mode refuses, and called the tool.
- With `strict: true`, OpenAI refuses a schema whose objects are not closed, or that has a property that may be left out. A tool's schema is sent as you wrote it.
- A call's id may be anything from 1 to 64 characters. One from another provider that is longer is sent as it is, and OpenAI refuses it.
- OpenAI refuses a history in which a call has no result. One left without is sent with none.
- For both, put [`cleaned`](#a-history-openai-will-not-take) before the provider.
- A call whose input the model never finished, or wrote wrongly, keeps that input as the text it is. `parse` then refuses it, and the model can be told.

### OpenAI's own tools

OpenAI defines tools of its own. They go in OpenAI's settings, as `tools`, and are sent as they are, before the request's, every one.

```ts
const searching = { model: "gpt-5.5", tools: [{ type: "web_search" }] } satisfies OpenAISettings;
```

**Give each tool a name of its own.** Where a tool of yours has the name of one in the settings, such as a custom tool, both are sent, and OpenAI takes both. Run on 2026-12-05 with `gpt-5.4-mini` and `gpt-5.5`, a call by that name came as a call to the function, which is yours. The provider takes neither out, and which of the two a call reaches is OpenAI's to say.

Those OpenAI runs, such as web search, file search, the code interpreter and MCP:

- What each did is a `native` part, in the order it happened. They are not yours to run: `pendingToolCalls` does not return them. They go back to OpenAI as they came.
- A shell in a container of OpenAI's is among them. It is two parts: the call, and what its commands gave.
- A request from an MCP server for approval, and a tool search that you are to carry out, are `native` parts too. Answering one takes an item the library has no part for, so [make the call yourself](#make-the-call-yourself).

Those you run are each a `tool_call` like any other. Run it and answer with `toolResult`:

| The tool | The call's `name` | The call's `input` | What the result is sent as |
|---|---|---|---|
| A custom tool, `{ type: "custom" }` | The tool's own | The text the model wrote, a string | Its text and files, as a function's |
| The shell, `{ type: "shell", environment: { type: "local" } }` | `shell` | `{ commands, timeout_ms, max_output_length }` | What each command gave, from the result's `settings` |
| `{ type: "apply_patch" }` | `apply_patch` | `{ type, path, diff }` | Its text, as `completed`, or as `failed` for an error |
| `{ type: "computer" }` | `computer` | The list of actions | Its first file, as the screenshot |

- The kind of call is in the call's `details`, under OpenAI's name, with the rest of what OpenAI said of it. It goes back with the call, and the result is sent as the kind its call was. You write it nowhere. It has to stay on the call in your history.
- OpenAI takes a shell call's result as what each command wrote and how it ended, which text and files cannot say. Put it in the result's `settings`, under OpenAI's name, as `output`. The provider makes none up: a shell result without it is refused, with an error that says where it goes. The result's content is not sent.

  ```ts
  const result = {
    ...toolResult(call, []),
    settings: { openai: { output: [{ stdout: "", stderr: "not found\n", outcome: { type: "exit", exit_code: 127 } }] } },
  };
  ```

- A computer result's acknowledged safety checks go there too, as `acknowledged_safety_checks`.
- None has a schema of yours for `parse` to check its input against.
- Sent to another provider, such a call is a call to a tool by that name. A custom tool's input is a string, which another vendor may refuse.

### Calls a program makes

Some of OpenAI's models can write a program that calls your tools, and OpenAI runs it. That is turned on with a tool of OpenAI's, and each tool of yours says who may call it:

```ts
const weather = {
  name: "weather",
  description: "The temperature in a city, in degrees Celsius.",
  schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  // `direct` is the model itself, and `programmatic` a program it wrote.
  settings: { openai: { allowed_callers: ["programmatic"] } },
} as const satisfies ToolSpec;

const reply = gpt({
  messages,
  tools: [weather],
  settings: { model: "gpt-5.6-luna", tools: [{ type: "programmatic_tool_calling" }] },
});
```

- **The loop is the one you have.** A call the program makes is a `tool_call` like any other: `pendingToolCalls` gives it, and its result goes back with `toolResult`. The provider answers it to the program that asked.
- **Who made a call is in its `details`,** under OpenAI's name, as `caller`. It has to stay on the call in your history.
- **The program, and what it gave, are `native` parts.** They go back to OpenAI as they came, with the fingerprint OpenAI asks to have back.
- **A program that waits on each call asks for one a turn.** In what was tried, a program that made three calls took four requests.
- **Not every model takes it.** One that does not refuses the request, with an error that names the tool.

## A history OpenAI will not take

The provider sends the history it is given. It adds nothing to it, takes nothing from it, and replaces no id in it. Some of what a history may hold, OpenAI refuses, and you meet that as OpenAI's error:

| A history that holds | Sent as it is |
|---|---|
| A call with no result, from a turn that was cut off or a call you did not run | Refused |
| A call's id that is empty or longer than 64 characters, as another vendor's may be | Refused |
| Another provider's `native` part | Sent as it came, as an item of OpenAI's input, for OpenAI to make what it will of |

To have the history changed so that OpenAI takes it, put `cleaned` before the provider:

```ts
import { openai, cleaned, type OpenAIRequest } from "@ai-patterns/openai-provider";

const gpt = openai(new OpenAI());

const tidy = (request: OpenAIRequest) =>
  gpt({ ...request, messages: cleaned(request.messages) });
```

`tidy` is a provider, and goes wherever `gpt` went. What `cleaned` does:

- **Leaves out another provider's `native` parts.**
- **Gives every call with no result one that says it was not run.**
- **Replaces an id OpenAI would refuse,** in the call and in its result.

And how:

- It gives back a copy, and leaves the history as it was. A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
- A turn left with nothing in it is kept. It sends no items, which OpenAI takes.
- It is made of pieces you can use alone, all exported: `notRun`, the result for a call that was never answered, and `fitsId` and `freshId`, OpenAI's rule for an id and an id that fits. With `answerToolCalls` and `fitToolIds` from `@ai-patterns/conversation`, one change and not the others is a line: `answerToolCalls(messages, notRun)`.
- A provider made by `named` has its own, as `named("acme").cleaned`. It keeps the `native` parts under that name.
- Behind a [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors), each vendor's cleaning goes before its own provider.

What follows from the two forms, the library's and OpenAI's, is not cleaning, and the provider still does it: a call another provider made goes as a call to a function, which is the one kind OpenAI's form has for a call you run, and `reasoning` and `tool_input` parts are for showing and are never sent.

## Structured outputs

A request's `shape` is sent as OpenAI's `json_schema` format, with the schema as you wrote it. OpenAI asks two things of a shape that the library's `shape` does not say. Both go in the shape's `settings`, under OpenAI's name, and are sent as they are.

```ts
const reply = gpt({
  messages,
  shape: { schema: triage, settings: { openai: { name: "triage", strict: true } } },
  settings,
});
```

- **`name`.** OpenAI takes no format without one. The provider makes none up: a shape with no name is refused before anything is sent, with an error that says where the name goes.
- **`strict`.** Whether the model is held to the schema. It is sent only if you say it. With none said, OpenAI took the format as strict.
- In strict mode OpenAI takes a narrower schema than the library does, and its API's error says what is wrong and where:
  - The whole answer is an object.
  - Every object is closed with `additionalProperties: false`, and every property it lists is required.
  - Every schema says its type, names its values with `enum`, or lists its alternatives. A `const` needs a `type` beside it, and a list says what its items are.
- The schema style [the library's README gives](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#structured-outputs) is one strict mode takes.
- For any other schema, say `strict: false`. The model is asked for the schema and not held to it. `parse` checks the answer either way.
- `description` goes there too.

A request made for any provider may hold a shape with no name for OpenAI. The type takes it, so `gpt` with its settings filled in fits wherever a provider is asked for, and the request is refused when it is sent. To send it, the function of yours that fills in the settings can name the shape as well:

```ts
import type { PortableMessage, Provider } from "@ai-patterns/conversation";

const provider: Provider<PortableMessage, OpenAIOut> = (request) =>
  gpt({
    ...request,
    shape: request.shape && { ...request.shape, settings: { openai: { name: "answer" } } },
    settings: { model: "gpt-5.5" },
  });
```

## Files

- A JPEG, PNG, GIF or WebP goes as an image. Any other file goes as a file, and which kinds OpenAI reads is its API's to say. A PDF, a text file and a CSV were read.
- Bytes go as a data URL, and a link as the link.
- OpenAI takes the bytes of a file that is no image only with a name, and a file part has none. Say it in the file's `settings`, under OpenAI's name, as `filename`:

  ```ts
  const report = { ...file("application/pdf", bytes), settings: { openai: { filename: "report.pdf" } } };
  ```

  - The provider makes none up. Such a file with no name is refused before anything is sent, with an error that says where the name goes.
  - The name is read wherever the file is, inside a tool result too.
  - An image needs none, and neither does a file given by link.
  - What the name was changed nothing in what was tried: `file` did as well as `report.pdf`.
- A file's `settings` may also say `detail`, for how closely it is looked at, and `prompt_cache_breakpoint`. A text part of a user message takes `prompt_cache_breakpoint` too. These are hints: they are read on the parts of a user message, not inside a tool result, and nothing is sent for one that is not said.
- A tool result may hold files. With text alone it is sent as one string.

### A picture the model draws

With `{ type: "image_generation" }` among OpenAI's tools, the model can draw.

- The picture arrives whole, as a `file` part in the turn. Its `details`, under OpenAI's name, hold the rest of what OpenAI said of the drawing, such as the prompt as OpenAI revised it.
- Sent back to OpenAI, the two are put together again as the drawing it was, so the model can be asked to change it.
- Any other provider is handed a file. One whose API takes no file in a model turn, such as Anthropic's, refuses it with an error that says so: see [files a model makes](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#files-a-model-makes) for how to hand it over.
- A drawing that failed holds no picture, and is a `native` part.
- OpenAI's API takes no other file in a model turn. A history in which another provider's model made one is refused, with an error that says so.

## Sources

Where an answer cites what a search found, or a file, each citation is a `source` part.

- OpenAI tells of a citation once its passage is written. The source is yielded then, after the text so far.
- Its `span` reaches from where the passage begins to the end of the text yielded so far. In what was tried, that was the passage, and at most a line break that came in the same piece.
- Its `details`, under OpenAI's name, hold the annotation as OpenAI gave it, with where the passage begins and ends. OpenAI counts whole characters there, where a string's `length` counts most emoji as two. The `span` is counted as a string's `length` counts.
- A citation of a file names a place and no passage, and has no `span`. The place is the `index` in its `details`. In what was tried, that was how much of the message's text had been written where the citation belongs. The `title` is the file's name.
- No source is sent back: the text goes back to OpenAI as plain words.

## How a turn ends

| What OpenAI says | `end` |
|---|---|
| The response completed | `stop` |
| It completed, and a message holds a refusal | `refusal` |
| Incomplete: `max_output_tokens` | `length` |
| Incomplete: `content_filter` | `refusal` |
| Incomplete, for a reason the provider has no name for | `unknown` |
| The response failed | The stream throws |

- A refusal is the model's own words for why it declined. They are text in the turn.
- A stream that stops before OpenAI says how the response ended throws. No `end` is made up.
- OpenAI's stream may give an `error` event, in place of a response or directly before one fails. The SDK throws for it. With a client of your own that hands the event over, the provider throws, with OpenAI's message and the event as the `cause`.
- A model's text carries, in its `details` under OpenAI's name, the id and the phase of the message it is from. A phase goes back to OpenAI with the text.
- `usage.input` is OpenAI's `input_tokens`, which already counts the tokens read from a cache. `usage.reasoning` is counted within `usage.output`.
- The turn's `details`, under OpenAI's name, hold the response as OpenAI ended it: `turn.details?.openai?.usage`, `service_tier`, `incomplete_details` and the rest. It is the API's own object as it came, without its output. OpenAI repeats the request's instructions and tools there, so a stored turn holds them too.

## OpenAI on Azure

The provider asks a client for one thing, the call it makes. The SDK's `AzureOpenAI` has it, and so has the plain client pointed at Azure:

```ts
import OpenAI, { AzureOpenAI } from "openai";
import { openai } from "@ai-patterns/openai-provider";

// The SDK's Azure client, with a version of Azure's API.
const gpt = openai(new AzureOpenAI({ endpoint, apiVersion: "2025-04-01-preview" }));

// Or the plain client at Azure's v1 address, which takes no version.
const same = openai(new OpenAI({ baseURL: `${endpoint}/openai/v1/`, apiKey }));

const reply = gpt({ messages, settings: { model: "my-deployment" } });
```

- The settings are OpenAI's, and what comes back goes by the name `openai`: the models are OpenAI's there.
- **The model is the deployment's name,** the one you gave it on Azure, and not the model's own.
- **Azure says a little more of a response than OpenAI does,** such as its `content_filters`. It is in the turn's `details`, under `openai`, with the rest.
- The type is exported as `OpenAIClient`. Anything with that one call is one, such as a client of yours that wraps the SDK's.

Both were run on 2026-12-05, against a deployment of `gpt-4.1-mini`:

| The client | What Azure did |
|---|---|
| `AzureOpenAI`, with `2025-04-01-preview`, `2025-03-01-preview` or `latest` | Answered |
| `AzureOpenAI`, with `preview` | Refused, as not found |
| The plain client at the v1 address | Answered |

Through the first: a plain reply with a system prompt, the tool loop, and a shape. A reply cut short by `max_output_tokens` ended as `length`, as with OpenAI's own API. A request for a deployment that does not exist made the stream throw, with Azure's error.

## Another vendor's API that works like OpenAI's

Some vendors serve an API that takes and gives what OpenAI's Responses API does. The provider for one is made by `named`, under the vendor's name:

```ts
import OpenAI from "openai";
import { named } from "@ai-patterns/openai-provider";

const { provider, params, read } = named("acme");
const acme = provider(new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey: process.env.ACME_API_KEY }));

const reply = acme({ messages, settings: { model: "acme-large" } });
```

- What the provider yields goes by that name: every `native` part, and each entry in a `details`. It reads the hints on a part, a tool or a shape under it, and an error it throws begins with it. A request's own `settings` are not under it.
- `openai` is what `named("openai")` gives. The types take the name: `OpenAIRequest<"acme">`, `OpenAIMessage<"acme">`, `OpenAIOut<"acme">`.
- With a name the compiler cannot see, such as one read from a setting and typed `string`, the types let go: any name, and anything under it. Hints and details then go unchecked. Give the name as a literal to have them checked.
- **One name stands for one form.** `cleaned` tells a provider's own kept parts by the name on them, and by nothing else. So a vendor that serves two forms, reached through two packages under one name, would have each take the other's kept parts for its own. In one history, give each form a name of its own.
- One history can pass between the vendor's provider and OpenAI's, with each one's [`cleaned`](#a-history-openai-will-not-take) before it: `named("acme").cleaned` keeps the reasoning under that name and leaves out OpenAI's. A call the other made goes as a plain function's.
- This is for the Responses API. A vendor that serves only Chat Completions is not reached by it, and is by [`@ai-patterns/chat-completions-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/chat-completions-provider/README.md).

### Ollama: a vendor that needs no key

[Ollama](https://ollama.com) runs models on your own machine, and serves them in the form of the Responses API. So this example can be run by anybody, with no key and no bill:

```sh
ollama pull qwen3:4b
ollama serve
```

```ts
import OpenAI from "openai";
import { text, textPart, user } from "@ai-patterns/conversation";
import { named } from "@ai-patterns/openai-provider";

// Ollama, on this machine. It asks for no key, and the SDK asks for one: any text will do.
const ollama = named("ollama").provider(
  new OpenAI({ baseURL: "http://localhost:11434/v1", apiKey: "any text will do" }),
);

const answer = await text(
  ollama({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "qwen3:4b" },
  }),
);
```

It was run on 2026-12-05, against Ollama 0.40.21 with `qwen3:4b`, a model that calls tools and thinks, and `gemma3:4b` for a picture. What worked, as with OpenAI's own API:

- A plain reply, with a system prompt of two parts.
- **Everything went by the name.** The turn's `details`, each part's `details` and every `native` part were under `ollama`, and an error the provider threw began with `ollama:`.
- A tool call, its result, and an answer. Two calls in one turn both came.
- The model's working is a `reasoning` part, and Ollama's reasoning item a `native` part under the name. Sent back in a history, it was taken.
- A `shape` gave JSON, and a picture sent as its bytes was read by the model that sees them.
- `store: false` and a `reasoning` setting were taken.
- One history passed between this provider and OpenAI's own, each way, with a tool call in it. Each left out the other's reasoning, and went on from the other's call.

What a model does is the model's, and not Ollama's. `qwen3:4b` reads no pictures, and a request that holds one is refused, with an error that says so.

Where Ollama differs from OpenAI:

| | OpenAI | Ollama |
|---|---|---|
| A reply cut short by `max_output_tokens` | Ends as `length`, and the response says it is incomplete | Is cut, but the response says it completed, so the turn ends as `stop` |
| The tokens spent reasoning | Counted, as `usage.reasoning` | Given as 0, though the model had reasoned |

**Nothing tells you that a reply was cut short.** The one sign is a `usage.output` that equals the limit you set. It is something to check for yourself, and not to wait for an `end` of `length`.

Ollama serves two other forms as well: Anthropic's, which [`@ai-patterns/anthropic-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md#ollama-a-vendor-that-needs-no-key) reaches, and Chat Completions, which [`@ai-patterns/chat-completions-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/chat-completions-provider/README.md) reaches. Through both of those, a reply cut short ended as `length`.

The Anthropic provider's README makes its provider as `named("ollama")` too. Each is right alone. In one history the two would take each other's kept thinking for their own, so there, give each form a name of its own: `ollama` for one, say, and `ollama-responses` for the other.

Not tried through this door: a request cancelled as it streams, a picture by link, and Ollama's own servers.

## Make the call yourself

The provider is two functions put together, and both are exported. `params` makes what OpenAI's SDK is asked from a request. `read` makes the library's parts from the events of the SDK's stream.

```ts
import { params, read } from "@ai-patterns/openai-provider";

// What `openai(client)` does with a request, once its stream is first read:
const parts = read(await client.responses.create(params(request), { signal: request.signal }));
```

- `read` takes any async iterable of the stream's events, and nothing else. So it reads what `client.responses.stream` returns, with its listeners, and what `client.responses.retrieve(id, { stream: true })` gives for a response run in the background.
- The second argument to the call is the SDK's own options for one request: headers, a timeout, retries.
- To reach an event `read` makes nothing of, such as a partial image, read the events on their way in:

  ```ts
  const watched = async function* (events: OpenAIStream) {
    for await (const event of events) {
      if (event.type === "response.image_generation_call.partial_image") show(event.partial_image_b64);
      yield event;
    }
  };
  const parts = read(watched(await client.responses.create(params(request))));
  ```

- To send an item the library has no part for, add it to what `params` made: `{ ...body, input: [...body.input, item] }`.
- `client.responses.compact` and the Realtime API are other calls, and are not made here.

## What has been tried

Against OpenAI's API on 2026-12-04, with `gpt-5.4-mini` and version 7.69.0 of the SDK:

- A plain reply, the tool loop, and the loop with `store: false`, with and without reasoning.
- What a call's id may be, and that a call with no result is refused.
- That `input_tokens` counts cached tokens.
- A shape with `strict` said and not said, and each rule above for what strict mode takes.
- A picture with no `detail` said, a PDF, a text file and a CSV as bytes, each with a name and without, a PDF by link, and a picture in a tool result.
- Web search, with its citations.
- A custom tool, the shell run locally, and `apply_patch`, each through the loop with a made-up result.
- A picture drawn by the image tool, and sent back in the next request.
- A refusal, with `gpt-4.1-mini`: asked to fill a shape it would not, the model declined. The turn ended as `refusal`, with the model's words as its text.
- A response left incomplete by `max_output_tokens`. The turn ended as `length` wherever it was cut, and held what had come by then:
  - In a plain reply: the text so far. The same with `gpt-4.1-mini`.
  - While the model was still reasoning: its reasoning, and no text. That history was carried on, and answered.
  - In the middle of a call's input: the call, with its input as the text so far, which is no JSON. `pendingToolCalls` does not give such a call, since the turn did not end as `stop`. That history was carried on with the call unanswered: it went to OpenAI as it came, with a result that says it was not run, and was taken.
  - In the middle of a shape: the beginning of the JSON, which `JSON.parse` throws on.
- A citation of a file, with two text files given to file search and a question that needed both. Each citation was a `source` with no `span`, with the file's name as its `title`, yielded after the sentence it backs. The search itself was a `native` part, which `pendingToolCalls` does not give. That history was carried on, and the next answer cited a file too.
- A shell in a container of OpenAI's, with `environment: { type: "container_auto" }`. What it did was two `native` parts, the call and what its command gave, and `pendingToolCalls` gave neither. That history was carried on twice: with the shell asked for again, when OpenAI ran the next command in the same container, and with no shell among the tools.
- A call made by a program of OpenAI's, with `gpt-5.6-luna`, a tool that only a program may call, and `{ type: "programmatic_tool_calling" }`. The program was a `native` part. Each of its three calls was a `tool_call` whose `details` named the program as its `caller`, and went through the loop as any call does. What the program gave was a `native` part, and the answer followed. `gpt-5.4-mini`, `gpt-5.4` and `gpt-5.5` refused the tool.
- A computer call, on 2026-12-05, with `{ type: "computer" }` and a made-up screen: a picture drawn for the check, which changed when clicked in the right place. Each call was a `tool_call` named `computer`, with a list of one action as its input, and went through the loop as any call does. The result's picture went back as the screenshot, and the model clicked where the picture showed it should. That history was carried on. Not seen: a safety check to acknowledge, since OpenAI raised none, and a call of several actions.
- A response that failed. The stream threw each time, and no `end` was made up:
  - Before a stream began: a picture or a PDF by a link that could not be fetched, a PDF whose bytes are no PDF, and a model that does not exist. The SDK's error was thrown, with OpenAI's status and message.
  - As the stream's only event, an `error`: a picture whose bytes are no picture. The SDK threw for it.
  - After the response had begun: a tool of OpenAI's whose server could not be reached. OpenAI sent an `error` event and then `response.failed`. The SDK threw at the first, so the second was never read. A client that hands over every event as it came had the provider throw at the first too, with OpenAI's message. With that event held back, the provider threw at `response.failed`, with OpenAI's message and its error as the `cause`.
  - A stream cut off before OpenAI said how the response ended: the provider threw, after the text that had come.

Against OpenAI's API and Anthropic's together, on 2026-12-04, with `gpt-5.4-mini` here and `claude-haiku-5-5` through [`@ai-patterns/anthropic-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md):

- One history across the two providers, each way, with a tool call in each. Each vendor went on from the other's history with a call of its own, and answered from both results.
- A call's id made by the other vendor. Anthropic took one OpenAI made, of 37 characters, beginning `call_`. OpenAI took one of Anthropic's, of 30 characters, beginning `toolu_`.
- OpenAI's history held its reasoning, which was left out on the way to Anthropic, as [above](#reasoning-and-what-openai-keeps).
- A picture OpenAI's model drew, sent to Anthropic in the turn it was in, on 2026-12-05. Anthropic refused it: its API takes no picture in a model turn. The Anthropic provider now refuses such a history before it is sent. With the picture moved into a user message, Claude named its shape and colour.

Under another name, against another vendor: [Ollama](#ollama-a-vendor-that-needs-no-key), on 2026-12-05.

On Azure, with the SDK's Azure client and with the plain one: [OpenAI on Azure](#openai-on-azure), on 2026-12-05.

Checked only with the SDK's `fetch` replaced, never against a live API:

- A computer call's safety checks, acknowledged in its result, and a computer call of several actions.
- A response left incomplete by a content filter.
- A history of Anthropic's that holds its reasoning, sent here. In the one tried live, the model had not reasoned.
