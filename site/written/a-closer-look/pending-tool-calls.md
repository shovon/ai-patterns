# What a history is waiting on

After each reply from the model, a loop has one thing to find out: is there anything for me to run? `pendingToolCalls` answers that. Give it a history, and it gives back the tool calls that are waiting for a result.

It goes by three rules:

1. **It looks at one turn:** the model's turn at the end of the history.
2. **That turn must have ended with `stop`.**
3. **A call is left out once its result is in the tool message directly after the turn.**

Where a rule is not met, it gives an empty list. So an empty list does not mean that the model has answered, and [the last part of this page](#an-empty-list-is-not-an-answer) is about telling the two apart.

Every example here is run as a test, against the library as it is.

## A history to work with

Someone asks about three cities, and the model makes three calls in one turn:

<<< ./pending-tool-calls.test.ts#history

## Calls with no result yet

The history ends on that turn, and none of its calls has a result. All three are waiting:

<<< ./pending-tool-calls.test.ts#waiting

They are given in the order the model made them.

## Answer some, and it gives the rest

`append` puts a result where it belongs. This history ends on the turn, so the first result begins a tool message:

<<< ./pending-tool-calls.test.ts#some

It can be asked again at any point, and each time it gives what is still waiting. So a history that was stored with some calls answered can be picked up where it was left.

## Answer all, and it gives none

The other two results join the tool message that is already there:

<<< ./pending-tool-calls.test.ts#all

Nothing is waiting, and nothing has been answered either. The model has not yet said a word about the weather. This history is ready to go back to it.

## Only a turn that ended with `stop`

A turn that ended any other way is waiting on nothing, whatever calls are in it:

<<< ./pending-tool-calls.test.ts#ended

| The turn's `end` | What that means | Its calls |
|---|---|---|
| `stop` | The model finished its turn. | Given, until each has a result |
| `pause` | Unfinished, and nothing is wrong. The history goes back as it is. | Not given |
| `length` | Cut off by a limit. | Not given, and never to be run |
| `refusal` | The model declined. | Not given |
| `unknown` | The provider gave a reason the library has no name for. | Not given |
| None | The turn is still arriving, or its stream threw. | Not given |

[How a turn ends](/guide/how-a-turn-ends) says more about each.

## Only the last turn

A call further back in the history that never got a result is not given:

<<< ./pending-tool-calls.test.ts#last-turn

Such a history is not broken, and it keeps what happened. But a provider sends it as it is, and some vendors refuse a call that was never answered. To have each such call given a result that says it was not run, put the provider's `cleaned` before it: [A history a vendor will not take](/guide/a-history-a-vendor-will-not-take) shows how.

## Only the tool message directly after the turn

All of a turn's results go in one tool message, directly after the turn. A second tool message is the mistake to watch for:

<<< ./pending-tool-calls.test.ts#second-message

The history ends on a tool message, so the turn is looked for directly before it. What is there is the first tool message, which is not a turn. With no turn to look at, nothing is waiting.

A provider looks for results in the same place. It does not find Lima's, and gives Toronto and Lima each a result of its own.

`append` never makes a second tool message. A result goes into the tool message at the end of the history, and begins one only when there is none. Use it, as the examples above do, and this cannot happen.

## Calls that are not yours

Some tools are run by the vendor, such as Anthropic's web search. Such a call and what came of it are in the turn as `native` parts. They are not yours to run or to answer, and they are not given:

<<< ./pending-tool-calls.test.ts#not-yours

## An empty list is not an answer

Asked at any moment, an empty list can mean any of these:

| The history ends with | What that is |
|---|---|
| A turn that ended with `stop` and made no calls | **An answer** |
| A tool message with a result for every call | Not an answer yet. The history is ready to go back to the model |
| A turn that ended with `pause` | Not an answer yet. The history goes back as it is |
| A turn that ended with `length`, `refusal` or `unknown` | Not an answer |
| A turn with no `end` | Not an answer. It is still arriving, or its stream threw |
| A message from the user, or nothing at all | Not an answer. The model has not been asked |

[The loop](/guide/the-loop) narrows these down before it asks. It asks only after a whole reply has come in, and it has already sent a paused turn back. So when its list comes back empty, the history ends on a model turn, and one question is left: did that turn end with `stop`? That is the check after the loop.

<<< ./pending-tool-calls.test.ts#answer

## Every case

| The history ends with | It gives |
|---|---|
| Nothing: the history is empty | Nothing |
| A message from the user | Nothing |
| A turn that ended with `stop` and made no calls | Nothing. This is an answer |
| A turn that ended with `stop` and called Toronto, Paris and Lima | Toronto, Paris, Lima |
| That turn, then a tool message with Paris's result | Toronto, Lima |
| That turn, then a tool message with all three results | Nothing. The history goes back to the model |
| That turn, then a tool message with no results in it | Toronto, Paris, Lima |
| That turn, then a tool message with a result for some other call | Toronto, Paris, Lima |
| That turn, then a tool message with Paris's result, then another with Lima's | Nothing, though Toronto has no result |
| A turn with calls that ended with `length`, `pause`, `refusal` or `unknown` | Nothing |
| A turn with calls that has no `end` yet | Nothing |
| A turn that ended with `stop`, whose only call is one the vendor runs | Nothing |
| An earlier turn whose calls got no result, then the user, then a turn that calls `add` | `add` |
