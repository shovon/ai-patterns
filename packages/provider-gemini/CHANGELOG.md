# @ai-patterns/provider-gemini

## 0.2.1

### Patch Changes

- Updated dependencies [09da703]
  - @ai-patterns/conversation@0.3.0

## 0.2.0

### Minor Changes

- 3e37240: Add coding-agent guidance and zero-discovery guardrails across all packages:
  
  - Ship version-locked `AGENTS.md` files inside every npm package tarball (`packages/*/package.json` `"files"`), including the canonical guide and focused `agents/` slices in `@ai-patterns/conversation`, plus 1-line discovery pointers in every package `README.md`.
  - Upgrade JSDoc with `@example` blocks and explicit anti-pattern warnings on core `@ai-patterns/conversation` and `@ai-patterns/agent-loop` exports so compiled `.d.ts` files guide agents automatically.
  - Make `SchemaError` messages in `@ai-patterns/conversation` self-correcting by listing the enforced JSON Schema keyword subset and recommending runner-side validation for extra constraints.

### Patch Changes

- Updated dependencies [3e37240]
  - @ai-patterns/conversation@0.2.0

## 0.1.0

### Minor Changes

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
- 18ae2af: The Gemini provider exports `joined`: a stream of Google's events and the streams it is picked up with, as one stream with no break in it. `read` refuses a stream picked up part way, and this is what puts that right. It was thirty lines in the README to copy.
  
  ```ts
  const kept = (ai: GoogleGenAI): GeminiClient => ({
    interactions: {
      create: async (body, options) =>
        joined(await ai.interactions.create(body, options), ({ id, after }) =>
          ai.interactions.get(id, { stream: true, last_event_id: after }, options),
        ),
    },
  });
  ```
  
  It differs from the README's lines in two ways:
  
  - **What Google sends again is held against what it sent before.** The README's lines counted the events given already and left out as many. Google's pages do not promise that it sends the same events again, so a stream that differs is now refused with a clear error, where it would have dropped or doubled text.
  - **The function that picks up is told what broke,** as `{ id, after, error }`, of the new type `GeminiBreak`. What it will not pick up from, it throws: a cancel, a refusal, a try too many.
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

- 0d42ee6: The Gemini provider's README says what a citation told again and again is, and what a caller can do about one.
  
  Google can cite with no tool asked for, and tells such a citation again as its passage grows: one reply held 31 tellings of two passages. The provider gives each as a source, as Google keeps each, and that does not change.
  
  - **The README's "Sources" has a part for it:** that each telling is a source, and that a source told after another, whose passage begins before that one, supports only the text since it.
  - **A few lines of the caller's own keep the last telling of each.** The README shows them.
  - **One test more** holds what the provider gives for such a reply, and the README's lines.
- 5a9feae: The Gemini provider's README says what was since tried of a stream picked up once its run is over. Nothing in the code changes.
  
  It listed a model's finished run picked up after an event with no id as not tried, and said `joined` might refuse it. It was tried three times, after a step's end, and joined rightly each time. Google sent that end again and then the answer whole, as one piece. Every piece of a model's stream had an id, so what Google sends again after a break is a step's beginning or its end, which it does not cut otherwise.
- 3b83ace: `joined` takes an event sent again with a list in another order as the same event. It held a list against a list in the order each came, and took an event's keys in whatever order.
  
  Google does not write a stream the same to the letter when it sends it again. A finished run's closing event listed the output's tokens by kind in another order than the stream had while the run was under way. `joined` never holds that event against another, since it is the last. But the same kind of list is in events it does hold, such as a step's end on Vertex AI, and a sound stream would have been refused there.
  
  A list with other things in it is still refused, and so is one with the same things a different number of times. The event given first is the one that stands.
- 990a0c6: The Gemini provider's README says what a long reply in the background is, as it was seen.
  
  It said only what Google's page says: that Google makes the further requests itself there. One such reply was since read through the provider.
  
  - **It is one interaction, and so one turn.** Where Google carries on, a second thought and a second text follow the first inside it. No turn ends as `pause`, so there is nothing to resume.
  - **Nothing comes while Google carries on,** and what was written in that time then comes in one piece.
  - **The input is counted again all the same,** so by Google's count it is no cheaper than outside the background.
  - **One test more** holds what the provider gives for such a stream. The provider itself is unchanged.
- 036c246: `resumed` changes a request so that Google carries on a turn it paused, and the Gemini provider's README says how a paused turn is carried on.
  
  Google writes a long reply across several requests, and each but the last is a turn that ends as `pause`. Where a stream ends on such a turn, sending the history back does not carry it on at Google, as the core says of a paused turn: Google carries on from a token, with the paused turn left out. The README said to give the token and no more.
  
  - **`resumed(request)` is exported.** Where the request's messages end on a paused turn of Google's, it puts the turn's token in the settings. Where Google kept the interaction it puts the turn's id there too and sends no message, and where it did not it sends the messages before the paused turns. Any other request is given back as it is.
  - **Put before the provider, it lets a loop carry a paused turn on:** `(request) => flash(resumed(request))`. The provider does none of it itself.
  - **`named(name)` gives one too,** for a provider under another name.
  - **The README has a part for it,** "A paused turn with none after it", with what was tried: one paused turn carried on, on a reply Google had kept.
- df2d389: The Gemini provider's README says that Google refuses a history that ends on a model turn, which is what a paused turn sent back as it is comes to.
  
  It said that what Google makes of such a history had not been tried. It was since sent, on two models, and refused each time: "Requests ending with a model turn are not supported." So a loop that sends a paused turn back as it is meets that error at once, and `resumed` before the provider is what has the reply carried on. Only the README changes.
- 0db7561: The Gemini provider's README says what a long run of Deep Research showed. Nothing in the code changes.
  
  - The longest stream read is now one of 587 seconds, which was not cut. The README said the longest run was three minutes. The cut Google names at 600 seconds has still not been met.
  - An agent sent nothing for up to 108 seconds at a time, and its whole answer came as one event at the end, of 58,272 characters with 330 citations after it.
  - Of that cut, the README now says the one way of its coming that `joined` does not take: an `error` event, which it gives on and `read` throws on.
- 59456fc: A reply that Google writes across several requests is read whole, as a turn for each request.
  
  Google writes at most 65,536 tokens in one request. With a higher `max_output_tokens`, on a request that is not in the background, the SDK makes further requests by itself and gives the events of all of them on one stream. The provider read the first request and left the rest: the turn ended as `pause` with the first 65,536 tokens, and nothing in the library carried it on.
  
  - **`read` goes on after a request that closes as `requires_continuation`.** That request is a turn that ends as `pause`, and the next request's events are the next turn. Each turn has its own id, its own usage and its own `details`, as Google gave them. `text` reads the answer across them.
  - **`joined` goes on too,** and a stream that ends after such a request has not broken.
  - **A stream that ends there is one paused turn,** as it was.
  
  The README has a section for it, "A reply longer than one request", with what one real reply of 130,000 tokens showed.
- 6bf185b: The Gemini provider's README says what was since tried of a stream that breaks. Nothing in the code changes.
  
  - `joined` was tried on an agent's run as it ran: two runs of Deep Research, with the connection cut before any event had an id, in the thinking, in a silence and in the answer. It was listed as not tried.
  - A stream picked up while the agent is silent stays open until its next event.
  - Google's page names a 600-second timeout on the stream, so a run longer than that is read by picking its stream up. That cut has not been met.
  - A model's finished run, asked for again, came with its events cut otherwise. The README said Google sent the same events again in every stream tried, which was true of every pick-up and not of that.
- 342b44f: `joined` ends once it has given an `error` event on, and the Gemini provider's README says what a caller can do about one.
  
  - **`joined` ends with an `error` event.** It gave the event on and then, if the stream ended after it, asked to have the stream picked up, and threw "what Google sent again is not what it sent before", since Google does not send the event again. That was the wrong reason. Read through the provider nothing changes: `read` throws for the event, as it did.
  - **An `error` event is no break,** so the function that picks up is not asked. The README says so.
  - **A few lines of the caller's own have such an event taken for a break.** The README shows them. Whether Google ever cuts a stream with an `error` event has not been seen, so `joined` does not take one for a break itself.
- 58cbded: The Gemini provider puts a source where its passage ends, when Google tells of the citation before its text. One of Google's agents tells of every citation in its answer at once, part of the way through it. Each of those sources followed the whole piece of text its passage was in, so `supported` gave the passage and everything written after it: 2,719 characters for a marker of 12, in the run that was read. The text is now cut where the passage ends, and `supported` gives the passage.
  
  - The text parts joined are the text Google sent. A turn has more text parts than it had, with the sources between them.
  - No source is put inside the passage of a citation that is still to come. One whose passage ends there waits for that passage's end.
  - A citation told of after its text is as it was: its `span` reaches to the end of the text so far.
  
  It also puts right what a citation's `end_index` is. It is the byte after the passage, and not the passage's last byte, as the README said. Two replies asked for to tell the two apart showed it, and Google's SDK says the same. No `span` was wrong for it, since a span counts from where the passage begins. A citation whose passage closed the text so far waited for the next text or the step's end, and is now told at once.
  
  In `@ai-patterns/conversation` only the README changes: the note for someone writing a provider says to cut the text where such a passage ends.
- 7ed26d5: Update the Gemini provider's README with findings from live API checks on 2026-12-07.
  
  - Corrects Google's own tools: `computer_use` emits regular `tool_call` parts (answered with regular `tool_result` parts), unlike Google's server-run tools which arrive as `native` parts.
  - Documents live results for `store: false` paused-turn resume via `resumed()`, safety blocks (`error` event with `code: "safety"` or pre-stream 400) and soft refusals, File Search, Google Maps, MCP server, retrieval, generated audio (`lyria-3-clip-preview`) and video (`gemini-omni-flash-preview`), Antigravity agent budget (`incomplete`), and Deep Research follow-up turns, collaborative planning, and Vertex AI.
- b0b1c42: Reject non-`tool_result` parts and malformed `content` entries in `"tool"` (and other) messages with named `${name}: ...` errors before sending, instead of crashing with raw `TypeError`s on edited or deserialized histories.
- 1ededa3: A tool result can name its function in its `settings` under `gemini`, for going on from a kept interaction with `previous_interaction_id`, and the README reflects what the small live checks found.
  
  Google takes a function result only with its function's name. Where the call is in the history, the provider reads the name from it. Where only the result is sent, with `previous_interaction_id`, the call is at Google and the result had no way to say its name.
  
  - **`GeminiResultHints` adds `settings: { gemini: { name } }` to a tool result.** `params` reads it when the result's call is not in the history; when the call is in the history, the call's own name stands. Every other provider ignores the entry.
  - **The README says how a cancelled run ends** (`unknown` with a key, a thrown `error` event on Vertex AI), documents URL context, and moves what was tried on 2026-12-06 off "Not tried".
- 7bc8af4: The Gemini provider's README says that the turn of a long reply in the background goes back to Google as it is.
  
  It was listed as not tried. That turn, with a thought and a text twice in it, was since sent back as a history with a next question, and Google took it: the model answered from both texts. Only the README changes.
- 0be5b0a: The Gemini provider's README says what the cut Google makes to a stream is, now that it has been met, and puts its example of a limit right. Nothing in the code changes.
  
  - **The cut came to a stream asked for again with `get`, 600 seconds after it was opened,** twice in one run of Deep Research, with events still coming. The stream ended with no closing event, and `joined` picked it up. The stream `create` gave was open 3,534 seconds and was not cut.
  - **The example of a limit on picking up was wrong for that.** It counted every pick-up and gave up after three, so it would have given up on a sound run half an hour after the first pick-up. It now counts the pick-ups that brought nothing new.
  - **Nothing in the library stops a run that goes on.** One went on for 73 minutes, past the 60 Google gives as the most, and used 5.4 million tokens. The README says a limit on time or cost is the caller's to keep.
- 3d84731: A request's settings take `automatic_continuation`, the SDK's own option for whether it carries on a reply longer than one request.
  
  The README says the settings are everything `interactions.create` takes, and the SDK's call takes this option. The type refused it, since the SDK keeps it in a type of its own beside the request's. A caller had to write a client of their own to say it, for every request through that client.
  
  - **`GeminiBody`, and so `GeminiSettings`, take the option.** Nothing changes at run time: the settings were sent as they are already, and the SDK reads the option from what it is given.
  - **With `automatic_continuation: false` the stream ends on a paused turn,** which `resumed` carries on. `resumed` keeps the settings, so that request is one request too.
  - **The README shows the setting,** in place of the client of the caller's own.
- f9cfac4: The Gemini provider's README says that the turns of a reply longer than one request go back to Google as they are.
  
  It was listed as not tried. The two turns of the one real reply were since sent back as a history, with a next question, and Google took them: the model answered from both. Only the README changes.
- Updated dependencies [5d773f0]
- Updated dependencies [bf60ed9]
- Updated dependencies [a351f9d]
- Updated dependencies [d1e5762]
- Updated dependencies [85da5bb]
- Updated dependencies [ee1d561]
- Updated dependencies [d5a58b1]
- Updated dependencies [987f301]
- Updated dependencies [cfa3496]
- Updated dependencies [ecda1d8]
- Updated dependencies [58cbded]
- Updated dependencies [a5c95d8]
- Updated dependencies [0f212ae]
- Updated dependencies [a0610fb]
- Updated dependencies [3593cdc]
- Updated dependencies [d52ba10]
- Updated dependencies [964d22f]
- Updated dependencies [acb1f88]
- Updated dependencies [230df6c]
- Updated dependencies [6c7f01b]
- Updated dependencies [885b12d]
- Updated dependencies [e3571d3]
- Updated dependencies [7b48993]
- Updated dependencies [642e8e4]
- Updated dependencies [a4f6213]
- Updated dependencies [df1590e]
  - @ai-patterns/conversation@0.1.0
