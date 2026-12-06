# @ai-patterns/observer

What lets you see what a provider does, for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md).

A provider is a function that takes a request and streams a reply. So seeing what one does is a function around it, and the provider is left as it was. There are two things to see with here:

- **`traced`** hands everything that happens to one provider to a function of yours.
- **`open`, `heard` and `inView`** bring what is done inside an agent's tools, such as a sub-agent's work, into the stream a reader reads.

```sh
npm install @ai-patterns/conversation @ai-patterns/observer
```

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const watched = traced(model, (seen) => {
  if (seen.type === "asked") console.log("asked");
  if (seen.type === "failed") console.log("failed", seen.error);
});

const said = await text(
  watched({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

- **Nothing that is watched knows it.** What is seen is chosen where the pieces are put together, and not inside a model, an agent or a tool.
- **What is watched is still a provider.** It is asked with the same request and read as the same stream, so it goes wherever the one inside it went.
- **Nothing is printed, and nothing is kept.** What is seen is handed to you as plain values, to show, store or drop.
- **There are no options.** [What each decides](#what-each-decides) lists every rule there is. For another rule, copy the few lines from [Tracing](https://shovon.github.io/ai-patterns/patterns/tracing) or [Watching a sub-agent](https://shovon.github.io/ai-patterns/patterns/watching-a-sub-agent), which show them whole.

It needs `@ai-patterns/conversation` and nothing else. The examples below make their agents with [`@ai-patterns/agent`](https://github.com/shovon/ai-patterns/blob/main/packages/agent/README.md), which this package does not need: a loop of your own is watched the same way.

## Trace a provider

`traced(provider, see)` is `provider`, with all that happens to it handed to `see` as it happens.

```ts
import { isEnd, isToolCall } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";

const watched = traced(model, (seen) => {
  if (seen.type === "asked")
    console.log(`asked, with ${seen.request.messages.length} messages`);
  if (seen.type === "chunk" && isToolCall(seen.chunk))
    console.log(`calls ${seen.chunk.name}`);
  if (seen.type === "chunk" && isEnd(seen.chunk))
    console.log(`${seen.chunk.reason}, ${seen.chunk.usage?.output} tokens`);
  if (seen.type === "failed") console.log(`failed, ${String(seen.error)}`);
});
```

What `see` is handed is a `Seen`, one of five kinds:

| `type` | What it holds | When |
|---|---|---|
| `asked` | `request` | Once, when the stream is first read |
| `chunk` | `chunk` | For each chunk, before the reader is shown it |
| `finished` | | The stream was read to its end |
| `failed` | `error` | The provider threw. The reader is thrown the same |
| `left` | | The reader stopped reading before the end |

- **Every run that is asked ends once,** as `finished`, `failed` or `left`, and that is the last thing seen of it. So whatever `see` opens when a run is asked, it can close: a span, a timer, a row.
- **It goes around anything that is a provider.** Around the model inside an agent, it sees each request the agent makes. Around the agent, it sees what the agent's caller does: one request in, and every turn and call that came out.
- **It decides no wording and no name.** A `see` that knows who it is watching is a closure of yours: `traced(model, noted("the researcher's model"))`.

### A provider bound to its settings

A provider's settings are often bound by a closure, so that a request carries none. A tracer put around that closure is shown the request it was given, with no `settings` in it. To see what was asked, put the tracer around the vendor's provider before it is bound:

```ts
const watched = traced(claude, see);

const opus = (request: Omit<AnthropicRequest, "settings">) =>
  watched({ ...request, settings: { model: "claude-opus-5-5", max_tokens: 64000 } });
```

It is the same closure, with one more function inside it. `opus` is still a provider, and goes wherever it went before.

## See what a sub-agent does

An agent that is a tool of another agent is out of sight. The lead's history holds what the sub-agent answered, and nothing of the steps it took or what they cost.

This brings that work into view, and changes no agent to do it. It rests on one habit: an agent is given what it hands work to.

```ts
import { append, text, textPart, user } from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import { heard, inView, isWork, open } from "@ai-patterns/observer";

/** A lead, for any researcher: its one tool hands a task to it. */
const leadWith = (researcher: typeof model) =>
  agent(model, [textPart("You are the lead.")], [
    tool(
      {
        name: "research",
        description: "Give a researcher one thing to find out.",
        schema: {
          type: "object",
          properties: { task: { type: "string" } },
          required: ["task"],
        },
      },
      async ({ task }, signal) => {
        const asked = { messages: [user(textPart(task))], signal };
        return [textPart(await text(researcher(asked)))];
      },
    ),
  ]);

// The one line that says what is to be heard.
const lead = open((say) =>
  leadWith(heard(() => "the researcher", researcher, say)),
);
```

`lead` is a provider. A reader that asks for nothing reads it as it reads any agent, and its stream is the lead's own:

```ts
const said = await text(lead({ messages: question }));
```

A reader that wants to see asks with `inView`. What was done for the lead then comes with the lead's own chunks, as it is done:

```ts
let history = question;
for await (const chunk of inView(lead)({ messages: history })) {
  if (isWork(chunk)) {
    // What was done for the lead: looked at, and not kept.
    console.log(chunk.by, chunk.part.type);
  } else {
    // The lead's own: folded as ever.
    history = append(history, chunk);
  }
}
```

The three pieces:

- **`open(make)`** is the provider that `make` gives, made behind a closure that holds `say`. Its stream is that provider's own, whether or not anybody is listening. What is said through `say` goes to whoever asked to hear, and nowhere when nobody did.
- **`heard(who, provider, say)`** is `provider`, with whatever it does said as work done by `who`. It is asked and read as `provider` is, so what it is handed to cannot tell. `who` is given each request, so a run can be named by what it was asked.
- **`inView(provider)`** is for a reader. It asks `provider` to be heard, and puts what is said into the stream it reads.

What is said is a part of its own kind, `Work`, which holds who did it and one chunk of what they did. `isWork` tells it from a provider's own parts.

```ts
type Work = { type: "work"; by: string; part: Part };
```

- **The reader keeps the two apart.** Work is looked at, and is not folded onto the history. That is the one thing a reader in view has to do, and it is theirs to get right: they asked.
- **The compiler helps where it can.** A history typed for one provider, such as `readonly AnthropicMessage[]`, does not take a `Work`. One typed for any parts at all does, and is refused later, when it is sent.
- **It nests.** An agent in view can be handed to another as the one it gives work to. Its `Work` then holds a `Work`, so the reader has the path: who did it, and for whom.
- **Its work folds as any stream does.** `append` a run's parts onto a history of that run's own, and it can be stored, shown later, or counted with `totalUsage`.

[Watching a sub-agent](https://shovon.github.io/ai-patterns/patterns/watching-a-sub-agent) has each of these as an example that is run.

## What each decides

| | `traced` | `open` | `heard` | `inView` |
|---|---|---|---|---|
| **What the provider inside is asked with** | The request as it was given | The request, without its `hear` | The request, with a `signal` and a `hear` of `heard`'s own | The request, with a `signal` and a `hear` of `inView`'s own |
| **What its reader is shown** | The provider's chunks, as they were | The provider's chunks, as they were | The provider's own chunks, and no `Work` | The provider's chunks, and each `Work` as it is said |
| **When the provider inside is made or asked** | At the first read | `make` is called at the first read, once for each request | At the first read | At the first read |
| **A failure** | Seen, then thrown as it was | Thrown as it was | Thrown as it was | Thrown as it was, after what was said before it |
| **A reader that leaves early** | Seen as `left` | The provider inside is left too | What is running inside is told to stop, and is not waited for | The same |

Three of these are worth a second look:

- **`inView` and `heard` give the provider a `signal` of their own.** It is aborted when the request's is, and when the reader leaves. What is running inside stops if it listens to it. A tool that does not is left to run to its end, for nobody.
- **A slow reader is not waited for.** What is said gathers while nobody reads.
- **What `see` throws, the reader is thrown.** `traced` calls it as it is.

## What it makes public

Two names are part of what this package promises, because code outside it has to agree on them:

- **The part `work`:** `{ type: "work", by, part }`.
- **The field `hear` of a request.** A reader in view adds it, `open` reads it, and everything in between has to pass it on. `agent` passes on what it does not read, and a provider reads the fields it knows.

## What holds

These are tested.

- **Watched and not asked to show, a provider is read as it was.** `traced(provider, see)`, `open(() => provider)` and `heard(who, provider, say)` each give `provider`'s chunks, one for one.
- **A reader in view that keeps the work out folds the same history** as a reader that did not ask.
- **Every traced run that is asked ends once,** and its end is the last thing seen of it.
- **What was said before a failure comes out before the failure.**

## Limits

- **Two runs asked the same thing share a name,** unless `who` tells them apart. Their work comes mixed, and a request has nothing that differs from one call to the next.
- **It hears providers, and not the inside of a plain tool.** How long a lookup took, and the error it threw, are seen by going around the tool: [Around an agent](https://shovon.github.io/ai-patterns/patterns/around-an-agent).
- **It rests on a field of the request.** `heard` and `inView` ask the provider inside with `hear` added. A provider that refuses a field it does not know would refuse that.
- **What is said after the provider has ended goes nowhere.**
- **A run whose stream is dropped without being read to its end or left is not seen to end.** `for await` leaves for you, on `break`, `return` and a throw. A stream read by hand has to be told, with `return()`.
- **It sees chunks, and nothing beneath them.** What was sent over the wire is not there.
