# @ai-patterns/conversation

## 0.3.0

### Minor Changes

- 09da703: Extract resilience & catalog, decouple Freehand, and add conversation/agent-loop helpers

## 0.2.0

### Minor Changes

- 3e37240: Add coding-agent guidance and zero-discovery guardrails across all packages:
  
  - Ship version-locked `AGENTS.md` files inside every npm package tarball (`packages/*/package.json` `"files"`), including the canonical guide and focused `agents/` slices in `@ai-patterns/conversation`, plus 1-line discovery pointers in every package `README.md`.
  - Upgrade JSDoc with `@example` blocks and explicit anti-pattern warnings on core `@ai-patterns/conversation` and `@ai-patterns/agent-loop` exports so compiled `.d.ts` files guide agents automatically.
  - Make `SchemaError` messages in `@ai-patterns/conversation` self-correcting by listing the enforced JSON Schema keyword subset and recommending runner-side validation for extra constraints.

## 0.1.0

### Minor Changes

- d1e5762: A source now supports all the text directly before it, not only the one text part before it. So how text is cut into parts never changes what a history means: text parts one after another mean the same as one part with their texts joined.
  
  - New: `supported(content, at)` reads the text a source supports, for the source at place `at` in a turn's content. However that text is cut into parts, it gives the same answer.
  - `span` counts back across every text part in a row before the source. With no `span`, a `span` of 0 or one longer than the text, a source supports all of that text.
  - Sources in a row share the text, each by its own `span`. Text after a source belongs to the sources after it.
  
  What may break: code of your own that read a source's text from the one part before it. It gave a different answer when two text parts sat in a row, which a reply folded by `append` or `collect` never has. Use `supported` in its place.
- cfa3496: A provider sends the history it is given. Where one changed a history so that a vendor would take it, it has stopped, and the change is a helper that the caller applies: `cleaned`.
  
  ```ts
  import { anthropic, cleaned, type AnthropicRequest } from "@ai-patterns/provider-anthropic";
  
  const claude = anthropic(new Anthropic());
  
  // Before: the provider did this without a word.
  // Now: say so, with a function of your own. It is still a provider.
  const tidy = (request: AnthropicRequest) =>
    claude({ ...request, messages: cleaned(request.messages) });
  ```
  
  What a provider did to a history, and no longer does:
  
  | | Anthropic | OpenAI | Chat Completions |
  |---|---|---|---|
  | Gave a call with no result one that says it was not run | Yes | Yes | Yes |
  | Replaced an id the vendor would refuse | Yes | Yes | Never did |
  | Left out another provider's `native` part | Yes | Yes | It sends none, its own included: its form has no place for one |
  | Left out a turn with nothing to send | Yes | A turn is a list of items, so there was nothing to do | Yes |
  
  Each of these is now what `cleaned` does, and the provider sends the history as it is: a call with no result goes with none, an id goes as it is, a `native` part's value goes as it came under any name, and an empty turn goes empty.
  
  - **`cleaned` is exported from `@ai-patterns/provider-anthropic` and `@ai-patterns/provider-openai`,** and is one of the things `named(name)` gives, in all three packages. Under a name, it keeps that name's `native` parts.
  - **It gives back a copy and leaves the history as it was.** A history that needs nothing is given back as it is, and cleaned twice is cleaned once.
  - **Its pieces are exported too:** `notRun`, the result for a call that was never answered, from all three, and `fitsId` and `freshId`, a vendor's rule for an id and an id that fits, from the first two. With `answerToolCalls` and `fitToolIds`, one change and not the others is a line.
  - **Behind a fallback, each vendor's cleaning goes before its own provider.** The `fallback` README shows it, and `fallback` itself has not changed.
  
  What the caller now bears. Each of these worked with no word from the caller, and now needs `cleaned`, or meets the vendor's own error:
  
  - **A history that holds a call with no result,** from a turn that was cut off or a call the caller did not run. Anthropic and OpenAI refuse it.
  - **A history that holds another vendor's ids.** A vendor refuses one that does not fit its rule.
  - **A history that holds another vendor's turn,** as it does behind a fallback of two vendors. That vendor's `native` parts are sent. Run against both APIs: Anthropic refused OpenAI's reasoning item, by name.
  - **A history that holds a turn with nothing to send.** Anthropic refuses an empty turn.
  
  What a provider still does follows from the two forms, the library's and the vendor's, and has not changed: text in a row is joined, `reasoning` and `tool_input` parts are not sent, hints and `details` under another name are not read, and what was refused before anything is sent is still refused.
- ecda1d8: Export `isNative()` and `stripped()` from `@ai-patterns/conversation` for vendor-blind stripping of `native`, `reasoning`, and `tool_input` parts, `details` and `settings` fields, model-turn response metadata (`usage`, `id`, `model`, `end`), and resulting empty messages.
- 0f212ae: Text now goes as a part wherever it goes, and a tool's function always gives back a promise. Four places took a value written two ways, and each now takes one. This breaks code that used the shorter spelling.
  
  New: `textPart`, which makes a text part from a string. It was private before.
  
  - `user` takes parts only. Write `user(textPart("Hello."))` where it was `user("Hello.")`.
  - A request's `system` is text parts in order. Write `system: [textPart("Answer in French.")]` where it was `system: "Answer in French."`.
  - `Output`, which `toolResult` takes, is text and file parts in order. Write `toolResult(call, [textPart("OK")])` where it was `toolResult(call, "OK")`.
  - A function in a `Runs` table gives back `Promise<Output>`. One with its answer already in hand is written `async`.
  
  `toolFailure` and `file` are as they were. A stored history is unchanged: a message always held parts, and still does.
  
  The Anthropic provider takes the same request, so its `system` is text parts too. What it sends to Anthropic is the same as before: instructions with no hint on them still go out as one string.
- a0610fb: Add `parseMessages(value: unknown): AnyMessage[]` for pure, zero-dependency boundary validation of untrusted conversation histories (loaded from disk, databases, HTTP requests, or compaction/editing steps).
  
  `parseMessages()` checks message envelopes, built-in `Part` shapes (while preserving `Open` custom part types and `settings`/`details`), non-empty `ToolResult`-only `"tool"` messages, and bidirectional `tool_call` / `tool_result` pairing—returning the validated `AnyMessage[]` or throwing a descriptive `Error`.
- 3593cdc: `pendingToolCalls` now leaves out a call that already has its result. Before, it looked only at the last message, so a history that ended on a tool message was waiting on nothing, even when that message answered only some of the turn's calls.
  
  - It gives the calls of a finished model turn that have no result yet. The turn is the last message, or the last but for the tool message directly after it.
  - A result counts only in that tool message, which is where a provider looks for it. So the calls it gives are the ones `answerToolCalls` would give a result of its own to.
  - Put the results of those calls in the tool message that is already there, beside the others. "Change the loop" in the README shows how.
  - A history that ends on a model turn gives what it gave before, and the loop in the README is unchanged.
  
  What may break: code of your own that took an empty list to mean "the last message is not a finished model turn". For a history that ends on a tool message with calls still unanswered, the list is no longer empty.
- 885b12d: The Anthropic provider sends a `shape`'s schema as it was written. Where it changed the schema so that Anthropic would take it, it has stopped, and the change is a helper that the caller applies: `fitted`.
  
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
- 7b48993: A request's `settings` are the provider's own, as they are. They are no longer kept under the provider's name.
  
  ```ts
  // Before
  claude({ messages, settings: { anthropic: { model: "claude-opus-5-5", max_tokens: 64000 } } });
  
  // Now
  claude({ messages, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
  ```
  
  The same holds for every provider, and for one made by `named`: `named("deepseek").provider(client)` takes `settings: { model, max_tokens }`.
  
  - **What to change:** wherever a request is written, take its settings out from under the name. Nothing else moves.
  - **What stays under a name:** everything in a history that more than one provider may read. A native part's `provider`, every `details`, a hint on a part, and the settings of a tool, a result and a shape are as they were. So one history still passes between vendors as it did.
  - **In the types,** `Request.settings` in `@ai-patterns/conversation` is `unknown`, and each provider's request type says the rest: `AnthropicRequest["settings"]` is `AnthropicSettings`.
  - **Two vendors behind one function are each bound first.** A fallback hands both the request it was given. So each provider is bound to its own settings with a closure, and the request carries none. The `fallback` README shows it, and `fallback` itself has not changed.
  
  What the caller now bears, where the name used to stand guard:
  
  - **Settings written for one vendor and given to another are sent.** Nothing on them says whose they are. Before, a request with nothing under a provider's name was refused before anything was sent. A request with no settings at all is still refused.
  - **Two vendors of one form share one type for their settings,** so Claude's given in place of DeepSeek's compiles.
  - **Two unbound providers of two vendors in one fallback are both handed the one `settings`,** secrets included. Bind each first.
  
  `@ai-patterns/fallback` and `@ai-patterns/observer` change in their READMEs alone. Both show a provider bound to its settings, and the observer's shows where a tracer goes to see what was asked.
- 642e8e4: Add optional `inset` to `SourcePart` for citations whose passage ends before trailing text already streamed (#292):
  
  - **`@ai-patterns/conversation`:** Added optional `inset?: number` (UTF-16 code units after the cited passage) to `SourcePart`, updated `supported()` to slice `[end - span, end)` where `end = Math.max(0, text.length - Math.max(0, inset))`, and validated `source.inset` in `parseMessages()`.
  - **`@ai-patterns/provider-openai` & `@ai-patterns/provider-gemini`:** Emit exact passage `span` plus `inset` (when non-zero) from vendor `(start, end)` annotation offsets so trailing punctuation, newlines, whole-message annotations, and held overlapping citations extract only their cited passage.
  - **`@ai-patterns/provider-anthropic`:** Updated `cite()` to split text blocks around `[start, end)` intervals with `inset`, preserving `cache_control` on the trailing slice and maintaining exact parity with `supported()`.
  - **`@ai-patterns/endpoint-openai`:** Account for `source.inset` when computing `start_index` and `end_index` on outbound `url_citation` annotations.
- df1590e: Preserve typed `End` details on turns built by `collect()`, `collectWith()`, `append()`, and `appendWith()` (type-only change; no runtime behavior changes):
  
  - **`@ai-patterns/conversation`:** `End<D = ByProvider>`, `ModelMessage<P, D = ByProvider>`, `Reply<Out, D = ByProvider>`, `Takes<R, Out, E = End>`, and `Provider<In, Out, E = End>` now carry typed `End` details. `collect()`, `collectWith()`, `append()`, and `appendWith()` propagate the stream's `End` details onto returned `ModelMessage` turns while leaving plain providers and turns from storage typed as `ByProvider`.
  - **`@ai-patterns/provider-anthropic`, `@ai-patterns/provider-openai`, `@ai-patterns/provider-gemini`, `@ai-patterns/provider-chat-completions`:** Define each `*End` via `End<Under<Name, ...>>` and type `provider()` to yield its own `End`, matching `read()`. Paths such as `turn.details?.anthropic?.usage`, `turn.details?.openai?.usage`, `turn.details?.gemini?.status`, and `turn.details?.ollama?.unread` now typecheck directly on turns returned by `collect()`.
  - **`@ai-patterns/agent-loop`, `@ai-patterns/fallback`, `@ai-patterns/observer`, `@ai-patterns/spans`:** Preserve the wrapped provider's full chunk union (including typed `End`s) through `agentLoop()`, `agentWith()`, `loop()`, `loopWith()`, `fallback()`, `traced()`, `spans.provider()`, and `spans.scope()`.

### Patch Changes

- 5d773f0: `@ai-patterns/provider-chat-completions` is new: the Chat Completions form of OpenAI's API as a provider. It is the form most other vendors serve. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { named } from "@ai-patterns/provider-chat-completions";
  
  const client = new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey });
  const acme = named("acme").provider(client);
  
  await text(acme({ messages: [user(textPart("Hi."))], settings: { model: "acme-large" } }));
  ```
  
  - A provider is always made by `named`, under the name of whoever serves the API. There is none under a name of this package's own. `named` gives `provider`, `params`, `read` and `cleaned`.
  - Settings go on each request, as they are, and are sent as they are. The provider fills nothing in. So a turn's `end` holds usage only where the request asked for it, with `stream_options: { include_usage: true }`.
  - A call is told as it is written and then arrives whole. A history is sent as it is given: a call left with no result goes with none, and a call's id goes as it is. `named` gives `cleaned` too, for a caller who wants each such call given a result and an empty turn left out.
  - What a vendor's reply holds that the provider does not know is kept on the turn, in `details` under the name, as `unread`. It is read as nothing, and never sent back. It is kept wherever it sat in the stream: on a chunk, on the chunk's choice, or in what the choice adds.
  - Refused before anything is sent, each with an error that says why: a request with no settings, one that asks for several choices, a shape or a file that needs a name and has none, and a file in a tool's result or in a model turn.
  
  Tried against OpenAI's own API, Anthropic's endpoint of this form, and Ollama. The README says what was run, and where the three differed.
  
  `@ai-patterns/conversation` is as it was. "Write a provider" in its README gains what a third provider showed was missing. `@ai-patterns/provider-openai` is as it was too: its README now points here for a vendor that serves only Chat Completions.
- bf60ed9: A provider for Google's Gemini: `@ai-patterns/provider-gemini`. It speaks Google's Interactions API, through `@google/genai`, with a key or on Vertex AI.
  
  ```ts
  import { GoogleGenAI } from "@google/genai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { gemini } from "@ai-patterns/provider-gemini";
  
  const flash = gemini(new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));
  
  const said = await text(
    flash({
      messages: [user(textPart("What is the capital of Peru?"))],
      settings: { model: "gemini-3.8-flash", store: false },
    }),
  );
  ```
  
  It is made the way the other providers are:
  
  - **Made with a client and nothing else.** Google's settings go on each request, in `settings`, as they are.
  - **Two halves, both exported:** `params` and `read`. `gemini(client)` is the two put together.
  - **It goes by the name `gemini`.** `named(name)` makes the same under another name.
  - **It sends the history it is given.** What Google refuses, Google refuses.
  
  What is Google's own:
  
  - **A thought is a `native` part,** with its signature, and goes back as it came. Its summary, where one is asked for, is shown as `reasoning`.
  - **Google's own tools go in `settings.tools`.** What each did arrives as `native` parts, joined from the pieces Google's stream gives, and goes back as it came.
  - **A file is sent as the kind its media type is:** an image, audio, video or a document. A file the model makes is a `file` part, and goes back in the turn it was in.
  - **A source's `span` is counted as a string counts.** Google counts a passage's place in bytes, which is kept in the source's `details`.
  - **A `shape` is asked for as text that is JSON,** with the schema as it was written. Google took bounds and an object that was not closed.
  - **`usage.output` is Google's output and its thinking, added.** Google counts thinking apart.
  - **A result is sent with its function's name,** which Google asks for and a result does not hold. It is read from the call in the history.
  - **A cancelled request makes the stream throw at the next event.** The signal is given to the SDK too, which did not stop for it every time.
  
  A history Google will not take, and `cleaned`:
  
  - **A call another vendor's model made is refused while its exchange is under way.** Google asks for a thought with a signature before a call, in every model turn after the last user message.
  - **Another provider's `native` part is refused.**
  - **`cleaned` leaves those parts out, and puts a stand-in thought before such a call.** The stand-in is the one Google gives for a call its model did not make, and is exported as `standIn`. `cleaned` does no more than that: Google takes a call with no result, and an id of any form.
  
  In `@ai-patterns/conversation` only the README changes: what a fourth provider showed was missing from the notes for someone writing one.
- a351f9d: Three small faults in the name a provider goes by, mended in all three providers.
  
  - **A name the compiler cannot see no longer refuses ordinary code.** With a name read from a setting and typed `string`, `named(name).provider(client)` refused a plain user message, a `PortableMessage[]`, and its own reply sent back to it. The types now let go where the name is not a literal: any name, and anything under it. With a literal name, hints and details are checked as before. Nothing changed when the code ran.
  - **Only an entry that is an object's own is read.** A hint or a `details` was looked up in a way that also read what every object inherits, so under the name `__proto__` a part with some other provider's hint was taken to be hinted. In the Chat Completions provider that sent a user message's text as a list of parts where it should be a string.
  - **One name stands for one form.** The READMEs say so where `named` is shown. A vendor that serves two forms, reached through two packages under one name, would have each provider's `cleaned` keep the other's parts. The Anthropic provider's README and the OpenAI provider's both show `named("ollama")`, and now say to give each form a name of its own in one history.
  
  `@ai-patterns/conversation` changes in its README alone: its notes for provider authors gain the three points.
- 85da5bb: The Gemini provider takes a request for one of Google's agents, such as Deep Research. It is asked as a model is, with `agent` in the settings where a model's have `model`:
  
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
  
  Nothing changes in what is sent: an agent's settings went as they were before, and only the type refused them. One run of Deep Research was read to its end, and what it showed changes three things in what `read` gives:
  
  - **`usage.input` now counts what Google's own tools gave the model to read.** Google counts it apart, as `total_tool_use_tokens`, and it was left out. So `usage.input` and `usage.output` added are Google's `total_tokens`. A reply with a search or a run of code in it reports more input than it did.
  - **A stream picked up part way is refused.** Google lets the stream of a run in the background be picked up after an event, which is always in the middle of a step. `read` gave nothing for the rest of that step and said nothing: a thought's signature was lost, or a whole call. It now throws, and says what puts it right. The README shows the few lines that join the legs into one stream before `read` sees them.
  - **A citation Google tells of before its text is kept until that text has come.** An agent tells of every citation in its answer at once, part of the way through it. Each was yielded there, after text it had nothing to do with. Each now follows its own text.
  
  `GeminiBody` and `GeminiSettings` are now a model's or an agent's, so `body.model` is read after `"model" in body`.
  
  In `@ai-patterns/conversation` only the README changes: three more notes for someone writing a provider.
- ee1d561: `@ai-patterns/agent-loop` is new: a stateless tool-execution loop (`agentLoop` and `loop`) plus typed `tool()` and `answerWith()` for `@ai-patterns/conversation`.
  
  ```ts
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { agentLoop, tool } from "@ai-patterns/agent-loop";
  
  const lookUp = tool(
    {
      name: "look_up",
      description: "The capital of a country.",
      schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );
  
  const researcher = agentLoop(model, [lookUp]);
  
  await text(
    researcher({
      system: [textPart("You are a researcher.")],
      messages: [user(textPart("What is the capital of Peru?"))],
    }),
  );
  ```
  
  - What `agentLoop` gives back is a provider, so it is called, streamed, and composed like any model, including nesting inside another `agentLoop`. It keeps no state between calls: the history is yours.
  - A tool is written whole with `tool(spec, run)`. Pass a list of tools to `answerWith(tools)` (and `tools.map((t) => t.spec)` for `request.tools`) when writing a loop of your own.
  - Caller-supplied `request.tools` are appended after the loop's own tools, and calls to those tools remain pending for the caller. All other request fields (`system`, `settings`, `shape`, `signal`, etc.) pass through to `model` untouched.
  - Every tool must have a unique name: duplicate names in `tools` throw when the loop is created, and a collision with `request.tools` throws on the first stream read.
  - `loop` and `answerWith` are exported too. They are everything `agentLoop` is built on, so a different rule is a copy of its few lines with one changed.
  
  `@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.
- d5a58b1: `append` now adds to a whole history as it adds to a reply. It reads only the last message, so the user messages before it change nothing.
  
  - A tool result added to a history joins the tool message at its end, or begins one. So the results of the calls `pendingToolCalls` gives go in with one fold: `results.reduce(append, messages)`. "Change the loop" in the README shows it, in place of four lines of your own.
  - A tool message that a result joins keeps its `settings` and `details`. Before, `append` dropped them.
  - `append` and `appendWith(rule)` give back an array of your own, no longer a readonly one. A `Reply` still takes it.
  - `answerToolCalls` and `pendingToolCalls` now ask one function which calls have no result, and `answerToolCalls` puts a result where `append` does. Neither gives a different answer.
  
  Nothing breaks: a reply is folded as before, and `append<Out>(reply, chunk)` is typed as it was.
- 987f301: `Runs` is new: the type of a table that holds what each tool does, checked against the tools themselves.
  
  ```ts
  const tools = [readFileTool, listFilesTool];
  
  const runs: Runs<typeof tools> = {
    read_file: ({ path }) => readFile(path, "utf8"),
    list_files: async ({ folder }) => (await readdir(folder)).join("\n"),
  };
  ```
  
  - A tool with no function does not compile, so a tool can no longer be told to the model with nothing behind it. Neither does a function that reads another tool's input, or one under a name no tool has.
  - It is a type and nothing more. A tool is still plain data, and finding the function for a call and running it is still your code. "Change the loop" in the README shows the few lines that do it.
  - Each tool needs `as const`, which keeps its name as well as its schema.
  - `Runs<typeof tools, [signal: AbortSignal]>` gives each function a signal after its input.
  
  Nothing that exists changed, and the loop in the README is as it was.
- 58cbded: The Gemini provider puts a source where its passage ends, when Google tells of the citation before its text. One of Google's agents tells of every citation in its answer at once, part of the way through it. Each of those sources followed the whole piece of text its passage was in, so `supported` gave the passage and everything written after it: 2,719 characters for a marker of 12, in the run that was read. The text is now cut where the passage ends, and `supported` gives the passage.
  
  - The text parts joined are the text Google sent. A turn has more text parts than it had, with the sources between them.
  - No source is put inside the passage of a citation that is still to come. One whose passage ends there waits for that passage's end.
  - A citation told of after its text is as it was: its `span` reaches to the end of the text so far.
  
  It also puts right what a citation's `end_index` is. It is the byte after the passage, and not the passage's last byte, as the README said. Two replies asked for to tell the two apart showed it, and Google's SDK says the same. No `span` was wrong for it, since a span counts from where the passage begins. A citation whose passage closed the text so far waited for the next text or the step's end, and is now told at once.
  
  In `@ai-patterns/conversation` only the README changes: the note for someone writing a provider says to cut the text where such a passage ends.
- a5c95d8: Each package now names the documentation site as its homepage, so its page on npm links there: https://shovon.github.io/ai-patterns/. The site says what the READMEs say, a page to a subject, with a search.
- d52ba10: The README's note on `pendingToolCalls` says which turn it looks at, and links to a new page that goes through the function case by case: https://shovon.github.io/ai-patterns/a-closer-look/pending-tool-calls. Nothing in the code changed.
- 964d22f: The README's loop now reads its answer from every turn the answer was written in. No code has changed.
  
  - The ending of "The loop" printed the text of the last turn alone. Where a turn had paused on the way, the words before the pause were left out.
  - It now reads every turn of the model's since the last message that was not its own: the last turn, and the paused turns it carried on from. `text` already read a stream that way.
- acb1f88: `@ai-patterns/provider-anthropic` refuses a file in a model turn before anything is sent, with `anthropic: cannot send a file in a model turn`.
  
  - Such a file is one another provider's model made, such as a picture OpenAI's model drew. Claude writes none into its own turns.
  - Before, the provider sent it where it sat, and Anthropic's API refused the request: it takes no picture in a model turn. So a history that failed still fails, sooner, and with an error that says why.
  - The file is not dropped, and not moved. The README of `@ai-patterns/conversation` shows the few lines that hand it to the model as the user's.
  
  `@ai-patterns/conversation` is as it was, but for that part of its README.
- 230df6c: The README now says how a stream behaves, and what a failed one leaves behind. No code has changed.
  
  - "Stream" says that nothing is sent until the stream is first read, that leaving the loop early stops the request, and that a failed or cancelled request makes the stream throw.
  - A new part, "When the stream throws", says what to do with the turn that was arriving. It has no `end`, it is not an answer, and it is left out of the history before asking again.
  - "Write a provider" asks the same four things of a provider: send nothing until read, stop when the reader leaves, obey the request's `signal`, and throw on failure without yielding an `end`.
- 6c7f01b: The schema and JSON functions are now in a file of their own inside the package. Nothing that is exported has changed, and everything is still imported from `@ai-patterns/conversation`.
  
  - `Infer`, `parse`, `isSchemaError`, `fitSchema` and `partial` use no message, part or provider, so they moved out of the file that is about a conversation.
  - What is published is now four files in `dist/`, where it was two.
- e3571d3: A vendor's own tool in a request's settings is sent whatever the request's tools are called. Where a tool of yours had the name of one, the Anthropic provider and the OpenAI provider sent yours and left the vendor's out, without a word. They no longer do: both are sent, as the request said.
  
  - **With Anthropic, such a request is now refused,** by Anthropic: "Tool names must be unique." To have yours stand in the vendor's place, take the vendor's out of the settings yourself, which is two lines the `conversation` README shows.
  - **With OpenAI, both are sent and both are taken.** Which of the two a call by that name reaches is OpenAI's to say. Run on 2026-12-05: through the Responses API it came as a call to the function, and through Chat Completions as a call to the custom tool. Give each tool a name of its own.
  - **All three providers now send the same for the same request:** the vendor's tools, then the request's. The Chat Completions provider already did.
  
  A tool of your own put among the settings' `tools` is still refused before anything is sent, with an error that says it goes in the request's `tools`.
  
  `@ai-patterns/conversation` and `@ai-patterns/provider-chat-completions` change in their READMEs alone.
- a4f6213: Make `text()` throw when the final model turn leaves pending tool calls (`pendingToolCalls(reply).length > 0`) instead of returning empty or preamble text as a final answer (#86).
