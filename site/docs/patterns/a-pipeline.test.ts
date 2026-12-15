// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
import {
  append,
  collect,
  isEnd,
  isReasoning,
  isText,
  totalUsage,
  type Part,
  type Reply,
  type Usage,
} from "@ai-patterns/conversation";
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

// #region transparent
const addUsage = (a?: Usage, b?: Usage): Usage | undefined => {
  if (!a) return b;
  if (!b) return a;
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    ...(a.cacheRead !== undefined || b.cacheRead !== undefined
      ? { cacheRead: (a.cacheRead ?? 0) + (b.cacheRead ?? 0) }
      : {}),
    ...(a.cacheWrite !== undefined || b.cacheWrite !== undefined
      ? { cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0) }
      : {}),
    ...(a.reasoning !== undefined || b.reasoning !== undefined
      ? { reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0) }
      : {}),
  };
};

/** Two providers as one: `first`'s text streams as `reasoning`, `second` streams as the final answer. */
const transparentPipeline =
  (first: Model, second: Model): Model =>
  async function* ({ signal, ...request }) {
    let reply: Reply<Part> = [];
    let firstUsage: Usage | undefined;

    for await (const chunk of first({ ...request, signal })) {
      reply = append(reply, chunk);
      if (isReasoning(chunk)) {
        yield chunk;
      } else if (isText(chunk)) {
        yield { type: "reasoning", text: chunk.text };
      } else if (isEnd(chunk)) {
        firstUsage = addUsage(firstUsage, chunk.usage);
      }
    }

    const last = reply.at(-1);
    if (last?.from !== "model") {
      throw new Error("no final answer: stage 1 ended without a model turn");
    }
    if (last.end !== "stop") {
      throw new Error(`stage 1 stopped early: ${last.end}`);
    }

    const answer = last.content
      .filter(isText)
      .map((part) => part.text)
      .join("");
    if (answer.length > 0) {
      yield { type: "reasoning", text: "\n\n" };
    }

    for await (const chunk of second({
      messages: [user(textPart(answer))],
      signal,
    })) {
      if (isEnd(chunk)) {
        const usage = addUsage(firstUsage, chunk.usage);
        yield usage ? { ...chunk, usage } : chunk;
      } else {
        yield chunk;
      }
    }
  };
// #endregion transparent

// #region transparent-ask
const visible = transparentPipeline(writer, editor);

// Callers that only need the final answer use `text()` unchanged.
assert.equal(await text(visible(question)), "it is lima.");

// Callers that inspect the full reply see stage 1 as `reasoning` and summed usage.
const folded = await collect(visible(question));
assert.deepEqual(folded[0]?.content, [
  { type: "reasoning", text: "it is lima\n\n" },
  textPart("it is lima."),
]);
assert.deepEqual(totalUsage(folded), {
  input: 20,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
});

// Transparent composition stays associative across reasoning, text, and usage.
const left = transparentPipeline(transparentPipeline(writer, checker), editor);
const right = transparentPipeline(writer, transparentPipeline(checker, editor));
assert.deepEqual(await collect(left(question)), await collect(right(question)));
// #endregion transparent-ask

// Stage 1 stops early after yielding reasoning chunks.
const partialChunks: Part[] = [];
await assert.rejects(async () => {
  for await (const chunk of transparentPipeline(cut, editor)(question)) {
    partialChunks.push(chunk);
  }
}, /stopped early/);
assert.deepEqual(partialChunks, [{ type: "reasoning", text: "it is" }]);
