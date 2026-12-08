// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
// #region lines
import {
  isEnd,
  isToolCall,
  text,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Request,
} from "@ai-patterns/conversation";
import { traced, type Seen } from "@ai-patterns/observer";
import { researcherWith } from "./researcher.ts";
import { researcherModel, type Model } from "./stand-ins.ts";

const lines: string[] = [];

/** What is worth a line here, under a name. The wording is yours. */
const noted =
  (who: string) =>
  (seen: Seen<Request<AnyMessage>, Part>): void => {
    if (seen.type === "asked")
      lines.push(`${who}: asked, with ${seen.request.messages.length} messages`);
    if (seen.type === "failed")
      lines.push(`${who}: failed, ${String(seen.error)}`);
    if (seen.type !== "chunk") return;
    const { chunk } = seen;
    if (isToolCall(chunk)) lines.push(`${who}: calls ${chunk.name}`);
    if (isEnd(chunk))
      lines.push(`${who}: ${chunk.reason}, ${chunk.usage?.output} tokens`);
  };
// #endregion lines

// #region ask
// Around the model inside the agent, and around the agent itself.
const researcher = traced(
  researcherWith(traced(researcherModel, noted("its model"))),
  noted("researcher"),
);

const question = { messages: [user(textPart("What is the capital of Peru?"))] };
await text(researcher(question));

assert.deepEqual(lines, [
  "researcher: asked, with 1 messages",
  "its model: asked, with 1 messages",
  "its model: calls look_up",
  "researcher: calls look_up",
  "its model: stop, 5 tokens",
  "researcher: stop, 5 tokens",
  "its model: asked, with 3 messages",
  "its model: stop, 5 tokens",
  "researcher: stop, 5 tokens",
]);
// #endregion ask

// #region span
// How long each run took, and how it ended.
const spans: { ended: string; ms: number }[] = [];
const timed = () => {
  let began = 0;
  return (seen: Seen<Request<AnyMessage>, Part>): void => {
    if (seen.type === "asked") began = performance.now();
    if (seen.type === "chunk") return;
    if (seen.type !== "asked")
      spans.push({ ended: seen.type, ms: performance.now() - began });
  };
};

await text(traced(researcherWith(researcherModel), timed())(question));

// A reader that leaves after the first chunk.
for await (const _ of traced(researcherWith(researcherModel), timed())(question))
  break;

assert.deepEqual(
  spans.map((span) => span.ended),
  ["finished", "left"],
);
// #endregion span

// What comes out is what went in: tracing changes nothing that is read.
assert.equal(
  await text(traced(researcherWith(researcherModel), () => {})(question)),
  await text(researcherWith(researcherModel)(question)),
);

// A failure is seen, and still reaches whoever asked.
const down: Model = async function* () {
  throw new Error("overloaded");
};
lines.length = 0;
await assert.rejects(text(traced(down, noted("model"))(question)), /overloaded/);
assert.deepEqual(lines.at(-1), "model: failed, Error: overloaded");
