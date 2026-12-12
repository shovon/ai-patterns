// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
// #region ask
import { collect, text, textPart, user } from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";
import { standIn, type Model } from "./stand-ins.ts";

const down: Model = async function* () {
  throw new Error("overloaded");
};
const steady = standIn(() => [textPart("It is Lima.")]);

const question = { messages: [user(textPart("What is the capital of Peru?"))] };

assert.equal(await text(fallback(down, steady)(question)), "It is Lima.");

// A fallback is a provider, so it can be either half of another.
const any = [down, down, steady].reduce(fallback);

assert.equal(await text(any(question)), "It is Lima.");
// #endregion ask

// #region declined
const declines: Model = async function* () {
  yield textPart("I cannot");
  yield { type: "end", reason: "refusal" };
};

const reply = await collect(declines(question));
const last = reply.at(-1);
const resolved =
  last?.from === "model" && last.end === "refusal"
    ? await collect(steady(question))
    : reply;

assert.deepEqual(resolved, await collect(steady(question)));
// #endregion declined

// Once something has been said, a failure is the caller's to see.
const halfway: Model = async function* () {
  yield textPart("It is");
  throw new Error("the line dropped");
};
await assert.rejects(text(fallback(halfway, steady)(question)), /line dropped/);

// A request that was cancelled is not tried again elsewhere.
const cancelled = new AbortController();
cancelled.abort();
let tried = false;
const never: Model = (request) => ((tried = true), steady(request));
await assert.rejects(
  text(fallback(down, never)({ ...question, signal: cancelled.signal })),
  /overloaded/,
);
assert.equal(tried, false);
