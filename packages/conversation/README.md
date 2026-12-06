# @ai-patterns/conversation

Plain values and functions for talking to a model. A conversation is an array you own, a provider is a function that streams a reply, and an agent is a `for` loop you write. Nothing here has dependencies, and nothing here needs the library to be read back: a history is plain JSON.

The package is named for what it is about: a conversation with a model. What one is made of is here, messages and their parts, and so are the one interface a provider fits and the functions over a history.

## Setup

```sh
npm install @ai-patterns/conversation
```

The package is an ES module with its types included, and it has no dependencies.

A provider is a package of its own. Anthropic's is `@ai-patterns/anthropic-provider`. You install the vendor's SDK yourself and hand the provider a client.

```sh
npm install @ai-patterns/anthropic-provider @anthropic-ai/sdk
```

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, type AnthropicRequest, type AnthropicSettings } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());
```

A client is all a provider is made with. Which model answers, and how, is said by each request, in `settings`. Settings are plain data, so the ones every request shares are bound by a function of your own:

```ts
const opus = { model: "claude-opus-5-5", max_tokens: 64000 } satisfies AnthropicSettings;

const provider = (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: opus });
```

The examples below call this `provider`. The settings are anything Anthropic's `beta.messages.stream` accepts, except `messages` and `system`, which are the request's own, and the tools you define, which are the request's `tools`. See [Settings](#settings).

## Ask once

```ts
import { text, textPart, user } from "@ai-patterns/conversation";

const answer = await text(provider({ messages: [user(textPart("Write a haiku about rain."))] }));
```

`textPart` makes a text part from a string, and `user` makes a message of the parts it is given. Text goes as a part wherever it goes, so there is one way to write it. `text` reads the stream to its end and returns the answer. It throws unless the model finished, so a reply that was cut off or refused never comes back looking like an answer.

A request can also carry standing instructions, as text parts in order:

```ts
import { text, textPart, user } from "@ai-patterns/conversation";

const answer = await text(provider({ system: [textPart("Answer in French.")], messages: [user(textPart("Hello."))] }));
```

## Stream

A provider returns an async iterable. Text arrives in pieces; print each as it comes.

```ts
import { isText, textPart, user } from "@ai-patterns/conversation";

for await (const chunk of provider({ messages: [user(textPart("Tell me a story."))] })) {
  if (isText(chunk)) process.stdout.write(chunk.text);
}
```

To show a reply while it grows, fold the chunks with `append`. It is pure: each call returns a new reply, and a turn still arriving has no `end` yet.

```ts
import { append, textPart, user, type Reply } from "@ai-patterns/conversation";
import type { AnthropicOut } from "@ai-patterns/anthropic-provider";

let reply: Reply<AnthropicOut> = [];
for await (const chunk of provider({ messages: [user(textPart("Tell me a story."))] })) {
  reply = append(reply, chunk);
  // render `reply` here
}
```

`collect` is the same fold run to the end: it returns every message the stream produced.

`append` adds to a whole history as it adds to a reply. It reads only the last message, so the messages before it change nothing.

The stream is the request itself, so the loop is all there is to manage:

- Making a stream sends nothing. The request goes out when the stream is first read, so one that is never read costs nothing.
- Leaving the loop early, with a `break` or a `return`, stops the request.
- If the request fails or is cancelled, the stream throws (see [When the stream throws](#when-the-stream-throws)).

A provider may also tell of a tool call while the model is still writing it. The input then arrives as `tool_input` parts, and `isToolInput` picks them out.

```ts
import { isText, isToolInput, textPart, user } from "@ai-patterns/conversation";

for await (const chunk of provider({ messages: [user(textPart("What does package.json depend on?"))], tools })) {
  if (isText(chunk)) process.stdout.write(chunk.text);
  if (isToolInput(chunk)) process.stdout.write(chunk.text === "" ? `\n${chunk.name}: ` : chunk.text);
}
```

- Each piece carries the id and name of its call, and a piece of the input's JSON text. The first has no text: it says only that the call has begun.
- The text so far is a beginning of JSON and need not be JSON itself. It is for showing, and `partial` reads what it holds so far (see [Read JSON as it is written](#read-json-as-it-is-written)).
- The call still arrives whole, directly after its pieces. It is the call that is run.
- `append` joins the pieces of one call into one part, and the call takes that part's place when it arrives. So `collect` returns the same history whether a provider tells of the input or not.
- A stream that stops in the middle of a call leaves its input behind in the turn. Kept in a history, it is shown and never sent.

The Anthropic provider does this for every tool you define. Anthropic may hold a call's input back and send it in a few large pieces; to have it sent as the model writes it, set `eager_input_streaming` on the tool:

```ts
const writeFileTool = {
  name: "write_file",
  description: "Write a UTF-8 text file.",
  schema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } }, required: ["path", "text"] },
  settings: { anthropic: { eager_input_streaming: true } },
} as const satisfies AnthropicTool;
```

### When the stream throws

A request can fail, or be cancelled, after part of a turn has arrived.

- `collect` throws as the stream does, and gives nothing back. A loop of your own that folds with `append` still holds what had arrived, to show it.
- The turn that was arriving has no `end`. It is as much as the model had said, and not an answer.
- To ask again, leave that turn out of the history. A provider sends a turn with no `end` as it stands, like any other. As the last message it leaves the model's turn open, and what an API does with an open turn is its own to say.
- Start the next reply from an empty one. Chunks added to a reply or a history whose last turn has no `end` join that turn, as if it were still arriving, and the words come out twice.
- A request that is refused before anything arrives throws at the first read and leaves nothing behind.

A turn with no `end` is not refused on the way out, because you may write one on purpose: where an API takes it, that is how to begin the model's answer for it.

## Keep a conversation

The history is an array of messages, and it is the whole state. To continue, add to it and call again.

```ts
import { readFile, writeFile } from "node:fs/promises";
import { collect, textPart, user } from "@ai-patterns/conversation";
import type { AnthropicMessage } from "@ai-patterns/anthropic-provider";

const messages: AnthropicMessage[] = [user(textPart("My name is Ada."))];
messages.push(...(await collect(provider({ messages }))));
messages.push(user(textPart("What is my name?")));
messages.push(...(await collect(provider({ messages }))));

// Storing a history is JSON.stringify; loading it is JSON.parse.
await writeFile("thread.json", JSON.stringify(messages));
const loaded: AnthropicMessage[] = JSON.parse(await readFile("thread.json", "utf8"));
```

A message is from `"user"`, `"model"` or `"tool"`, and who it is from decides what it may contain. A model message records why its turn ended (`end`), what it cost (`usage`), and what the provider said of the response (`id`, `model` and more).

How text is cut into parts never changes what a history means. Text parts one after another mean the same as one part with their texts joined, with nothing between them, so any separator belongs in the text. A hint on a part, such as a cache breakpoint, stays on the part it was put on.

## Give the model tools

To the library, a tool is plain data: a name, a description and a JSON Schema for its input. That is what the model is told. What a call does is your code. The library never runs a tool.

```ts
import type { ToolSpec } from "@ai-patterns/conversation";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
} as const satisfies ToolSpec;
const tools = [readFileTool];
```

When the model calls one, `parse(schema, call.input)` reads the call's input. The one schema is told to the model, types what `parse` returns, and is what the input is checked against.

- It throws unless the input fits the schema, naming everything wrong with it. Given to the model as an error result, that lets it correct the call.
- The schema may use `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems` and `maxItems`. Any other keyword that asserts something is a mistake in the schema, because it would be told to the model and never enforced. `parse` then throws a schema error whatever the input, and `isSchemaError` tells it from what a model got wrong.
- A schema held in a variable needs `as const` to type the input, as above. It keeps the tool's name as well, which is what lets a table of what each tool does be checked against the tools: see [Change the loop](#change-the-loop).
- For a schema outside that subset, check the input your own way.

## The loop

There is no agent loop in this package. A loop is the same call made again with a longer history, and running the tools is part of it. It is written out here, and [`@ai-patterns/agent`](https://github.com/shovon/ai-patterns/blob/main/packages/agent/README.md) is the same loop as a function, in a package of its own:

```ts
import { readFile } from "node:fs/promises";
import {
  collect,
  isSchemaError,
  isText,
  parse,
  pendingToolCalls,
  textPart,
  toolFailure,
  toolResult,
  user,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { AnthropicMessage } from "@ai-patterns/anthropic-provider";

// What each call does: a switch here, but a queue would do, or a table of functions.
// "Change the loop" has the table, checked against the tools.
const run = async (call: ToolCall) => {
  switch (call.name) {
    case "read_file":
      return [textPart(await readFile(parse(readFileTool.schema, call.input).path, "utf8"))];
    default:
      throw new Error(`unknown tool: ${call.name}`);
  }
};

// The result of one call. What was thrown becomes an error the model reads,
// unless it is a mistake in a schema of yours, which the model can do nothing about.
const answer = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await run(call));
  } catch (error) {
    if (isSchemaError(error)) throw error;
    return toolFailure(call, error);
  }
};

const messages: AnthropicMessage[] = [user(textPart("What does package.json depend on?"))];

for (;;) {
  messages.push(...(await collect(provider({ messages, tools }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: await Promise.all(calls.map(answer)) });
}

const final = messages.at(-1);
if (final?.from !== "model" || final.end !== "stop") throw new Error("the run did not end on an answer");
// The answer is every turn of the model's since the last message that was not its own:
// its last turn, and any paused turns that one carried on from.
const answered = messages.slice(messages.findLastIndex((message) => message.from !== "model") + 1);
console.log(answered.flatMap((turn) => (turn.from === "model" ? turn.content.filter(isText) : [])).map((part) => part.text).join(""));
```

- `pendingToolCalls` returns the tool calls the history is waiting on: those of the model's last turn, when that turn ended with `stop`, that have no result yet. When it returns none, the loop is over. [What a history is waiting on](https://shovon.github.io/ai-patterns/a-closer-look/pending-tool-calls) goes through it case by case.
- `toolResult` makes the result of a call from text and file parts in order. `toolFailure` makes an error result from whatever was thrown, in the thrower's own words.
- Here a missing tool, bad input and a thrown error all become an error result the model reads, so the loop keeps going. A schema the library cannot enforce stops it. Both are `answer`'s choice, and so yours.
- A paused turn is unfinished and asks for nothing: it goes back as it is.
- The loop also ends on a turn that was cut off or refused. Only `end === "stop"` means there is an answer, so check it after the loop.
- An answer may be written across a pause. The paused turn and the turns that carry on from it are one answer, so its text is read from all of them, in order. `text` reads a stream the same way.

## How a turn ends

| `end` | Meaning | What to do |
|---|---|---|
| `stop` | The model finished its turn. | Run its tool calls if it made any; otherwise this is the answer. |
| `pause` | Unfinished, and nothing is wrong. | Send the history back unchanged. |
| `length` | Cut off by a limit. | Not an answer. Its tool calls are never run. |
| `refusal` | The model declined. | Not an answer. |
| `unknown` | The provider gave a reason the library has no name for. | Not an answer. |

A turn with no `end` at all did not end: it is still arriving, or its stream threw (see [When the stream throws](#when-the-stream-throws)).

A history may hold tool calls that were never answered, from a turn that was cut off or a call you chose not to run. A provider sends such a history as it is, and some vendors refuse it. To have each call given a result that says it was not run, put the provider's `cleaned` before it: see [A history a vendor will not take](#a-history-a-vendor-will-not-take).

## A history a vendor will not take

A provider sends the history it is given. It adds nothing to it, takes nothing from it, and replaces no value in it. So what reaches a vendor is what you made, and some of what a history may hold, a vendor refuses:

| A history that holds | Sent as it is |
|---|---|
| A call with no result, from a turn that was cut off or a call you chose not to run | Anthropic and OpenAI refuse it |
| Another vendor's ids | A vendor refuses an id that does not fit its own rule |
| Another vendor's turn, as it does behind a [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors) of two vendors | That vendor's `native` parts are sent, and the vendor may refuse them. One that passes over what it does not know may say nothing |
| A turn with nothing to send, such as one that is reasoning alone | Anthropic refuses an empty turn |

You meet each as the vendor's own error. To have the history changed so that the vendor takes it, say so. Each provider package exports one function for it, `cleaned`, from a history to a history:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/anthropic-provider";

const claude = anthropic(new Anthropic());

// The provider, with its cleaning before it. It is still a provider.
const tidy = (request: AnthropicRequest) =>
  claude({ ...request, messages: cleaned(request.messages) });
```

What `cleaned` does is each provider's to say, in its own README. Anthropic's does these four:

- Leaves out another provider's `native` parts.
- Leaves out a message that would then send nothing.
- Gives every call with no result one that says it was not run.
- Replaces an id the vendor would refuse, in the call and in its result.

What holds of every one:

- **It gives back a copy, and leaves your history as it was.** Keep your own history as you made it: what was cleaned is for sending.
- **A history that needs nothing is given back as it is,** and cleaned twice is cleaned once.
- **It is made of pieces you can use alone.** `answerToolCalls` and `fitToolIds` are exported here, and each provider package exports what it puts into them: the result that says a call was not run, as `notRun`, and its vendor's rule for an id, as `fitsId` and `freshId`. So one of the four and not the others is a line: `answerToolCalls(messages, notRun)`.
- **It is the closure that binds a provider to its settings,** with one more line inside: see [Settings](#settings).
- **A provider made by `named` has its own,** as `named("deepseek").cleaned`. It keeps the `native` parts under that name, and leaves out everyone else's.

The same shape serves an edit of your own, such as cutting a long history down before it is sent: a function on a history, put before a provider.

A helper may hold an opinion. A provider may not.

## Change the loop

Every policy is an edit to those few lines.

Keep what each tool does in a table, apart from the tools, and have the compiler check one against the other:

```ts
import { readdir, readFile } from "node:fs/promises";
import { parse, textPart, type Output, type Runs, type ToolCall, type ToolSpec } from "@ai-patterns/conversation";

const listFilesTool = {
  name: "list_files",
  description: "List the files in a folder.",
  schema: { type: "object", properties: { folder: { type: "string" } }, required: ["folder"] },
} as const satisfies ToolSpec;
const tools = [readFileTool, listFilesTool];

// One function for each tool, under the tool's name, given that tool's input.
const runs: Runs<typeof tools> = {
  read_file: async ({ path }) => [textPart(await readFile(path, "utf8"))],
  list_files: async ({ folder }) => [textPart((await readdir(folder)).join("\n"))],
};

// This takes the place of the switch. `answer` and the loop stay as they are.
const run = (call: ToolCall) => {
  const tool = tools.find((known) => known.name === call.name);
  if (!tool) throw new Error(`unknown tool: ${call.name}`);
  // The one line taken on trust: the tool and the function found by one name belong together.
  const does = runs[tool.name] as (input: unknown) => Promise<Output>;
  return does(parse(tool.schema, call.input));
};
```

- `Runs` is a type and nothing more. A tool is still plain data with no function on it, and finding the function for a call and running it is still your code.
- Each function gives back a promise of what `toolResult` takes: text and file parts in order. One with its answer already in hand is written `async`.
- A tool with no function does not compile, so a tool added to `tools` cannot be left with nothing to run. Neither does a function that reads another tool's input, or a function under a name no tool has, where the table is written out.
- A tool's name is read from its type, so each tool needs `as const`. Where one tool in the list has lost its name, no table is accepted at all.
- Send the list the table is typed by. A request given some other list of tools is checked against nothing.
- Give every tool a name of its own. Two tools with one name share one entry, and its function must take the input of either.
- A list of tools put together while the program runs has no names to read, so `Runs` cannot check it. Keep a plain `Record` of functions, and check that every tool has one when the list is made.
- What else each function is given comes after the input. `Runs<typeof tools, [signal: AbortSignal]>` types each as `(input, signal)`, for the signal in [Cancelling](#cancelling).

Stop after so many requests:

```ts
for (let requests = 0; ; requests++) {
  if (requests >= 20) throw new Error("gave up after 20 requests");
  // ...the same body
}
```

Ask before a call runs, and run calls one at a time:

```ts
const results: ToolResult[] = [];
for (const call of calls) {
  const allowed = call.name !== "delete_file" || (await confirm(call));
  results.push(allowed ? await answer(call) : toolResult(call, [textPart("The user said no.")], { error: true }));
}
messages.push({ from: "tool", content: results });
```

See a failure before the model does, and let a mistake in your own code stop the loop:

```ts
const answer = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await run(call));
  } catch (error) {
    console.error(call.name, error);
    if (isSchemaError(error) || error instanceof TypeError) throw error;
    return toolFailure(call, error);
  }
};
```

Carry on from a history in which some calls already have their results, such as one that was stored while a call waited to be allowed. `pendingToolCalls` gives the calls still waiting, and `append` puts each result beside the ones already there:

```ts
const results = await Promise.all(pendingToolCalls(loaded).map(answer));
const messages: AnthropicMessage[] = results.reduce(append, loaded);
// ...then the same loop
```

- A result added to a history joins the tool message at its end. When the history ends on the turn itself, the first result begins one.
- With no call waiting there is nothing to add, and `messages` is `loaded`.
- A second tool message after the first would not do. A provider looks for a call's result only in the tool message directly after the turn, and gives a result of its own to any call it does not find there.

## Structured outputs

To get the answer as JSON that fits a schema, which vendors call structured outputs, put the schema on the request as `shape`. It is plain data. The answer comes back as text: `JSON.parse` reads it, and `parse(schema, value)`, the same function that reads a tool call's input, checks it and types it. The one schema is told to the model, types what `parse` returns, and is what the answer is checked against.

```ts
import { parse, text, textPart, user } from "@ai-patterns/conversation";

const triage = {
  type: "object",
  properties: {
    category: { enum: ["billing", "bug", "other"] },
    urgent: { type: "boolean" },
    orderId: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["category", "urgent", "orderId"],
  additionalProperties: false,
} as const;

const ticket = parse(
  triage,
  JSON.parse(await text(provider({ system: [textPart("Triage the support ticket.")], messages: [user(textPart(email))], shape: { schema: triage } }))),
);
// ticket: { category: "billing" | "bug" | "other"; urgent: boolean; orderId: string | null }
```

- The answer is ordinary text that happens to be JSON. It streams, ends and is stored like any other answer, so one from a stored history reads just the same.
- `parse` throws unless the value fits the schema as you wrote it, and the error names everything wrong. Text that is not JSON throws from `JSON.parse` before that. Sending either back to the model and asking again is your loop.
- `parse` is exact about `null`: where the schema does not accept one, it is wrong.
- The schema uses the same keywords as a tool's, and needs `as const` to type the answer. Any other keyword that asserts something makes `parse` throw a schema error, whatever the answer.
- A shape and tools go in one request. The model calls its tools first, and its final answer is the JSON.
- A call can fail in three places. The stream throws if the request fails, as it does when the vendor refuses the schema, `text` throws if the turn did not finish, and `JSON.parse` or `parse` throws if the answer is not JSON or does not fit.

Vendors take different schemas. One written this way can be asked of any of them:

- The whole answer is an object.
- Every object lists its properties and is closed with `additionalProperties: false`.
- Every property is required. One that may be missing is itself or `null`, like `orderId` above.

Nothing enforces that style. A provider sends a schema as you wrote it, as it sends a history, and what a vendor will not take, the vendor refuses. One schema in three forms, sent as written to each:

| The schema | Anthropic | OpenAI, Responses | OpenAI, Chat Completions |
|---|---|---|---|
| Closed, with no bounds | Taken | Taken | Taken |
| Closed, with bounds on numbers and lists | **Refused** | Taken | Taken |
| Not closed | **Refused** | **Refused**, unless `strict: false` is said | Taken, unless `strict: true` is said |

- **A bound is where the vendors differ.** Anthropic refuses `minimum`, `maximum`, `maxItems` and a `minItems` above 1. It takes `minLength` and `maxLength`. Under a `maxLength` of 5, one of its models was seen to write 139 characters, so `parse` is still what holds an answer to a length.
- **You meet each as the vendor's own error,** which names what it will not take. Anthropic names the first thing it meets, and not all of them.
- **Tried on 2026-12-06,** with `claude-haiku-5-5` and `gpt-5.4-mini`.

To have a schema changed so that Anthropic takes it, say so. Its provider package exports one function for it, `fitted`, from a schema to a schema:

```ts
import { anthropic, fitted } from "@ai-patterns/anthropic-provider";

const reply = claude({ messages, shape: { schema: fitted(person) }, settings });

// The answer is still checked against the schema as you wrote it.
const answer = parse(person, JSON.parse(await text(reply)));
```

- **It takes out each bound Anthropic refuses and says it in the schema's description,** so the model is told and not held to it: "Must be 150 or less." Those are words in your prompt that you did not write, which is why it is yours to ask for.
- **It closes every object.**
- **It changes nothing else.** A length, which Anthropic takes, goes as you wrote it.
- **It gives back a copy, and leaves your schema as it was.** Keep the one you wrote: `parse` is given it, and that is what still holds the answer to its bounds.
- **Where two vendors share a request,** the fitting goes in the function that binds Claude to its settings, beside its `cleaned`. [The Anthropic provider's README](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md#a-schema-anthropic-will-not-take) shows it, and says the rest of what `fitted` does.

## Read JSON as it is written

A tool call's input and an answer asked for in a shape both arrive as the text of a JSON document, a piece at a time. `partial` reads what the text holds so far, where `JSON.parse` would throw until the last piece.

```ts
import { isText, partial, textPart, user } from "@ai-patterns/conversation";

let written = "";
for await (const chunk of provider({ messages: [user(textPart(email))], shape: { schema: triage } })) {
  if (!isText(chunk)) continue;
  written += chunk.text;
  render(partial(written)); // {} then { category: "bil" } then { category: "billing", urgent: true } ...
}
const ticket = parse(triage, JSON.parse(written));
```

For a tool call, fold the stream with `append` and read the one `tool_input` part as it grows:

```ts
import { append, isToolInput, partial, type Reply } from "@ai-patterns/conversation";

let reply: Reply<AnthropicOut> = [];
for await (const chunk of provider({ messages, tools })) {
  reply = append(reply, chunk);
  const part = reply.at(-1)?.content.at(-1);
  if (part && isToolInput(part)) render(part.name, partial(part.text)); // { path: "rain.txt", text: "Soft rain on" }
}
```

- A whole document reads exactly as `JSON.parse` reads it.
- A string still being written is there as far as it goes. Anything else unfinished is left out until it is whole: a property with no value yet, a number that may gain digits, half of `true`. With nothing to read yet, the value is `undefined`.
- It only grows. As text arrives, strings get longer and objects and arrays gain entries; nothing already there changes or goes away. The one exception is a document that is a bare number, which is read as it stands.
- Text that no JSON document begins with throws a `SyntaxError`, as `JSON.parse` does.
- The value is `unknown`. Nothing checks it against a schema, and it may lack what the finished value must have. It is for showing: the finished text is still read with `JSON.parse` and `parse`.
- It reads the text from its start each time. That is quick, but for a very long document read it less often than every piece.

## Files

`file` makes a part from bytes or from a link. Bytes are kept as base64, so the part stays plain JSON.

```ts
import { readFile } from "node:fs/promises";
import { file, text, textPart, user } from "@ai-patterns/conversation";

const seen = await text(provider({ messages: [user(textPart("What is in this picture?"), file("image/png", await readFile("cat.png")))] }));
```

The Anthropic provider sends JPEG, PNG, GIF and WebP images, PDFs and plain text files. Any other type is an error, never a silent drop. A text file goes as the text itself, so it cannot be given by link.

A file may carry Anthropic's own settings for it, in its `settings`, under Anthropic's name: every one its API has for a document, such as `citations`, `title`, `context` and `cache_control`. On a PDF or a text file they are sent as they are. An image takes only `cache_control`.

### A link the provider cannot follow

A file given by link is fetched by the vendor, not by you. That fails when the link is private, local or needs credentials, and some files cannot be given by link at all: Anthropic takes a text file only as its text. The library does no fetching. Fetch the file yourself and give its bytes:

```ts
import { file, textPart, user, type FilePart, type TextPart, type UserMessage } from "@ai-patterns/conversation";

// A linked file as its bytes. Everything else about the part is kept, a hint included.
const fetched = async (part: FilePart & { url: string }, get: typeof fetch): Promise<FilePart> => {
  const response = await get(part.url);
  if (!response.ok) throw new Error(`could not fetch ${part.url}: ${response.status}`);
  const { url, ...rest } = part;
  return { ...rest, ...file(part.mediaType, new Uint8Array(await response.arrayBuffer())) };
};

// A user message with every linked file fetched.
const inlined = async (
  message: UserMessage<TextPart | FilePart>,
  get: typeof fetch = fetch,
): Promise<UserMessage<TextPart | FilePart>> => ({
  ...message,
  content: await Promise.all(
    message.content.map((part) => (part.type === "file" && "url" in part ? fetched(part, get) : part)),
  ),
});

messages.push(await inlined(user(file("application/pdf", new URL("http://localhost:8080/report.pdf")), textPart("Summarise."))));
```

- Done once, as here, the history holds the bytes: it is larger, and the file is fetched one time.
- To keep the link in the history, do the same to a copy of the messages each time you call the provider. The history stays small and the file is fetched on every request.
- `get` is whatever fetches for you, so it can add credentials, and a test can pass a fake.

### Files a model makes

A model turn may hold a file too, where a provider's model makes one, such as an image it drew. It arrives whole, as a `file` part among the turn's other parts, and a portable history keeps it.

- Claude does not write files into its turns, so the Anthropic provider never yields one.
- Handed a history in which another model did, a provider whose API takes no file in a model turn refuses it before anything is sent, with an error that says so. Anthropic's is one, and so is the Chat Completions provider. The file is not dropped, and not moved for you.

To let such a model see the file, hand it over as the user's, straight after the turn it was in:

```ts
import { user, type PortableMessage } from "@ai-patterns/conversation";

/** A history with each model turn's files taken out of it, and given as the user's straight after. */
const filesMoved = (messages: readonly PortableMessage[]): PortableMessage[] =>
  messages.flatMap((message): PortableMessage[] => {
    if (message.from !== "model") return [message];
    const files = message.content.filter((part) => part.type === "file");
    if (files.length === 0) return [message];
    return [{ ...message, content: message.content.filter((part) => part.type !== "file") }, user(...files)];
  });

const reply = claude({ messages: filesMoved(messages), settings });
```

- It is for a turn that had ended. A turn whose calls are still waiting on results needs those results directly after it, and a user message put there would be in their way.
- The model that reads it is told the file is the user's. It does not know it was drawn.
- Keep your own history as it was. The provider whose model made the file takes it back where it sat.

## Sources

A model can say where its words came from. Such a source is a part of the turn, directly after the text it supports.

With Anthropic, a document is cited only if it was sent with citations switched on:

```ts
import { readFile } from "node:fs/promises";
import { collect, file, isSource, isText, supported, textPart, user } from "@ai-patterns/conversation";
import type { AnthropicMessage } from "@ai-patterns/anthropic-provider";

const report = {
  ...file("application/pdf", await readFile("report.pdf")),
  settings: { anthropic: { citations: { enabled: true }, title: "Q3 report" } },
};
const messages: AnthropicMessage[] = [user(report, textPart("What drove the margin change?"))];
messages.push(...(await collect(provider({ messages }))));
```

The turn then reads:

```ts
[
  { type: "text", text: "Margins fell, mainly on freight." },
  { type: "source", span: 18, quote: "Freight expense rose 31%.", title: "Q3 report", details: { anthropic: { type: "page_location", start_page_number: 4, /* … */ } } },
  { type: "text", text: " Pricing was flat." },
]
```

- A source belongs to the text directly before it: every text part in a row there, back to the first part that is not text. Several sources in a row all support that same text, and text after a source belongs to the sources after it.
- `span` says how much of that text: its last `span` characters, counted as a string's `length` counts them. Here that is `"mainly on freight."`. Text joins whatever text came before it, so the text before a source may begin with words the source says nothing of. With no `span`, a source speaks for all of that text, and so it does with a `span` of 0 or one longer than the text.
- `supported(content, at)` reads that text out, for the source at place `at` in a turn's content. However the text is cut into parts, it gives the same answer. A source with no text directly before it supports nothing, and the answer is the empty string.
- `quote` is the passage relied on, `title` what it is from, and `url` where that is, when it is on the web. `isSource` picks a source out.
- Whatever else a provider knows is in the source's `details`, under the provider's name. With Anthropic it is the citation as its API gave it: the document, and the pages or characters cited.
- A source is no part of the answer: `text` leaves it out.
- The Anthropic provider sends its own sources back, as citations on the passage they support, and leaves out every other provider's.

To show them, walk the turn:

```ts
for (const [i, part] of turn.content.entries()) {
  if (isText(part)) write(part.text);
  if (isSource(part)) footnote(part.title, part.quote, supported(turn.content, i)); // "mainly on freight."
}
```

## Reasoning and cost

- A `reasoning` part is what the model says of its own working. It is for showing and is never sent back; `isReasoning` picks it out. With Anthropic, put `thinking: { type: "adaptive", display: "summarized" }` in its settings to receive its text.
- `totalUsage(messages)` adds up what the model turns in a history cost: `input`, `output`, `cacheRead`, `cacheWrite` and `reasoning` tokens.
- `reasoning` is the part of `output` spent reasoning, never a count beside it. A turn carries it only when the provider says how much it was; in a total, a turn that does not say counts as none.
- What a provider counts beyond these is in its own account of the response, in the turn's `details` under its name. With Anthropic that is `turn.details?.anthropic?.usage`: the cache split by lifetime, server tool requests, the service tier.

## What the provider said of a response

A finished model turn also holds what the provider said of the response that made it.

```ts
const messages: AnthropicMessage[] = [user(textPart("Count to three."))];
messages.push(...(await collect(provider({ messages }))));

const turn = messages.at(-1);
if (turn?.from === "model") {
  turn.id; // "msg_01…": the provider's name for this response
  turn.model; // the model that answered, as the provider names it
  turn.details?.anthropic?.request_id; // the request's id, to quote to Anthropic
  turn.details?.anthropic?.stop_sequence; // which stop sequence matched, if one did
  turn.details?.anthropic?.usage; // usage as Anthropic counts it, with all its detail
}
```

- `id` and `model` are shared: every provider that knows them says them the same way.
- Everything else a provider says is in the turn's `details`, under the provider's name. With Anthropic it is the message as its API ended it, without the content, plus `request_id`. It is the API's own object, so a field Anthropic adds later arrives with a newer SDK.
- All of it comes on the `end` chunk that closes the turn, and `append` keeps whatever an `end` carries on the turn. So it is in a stored history too, as plain JSON.
- None of it is ever sent. A provider reads only a turn's content.
- Typed as `AnthropicMessage`, what a turn's `details` hold under Anthropic's name is typed. In a history typed more widely it is there all the same, for you to narrow.
- Response headers are not kept on a turn. The [Anthropic provider's README](https://github.com/shovon/ai-core/blob/main/packages/anthropic-provider/README.md#keep-a-responses-headers) shows how to read them, and how to keep them.

## Cancelling

Give one signal to the provider and to whatever runs your tools. A cancelled request makes the stream throw, and what had arrived of its turn is left with no `end` (see [When the stream throws](#when-the-stream-throws)). Have a cancelled call throw too: made into a result, it would tell the model of a failure that was your decision.

```ts
const controller = new AbortController();
const { signal } = controller;

// `run` takes the signal here, and hands it to whatever it does that can be stopped.
const answer = async (call: ToolCall): Promise<ToolResult> => {
  try {
    return toolResult(call, await run(call, signal));
  } catch (error) {
    if (isSchemaError(error)) throw error;
    signal.throwIfAborted();
    return toolFailure(call, error);
  }
};

messages.push(...(await collect(provider({ messages, tools, signal }))));
const results = await Promise.all(pendingToolCalls(messages).map(answer));
```

## Caching with Anthropic

A shared part may carry a hint for one provider, in its `settings`, under the provider's name. It changes cost, never meaning, and every other provider ignores it.

```ts
const reply = provider({
  system: [{ type: "text", text: instructions, settings: { anthropic: { cache_control: { type: "ephemeral" } } } }],
  messages,
});
```

For automatic caching, put `cache_control: { type: "ephemeral" }` in Anthropic's settings instead.

## Tool settings for Anthropic

A tool may carry Anthropic's own settings for it, in its `settings`, under Anthropic's name.

```ts
import type { AnthropicTool } from "@ai-patterns/anthropic-provider";

const readFileTool = {
  name: "read_file",
  description: "Read a UTF-8 text file.",
  schema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  settings: { anthropic: { strict: true, cache_control: { type: "ephemeral" } } },
} as const satisfies AnthropicTool;
```

- The entry takes every setting Anthropic's API has for a tool you define, among them `strict`, `cache_control`, `eager_input_streaming`, `input_examples`, `defer_loading` and `allowed_callers`. It is sent as it is, so a setting Anthropic adds later needs nothing from the provider but a newer SDK for its type.
- What the tool is comes from the tool: its name, description and schema cannot be set in the entry.
- Every other provider ignores the entry and is told the same tool. `parse(readFileTool.schema, call.input)` reads a call's input as before.
- A tool's schema is sent as you wrote it, as a shape's is. Where a setting narrows what Anthropic takes, its API is what says so.

## Settings

A provider is made with a client and nothing else. Its vendor's settings go on each request, in `settings`, as they are.

```ts
const answer = await text(
  claude({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: { model: "claude-opus-5-5", max_tokens: 64000 },
  }),
);
```

- With Anthropic they are everything `beta.messages.stream` accepts besides `messages` and `system`. They need `model` and `max_tokens`. Among the rest are `output_config`, `stop_sequences`, `tool_choice` and `thinking`, and `tools` for the tools Anthropic defines (see [Anthropic's own tools](#anthropics-own-tools)). It is the SDK's own type, so a setting Anthropic adds later needs nothing but a newer SDK.
- What only one of Anthropic's betas takes goes there too, such as `mcp_servers`, with the beta named in `betas`. The [Anthropic provider's README](https://github.com/shovon/ai-core/blob/main/packages/anthropic-provider/README.md#betas) shows how.
- They are sent as they are. The provider keeps nothing from one request to the next.
- A request with no settings is refused before anything is sent: there is no model to send it to.
- What the request is comes from the request: `messages` and `system` cannot be set there, and neither can a tool you define. A `shape` on the request is used in place of a `format` in `output_config`.
- `settings` is the one place on a request for a vendor's settings, and it is plain data. There is no name around it. A request is given to one provider, and its settings are that provider's own.
- **Settings written for one vendor and given to another are sent as they are.** Nothing on them says whose they are. A vendor will usually say what is wrong with them. One that passes over what it does not know may say nothing.
- Which stop sequence ended a turn is on the turn, as `turn.details?.anthropic?.stop_sequence`.
- A timeout, a header and retries for one request are not settings. They are the SDK's own options for a call, and the [Anthropic provider's README](https://github.com/shovon/ai-core/blob/main/packages/anthropic-provider/README.md#set-a-timeout-or-a-header-for-one-request) shows how to give them.

Nothing in the library fills settings in. They are a value, so sharing them and changing them is ordinary TypeScript:

```ts
const opus = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  output_config: { effort: "high" },
} satisfies AnthropicSettings;

// The settings every request shares: a function of your own.
const provider = (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: opus });

// One request that differs: the same value, with what differs changed.
const title = await text(
  claude({
    messages: [user(textPart("Give this conversation a title."))],
    settings: { ...opus, output_config: { effort: "low" }, stop_sequences: ["\n"] },
  }),
);

// A setting that changes often: a function that takes it.
const withEffort = (effort: "low" | "medium" | "high") => (request: Omit<AnthropicRequest, "settings">) =>
  claude({ ...request, settings: { ...opus, output_config: { effort } } });
```

- `claude` takes only a request that says its settings, so it does not fit where a `Provider` for any request is asked for. With them filled in, as in `provider` and `withEffort("low")`, it does, and a function that wraps any provider takes it.
- Written as a literal, settings are type-checked wherever they are handed to `claude`.
- **Two providers behind one function are each bound first.** A [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors) hands both the request it was given. So each is bound to its own settings, as `provider` is above, and the request then carries none.

## Anthropic's own tools

Anthropic defines tools of its own: web search, web fetch, code execution and tool search, which it runs, and bash, the text editor and memory, which you run. They go in Anthropic's settings, as `tools`.

```ts
import type { AnthropicMessage, AnthropicSettings } from "@ai-patterns/anthropic-provider";

const searching = {
  model: "claude-opus-5-5",
  max_tokens: 64000,
  tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
} satisfies AnthropicSettings;

const messages: AnthropicMessage[] = [user(textPart("What changed in the last TypeScript release?"))];
for (;;) {
  messages.push(...(await collect(claude({ messages, settings: searching }))));
  const last = messages.at(-1);
  if (last?.from === "model" && last.end === "pause") continue;
  break;
}
```

- Each entry is the SDK's own type and is sent as it is, so a tool version Anthropic adds later needs nothing but a newer SDK.
- They are sent before the request's own `tools`, in the order given.
- A tool you define goes in the request's `tools`, as always. One of yours in the settings is refused before anything is sent.
- **Every tool is sent, whatever it is called.** Where a tool of yours has the name of one of Anthropic's, both go, and Anthropic refuses the request: "Tool names must be unique." The provider takes neither out. To have yours stand in its place, take Anthropic's out of the settings yourself:

  ```ts
  const mine = new Set(tools.map((tool) => tool.name));
  const theirs = searching.tools.filter((tool) => !("name" in tool && mine.has(tool.name)));
  ```

What a tool that Anthropic runs did is in the turn:

- Its call and what came of it are `native` parts, in the order they happened. They are not yours to run or to answer: `pendingToolCalls` does not return them. They go back to Anthropic as they came.
- A failure is there too, in what came of the call. Nothing is thrown.
- A long turn may end as `pause`. The loop above sends it back as it is.
- Where the answer cites what web search found, each citation is a `source` part with its `url`.
- The count of what was asked of each tool is in `turn.details?.anthropic?.usage.server_tool_use`.

A tool of Anthropic's that you run, such as bash, yields a `tool_call` like any other. Run it and answer with `toolResult`. It has no schema of yours for `parse` to check its input against.

Sending such a history later:

- A history in which Anthropic searched, fetched or ran code can be sent without the tool.
- One in which tool search found a tool of yours cannot: Anthropic refuses it unless that tool is still in the request.
- Code runs in a container that Anthropic keeps. Its id and when it expires are on the turn, as `turn.details?.anthropic?.container`. To use the same one again, files and all, put the id in the next request's settings as `container`.

The computer and browser toolsets go in the settings too. A call to one of their members is yours to run, like bash. What their results take is in the [Anthropic provider's README](https://github.com/shovon/ai-core/blob/main/packages/anthropic-provider/README.md#the-computer-and-browser-toolsets).

## Write a provider

A provider is one function: it takes a request and returns an async iterable of parts, with one `end` chunk closing each turn. That is all a fake for a test needs.

```ts
import { text, textPart, user, type AnyMessage, type Provider, type TextPart } from "@ai-patterns/conversation";

const canned: Provider<AnyMessage, TextPart> = async function* () {
  yield { type: "text", text: "Hello." };
  yield { type: "end", reason: "stop" };
};

const said = await text(canned({ messages: [user(textPart("Hi."))] })); // "Hello."
```

For a real one:

- Send nothing until your stream is first read. An async generator does this by itself: its body does not start until then.
- When the reader leaves before the end, stop the request. Leaving a `for await` early returns your generator. That ends a `for await` of your own over your API's stream, and runs any `finally` you wrote.
- A request may carry a `signal`. Hand it to whatever makes your call, so that a cancelled request makes your stream throw.
  - What makes your call may not stop for it every time. Then watch the signal yourself: once it is given, throw its reason before you yield again, and read no further.
- When a request fails, throw. Yield an `end` only when your API says how the turn ended, and never to tidy up one that broke off.
- Your API may let a stream be picked up part way. If what you need of something is said only where it begins, such as a call's id, refuse a stream that begins after that, and say what puts it right. Give nothing short of what it was.
- Text, reasoning and tool input may be yielded in pieces. Every other part the library names is yielded whole.
- A kind of part of your own may be yielded in pieces too. Export the rule that joins them beside your provider (see [A part of your own, in pieces](#a-part-of-your-own-in-pieces)).
- To tell of a tool call as it is written, yield `tool_input` parts for it, one after another with nothing between them, and then the call itself directly after. The call is still yielded whole, and the pieces are yours to leave out.
- Your API may never give a call whole, only its pieces. Put the call together yourself, and yield it before you tell of the next one: a whole call takes the place of its pieces only where it comes directly after them.
- Your API may never give whole what only it understands, either, such as a step its own tool ran. A `native` part is yielded whole, so join it from its pieces yourself. Send one back to your API to check that it was joined as your API takes it.
- A call's input may not be the JSON it should be, when the model wrote it wrong or the reply was cut short. Yield the call all the same, with the text as its input, so that it is still there to be answered.
- A history may hold `tool_input` parts whose call never arrived. Leave them out of what you send, as you do reasoning.
- If your model says where its words came from, yield a `source` part directly after the text it supports, whole, with a `span`: the length of that text as you yielded it. Put what only your API knows of it in its `details`, under your provider's name. Send your own sources back if your API takes them, and leave out everyone else's.
  - Sending one back, put it on the text it supports as `supported` reads it, which may be more than one text part. Read that text from the turn, not from what you send: a part you leave out still ends it, and so does another provider's source.
  - Never join text parts to do it. What a part carries for you, such as a hint, stays on that part.
  - Your API may tell of a source only once more text has been written. Yield it then, with a `span` that reaches back to where its passage begins, and keep the passage's exact place in its `details`.
  - Your API may tell of a source before its text is written. Keep it, and yield it where its passage ends: cut the text there, so that the source follows its passage and nothing more. Put no source inside a passage whose own source is still to come.
  - Your API may count a passage's place in units of its own, such as bytes. Count the `span` as a string's `length` counts, and keep your API's own numbers in the `details`, as they came.
- A file may carry your API's own settings for it, in its `settings` under your provider's name. Read them on a file in a message, not on one inside a tool result.
- What else only your API understands sits in one of two fields, under your provider's name, and nowhere else. `settings` is for what is addressed to you, and `details` is for what you say. Put no field of your own beside the library's.
  - Every part, every message, a tool, a shape and an `end` may carry both. Which of them you read, and where, is yours to say: the library does not guess.
  - On a part you yield in pieces, put your entry on any piece, the last included. The pieces' entries are joined with their text, and a later piece's entry takes the place of an earlier one's.
- A call may be of a kind your API tells apart, such as a call to a tool your vendor defines that the caller runs. Yield it as a `tool_call` all the same, and say its kind in its `details`, under your provider's name. A result holds its call's id and no more, so read a result's kind from its call in the history.
  - The same goes for whatever else your API wants on a result that only the call holds, such as the name of its function. Where the call is not in the history, send the result without it. Make none up.
- If your model makes a file, yield it whole, as a `file` part. Put what else your API said of it in its `details`, and send the two back together if your API takes them. Throw for a file in a model turn that your API cannot take.
- Where your API needs something a part does not have, such as a name for a file or for a shape, read it from the part's `settings` under your provider's name. Make none up. Refuse a part that does not say it, before anything is sent, with an error that says what is needed and where it goes.
- Anything only your API understands that is a part of its own travels as a `native` part carrying your provider's name. Send a `native` part's value back as it is, under any name: a provider takes nothing out of a history.
- **Send the history you are given.** Add nothing to it, take nothing from it, and replace no value in it. Where your vendor refuses something a history may hold, such as a call with no result or another vendor's `native` part, let the caller meet your vendor's error, and export a helper that changes a history so that it is taken, for the caller to put before you. The providers here call theirs `cleaned`. A helper may hold an opinion. A provider may not.
- Close each turn with an `end` chunk. Besides the reason and usage, say the response's `id` and `model` if your API gives them, and put whatever else it says of the response in the end's `details`, under your provider's name. Keep it plain JSON, with nothing undefined in it, and leave the content out. `append` keeps all of it on the turn.
- Say usage on an `end` only where your API said it. If your API tells it only when a setting asks, do not ask on the caller's behalf: show the setting.
  - `output` counts reasoning. Where your API counts it apart, add the two, and say the reasoning alone as `reasoning`.
  - `input` counts all the model read. Where your API counts apart what its own tools gave the model, add the two.
- If the form of API you speak is one that several vendors serve, give your provider no name of its own. Let it be made under the name of whoever serves the API, so that no vendor's hints and parts are taken for another's.
  - A reply from such a vendor may hold a field you do not know. Read nothing from it, and lose none of it: keep it in the end's `details`, as it came.
  - One name stands for one form. Your helper tells your own kept parts by the name on them, so a vendor reached through two forms wants two names. Say so where you show how a provider is made under a name.
  - Where the name is one the compiler cannot see, such as one typed `string`, let your types go: any name, and anything under it. Typed as an entry under every name, a part that holds another provider's entry would no longer fit yours, and neither would a plain message.
  - Read an entry only where it is the object's own. Every object inherits something under a name such as `__proto__`, and that is no entry.
- Where your API has no place for something, such as a file in a tool's result or a second answer to one request, refuse the request before anything is sent. Move nothing to somewhere it was not, and drop nothing without a word.
- Build what you send from the fields you know. Never forward a part whole.
- A tool may carry your API's own settings for it, in its `settings` under your provider's name. They are addressed to you alone, so you may send them as they are. Take the tool's name, description and schema from the tool itself, after them, so nothing there can replace them. Ignore an entry under any other name.
- `fitToolIds` rewrites tool-call ids your API cannot accept, and `answerToolCalls` gives a result to any call that has none. Both return a copy and leave the history as it was. They are for your helper, and for a caller who wants one change alone. Neither belongs in what makes your request. Export what you give them: your vendor's rule for an id, and the result that says a call was not run.
- A request may carry a `shape`. Send its schema as it was written. Where your API refuses one, let its error be met, and export a helper that changes a schema so that your API takes it. Throw if your API cannot ask for a shape at all.
  - `fitSchema` is for that helper: it takes every schema inside a schema, innermost first, through a function of yours, and returns a copy. It does not belong in what makes your request. Export the function you give it, too.
  - The helper may loosen a schema, by taking out a bound your API refuses and saying it in the description, or tighten it, by closing an object your API needs closed.
  - It never gives a schema whose answers would have to be rewritten on the way back. It throws instead, saying where.
  - It gives the same output for the same schema every time, and fitted twice is fitted once.
- Take your vendor's settings from the request's `settings`, as they are. There is no name around them: the request was given to you. Be made with nothing but what reaches your API, such as a client.
  - Never forward the field itself.
  - Send what is in the settings as it is, and after it what the request itself says, so nothing in them can replace the messages, the request's tools or a `shape`.
  - If your vendor defines tools of its own, take them in the settings. Send them before the request's tools, every one. Where one has the name of a request tool, send both: taking either out is not yours to do, and what two tools of one name mean is your vendor's to say. What such a tool did on your vendor's side travels as `native` parts. A call the caller has to run is a `tool_call`.
  - A request may come from code that does not know you. If your API cannot be called without settings, throw for a request that has none. Settings written for another vendor cannot be told from yours: send them, and let your vendor answer.
- A provider that does not know a request field ignores it. One written before `shape` existed lets the model answer in prose, and the caller's `JSON.parse` reports text that is not JSON. A scripted provider in a test can return canned JSON for the same reason.

Code that only needs text can ask for the narrowest provider, and any richer one fits:

```ts
import { text, textPart, user, type Part, type Provider, type TextPart, type UserMessage } from "@ai-patterns/conversation";

const summarise = (provider: Provider<UserMessage<TextPart>, Part>) => (document: string) =>
  text(provider({ messages: [user(textPart(`Summarise: ${document}`))] }));
```

## A part of your own, in pieces

`append` joins the pieces of text, reasoning and tool input. A provider may yield a kind of part of its own in pieces too, such as audio. How those pieces join is a rule: a function from the parts of the turn so far, and one more part, to the parts after it.

- `join` is the library's own rule, the one `append` and `collect` go by.
- `appending(rule)` is `append` with a rule of yours, and `collecting(rule)` is `collect` with it.

```ts
import { appending, collecting, join, type Join, type Part, type TextPart } from "@ai-patterns/conversation";

// Audio, a piece at a time. Each piece is the base64 of its own bytes, so
// pieces are kept side by side and never joined as strings.
type Audio = { type: "audio"; pieces: readonly string[] };
const isAudio = (part: Part): part is Audio => part.type === "audio";

const withAudio: Join<TextPart | Audio> = (parts, part) => {
  const last = parts.at(-1);
  return last && isAudio(last) && isAudio(part)
    ? [...parts.slice(0, -1), { ...last, pieces: [...last.pieces, ...part.pieces] }]
    : join(parts, part);
};

const append = appending(withAudio);
const collect = collecting(withAudio);
```

- A rule speaks for the kinds it knows and hands every other part to `join`, as above. Rules stack the same way: one can hand on to another.
- A rule is pure. It returns the parts and leaves those it was given as they were.
- It keeps one law: however a part is cut into pieces, the turn comes out the same. Adding two pieces one after the other gives what adding them as one piece gives.
- It is given the whole turn, so a piece may join a part that is not the last. That is how to fold a stream in which two parts are written at once.
- Every part of a turn goes through the rule, the first one too. An `end` chunk and a tool result do not: turns and tool messages are folded as `append` folds them.
- Folded without its rule, each piece is a part by itself. Nothing is lost, and nothing is joined.
- `text` needs no rule. It reads the text alone, and the answer is the same however the other parts were joined.

## What is not here

- No agent loop, retries, turn limits or approval flow: those are your loop, and the vendor SDK's client. [`@ai-patterns/agent`](https://github.com/shovon/ai-patterns/blob/main/packages/agent/README.md) is a loop ready-made, built on this package.
- Nothing that runs a tool. The library says what the model may call, what it called and what came of it; finding the code for a call and running it is yours. `@ai-patterns/agent` has a `tool` that holds a schema beside its code, and runs it.
- No retrieval, persistence or scheduling.
- Nothing that fills in a provider's settings. They are plain data on the request, and a function of your own shares them.
- No structured output from a vendor that cannot be asked for one. Write the schema into the prompt and call `parse` yourself.