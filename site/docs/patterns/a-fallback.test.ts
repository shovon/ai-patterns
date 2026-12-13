// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Part, Takes } from "@ai-patterns/conversation";
import { traced } from "@ai-patterns/observer";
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

// #region retry
const retrying =
  <R extends { signal?: AbortSignal }, Out extends Part>(
    provider: Takes<R, Out>,
    attempts: number,
    delayMs: (attempt: number) => number,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 1; ; attempt++) {
      let yielded = false;
      try {
        for await (const chunk of provider(request)) {
          yielded = true;
          yield chunk;
        }
        return;
      } catch (error) {
        if (yielded || attempt >= attempts || request.signal?.aborted) {
          throw error;
        }
        await delay(delayMs(attempt), undefined, { signal: request.signal });
      }
    }
  };

// Wrap `traced()` inside `retrying()` (with SDK `maxRetries: 0`) so every
// failed attempt and final success is recorded.
const events: string[] = [];
let flakyCalls = 0;
const flaky: Model = async function* (request) {
  flakyCalls++;
  if (flakyCalls === 1) throw new Error("429 rate limited");
  yield* steady(request);
};

const resilient = retrying(
  traced(flaky, (seen) => {
    if (seen.type === "failed" || seen.type === "finished") events.push(seen.type);
  }),
  3,
  (attempt) => attempt * 10,
);

assert.equal(await text(resilient(question)), "It is Lima.");
assert.deepEqual(events, ["failed", "finished"]);
// #endregion retry

// Mid-stream failures are never retried.
let halfwayCalls = 0;
const flakyMidStream: Model = async function* () {
  halfwayCalls++;
  yield textPart("It is");
  throw new Error("the line dropped");
};
await assert.rejects(
  text(retrying(flakyMidStream, 3, () => 1)(question)),
  /line dropped/,
);
assert.equal(halfwayCalls, 1);

// Exhausting attempts rethrows the final error.
let downCalls = 0;
const alwaysDown: Model = async function* () {
  downCalls++;
  throw new Error("503 unavailable");
};
await assert.rejects(
  text(retrying(alwaysDown, 2, () => 1)(question)),
  /503 unavailable/,
);
assert.equal(downCalls, 2);

// Aborting during backoff cancels immediately without another attempt.
const abortDuringWait = new AbortController();
let abortedCalls = 0;
const abortable: Model = async function* () {
  abortedCalls++;
  setTimeout(() => abortDuringWait.abort(), 5);
  throw new Error("429 rate limited");
};
await assert.rejects(
  text(retrying(abortable, 3, () => 1_000)({ ...question, signal: abortDuringWait.signal })),
  { name: "AbortError" },
);
assert.equal(abortedCalls, 1);
