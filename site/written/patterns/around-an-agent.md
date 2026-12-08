# Around an agent

[`agent`](/agent/) decides a good deal and takes no options. That does not close it. It takes plain functions and plain data, and gives back a plain function, so there are three places where a function of your own can go:

| Where it goes | What it is given |
|---|---|
| Around the model, inside the agent | Every request the agent makes, as it is sent |
| Around a tool | Every run of that tool: its input, and what it gave back or threw |
| Around the agent | Everything that comes out of it: every chunk of every turn, and every tool result |

Each can look, and each can change what it is given. None of them is in the library, and none needs anything from `agent`. The first two go in where the agent is made, before `agent` closes over its model and its tools: see [Sharing an agent](/agent/sharing-an-agent).

## The agent on this page

A researcher with one tool. Each example below is held against what this one does:

<<< ./around-an-agent.test.ts#agent

## Around the model: what is sent

An agent adds a request's instructions and tools to its own, and asks its model again and again with a longer history. Whoever asked the agent sees none of those requests. A function around the model sees each one:

<<< ./around-an-agent.test.ts#sent

- `askedWith` is the whole of this place: the model, asked with whatever `change` gives for each request.
- To look and change nothing, give the request back as it was.
- This is the only place the joined instructions and the whole list of tools are seen.

## Around the model: change what is sent

The same function, with a change that changes something. This one takes the tools away once the model has had a turn, so that its second turn has to be an answer:

<<< ./around-an-agent.test.ts#change

- The change is worked out from the request alone, so nothing is kept between turns.
- What the caller folds is the same. What was sent and what the history holds can differ, and that is what this place is for: a long history cut down, a part marked for caching, [a fallback](/patterns/a-fallback) for the model.

## Around a tool: what a run was

A tool is `{ spec, run }` and nothing more. So a tool with its runner inside another runner is a tool:

<<< ./around-an-agent.test.ts#reported

- **The error is the point.** The model is told the error's message, and so that is all the history holds. `see` is given the error itself, with its class and its stack.
- It goes around each tool where the agent is made. `tools.map((known) => reported(known, see))` does a whole list, at the cost of each tool's own type.
- How long a run took is two lines more: the time before, and the time after.

## Around a tool: ask first

The same place, with a question before the run:

<<< ./around-an-agent.test.ts#guarded

- A tool that was not allowed throws, so the model reads a failed call and carries on.
- The tool's code stays in the agent. That is the difference from [a tool with no runner](/agent/what-a-request-adds#ask-a-person-first), where the agent stops and whoever asked has to answer.
- Answering the calls of a turn one at a time is this place too: a runner that waits for the runner before it.

## Around the agent: stop on what is spent

What comes out of an agent is a stream, and a function around it can stop reading:

<<< ./around-an-agent.test.ts#capped

- It stops between turns, which is where a run can be [stopped and asked again](/agent/what-holds).
- A limit on turns is the same function, counting the turns that end.
- Looking at what comes out, and changing nothing, is [Tracing](/patterns/tracing). [Watching a sub-agent](/patterns/watching-a-sub-agent) is that around an agent that another agent calls, with what is seen given to a reader that asks.

## What no place reaches

| | Why |
|---|---|
| Which call a run of a tool belongs to | A runner is given the call's input, and not the call. The stream shows calls and results by their ids, and a function around a tool shows runs. Nothing joins the two |
| Anything from a tool while it runs | A runner gives back one result, at its end. It cannot add to the stream. This is also why a sub-agent's work is not in the stream of the agent that called it |
| A result that is more than its content | A failure that holds a file, or a provider's settings on the result, needs an `Answer` written by hand, for [`looping`](/agent/the-loop) |
| The two checks of tools' names | They are in `agent`'s body. An agent without them is [a copy of it](/agent/what-it-decides) |

The first three are one gap, seen three ways: a tool's code speaks to the loop through one value, given back once.
