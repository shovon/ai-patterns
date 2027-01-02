// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all, so the page cannot say
// what the function does not do. Lines are kept short enough to be read on
// the page without scrolling sideways.

import assert from "node:assert/strict";
// #region history
import {
  answerToolCalls,
  append,
  parseMessages,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type ToolCall,
} from "@ai-patterns/conversation";

const weather = (id: string, city: string): ToolCall => ({
  type: "tool_call",
  id,
  name: "get_weather",
  input: { city },
});
const toronto = weather("1", "Toronto");
const paris = weather("2", "Paris");
const lima = weather("3", "Lima");

const question = user(
  textPart("How warm is it in Toronto, Paris and Lima?"),
);

// The model's turn. It made three calls, and it ended with `stop`.
const asked: AnyMessage = {
  from: "model",
  content: [toronto, paris, lima],
  end: "stop",
};
// #endregion history

// #region waiting
const waiting: AnyMessage[] = [question, asked];

assert.deepEqual(pendingToolCalls(waiting), [toronto, paris, lima]);
// #endregion waiting

// #region some
const some = append(waiting, toolResult(paris, [textPart("18°C")]));

assert.deepEqual(
  some.map((message) => message.from),
  ["user", "model", "tool"],
);
assert.deepEqual(pendingToolCalls(some), [toronto, lima]);
// #endregion some

// #region all
const all = [
  toolResult(toronto, [textPart("4°C")]),
  toolResult(lima, [textPart("22°C")]),
].reduce(append, some);

// All three results are in one tool message. Nothing is waiting.
assert.deepEqual(
  all.map((message) => message.from),
  ["user", "model", "tool"],
);
assert.deepEqual(pendingToolCalls(all), []);
// #endregion all

// #region ended
const others = ["length", "pause", "refusal", "unknown"] as const;

for (const end of others) {
  const turn: AnyMessage = { ...asked, end };
  assert.deepEqual(pendingToolCalls([question, turn]), []);
}

// A turn with no `end` has not ended.
const arriving: AnyMessage = { from: "model", content: [toronto] };

assert.deepEqual(pendingToolCalls([question, arriving]), []);
// #endregion ended

// #region last-turn
const add: ToolCall = {
  type: "tool_call",
  id: "4",
  name: "add",
  input: { x: 2, y: 2 },
};
const next: AnyMessage = {
  from: "model",
  content: [add],
  end: "stop",
};

// The weather calls were never answered, and the talk moved on.
const dropped = [question, asked, user(textPart("Never mind."))];
const movedOn = [
  question,
  asked,
  user(textPart("What is 2 + 2?")),
  next,
];

assert.deepEqual(pendingToolCalls(dropped), []);
assert.deepEqual(pendingToolCalls(movedOn), [add]);
// #endregion last-turn

// #region second-message
const first: AnyMessage = {
  from: "tool",
  content: [toolResult(paris, [textPart("18°C")])],
};
const second: AnyMessage = {
  from: "tool",
  content: [toolResult(lima, [textPart("22°C")])],
};

// Toronto has no result, and still nothing is given.
const twice = [question, asked, first, second];

assert.deepEqual(pendingToolCalls(twice), []);
// #endregion second-message

// #region side-question
// Appending a user turn directly after unanswered tool calls fails validation.
assert.throws(() =>
  parseMessages([...waiting, user(textPart("What do these calls do?"))]),
);

const pendingApproval = (call: ToolCall) =>
  toolResult(call, [
    textPart("Pending user approval — not executed yet."),
  ]);

// Build a throwaway copy for the side question; `waiting` stays untouched.
const sideHistory = [
  ...answerToolCalls(waiting, pendingApproval),
  user(textPart("What do these calls do?")),
];

assert.deepEqual(
  parseMessages(sideHistory).map((message) => message.from),
  ["user", "model", "tool", "user"],
);
assert.deepEqual(pendingToolCalls(waiting), [toronto, paris, lima]);

// Partially answered histories also fail `parseMessages()` if followed directly
// by a user turn, while `answerToolCalls()` merges placeholders into the
// existing trailing tool turn.
assert.throws(() =>
  parseMessages([
    ...some,
    user(textPart("Why do you also need Toronto and Lima?")),
  ]),
);

const sideFromSome = [
  ...answerToolCalls(some, pendingApproval),
  user(textPart("Why do you also need Toronto and Lima?")),
];

assert.deepEqual(
  parseMessages(sideFromSome).map((message) => message.from),
  ["user", "model", "tool", "user"],
);
assert.equal(sideFromSome[2]?.from, "tool");
assert.deepEqual(
  sideFromSome[2].content.map((result) => result.id),
  ["2", "1", "3"],
);
assert.deepEqual(pendingToolCalls(some), [toronto, lima]);
// #endregion side-question

// Follow-up clarifying turns keep appending to `sideHistory` without touching `waiting`.
const sideFollowUp: AnyMessage[] = [
  ...sideHistory,
  {
    from: "model",
    content: [textPart("They look up current temperatures for all three cities.")],
    end: "stop",
  },
  user(textPart("Do they modify any files?")),
];
assert.deepEqual(
  parseMessages(sideFollowUp).map((message) => message.from),
  ["user", "model", "tool", "user", "model", "user"],
);
assert.deepEqual(pendingToolCalls(waiting), [toronto, paris, lima]);

// #region not-yours
// A call the vendor runs is a `native` part. Only that vendor's
// provider knows what is in it.
const searched = {
  type: "native",
  provider: "anthropic",
  value: {},
};
const mixed: AnyMessage = {
  from: "model",
  content: [searched, toronto],
  end: "stop",
};

assert.deepEqual(pendingToolCalls([question, mixed]), [toronto]);
// #endregion not-yours

// #region answer
const answer: AnyMessage = {
  from: "model",
  content: [textPart("Toronto 4°C, Paris 18°C, Lima 22°C.")],
  end: "stop",
};
const cutOff: AnyMessage = {
  from: "model",
  content: [textPart("Toronto is")],
  end: "length",
};

// Nothing is waiting in either history.
assert.deepEqual(pendingToolCalls([...all, answer]), []);
assert.deepEqual(pendingToolCalls([...all, cutOff]), []);

// Only one of them ends on an answer.
const answered = (history: readonly AnyMessage[]): boolean => {
  const last = history.at(-1);
  return last?.from === "model" && last.end === "stop";
};

assert.equal(answered([...all, answer]), true);
assert.equal(answered([...all, cutOff]), false);
// #endregion answer

// The rows of the page's last table that no example above shows.
const empty: AnyMessage = { from: "tool", content: [] };
const other: AnyMessage = { from: "tool", content: [toolResult(add, [textPart("4")])] };
const theirs: AnyMessage = { from: "model", content: [searched], end: "stop" };

assert.deepEqual(pendingToolCalls([]), []);
assert.deepEqual(pendingToolCalls([question]), []);
assert.deepEqual(pendingToolCalls([question, asked, empty]), [toronto, paris, lima]);
assert.deepEqual(pendingToolCalls([question, asked, other]), [toronto, paris, lima]);
assert.deepEqual(pendingToolCalls([question, theirs]), []);
