// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
// #region pipeline
import { text, textPart, user } from "@ai-patterns/conversation";
import { lastAsked, standIn, type Model } from "./stand-ins.ts";

/** Two providers as one: the second is asked what the first answers. */
const pipeline =
  (first: Model, second: Model): Model =>
  async function* ({ signal, ...request }) {
    const answer = await text(first({ ...request, signal }));
    yield* second({ messages: [user(textPart(answer))], signal });
  };
// #endregion pipeline

// #region ask
// Three stand-ins. Each says something about what it was asked.
const writer = standIn(() => [textPart("it is lima")]);
const checker = standIn((asked) => [textPart(`${lastAsked(asked)}, in peru`)]);
const editor = standIn((asked) => [textPart(`${lastAsked(asked)}.`)]);

const two = pipeline(writer, editor);
const question = { messages: [user(textPart("What is the capital of Peru?"))] };

assert.equal(await text(two(question)), "it is lima.");
// #endregion ask

// #region many
// A pipeline is a provider, so it can be a stage of another.
const three = [writer, checker, editor].reduce(pipeline);

assert.equal(await text(three(question)), "it is lima, in peru.");
// #endregion many

// However the stages are paired, the answer is the same.
const paired = pipeline(writer, pipeline(checker, editor));
assert.equal(await text(paired(question)), await text(three(question)));

// A stage that does not end on an answer stops the pipeline.
const cut: Model = async function* () {
  yield textPart("it is");
  yield { type: "end", reason: "length" };
};
await assert.rejects(text(pipeline(cut, editor)(question)), /stopped early/);
