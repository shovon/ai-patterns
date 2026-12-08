# @ai-patterns/agent

A model, its instructions and its tools as one provider, for [`@ai-patterns/conversation`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md).

An agent is a model that is asked again and again, with its tool calls answered in between, until it asks for nothing more. `agent` makes one, and what it gives back is a provider. So an agent is asked, read and handed on exactly as a model is.

```sh
npm install @ai-patterns/conversation @ai-patterns/agent
```

```ts
import { text, textPart, user } from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";

const capitals: Record<string, string> = { Peru: "Lima", France: "Paris" };

const lookUp = tool(
  {
    name: "look_up",
    description: "The capital of a country.",
    schema: {
      type: "object",
      properties: { country: { type: "string" } },
      required: ["country"],
    },
  },
  async ({ country }) => [textPart(capitals[country] ?? "not known")],
);

const researcher = agent(model, [textPart("You are a researcher.")], [lookUp]);

const said = await text(
  researcher({ messages: [user(textPart("What is the capital of Peru?"))] }),
);
```

- **`model` is any provider.** Anthropic's, one of your own, or another agent.
- **It keeps nothing.** All an agent knows is in the request it is given. The history is yours.
- **It knows no vendor.** A provider's settings go on each request, as they do for the model, and reach it untouched.
- **It has no options.** [What it decides](#what-it-decides) lists every rule it has, and [the loop](#the-loop) is how to have another.

## Ask it, read it, ask it again

It is a provider, so everything that reads a model's stream reads an agent's.

```ts
import { append, type AnyMessage } from "@ai-patterns/conversation";

let history: readonly AnyMessage[] = [
  user(textPart("What is the capital of Peru?")),
];

for await (const chunk of researcher({ messages: history })) {
  // Show `chunk` here: a piece of text, a call, a result.
  history = append(history, chunk);
}
// The question, the model's call, the result, the model's answer.

history = [...history, user(textPart("And of France?"))];
for await (const chunk of researcher({ messages: history })) {
  history = append(history, chunk);
}
```

- Its stream is everything that happened, in order: each chunk of each of the model's turns, and each tool result.
- Asked again with a longer history, it carries on. Nothing was kept inside it in between.
- It begins from whatever the history is waiting on. A history that was stored with calls still waiting is carried on from: see [what holds](#what-holds).

## A tool

A tool is written whole: what the model is told of it, and what runs a call to it, side by side.

```ts
const weather = tool(
  {
    name: "get_weather",
    description: "The weather in a city right now.",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
  async ({ city }, signal) => {
    const response = await fetch(`https://weather.example/${city}`, { signal });
    return [textPart(await response.text())];
  },
);
```

- **The first argument is a `ToolSpec`**, as `@ai-patterns/conversation` has it. It needs no `as const` here.
- **The second is its runner.** Its input is typed from the schema, and is read by the schema before the runner is given it. It gives back a promise of what `toolResult` takes: text and file parts, in order.
- **A runner that throws** gives the model a failure to read, and the agent goes on.
- **The request's `signal`** is the runner's second argument, to cancel what it has started.
- **`Tool<S>`** is the type of what `tool` gives back: `{ spec, run }`, and nothing more.

The two halves stay separate values underneath. For a loop of your own, `specsOf` gives the list a request is sent, and `runnersOf` gives the table of what runs each, as [`Runs`](https://github.com/shovon/ai-patterns/blob/main/packages/conversation/README.md#change-the-loop) describes it:

```ts
import { runnersOf, specsOf } from "@ai-patterns/agent";

const tools = [lookUp, weather] as const;

const specs = specsOf(tools); // what the model is told
const runners = runnersOf(tools); // runners.look_up, runners.get_weather
```

## What a request adds

An agent is asked with the same request a model is. What the request says is added to the agent's own.

```ts
researcher({
  messages,
  system: [textPart("Answer in French.")],
  tools: [askAPerson],
});
// The model is sent: "You are a researcher.", a blank line, "Answer in French.",
// and the tools look_up and ask_a_person.
```

- **Its instructions go after the agent's**, with a blank line between. `joined` is the function that does it: `joined(first, second)` gives the two as one, and where either says nothing it gives the other back as it was.
- **Its tools go after the agent's.** The agent has no runner for them. A call to one is left waiting, for whoever asked to answer.
- **Every other field goes to the model as it is**: `settings`, `shape`, `signal`.

So an agent around an agent is the way to add to one, and an agent with nothing of its own is the model:

```ts
const inFrench = agent(researcher, [textPart("Answer in French.")], []);
```

### Ask a person first

A tool with no runner is how an agent asks a person something, or waits to be allowed. Give it on the request. The agent stops when the model calls it, and carries on once the call is answered:

```ts
import { pendingToolCalls, toolResult, type ToolSpec } from "@ai-patterns/conversation";

const askAPerson = {
  name: "ask_a_person",
  description: "Ask the person a question.",
  schema: {
    type: "object",
    properties: { question: { type: "string" } },
    required: ["question"],
  },
} as const satisfies ToolSpec;

let talk: readonly AnyMessage[] = [user(textPart("What is the capital?"))];
for await (const chunk of researcher({ messages: talk, tools: [askAPerson] })) {
  talk = append(talk, chunk);
}

// The agent stopped, and the call is waiting.
for (const call of pendingToolCalls(talk)) {
  talk = append(talk, toolResult(call, [textPart("Peru")]));
}

// Asked again with the answer in, it goes on from there.
for await (const chunk of researcher({ messages: talk, tools: [askAPerson] })) {
  talk = append(talk, chunk);
}
```

## What it decides

| | What `agent` does |
|---|---|
| The calls of one turn | Answered at once |
| How many turns | No limit |
| A paused turn | Sent back as it is |
| A runner that throws | A failure the model reads, and the loop goes on |
| A mistake in a schema, or a cancelled request | Thrown, not told to the model |
| A call with no runner here | Left waiting for whoever asked |
| The request's `system` | Kept, and added after the agent's, with a blank line between |
| The request's `tools` | Kept, and added after the agent's |
| One name on two of its own tools | Refused: `agent` throws when it is made |
| One name on a tool of its own and on one of the request's | Refused: its stream throws at the first read, before the model is asked |
| Every other field of the request | Passed to the model as it is |

There is no option for any of them. A different rule is a copy of `agent`'s body with a line changed, and everything the body calls is exported:

```ts
import { answering, joined, looping, runnersOf, specsOf } from "@ai-patterns/agent";

const specs = specsOf(tools);
const loop = looping(model, answering(specs, runnersOf(tools)));

const mine: typeof model = (request) =>
  loop({
    ...request,
    system: joined(system, request.system),
    tools: [...specs, ...(request.tools ?? [])],
  });
```

That is `agent`, without its two checks of the tools' names. Four rules need no copy at all, and [Around an agent](https://shovon.github.io/ai-patterns/patterns/around-an-agent) shows these and more, each as a function of a few lines:

- **Watching it** is a function around a provider: `traced`, in [`@ai-patterns/observer`](https://github.com/shovon/ai-patterns/blob/main/packages/observer/README.md#trace-a-provider). [Tracing](https://shovon.github.io/ai-patterns/patterns/tracing) shows it whole.
- **A limit on turns** is a function around it too: one that stops reading after so many turns have ended. Asked again later, the agent carries on from where it was stopped.
- **Asking before a call runs** is [a tool with no runner](#ask-a-person-first).
- **Answering the calls of a turn one at a time** is a function around each runner: one that waits for the runner before it to finish. The loop still starts them together, and they run in the order the model made the calls.

## The loop

`looping` is the loop itself, as a function from a provider to a provider. `agent` is built on it, and so can anything else be.

```ts
import { looping, type Answer } from "@ai-patterns/agent";

const answer: Answer = (call) =>
  call.name === "now"
    ? toolResult(call, [textPart(new Date().toISOString())])
    : undefined;

const withAClock = looping(model, answer);
```

- **`Answer`** is what answers a call: it gives the call's result, or nothing when the call is not its own. A call with no answer is left waiting.
- **`looping(model, answer)`** asks `model`, answers the calls of its turn all at once, and asks again, until no call of its own is waiting. It adds nothing to the request: no instructions and no tools.
- **`answering(specs, runners)`** is the `Answer` that `agent` uses. It finds a call's tool by name, reads the input with the tool's schema, and gives it to the tool's runner.

The loop is short enough to read whole, and [An agent](https://shovon.github.io/ai-patterns/patterns/an-agent) on the site shows its source. A rule that none of the above reaches is an edit to a copy of it.

## Sharing an agent

An agent made with `agent` is a closure over a model, some tools and `looping`. That is convenient where an application wires everything together, and a poor shape to export from a module meant for others to use.

Export the agent's pieces—its instructions and its tools—and let the caller put them together:

```ts
import { textPart } from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";

export const lookUpIn = (capitals: Record<string, string>) =>
  tool(
    {
      name: "look_up",
      description: "The capital of a country.",
      schema: {
        type: "object",
        properties: { country: { type: "string" } },
        required: ["country"],
      },
    },
    async ({ country }) => [textPart(capitals[country] ?? "not known")],
  );

export const researcherIn = (capitals: Record<string, string>) => ({
  system: [textPart("You are a researcher.")] as const,
  tools: [lookUpIn(capitals)] as const,
});
```

Where the application wires it up, the simple case is still one line:

```ts
const def = researcherIn(capitals);
const researcher = agent(model, def.system, def.tools);
```

And every change the caller might need stays in reach:

- **Around the model:** swapping vendors, adding a [fallback](https://shovon.github.io/ai-patterns/patterns/a-fallback) or changing what each request sends all sit around `model`, before `agent` closes over it.
- **Around a tool:** logging raw errors, asking before a call runs, serializing parallel calls or reading state right after a tool mutates it all sit around each tool's `run` (see [Around an agent](https://shovon.github.io/ai-patterns/patterns/around-an-agent)).
- **A loop of their own:** when history lives outside memory—such as a file a shell tool can edit mid-run—or when a rule belongs in the loop itself, the caller hands `def.system`, `specsOf(def.tools)` and `answering(specsOf(def.tools), runnersOf(def.tools))` to their own loop.
- **Leave the stream open:** do not call `text` inside a shared agent and return a string. `text` buffers the run and drops every tool call, reasoning piece and usage report as it goes. Let the caller read the stream—or tap it with [`@ai-patterns/observer`](https://github.com/shovon/ai-patterns/blob/main/packages/observer/README.md) before calling `text` when only the final answer is wanted.

## What holds

Four things are true of every agent, whatever its model says. Each is tested in this package.

- **A loop inside a loop is one loop with both sets of answers.** Every call gets the same result. What can differ is the order of the results in a tool message, when the outer loop's call comes first in the turn.
- **An agent inside an agent is one agent with both.** `agent(agent(model, a, [x]), b, [y])` is `agent(model, joined(a, b), [x, y])`: the model is sent the same instructions and the same tools by both, request for request, and the history comes out the same, up to that same order of results.
- **A call that is not its own passes outward as it was made.** It is left in the history with no result. An agent around this one does the same with what is not its own. So a call reaches the first agent that has a runner for it, or else the caller.
- **Stopped where it is waiting and asked again, it comes to the same end.** Fold its stream onto the history, stop once a turn has ended, with none, some or all of that turn's calls answered, and ask again with what was folded. The history comes out as it would have had it never been stopped. So a history can be stored in the middle of a run. This holds for a model that says the same of the same history.

## Limits

- **An unfinished turn is to be left out of what is sent back.** The last of those four holds between turns and between results. A turn whose stream stopped before its end is still in the folded history, as a message from the model with no `end`. Asked again with it there, the run does not come to the same end. Take that message off first.
- **A sub-agent's work is not in its caller's stream.** An agent used as a tool's runner gives its caller an answer, and nothing of the steps it took or what they cost. [`@ai-patterns/observer`](https://github.com/shovon/ai-patterns/blob/main/packages/observer/README.md) brings both into view for a reader that asks, with no agent changed, and [Watching a sub-agent](https://shovon.github.io/ai-patterns/patterns/watching-a-sub-agent) shows how.
- **A sub-agent that stops to wait has no answer.** An agent used as a tool's runner, with `text(researcher(...))`, is run to its end. If it leaves a call waiting, `text` throws, and the model that called it reads a failure. Carrying on later would need somewhere for the sub-agent's own history to live, and nothing here keeps one.
- **Every tool needs a name of its own.** Two of an agent's tools with one name are refused when the agent is made. One of its own and one of the request's are refused when it is asked, and that includes an agent around an agent, because the outer one's tools reach the inner one as the request's. An agent used as a tool of another is asked with a request of its own, so the two may share a name.
- **An agent closes over its model, its tools and its loop.** Wrapping an agent that has already been made sees only what comes out of its stream: it cannot wrap individual tool runs or replace what the model is sent on subsequent turns inside one call (such as mid-run edits to a history kept on disc). Export the instructions and tools when the caller needs those hooks: see [Sharing an agent](#sharing-an-agent).
