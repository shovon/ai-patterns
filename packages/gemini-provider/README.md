# @ai-patterns/gemini-provider

Google's Gemini as a provider for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md). Google's SDK is yours to install, and the provider is made with a client from it: one for the Gemini API, with a key, or one for [Vertex AI](#gemini-on-vertex-ai).

```sh
npm install @ai-patterns/conversation @ai-patterns/gemini-provider @google/genai
```

```ts
import { GoogleGenAI } from "@google/genai";
import { collect, pendingToolCalls, textPart, toolResult, user, type ToolSpec } from "@ai-patterns/conversation";
import { gemini, type GeminiMessage } from "@ai-patterns/gemini-provider";

// A provider is a function. This one is Google's.
const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
const settings = { model: "gemini-3.8-flash", store: false };

const clock = {
  name: "clock",
  description: "The current time, as ISO 8601.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

const messages: GeminiMessage[] = [user(textPart("What time is it?"))];

for (;;) {
  messages.push(...(await collect(flash({ messages, tools: [clock], settings }))));
  const calls = pendingToolCalls(messages);
  if (calls.length === 0) break;
  messages.push({ from: "tool", content: calls.map((call) => toolResult(call, [textPart(new Date().toISOString())])) });
}
```

Everything the library's README says of a provider holds for this one: streaming, the loop, structured outputs, files, sources and cancelling. What follows is what is Google's own.

## Which of Google's APIs

Google has two APIs that do this job. The provider speaks the Interactions API, which is the one Google advises for new work.

- The call is the SDK's `ai.interactions.create`, for a reply that streams: a model's, or that of [one of Google's agents](#an-agent-of-googles).
- A conversation there is a list of steps, each of one kind: what the user said, what the model said, a thought, a call, a result.
- `generateContent` is the older API, with a request and a stream of another shape, and is not read here.
- The SDK is `@google/genai`. An older one, `@google/generative-ai`, is still on npm and is not the one to use: Google has deprecated it.
- Google also serves Gemini through an API shaped like OpenAI's Chat Completions. [`@ai-patterns/chat-completions-provider`](https://github.com/shovon/ai-patterns/blob/main/packages/chat-completions-provider/README.md) is the provider for that form. Gemini has not been tried through it.

## Settings

The provider is made with a client and nothing else. Google's settings go on each request, in `settings`, as they are. There is no name around them: a request is given to one provider.

```ts
const answer = await text(
  flash({
    messages: [user(textPart("Write a haiku about rain."))],
    settings: {
      model: "gemini-3.8-flash",
      store: false,
      generation_config: { thinking_level: "low", max_output_tokens: 2000 },
    },
  }),
);
```

- They are everything `interactions.create` takes besides `input`, `system_instruction` and `stream`, for a model or for [one of Google's agents](#an-agent-of-googles). Among them are `model`, `store`, `previous_interaction_id` and `response_format`, and `tools` for [the tools Google defines](#googles-own-tools). It is the SDK's own type, so a setting Google adds later needs nothing but a newer SDK.
- **Two of them are the SDK's own:** `api_version`, and `automatic_continuation`, which says whether the SDK carries on [a reply longer than one request](#a-paused-turn-with-none-after-it). The SDK reads each from what it is given.
- Most of what shapes a reply sits one level down, in `generation_config`: `max_output_tokens`, `thinking_level`, `thinking_summaries`, `tool_choice`, `temperature`.
- They are sent as they are. The provider fills nothing in, and keeps nothing from one request to the next.
- A request with no settings is refused before anything is sent: there is no model or agent to send it to.
- **Settings written for another vendor are sent as they are.** Nothing on them says whose they are. So keep each vendor's with its provider, bound by a closure, above all where two vendors stand behind one function: see [a fallback across two vendors](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors).
- What the request is comes from the request: its messages, its system prompt and a function you define cannot be set there. A `shape` on the request is used in place of a `response_format`.

## What Google keeps

Google keeps an interaction unless it is told not to, and goes on from one it kept.

- **`store` is yours to say.** Left out, Google keeps the interaction. With `store: false` it keeps nothing, and gives the interaction no id.
- **`previous_interaction_id` goes on from a kept interaction.** Only what is new is then sent as `messages`: the next question, or a call's results. Where a call's result is sent without the model's turn, Google still wants the function's name: say it in the result's `settings`, under `gemini` (see [Tools](#tools)). The library holds no state, so which id to go on from is yours to keep.
- **A turn's id is the interaction's**, where Google gave one: `turn.id`. With `store: false` a turn has no `id`.

The provider adds neither setting. A history sent whole, with `store: false`, is the way that works with every other provider.

## Thinking

A Gemini model thinks before it answers, and what it thought comes back as a step of its own.

- **A thought is a `native` part**, under the name `gemini`, with a `signature` and, where one was asked for, a `summary`. It goes back to Google as it came.
- **A `reasoning` part says a thought has begun**, and then holds its summary as it is written. It is for showing, and is never sent.
- **A summary is asked for** with `generation_config: { thinking_summaries: "auto" }`. `gemini-3.8-flash` gave one. `gemini-4-hydrogen` and `gemini-3.5-flash-lite` gave none, and no error.
- **A signature sent back changed is refused:** "Invalid thought signature".
- **`max_output_tokens` counts thinking.** With 40 allowed, a reply was cut after 2 tokens of text, having spent 34 thinking.
- **One Gemini model takes another's thoughts.** Turns of text were passed between `gemini-3.8-flash`, `gemini-4-hydrogen`, `gemini-3.6-flash` and `gemini-3.1-flash-image`, thoughts and all, and each was taken.

## Tools

A tool is plain data, and is told to Gemini as a function. A tool may carry Google's own settings for it, under the name `gemini`:

```ts
const readFile = {
  name: "read_file",
  description: "Read a file from the workspace.",
  schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  settings: { gemini: { defer_loading: true } },
} as const satisfies GeminiTool;
```

- The entry takes every setting Google's API has for a function. It is sent as it is. What the tool is, its name, description and schema, comes from the tool.
- Every other provider ignores the entry and is told the same tool.
- A call arrives as a `tool_call`, with its input told as it is written, as `tool_input` parts. Every call Google made had an id.
- **A result is sent with the name of its function.** Google refuses one without: "Name cannot be empty." A result holds its call's id and no name, so the provider reads the name from the call in the history.
- **Where the call is not in the history, say its name in the result's `settings`,** under the name `gemini`: `{ ...toolResult(call, output), settings: { gemini: { name: call.name } } }`. That is what going on from a kept interaction with `previous_interaction_id` needs when only the result is sent; sending the model's turn along works too, but Google counts the call's input twice. Where the call is in the history, its own name stands. A result with neither is sent with no name, and Google refuses it.
- A result marked as an error is sent as one, and a result may hold a file.
- A call's input goes to Google as an object. One that never became JSON, from a turn that was cut off, is the text the model wrote, and Google refuses it: "Expected an object, got string."

### Google's own tools

The tools Google defines go in `settings.tools`, and are sent as they are, before the request's:

```ts
const settings = {
  model: "gemini-3.8-flash",
  store: false,
  tools: [{ type: "google_search" }, { type: "code_execution" }],
} satisfies GeminiSettings;
```

- They are every tool the SDK knows but a function you define: Google Search, code execution, URL context, file search, Maps, retrieval, the computer and an MCP server.
- **What Google's server-run tools did arrives as `native` parts**, a call and then its result, in the order Google ran them. None of those is a call for you to run.
- **Computer use is a call for you to run.** With `{ type: "computer_use", environment: "browser" }`, Google emits regular `tool_call` parts (such as `navigate` and `wait`) and closes as `requires_action`. You execute the action and send back a regular `tool_result` (with a screenshot), as in any tool loop.
- **Each `native` tool step goes back to Google as it came.** Google's stream gives a step as it begins and then its pieces, and never the step whole, so the provider joins each from its pieces. Google Search, code execution, URL context, file search, Google Maps and an MCP server, joined that way, were sent back and taken.
- **URL context** brings in what each page holds, counted in `usage.input`, and fetched pages come with `source` parts and their spans. A page whose fetch gives status `error` does not mark the result step as an error, and the model answers all the same. On Vertex AI the sources have no `span` and follow a search step, even where only URL context was asked for.
- **File search** (`file_search_call` / `file_search_result`), **Google Maps** (`google_maps_call` / `google_maps_result`) and **MCP server** (`mcp_server_tool_call` / `mcp_server_tool_result`) were tried on 2026-12-07. File search and Maps return `source` parts with spans (file names and store URIs for file search; place titles and Maps links for Maps). File search and MCP server tool results are counted in `usage.input` (`total_tool_use_tokens`).
- **Retrieval** (`type: "retrieval"`) is refused on the Gemini API ("allowed on the Gemini Enterprise Agent Platform") and accepted on Vertex AI, where it requires a configured datastore or engine.
- A function of your own is refused in `settings.tools`, with an error that says it goes in the request's `tools`.
- Every tool is sent. Where one of Google's and one of yours have the same name, both go, and what Google makes of that has not been tried.

## A history Google will not take

The provider sends the history it is given. It adds nothing to it, takes nothing from it, and replaces no id in it. Some of what a history may hold, Google refuses, and you meet that as Google's error:

| A history that holds | Sent as it is |
|---|---|
| A call another vendor's model made, in the exchange still under way | Refused: "Function call is missing a thought_signature in functionCall parts." |
| Another provider's `native` part | Refused: "The value 'reasoning' is not supported for 'type' at 'input[1]'." |
| A model turn at its very end, with nothing after it, such as a paused turn sent back as it is | Refused: "Requests ending with a model turn are not supported." See [A paused turn with none after it](#a-paused-turn-with-none-after-it) |
| A call another vendor's model made, in an exchange that is over | Taken |
| A call with no result, from a turn that was cut off or a call you did not run | Taken |
| A call's id of any form, such as one of Anthropic's, or one with spaces in it | Taken |
| A model turn with nothing to send, such as one that is reasoning alone | Taken: it sends no step |

**The first row is every call Claude or GPT made that is still being answered.** Google asks that a call be behind a thought with a signature, which only its own model writes. It holds to that every model turn after the last user message, and none before it. So a history that began with another vendor can be carried on by Gemini once its exchange is over, and is refused while a tool loop is in the middle.

To have the history changed so that Google takes it, put `cleaned` before the provider:

```ts
import { gemini, cleaned, type GeminiRequest } from "@ai-patterns/gemini-provider";

const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

const tidy = (request: GeminiRequest) =>
  flash({ ...request, messages: cleaned(request.messages) });
```

`tidy` is a provider, and goes wherever `flash` went. What `cleaned` does:

- **Leaves out another provider's `native` parts.**
- **Puts a stand-in thought before a call that has no thought of Google's.** It goes before the first call of each model turn after the last user message, where no thought of Google's with a signature comes before that call. One serves every call in the turn.

And how:

- **The stand-in is Google's own.** It is a thought whose signature is the fixed text `context_engineering_is_the_way_to_go`, which Google gives for a call its model did not make, and takes. It is exported as `standIn`, and goes in the history as a `native` part under the name `gemini`.
- **It does no more than gets a history taken.** A call with no result is left with none, an id is left as it is, and an exchange that is over is not touched.
- It gives back a copy, and leaves the history as it was. A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
- A provider made by `named` has its own, as `named("other").cleaned`. It keeps the `native` parts under that name, and puts its stand-in under it.
- Behind a [fallback](https://github.com/shovon/ai-patterns/blob/main/packages/fallback/README.md#two-vendors), each vendor's cleaning goes before its own provider.

A history Gemini made goes to another vendor through that vendor's `cleaned`, which leaves Google's thoughts out.

## Structured outputs

A `shape` on the request is asked for as Google's `response_format`: text that is JSON, with the schema as you wrote it.

```ts
const person = {
  type: "object",
  properties: { name: { type: "string", maxLength: 40 }, age: { type: "integer", minimum: 0, maximum: 150 } },
  required: ["name", "age"],
} as const;

const answer = parse(person, JSON.parse(await text(flash({ messages, shape: { schema: person }, settings }))));
```

- **The schema is sent as it was written.** Google took one with bounds on a text, a number and a list, and with an object that was not closed.
- A shape needs no name and has no settings for Google.
- It is used in place of a `response_format` in the settings. With no shape, one in the settings goes as it is, which is how audio or an image is asked for.
- What is sent is `{ type: "text", mime_type: "application/json", schema }`. Google refuses a schema with no `mime_type` beside it: "schema can only be set when mimeType is application/json."
- **A shape and a tool in one request did not end with `gemini-3.8-flash`.** Given the tool's result, it called the tool again, three times of three, and never wrote the JSON. `gemini-4-hydrogen` and `gemini-3.6-flash` wrote it. With `generation_config: { tool_choice: "none" }` on the request that holds the result, `gemini-3.8-flash` wrote it too.

## Files

A file goes to Google as the kind its media type is:

| The media type | Google's kind |
|---|---|
| `image/…` | `image` |
| `audio/…` | `audio` |
| `video/…` | `video` |
| Anything else | `document` |

- A file goes by its bytes, or by link as Google's `uri`. Which files Google reads is its API's to say.
- A file may carry Google's own settings for it, under the name `gemini`, such as the `resolution` an image is read at: `settings: { gemini: { resolution: "low" } }`. They are sent as they are, and read on a file in a user message, not on one inside a tool result.
- A file in a tool result is sent in the result.

### A file the model makes

A model that makes pictures, such as `gemini-3.1-flash-image`, gives each as a `file` part in its turn.

- Its `details`, under the name `gemini`, hold the rest of what Google said of it. Sent back to Google, the two are put together again, in the turn the file was in.
- **A file in a model turn is sent in that turn**, whoever made it: Google's form has a place for one. A picture in a model turn, with no thought before it, was taken by `gemini-3.8-flash`.
- A turn with a drawn picture was sent back to the model that drew it, and taken.
- **Given to another Gemini model with its thoughts, a drawn picture's turn was refused:** "Request contains an invalid argument." With the thoughts taken out, it was taken.
- Seen once, and not again: a turn that streamed with its words first and its only thought before the picture. Sent back as it came, Google refused it: "Model turns with images must start with a thought block in Nano Banana models."
- **Audio and video a model makes arrive the same way** (tried on 2026-12-07 in `v1beta`): `lyria-3-clip-preview` gave an `audio/mpeg` `file` part (`details.gemini.type === "audio"`), and sending that turn back to `gemini-3.8-flash` worked; `gemini-omni-flash-preview` gave a `video/mp4` `file` part (`details.gemini.type === "video"`).

## Sources

Where an answer cites what a search found, each citation is a `source` part.

- Google tells of the citations once the text is written. Each source is yielded then, after the text so far.
- Its `span` reaches from where the passage begins to the end of the text yielded so far. So a source told of after its text takes in what was written after its passage.
- **A citation Google tells of before its text is yielded where its passage ends, and the text is cut there.** One of Google's agents told of every citation in its answer at once, part of the way through it. Each of those sources follows its passage and nothing more, so its `span` is the passage. The text parts joined are the text Google sent. In one run 85 of 271 citations were told that way, and the text after them came cut at each of their passages, with the sources between.
- **No source is put inside the passage of a citation that is still to come.** A source supports the text directly before it, back to the first part that is not text, so one put there would cut that passage short. A citation whose passage ends there waits for the other passage's end, and its `span` takes in what was written between. No reply seen had passages still to come that overlap.
- A citation whose text never comes is yielded when its step ends, with no `span`.
- Its `details`, under the name `gemini`, hold the annotation as Google gave it, with where the passage begins and ends.
- **Google counts that place in bytes of UTF-8**, and `end_index` is the byte after the passage. A passage Google's search cites stops before its sentence's closing mark. An accented letter is two bytes and most emoji four, where a string's `length` counts them as one and two. The `span` is counted as a string's `length` counts.
- **It counts on across a file the model made.** Where a picture stands between two texts of one step, a place in the second is counted from the start of the first. The `span` is counted in the text directly before the source, which is the second.
- A citation of a file has the file's name as its `title`, and one of a place the place's name.
- **On Vertex AI a search's sources came with no `span`.** There Google wrote the text, then the search's own steps, and told of the citations only after them. A source supports the text directly before it, and by then that text was behind other parts. So each source there follows the search's parts, `supported` gives nothing for it, and where its passage sits is in its `details` alone.
- No source is sent back: the text goes back to Google as plain words.

### A citation told again and again

- **A model can cite with no tool asked for.** It was seen once, in a long table of squares, it seems because the text was like something published. Those citations had a link and no title. Google gives nothing to tell them from a search's.
- **Google tells such a citation again as its passage grows.** In that reply one page was cited 4 times and another 27, each time from the same beginning to a later end, after nearly every piece of text.
- **Each telling is a source.** Google keeps all 31 in the finished interaction, and the provider gives all 31.
- **A source told after another, whose passage begins before that one, supports only the text since it.** The earlier source stands inside its passage, and `supported` reads back to the first part that is not text. Its `span` still reaches to where the passage begins, and its `details` hold the place as Google said it.
- **In that reply it was so for 30 of the 31 sources.** It was so for no source of a search or of an agent.

A few lines of your own keep the last telling of each:

```ts
import { isSource, type Part } from "@ai-patterns/conversation";

// What Google said of a citation that tells it from another: its link, and
// where its passage begins.
const place = (part: Part) => {
  const said = part.details?.gemini as { url?: string; start_index?: number } | undefined;
  return `${said?.url} ${said?.start_index}`;
};

// A turn's parts with the last telling of each citation, and none before it.
const lastOfEach = (content: readonly Part[]) =>
  content.filter(
    (part, at) =>
      !isSource(part) ||
      !content.slice(at + 1).some((later) => isSource(later) && place(later) === place(part)),
  );
```

Each source left then supports its passage, and what was written after it up to the telling. Where two passages overlap, the later source still stops at the earlier one. In that reply the two did.

## How a turn ends

| The interaction's `status` | `end` | |
|---|---|---|
| `completed` | `stop` | Met |
| `requires_action` | `stop` | Met: the turn holds calls, and waits for their results |
| `incomplete` | `length` | Met: a reply cut short by `max_output_tokens` |
| `budget_exceeded` | `length` | Read from its name |
| `requires_continuation` | `pause` | Met: [a reply longer than one request](#a-reply-longer-than-one-request) |
| `failed` | The stream throws | Read from its name |
| `cancelled` | `unknown` (with a key) or throws (Vertex AI) | Met: a closing event with a key, an `error` event on Vertex AI |
| Any other | `unknown` | |

- A stream that stops before Google says how the interaction ended throws. No `end` is made up.
- **Google's stream may give an `error` event.** The provider throws for it, with Google's message and the event as the `cause`. On both doors a safety block can arrive mid-stream as an `error` event with `code: "safety"`. On Vertex AI a request Google refuses for what it holds and a cancelled background run ("The operation was cancelled.") also arrive as `error` events. Through the Gemini API a refused request or pre-stream safety block fails before the stream as the SDK's own 400 error, and a cancelled run closes as `interaction.completed` with status `cancelled`, giving an empty turn that ends as `unknown`.
- **`usage.output` is Google's output and its thinking, added.** Google counts thinking apart, as `total_thought_tokens`, and the library counts reasoning within the output. `usage.reasoning` is the thinking alone.
- **`usage.input` is what the request held and what Google's own tools gave the model to read, added.** Google counts the second apart, as `total_tool_use_tokens`, and the library counts all the model read as input. `total_input_tokens` already counts the tokens read from a cache.
- So `usage.input` and `usage.output` added are Google's `total_tokens`.
- **It is a count and no bill.** Google's pages say that what URL context fetched and what a run of code gave are charged as input, and that what a search found is not: a search is charged by the request. Google's own counts are in the turn's `details`.
- The turn's `details`, under the name `gemini`, hold the interaction as Google closed it: `turn.details?.gemini?.status`, `usage`, `service_tier` and the rest. It is the API's own object as it came, without its steps.
- **Refusals and safety blocks:** soft model refusals close normally as `completed` (`end: "stop"`) with refusal text. Safety blocks (default or via `safety_settings`) either fail before the stream with a 400 or throw mid-stream from an `error` event (`code: "safety"`). Google has not been seen to end a turn with a refusal status, and the provider has no status it reads as one.
- **`budget_exceeded` has not been seen:** `antigravity-preview-09-2026` and `antigravity-preview-05-2026` with `max_total_tokens: "100"` stopped at their budget with `status: "incomplete"` (`end: "length"`), not `budget_exceeded`.

## A reply longer than one request

Google writes at most 65,536 tokens in one request. A model that takes a higher `max_output_tokens` is given the rest in further requests, which Google's page calls long decode. Where the request is not in the background, the SDK makes those requests by itself and gives the events of all of them on the one stream.

```ts
const long = { model: "gemini-4-hydrogen", generation_config: { max_output_tokens: 130_000 } };

const turns = await collect(flash({ messages, settings: long }));
// Two turns: the first ends as "pause", the second as any turn does.
```

- **Each request is a turn of its own.** Google closes each as an interaction, with its own id, its own usage and its own steps, and the provider gives each as it came. Nothing is added up, and nothing is left out.
- **Every turn but the last ends as `pause`.** Google's status for it is `requires_continuation`. The last ends as any turn does: `stop`, or `length` where the reply ran out of `max_output_tokens` all the same.
- **The text is one answer.** A request stops where its tokens run out, which may be in the middle of a line, and the next carries on from there. `text` reads across a pause, and `collect` gives every turn.
- **Each request counts all before it as input.** Google's page says so, and it is what came: the second request's input was the prompt and all the first had written. `totalUsage` over the turns is what Google counted for the reply.
- **`joined` gives such a stream on whole.** A request that closes as `requires_continuation` does not end it.
- **It was seen once, on 2026-12-07:** a reply of 130,000 tokens on `gemini-4-hydrogen`, in two requests. The first wrote 102,116 characters and stopped at "4315 squared is". The second began " 18619225" eighteen seconds on, and its text came in 13 pieces some 14 seconds apart, where the first's had come in 2,637.
- **The turns go back to Google as they are.** Those two were sent as a history with a next question after them, and no question between them. Google took it, and the model answered from both: asked for the line the first request had broken off, it gave "4315 squared is 18619225". No token goes along, since nothing in a `details` is sent.
- **A turn that ends as `pause` with none after it is not carried on by sending the history back.** Google refuses a history that ends on a model turn, and carries on from a token: see [A paused turn with none after it](#a-paused-turn-with-none-after-it).
- **The token is large:** 201,344 characters after the first request, and 347,316 after the second. A `details` holds what Google sent, so the token is in a history you store, unless you take it out.
- **In the background Google carries the reply on itself, and it is one turn:** see [A long reply in the background](#a-long-reply-in-the-background).

### A paused turn with none after it

A stream ends on a paused turn where the SDK is told not to make the next request. That is an option of the SDK's own, `automatic_continuation`, and goes in `settings` with the rest:

```ts
const once = { ...long, automatic_continuation: false };
```

- **The SDK reads it, and sends Google nothing of it.** It then makes the one request, and says so once on the console.
- **With `background: true` the SDK refuses it,** with an error of its own: in the background it is Google that carries on.

The core says of a paused turn to send the history back. At Google that does not carry it on: Google refuses a history that ends on a model turn. It carries on from the token in the turn's `details`, and wants the paused turn left out of what is sent. `resumed` changes a request to that:

```ts
import { resumed } from "@ai-patterns/gemini-provider";

const turns = await collect(flash({ messages, settings: once }));
// One turn, which ends as "pause".
const more = await collect(flash(resumed({ messages: [...messages, ...turns], settings: once })));
// The turn that carries it on. The history is then [...messages, ...turns, ...more].
```

What `resumed` does, where the request's messages end on a paused turn of Google's that holds a token:

- **The token goes in `settings`,** as `continuation_token`.
- **Where Google kept the interaction, the turn's id goes there too,** as `previous_interaction_id`, and no message is sent. Google holds what the reply was written to. That is so unless the request says `store: false`.
- **Where it did not, the messages before the paused turns are sent:** what the first request was given.
- **The request is otherwise as it was:** its `system`, its tools and the rest of its `settings` go again. So with `automatic_continuation: false` among them, the request that carries on is one request as well.
- **Any other request is given back as it is,** and so is one resumed already. The provider does none of this itself.

So it can stand before the provider for every request:

```ts
const whole = (request: GeminiRequest) => flash(resumed(request));
```

`whole` is a provider, and goes wherever `flash` went. A loop that sends a paused turn back as it is, as the agent's loop does, then has the reply carried on. Without it such a loop sends Google a history that ends on the model's own turn, with no token, and Google refuses it at once: "Requests ending with a model turn are not supported."

- **It was tried once, on 2026-12-07,** on the paused turn of the reply above, which Google had kept. The request was made by hand then, and is the one `resumed` makes of that turn. Google took it, and the text carried on from where the paused turn broke off: " 18619225", character for character what the SDK's own second request had written.
- **`max_output_tokens` is counted across the requests.** That request said 70,000 where the first had said 130,000, and Google wrote 4,464 tokens more: 70,000 less the first request's 65,536. So a resumed request can say a limit of its own, in its `settings`.
- **A token is not spent by use.** The SDK had carried on from that one already, and Google took it again.
- **A history that ends on a model turn was sent on 2026-12-07,** on `gemini-3.8-flash` and on `gemini-4-hydrogen`: a turn that had run out part way, three times on each, and a whole answer, once on each. Google refused every one with a 400, about a tenth of a second on. A real paused turn was not sent that way: what goes back is the same, a thought and a text that breaks off.
- **Where Google did not keep the interaction (`store: false`), it was tried on 2026-12-07** on `gemini-4-hydrogen` with `automatic_continuation: false` and `max_output_tokens: 70_000`. The first request paused at 65,536 tokens (`requires_continuation`, no id, 141,500-character token), and `resumed` sent the original user message with the token and no id. Google took it and carried on seamlessly (`"12541\n"` to `"12542\n"`), closing as `incomplete` (`length`) at 70,000 tokens. That run also verified `automatic_continuation: false` in `settings` live against Google.
- **Where a request of the SDK's own fails after the first, the stream throws the SDK's error,** which holds a token of its own. That has not been tried.
- A provider made by `named` has its own, as `named("other").resumed`.

### A long reply in the background

With `background: true` Google makes the further requests itself, and the SDK makes none.

```ts
const long = { model: "gemini-4-hydrogen", background: true, generation_config: { max_output_tokens: 70_000 } };

const turns = await collect(flash({ messages, settings: long }));
// One turn.
```

- **The reply is one interaction, and so one turn.** Where Google carries on, a second thought and a second text follow the first inside it. The turn's parts are a thought, a text, a thought and a text, and the text parts joined are the answer.
- **No turn ends as `pause`.** The stream never says `requires_continuation`, so there is nothing to resume and no use for `resumed`. The closing event holds a token all the same, which is in the turn's `details`. What it is for has not been tried.
- **Nothing comes while Google carries on.** In the reply seen, the stream was silent for 31 seconds, and what was written in that time then came in one piece. The text before it had come in 230 pieces, about a second apart.
- **Its stream can be picked up,** as that of any run in the background: see [A run in the background](#a-run-in-the-background). Outside the background a long reply's stream cannot be.
- **The input is counted again all the same.** For a question of 149 tokens Google counted 65,834 in: the question twice, and the first 65,536 tokens once more. So by Google's count it is no cheaper than outside the background.
- **It was seen once, on 2026-12-07:** a reply of 70,000 tokens on `gemini-4-hydrogen`, read through `joined`. Its first text was 65,339 characters and its second 4,464, and it closed as `incomplete` at its limit, so the turn ended as `length`. The stream did not break, so nothing was picked up.
- **The turn goes back to Google as it is.** That one was sent as a history with a next question after it: a thought and a text twice in the one model turn. Google took it, and the model answered from both texts: asked which number it had written directly after the first text's last, it gave the second text's first. No token goes along.
- **The model may stop a long task by itself.** A try before that one asked for a table of squares, and the model broke off at 25,454 tokens, naming its own mistakes. The one that went the distance asked it to count.

## Cancelling

A request's `signal` is given to the SDK, and is also watched by the provider.

- Given before the request is sent, nothing is sent, and the stream throws.
- **Given as the reply streams, the stream throws at once**, and reads no further. It does not wait for the SDK.
- Where the SDK stops the request itself, its own error is what is thrown, an `APIUserAbortError`. Where it does not, the provider throws the signal's reason.
- **The SDK has not stopped for the signal every time.** Through the Gemini API it did, each time it was tried. Through Vertex AI it read on to the end of the reply on 2026-12-05, none of two, and stopped at once on 2026-12-06, two of two. That is why the provider watches the signal too.
- Whether Google goes on writing a reply nobody reads is not known.

## An agent of Google's

Google's API also runs agents of its own, such as Deep Research. One is asked the way a model is, with `agent` in the settings where a model's have `model`:

```ts
const research = gemini(ai)({
  messages: [user(textPart("Who laid the first transatlantic telegraph cable, and why did it fail?"))],
  settings: {
    api_version: "v1beta",
    agent: "deep-research-preview-04-2026",
    background: true,
    store: true,
    agent_config: { type: "deep-research", thinking_summaries: "auto" },
  },
});
```

- It is the same call and the same stream. `agent_config` stands where a model's settings have `generation_config`.
- **Google runs an agent only in the background.** Without `background: true` it refuses: "background=true is required for agent interactions." What that changes is under [A run in the background](#a-run-in-the-background).
- **Deep Research's own settings are in `v1beta` alone.** In the SDK's own version Google refuses an `agent_config` of type `deep-research`. `api_version` is one of the settings, and the SDK reads it from there.
- One run was read, on 2026-12-06. It took three minutes, and came as one thought and then the answer.
  - The thought was told as `reasoning`, a piece of its summary at a time, and had no signature.
  - The answer was text, sources, and a picture the agent drew without being asked, as a `file` part.
- **Its sources point at markers.** The answer holds markers such as `[cite: 1, 2]`, and ends with its own numbered list of links. Each source points at a marker, and not at what its link bears out. For a marker in text still to come, `supported` gives the marker alone: see [Sources](#sources).
- **While the agent works, Google sends pieces with nothing in them,** some 23 seconds apart. Nothing is made of one.
- **A second turn after an agent's run:** continuing a kept agent interaction via `previous_interaction_id` works with the agent itself (reading its previous report and drawn image, with cached input), and is refused for a model request ("belongs to an agent and cannot be continued with a model interaction"). Sending the collected agent turn back in `messages` to a model works as it is.
- **Collaborative planning:** with `agent_config: { type: "deep-research", collaborative_planning: true }`, the first turn closes normally as `completed` (`end: "stop"`) holding the proposed research plan, and a follow-up with `previous_interaction_id` can revise or confirm it.
- **On Vertex AI:** `api_version: "v1beta"` gives a 404 HTML page; with the default API version and no `agent_config`, Deep Research starts and streams thoughts with event IDs (and cancels cleanly).
- `usage.input` counts what the agent's searches found: see [How a turn ends](#how-a-turn-ends).

## A run in the background

With `background: true` the run is Google's, and goes on whether or not anyone reads it. A model's request may say it, and an agent's has to.

- **A request's `signal` stops the reading and not the run.** The run is stopped by the SDK's `ai.interactions.cancel(id)`.
- **Nothing here stops a run that goes on.** One of Deep Research went on for 73 minutes, where Google's page gives 60 as the most, and used 5.4 million tokens and 337 searches, where Google reckons a usual task at 250,000 tokens in and 80 searches. A limit on time or cost is yours to keep, with `cancel`.
- **The id comes on the turn's end**, which a caller who stops early never reaches. It is also on the stream's first event, `interaction.created`, where a client of your own around the SDK's can read it. `joined`, below, reads it there.
- **A stream asked for again is cut 600 seconds after it is opened.** Google's page on Deep Research says "The streaming connection can drop or expire", and names a "600-second timeout". In a run of 73 minutes the cut came twice, 600.7 and 600.5 seconds after a stream was opened with `get`, while events were still coming. The stream ended with no closing event: nothing was thrown, and no `error` event came.
- **The stream `create` gave was not cut.** It was open 3,534 seconds. That is one stream of one run, and no rule.
- **A stream that breaks can be picked up**, with the SDK's `ai.interactions.get(id, { stream: true, last_event_id })`. Only a run in the background can be. For one that is not, Google refuses: "Streaming retrieval of interactions is not supported for this model".
- **A stream picked up after an event begins in the middle of a step.** Google puts an id on a piece of a step, never on a step's beginning or its end. What a step is, and a call's id and name, is said where the step begins and nowhere after. So `read` refuses such a stream: "a piece of step 0 came, and the step's beginning did not."

What puts it right is to join the legs before `read` sees them. `joined` does, and the provider asks a client for one call, so it goes in a client of your own:

```ts
import { GoogleGenAI } from "@google/genai";
import { gemini, joined, type GeminiClient } from "@ai-patterns/gemini-provider";

const kept = (ai: GoogleGenAI): GeminiClient => ({
  interactions: {
    create: async (body, options) =>
      joined(await ai.interactions.create(body, options), ({ id, after }) =>
        ai.interactions.get(id, { stream: true, last_event_id: after }, options),
      ),
  },
});

const flash = gemini(kept(ai));
```

`joined(first, pickUp)` takes the stream as it was first given and a function of yours that picks it up, and gives one stream.

- `read` then sees a stream with no break in it. A thought and a call come out whole, and nothing is given twice.
- **A stream breaks when it throws, or ends before `interaction.completed`.** Your function is then told where: `{ id, after, error }`. `id` is the interaction's. `after` is the id of the last event that had one, and is absent where none had. `error` is what the stream threw, and is absent where it ended without a word.
- **What your function will not pick up from, it throws,** and that is what the caller meets. `joined` asks for as long as the stream breaks, so a limit is yours to keep.
- **Count the pick-ups that brought nothing new, and not every pick-up.** A stream that is picked up is cut again 600 seconds on, with nothing wrong, so a long run is picked up many times. `after` moves on when a pick-up brought an event with an id:

  ```ts
  create: async (body, options) => {
    let tries = 0;
    let last: string | undefined;
    return joined(await ai.interactions.create(body, options), ({ id, after, error }) => {
      // A pick-up that brought something new begins the count again.
      tries = after === last ? tries + 1 : 1;
      last = after;
      if (options?.signal?.aborted || tries > 3) throw error ?? new Error("the stream kept ending early");
      return ai.interactions.get(id, { stream: true, last_event_id: after }, options);
    });
  },
  ```

- **Google sends again every event after the one named, and each is held against the event given before.** One that is the same is left out. If one differs, the stream throws: "what Google sent again is not what it sent before". Google's pages do not promise that it sends the same events again. In every pick-up tried it did, and `joined` gives nothing it cannot vouch for.
- **An event with its keys, or the things in one of its lists, in another order is the same event.** Google does not write a stream the same to the letter when it sends it again: a finished run's closing event listed the output's tokens by kind in another order than it had. The event given first is the one that stands.
- **A run that is over may come cut otherwise, and is still joined rightly.** A model's reply whose text streamed in seven pieces came in one when its stream was asked for from its start, once the run was over. Picked up then after an event that had an id, Google sent the rest of the text from that place. Picked up after a step's end, which had no id, it sent that end again and then the answer whole. What is cut otherwise comes after the place picked up from, and `joined` gives it on as it comes.
- **Every piece of a model's stream had an id, with a key.** Only a step's beginning, its end, the first event and the closing event had none, and Google does not cut those otherwise. So what it sends again after a break is the same. An agent's stream has pieces with no id, and its finished run came as it had streamed, each time. A stream with both, pieces with no id and a finished run cut otherwise, has not been seen. `joined` would refuse it, with its clear error.
- **It keeps the events given since the last one that had an id,** for as long as the one stream is read, and nothing after. An agent's whole answer had no id on it, so there that is the answer.
- Google's status updates are left out. It does not send them again in the same places, and `read` makes nothing of them.
- An interaction Google did not keep has no id, so nothing can be picked up. Its stream is given as it is, and what it throws is thrown.
- **An `error` event is no break.** `joined` gives it on and ends there, `read` throws for it, and your function is not asked. On Vertex AI that is how a request Google refuses arrives, and how a cancelled run ends, and picking either up would mend nothing. Whether Google ever cuts a stream that way has not been seen: the cut at 600 seconds came as a stream that ends.
- **Should you meet such a cut, a few lines of your own have the event taken for a break.** Put around each stream, they throw for it. The stream then breaks there, and your function is told what was thrown, as `error`:

  ```ts
  const strict = async function* (stream: GeminiStream): GeminiStream {
    for await (const event of stream) {
      if (event.event_type === "error")
        throw new Error(event.error?.message ?? "the stream gave an error", { cause: event });
      yield event;
    }
  };

  create: async (body, options) =>
    joined(strict(await ai.interactions.create(body, options)), async ({ id, after }) =>
      strict(await ai.interactions.get(id, { stream: true, last_event_id: after }, options)),
    ),
  ```

  A request Google refuses, or a cancelled run on Vertex AI, is then a break too, wherever Google kept the interaction, so your function has to tell them apart by what `error` holds, or keep a limit. These lines have met no stream of Google's: a test holds them against a made-up one.
- **It was tried on a model's reply in the background,** with the connection cut up to three times as the reply was written, before any event had an id and after. The text and the thought's signature were what Google kept, each time.
- **It was tried on an agent's run as it ran,** with the connection cut at four places over two runs of Deep Research: before any event had an id, in the thinking after an event with no id, in a silence, and after the answer's first text. The text was what Google kept. The thought, the sources and a picture were what the run's stream gives when asked for from its start.
- **It was read across the cut Google makes itself,** twice in one run of Deep Research. The stream ended 600 seconds after it was opened, `joined` picked it up, and the next stream carried on. The text was what Google kept, 63,854 characters, and its 271 sources and its picture were what the run's stream gives when asked for from its start.
- **A stream picked up while the agent is silent stays open** until the agent's next event, which was 18 and 24 seconds on. So `joined` does not ask over and over through a silence.
- **No event of an agent's answer had an id.** Cut after the answer's first text, the stream was picked up after the last id in the thinking, and Google sent the thought's end, the answer's beginning and that text again.
- **An agent can send nothing for a long while.** It was silent for up to 126 seconds at a time, and its whole answer comes at the very end: in one run 58,272 characters as one event, and then 330 citations in one piece. A reader that gives up on a silent stream has to wait longer than that.
- **With nothing kept, ask for the stream from its start:** `ai.interactions.get(id, { stream: true })`. That is for another process, which has no events from before. `read` reads it as it would have read the first.
- An agent's run asked in `v1beta` was given again by a client in the SDK's own version.

## Gemini on Vertex AI

The provider asks a client for one thing, the call it makes. The SDK's client has it wherever it points:

```ts
const onVertex = gemini(new GoogleGenAI({ vertexai: true, project, location: "global" }));
```

- The name is `gemini` in both places: the models are Google's own.
- **A request Google refuses for what it holds arrives as an `error` event**, once the stream has begun. The provider throws for it.
- A model that does not exist is refused with a 400 there, "not supported by the Interactions API", where the Gemini API gives a 404.
- Not every model is served in every location. `gemini-3.6-flash` was not served in `global`.
- **An interaction that was not kept has an empty id there**, where the Gemini API gives none. The provider takes an empty id for none, so a turn has no `id` either way. The turn's `details` hold it as it came.
- **A search's steps come after the text there**, and its citations after them: see [Sources](#sources). URL context and Google Maps do the same: URL context's sources have no `span` and follow a search step, and Maps' steps arrive after the text.
- **Safety blocks arrive as `error` events (`code: "safety"`),** both before text and mid-stream.
- **A cancelled background run arrives as an `error` event there** ("The operation was cancelled."), where the Gemini API closes it as `interaction.completed` with status `cancelled`.
- **Tools that differ there:** `mcp_server` returned `400 Request contains an invalid argument`; `computer_use` emitted `tool_call` on turn 1 but rejected the follow-up `tool_result` with `Request contains an invalid argument`; `retrieval` is accepted (requiring a configured datastore or engine), whereas the Gemini API refuses it.
- **Agents on Vertex AI** run on the default API version without `v1beta`: passing `api_version: "v1beta"` returns a 404 HTML page.
- A reply with a search in it gave nothing for some twenty seconds after its stream began, and then all of it at once.

## Another vendor's API that works like Google's

No other vendor is known to serve an API in Google's form. Should one, `named` makes the same provider under that vendor's name, so that neither vendor's parts and settings are taken for the other's:

```ts
import { named } from "@ai-patterns/gemini-provider";

const vendor = named("some-vendor");
const model = vendor.provider(client);
```

- `named(name)` gives `params`, `read`, `provider`, `cleaned` and `resumed`. `named("gemini")` gives what this package exports.
- The name is on every `native` part the provider yields, and it is the one entry the provider reads in a `settings` and writes in a `details`.
- One name stands for one form of API.
- The SDK's own options, `api_version` and `automatic_continuation`, are in the settings under every name. A client that is not Google's SDK is given them with the rest, and what it makes of them is its own.

## Make the call yourself

The provider is two functions put together, and both are exported. `params` makes what Google's SDK is asked from a request. `read` makes the library's parts from the events of the SDK's stream.

```ts
import { params, read } from "@ai-patterns/gemini-provider";

// What `gemini(client)` does with a request, once its stream is first read:
const parts = read(await ai.interactions.create(params(request), { signal: request.signal }));
```

- `read` takes any async iterable of the stream's events, and nothing else.
- The second argument to the call is the SDK's own options for one request: headers, a timeout, retries.
- To reach an event `read` makes nothing of, read the events on their way in, and yield each on.
- To send a step the library has no part for, add it to what `params` made: `{ ...body, input: [...body.input, step] }`.
- **`read` reads a stream from its start.** One picked up part way is refused: see [A run in the background](#a-run-in-the-background).
- The Live API, batches, the file store and the caches are other calls, and are not made here.

## What has been tried

Against Google's API on 2026-12-06, with `gemini-3.8-flash` unless another is named, and version 3.7.0 of the SDK. Each was run with a key, through the Gemini API. Those marked "both" were run through Vertex AI as well, in `global`, and went the same way but where it says.

- A plain reply with a system prompt of two parts, the tool loop, and that history carried on with its thoughts in it. Both.
- Two calls in one turn, both answered. Both.
- Thinking with a summary asked for, and usage with thinking counted apart. Both.
- A reply cut short by `max_output_tokens`: the turn ended as `length`. Both. On Vertex AI it was cut while still thinking, and held no text.
- A shape with bounds and an object that is not closed, as written. Both.
- A shape and a tool in one request, on three models: see [Structured outputs](#structured-outputs).
- A picture as its bytes, with a `resolution` said. A tool result that holds a picture, and one marked as an error. Both.
- Audio and video given as their bytes: a voice recording and a two-colour clip. Both.
- Google Search, with its citations, and that history sent back with the search's steps joined from their pieces. Both. On Vertex AI the sources had no `span`.
- Two more searches, with a key, whose passages end at no full stop: a citation's `end_index` is the byte after its passage.
- A citation with no tool asked for, told again as its passage grew: 31 tellings of two passages in one reply, and the same 31 in the interaction as Google keeps it.
- URL context, its steps sent back (with and without the tool on the next request), its sources, a failed fetch, and what it brought in counted in `usage.input`. Both. On Vertex AI the sources had no `span` and followed a search step.
- File search (temporary store created, doc uploaded, queried with sources/spans, history sent back, store deleted), Google Maps (both doors, sources/spans with a key, history sent back), MCP server (`https://mcp.deepwiki.com/mcp`, `native` steps, `total_tool_use_tokens` counted in `usage.input`, history sent back; refused with 400 on Vertex AI), computer use (`tool_call` + `tool_result` round-trip with screenshot on API key; turn 1 `tool_call` and turn 2 `invalid_request` on Vertex AI), and retrieval (refused on API key as Vertex-only; validated on Vertex AI as requiring a datastore/engine).
- Code execution, and that history sent back. Both.
- A picture drawn by `gemini-3.1-flash-image`, and its turn sent back to it.
- Audio and video made by models in `v1beta`: `lyria-3-clip-preview` (`audio/mpeg` `file` part, turn sent back to `gemini-3.8-flash` and read) and `gemini-omni-flash-preview` (`video/mp4` `file` part).
- Refusals and safety blocks (default and `safety_settings` with `block_low_and_above`, both doors): soft refusals closed as `completed` (`stop`); safety blocks failed with 400 before the stream or threw mid-stream from an `error` event (`code: "safety"`).
- `antigravity-preview-09-2026` and `antigravity-preview-05-2026` in `v1beta` with `max_total_tokens: "100"`: stopped at budget with `status: "incomplete"` (`end: "length"`), not `budget_exceeded`.
- One Gemini model's turn given to another, with its thoughts and without, between four models.
- A model that does not exist, and a request with no settings. Both.
- A request cancelled as it streams, and one cancelled before it is sent. Both.
- A background reply cancelled at Google as it was written: an empty turn ending as `unknown` with a key, and an `error` event that throws on Vertex AI. Both.
- An interaction kept at Google and gone on from with `previous_interaction_id`, through the provider: the next question went on; a call's result alone was refused without its function's name, and taken once named (or with the model's turn sent along, which counted the call twice). Both.
- What Google makes of a result with no name, a result under the wrong name, a call's input that is no object, an id of an odd form, a call with no result, an empty model turn, another vendor's step, and a picture in a model turn.
- **An agent of Google's:** five runs of Deep Research, `deep-research-preview-04-2026`, each read to its end, with a key (plus follow-up turns via `previous_interaction_id` to the agent itself and refused for a model, sending the collected agent turn back in `messages` to `gemini-3.8-flash`, collaborative planning over two turns, and starting/cancelling Deep Research on Vertex AI on the default API version). The first one's stream asked for again from its start, and from an event in the middle of it. Two read through `joined`, with the connection cut as they ran. One of 9.8 minutes, with 29 searches and 330 sources, read through `joined` on a stream that never broke. And one of 73 minutes, with 337 searches and 271 sources, read through `joined` by three readers, one of them across two cuts that Google made.
- **A reply longer than one request:** one of 130,000 tokens on `gemini-4-hydrogen`, on 2026-12-07, in two requests. Its stream came through the SDK alone and was kept as it came, and the provider read what was kept. Its two turns were then sent back to Google once, with a next question, through the provider. Its paused turn was carried on once, with the request `resumed` makes of it. A second 70,000-token run with `store: false` and `automatic_continuation: false` paused at 65,536 tokens and resumed seamlessly through `resumed()`. A history that ends on a model turn was sent as it is, and refused.
- **A long reply in the background:** one of 70,000 tokens on `gemini-4-hydrogen`, on 2026-12-07, through the provider with `joined` in the client. Google carried it on once, inside the one interaction. Its turn was then sent back to Google once, with a next question.
- **A model's reply in the background,** with a call in it, picked up after each event that had an id. A longer one read through `joined`, with its connection cut as it was written, before any event had an id and after. And one picked up only once its run was over: from the start, after an event that had an id, and after a step's end, which had none.
- **One history across vendors, with `claude-haiku-5-5` and `gpt-5.4-mini` (through both the OpenAI and Chat Completions providers):**
  - A history Claude or Chat Completions made, with a call in it and its exchange over, was carried on by Gemini as it was (Chat Completions on both doors). OpenAI's Responses history was refused for its reasoning item, and taken once cleaned.
  - A call Claude, OpenAI or Chat Completions made, answered and still under way, was refused by Google as it was. Cleaned, with the stand-in thought before the call, it was taken and answered (Chat Completions on both doors).
  - A history Gemini made, with a call in it, was carried on by Claude and by OpenAI, each with its own `cleaned` before it, and by Chat Completions both as it was and cleaned (both doors).
  - Gemini behind a fallback with Claude, and Claude behind Gemini, including one history carried across both vendors' calls. Both.

Not tried:

- A turn that ends as `budget_exceeded` (an Antigravity agent hitting `max_total_tokens` closed as `incomplete` instead) or `failed`. Each is read from its name.
- Of a reply in the background longer than one request: its stream picked up, and one that Google carries on more than once.
- A live `retrieval` query against a configured Vertex AI Search datastore or RAG store.
- Of an agent: `background: true` with `store: false`, and a full end-to-end agent completion on Vertex AI.
- A stream cut with an `error` event. The cut Google makes at 600 seconds came as a stream that ends, which `joined` picks up, as it does one that throws. An `error` event it gives on, ending there, and `read` throws on one. The lines that have one taken for a break, under "A run in the background", have met none.
- Whether the stream `create` gives is ever cut. One was open 3,534 seconds and was not.
- A failure once the stream has begun, other than `error` events for safety blocks, Vertex AI refused requests, or Vertex AI cancelled runs.
