# @ai-patterns/conversation

## 0.3.0

### Minor Changes

- d1e5762: A source now supports all the text directly before it, not only the one text part before it. So how text is cut into parts never changes what a history means: text parts one after another mean the same as one part with their texts joined.
  
  - New: `supported(content, at)` reads the text a source supports, for the source at place `at` in a turn's content. However that text is cut into parts, it gives the same answer.
  - `span` counts back across every text part in a row before the source. With no `span`, a `span` of 0 or one longer than the text, a source supports all of that text.
  - Sources in a row share the text, each by its own `span`. Text after a source belongs to the sources after it.
  
  What may break: code of your own that read a source's text from the one part before it. It gave a different answer when two text parts sat in a row, which a reply folded by `append` or `collect` never has. Use `supported` in its place.
- 0f212ae: Text now goes as a part wherever it goes, and a tool's function always gives back a promise. Four places took a value written two ways, and each now takes one. This breaks code that used the shorter spelling.
  
  New: `textPart`, which makes a text part from a string. It was private before.
  
  - `user` takes parts only. Write `user(textPart("Hello."))` where it was `user("Hello.")`.
  - A request's `system` is text parts in order. Write `system: [textPart("Answer in French.")]` where it was `system: "Answer in French."`.
  - `Output`, which `toolResult` takes, is text and file parts in order. Write `toolResult(call, [textPart("OK")])` where it was `toolResult(call, "OK")`.
  - A function in a `Runs` table gives back `Promise<Output>`. One with its answer already in hand is written `async`.
  
  `toolFailure` and `file` are as they were. A stored history is unchanged: a message always held parts, and still does.
  
  The Anthropic provider takes the same request, so its `system` is text parts too. What it sends to Anthropic is the same as before: instructions with no hint on them still go out as one string.
- 3593cdc: `pendingToolCalls` now leaves out a call that already has its result. Before, it looked only at the last message, so a history that ended on a tool message was waiting on nothing, even when that message answered only some of the turn's calls.
  
  - It gives the calls of a finished model turn that have no result yet. The turn is the last message, or the last but for the tool message directly after it.
  - A result counts only in that tool message, which is where a provider looks for it. So the calls it gives are the ones `answerToolCalls` would otherwise answer for you.
  - Put the results of those calls in the tool message that is already there, beside the others. "Change the loop" in the README shows how.
  - A history that ends on a model turn gives what it gave before, and the loop in the README is unchanged.
  
  What may break: code of your own that took an empty list to mean "the last message is not a finished model turn". For a history that ends on a tool message with calls still unanswered, the list is no longer empty.

### Patch Changes

- 5d773f0: `@ai-patterns/chat-completions-provider` is new: the Chat Completions form of OpenAI's API as a provider. It is the form most other vendors serve. OpenAI's SDK is yours to install.
  
  ```ts
  import OpenAI from "openai";
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { named } from "@ai-patterns/chat-completions-provider";
  
  const client = new OpenAI({ baseURL: "https://api.acme.example/v1", apiKey });
  const acme = named("acme").provider(client);
  
  await text(acme({ messages: [user(textPart("Hi."))], settings: { acme: { model: "acme-large" } } }));
  ```
  
  - A provider is always made by `named`, under the name of whoever serves the API. There is none under a name of this package's own. `named` gives `provider`, `params` and `read`.
  - Settings go on each request, under that name, and are sent as they are. The provider fills nothing in. So a turn's `end` holds usage only where the request asked for it, with `stream_options: { include_usage: true }`.
  - A call is told as it is written and then arrives whole. A call left with no result is answered on the way out. A call's id is sent as it is: what an id may be is each vendor's to say.
  - What a vendor's reply holds that the provider does not know is kept on the turn, in `details` under the name, as `unread`. It is read as nothing, and never sent back. It is kept wherever it sat in the stream: on a chunk, on the chunk's choice, or in what the choice adds.
  - Refused before anything is sent, each with an error that says why: a request with no settings under the name, one that asks for several choices, a shape or a file that needs a name and has none, and a file in a tool's result or in a model turn.
  
  Tried against OpenAI's own API, Anthropic's endpoint of this form, and Ollama. The README says what was run, and where the three differed.
  
  `@ai-patterns/conversation` is as it was. "Write a provider" in its README gains what a third provider showed was missing. `@ai-patterns/openai-provider` is as it was too: its README now points here for a vendor that serves only Chat Completions.
- ee1d561: `@ai-patterns/agent` is new: a model, its instructions and its tools as one provider.
  
  ```ts
  import { text, textPart, user } from "@ai-patterns/conversation";
  import { agent, tool } from "@ai-patterns/agent";
  
  const lookUp = tool(
    {
      name: "look_up",
      description: "The capital of a country.",
      schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );
  
  const researcher = agent(model, [textPart("You are a researcher.")], [lookUp]);
  
  await text(researcher({ messages: [user(textPart("What is the capital of Peru?"))] }));
  ```
  
  - What `agent` gives back is a provider, so an agent is asked, read and handed on as a model is, another agent included. It keeps nothing: the history is yours.
  - A tool is written whole with `tool(spec, run)`. `specsOf` and `runnersOf` give back its two halves, for a loop of your own.
  - What a request says is added to the agent's own: its instructions after the agent's, with a blank line between, and its tools after the agent's. A call to a tool of the request's is left waiting, which is how an agent asks a person something.
  - Every tool needs a name of its own. A name on two of an agent's tools throws when the agent is made, and a name on one of them and on a tool of the request's throws when the agent is asked.
  - `looping`, `answering` and `joined` are exported too. They are everything `agent` is made of, so a different rule is a copy of its few lines with one changed.
  
  `@ai-patterns/conversation` is as it was. Its README now points to this package where it says the loop and running a tool are yours to write.
- d5a58b1: `append` now adds to a whole history as it adds to a reply. It reads only the last message, so the user messages before it change nothing.
  
  - A tool result added to a history joins the tool message at its end, or begins one. So the results of the calls `pendingToolCalls` gives go in with one fold: `results.reduce(append, messages)`. "Change the loop" in the README shows it, in place of four lines of your own.
  - A tool message that a result joins keeps its `settings` and `details`. Before, `append` dropped them.
  - `append` and `appending(rule)` give back an array of your own, no longer a readonly one. A `Reply` still takes it.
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
- a5c95d8: Each package now names the documentation site as its homepage, so its page on npm links there: https://shovon.github.io/ai-patterns/. The site says what the READMEs say, a page to a subject, with a search.
- d52ba10: The README's note on `pendingToolCalls` says which turn it looks at, and links to a new page that goes through the function case by case: https://shovon.github.io/ai-patterns/a-closer-look/pending-tool-calls. Nothing in the code changed.
- 964d22f: The README's loop now reads its answer from every turn the answer was written in. No code has changed.
  
  - The ending of "The loop" printed the text of the last turn alone. Where a turn had paused on the way, the words before the pause were left out.
  - It now reads every turn of the model's since the last message that was not its own: the last turn, and the paused turns it carried on from. `text` already read a stream that way.
- acb1f88: `@ai-patterns/anthropic-provider` refuses a file in a model turn before anything is sent, with `anthropic: cannot send a file in a model turn`.
  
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

## 0.2.0

### Minor Changes

- 40ab209: What only one provider understands now sits in one of two declared fields, under the provider's name. It is no longer a bare field named after the provider.
  
  - `settings` holds what is addressed to a provider, as it already did on a request.
  - `details` holds what a provider said.
  
  Every part, every message, a tool, a shape and the `end` chunk may carry both, so a provider needs nothing added to `@ai-patterns/conversation` to use either on any of them. `ByProvider` is new in `@ai-patterns/conversation`: the type of both fields.
  
  Pieces of text, reasoning and tool input now join what they carry in the two fields as well as their text: the entries of both pieces, and for one provider the later piece's.
  
  This breaks code and stored histories that use the bare field. With Anthropic:
  
  - A hint moves from `part.anthropic` to `part.settings.anthropic`. A file's settings and a tool's settings move the same way.
  - A citation moves from `source.anthropic` to `source.details.anthropic`.
  - Anthropic's account of a response moves from `turn.anthropic` to `turn.details.anthropic`.
  
  A bare field is no longer read, and is refused by type where a part, a tool or an `end` is written out. A history stored before this change still loads and sends. Its bare fields are ignored, so its sources are no longer sent back as citations.
