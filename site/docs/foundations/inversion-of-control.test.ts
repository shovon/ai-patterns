// Runnable examples for `inversion-of-control.md`. Each `#region` is included
// on the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  append,
  isText,
  pendingToolCalls,
  text,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";
import { looping, type Answer } from "@ai-patterns/agent";
import { calls, lastAsked, standIn, toldSince, type Model } from "../patterns/stand-ins.ts";

// #region custom-answer
const modelWithTwoTools: Model = standIn((messages) => {
  const results = toldSince(messages);
  if (results.length === 0) {
    return [
      calls("c1", "read_note", { id: "plan" }),
      calls("c2", "delete_note", { id: "old" }),
    ];
  }
  return [textPart(`Completed: ${results.join(", ")}`)];
});

// Plug in a plain `Answer` function: run safe reads automatically,
// return `undefined` for destructive calls so the loop pauses for approval.
const answerSafeOnly: Answer = async (call) => {
  if (call.name === "read_note") {
    return toolResult(call, [textPart("read ok")]);
  }
  return undefined;
};

const cautiousAgent = looping(modelWithTwoTools, answerSafeOnly);

let history: readonly AnyMessage[] = [user(textPart("Clean up old notes."))];
for await (const chunk of cautiousAgent({ messages: history })) {
  history = append(history, chunk);
}

// `read_note` ran, while `delete_note` stays pending for the caller.
const waiting = pendingToolCalls(history);
assert.deepEqual(
  waiting.map((call) => call.name),
  ["delete_note"],
);

// Caller approves and supplies the missing ToolResult, then resumes the same loop.
history = append(history, toolResult(waiting[0]!, [textPart("deleted")]));
for await (const chunk of cautiousAgent({ messages: history })) {
  history = append(history, chunk);
}

const last = history.at(-1);
assert.equal(last?.from, "model");
assert.equal(
  last.content.filter(isText).map((part) => part.text).join(""),
  "Completed: read ok, deleted",
);
// #endregion custom-answer

// #region router-contract
/** Generic router: delegates selection to a single `pick` function. */
const routed =
  <R, Out extends Part>(
    pick: (request: R) => Takes<R, Out> | Promise<Takes<R, Out>>,
  ): Takes<R, Out> =>
  async function* (request) {
    const target = await pick(request);
    yield* target(request);
  };

const fast = standIn(() => [textPart("fast reply")]);
const deep = standIn(() => [textPart("deep analysis")]);

// Sync rule-based strategy as an arrow function—no Strategy class needed.
const byLength = routed<{ messages: readonly AnyMessage[] }, Part>((request) =>
  lastAsked(request.messages).length > 20 ? deep : fast,
);

assert.equal(
  await text(byLength({ messages: [user(textPart("Hi"))] })),
  "fast reply",
);
assert.equal(
  await text(
    byLength({
      messages: [user(textPart("Please analyze the long-term trade-offs."))],
    }),
  ),
  "deep analysis",
);
// #endregion router-contract
