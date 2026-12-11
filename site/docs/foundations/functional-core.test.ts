// Runnable examples for `functional-core.md`. Each `#region` is included on
// the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  append,
  isText,
  pendingToolCalls,
  textPart,
  toolResult,
  totalUsage,
  user,
  type AnyMessage,
  type Part,
  type ReasoningPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import { calls, standIn, textIn, type Model } from "../patterns/stand-ins.ts";

// #region pure-core
/** Pure core: decides whether a history has exceeded an output-token budget. */
const overBudget = (
  messages: readonly AnyMessage[],
  maxOutputTokens: number,
): boolean => totalUsage(messages).output >= maxOutputTokens;

/** Pure core: drops `reasoning` parts before persisting or sending history. */
const stripReasoning = (
  messages: readonly AnyMessage[],
): readonly AnyMessage[] =>
  messages.map((message) =>
    message.from === "model"
      ? {
          ...message,
          content: message.content.filter((part) => part.type !== "reasoning"),
        }
      : message,
  );

// Pure functions test directly on plain JSON arrays—no models, no I/O, no mocks.
const draft: ReasoningPart = { type: "reasoning", text: "drafting outline" };
const sampleHistory: readonly AnyMessage[] = [
  user(textPart("Explain folds.")),
  {
    from: "model",
    content: [draft, textPart("A fold reduces chunks into state.")],
    end: "stop",
    usage: { input: 20, output: 15 },
  },
];

assert.equal(overBudget(sampleHistory, 10), true);
assert.equal(overBudget(sampleHistory, 50), false);
assert.deepEqual(
  stripReasoning(sampleHistory)[1]?.content.map((part) => part.type),
  ["text"],
);
// #endregion pure-core

// #region shell
type ShellDeps = {
  model: Model;
  runTool: (call: ToolCall) => Promise<ToolResult>;
  maxOutputTokens: number;
};

/** Imperative shell: runs I/O and delegates all state logic to pure functions. */
const runLoop = async (
  initial: readonly AnyMessage[],
  { model, runTool, maxOutputTokens }: ShellDeps,
): Promise<readonly AnyMessage[]> => {
  let history = initial;

  for (;;) {
    for await (const chunk of model({ messages: stripReasoning(history) })) {
      history = append(history, chunk);
    }
    if (overBudget(history, maxOutputTokens)) break;

    const callsWaiting = pendingToolCalls(history);
    if (callsWaiting.length === 0) break;

    const results = await Promise.all(callsWaiting.map(runTool));
    for (const result of results) {
      history = append(history, result);
    }
  }

  return history;
};

// Test the entire shell deterministically using a 4-line fake model ($0 cost).
const fakeModel = standIn((messages) => {
  const hasToolReply = messages.some((message) => message.from === "tool");
  return hasToolReply
    ? [textPart("Done: 42")]
    : [calls("c1", "compute", { x: 21 })];
});

const finished = await runLoop([user(textPart("Double 21"))], {
  model: fakeModel,
  runTool: async (call) => toolResult(call, [textPart("42")]),
  maxOutputTokens: 100,
});

const finalTurn = finished.at(-1);
assert.equal(finalTurn?.from, "model");
assert.equal(
  textIn(finalTurn.content.filter(isText)),
  "Done: 42",
);
// #endregion shell

// #region immutable-fork
const foldStream = async (
  provider: Model,
  messages: readonly AnyMessage[],
): Promise<readonly AnyMessage[]> => {
  let next = messages;
  for await (const chunk of provider({ messages: next })) {
    next = append(next, chunk);
  }
  return next;
};

const concise = standIn(() => [textPart("Lima.")]);
const detailed = standIn(() => [textPart("Lima, the capital of Peru.")]);

// Because `append()` never mutates `base`, branching requires no cloning.
const base: readonly AnyMessage[] = [user(textPart("Capital of Peru?"))];
const [branchA, branchB] = await Promise.all([
  foldStream(concise, base),
  foldStream(detailed, base),
]);

assert.equal(base.length, 1);
assert.equal(
  textIn(branchA.at(-1)?.content as readonly Part[]),
  "Lima.",
);
assert.equal(
  textIn(branchB.at(-1)?.content as readonly Part[]),
  "Lima, the capital of Peru.",
);
// #endregion immutable-fork
