// Runnable examples for `combinators.md`. Each `#region` is included on the
// page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  text,
  textPart,
  user,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import { fallback, unlessRefused } from "@ai-patterns/fallback";
import { lastAsked, standIn, type Model } from "../patterns/stand-ins.ts";

// #region closure
const unreliable = standIn(() => {
  throw new Error("primary unavailable");
});
const cautious: Model = async function* () {
  yield textPart("I cannot answer that.");
  yield { type: "end", reason: "refusal" };
};
const steady = standIn(() => [textPart("Lima")]);
const polish = standIn((messages) => [
  textPart(`Answer: ${lastAsked(messages)}.`),
]);

const pipeline =
  (first: Model, second: Model): Model =>
  async function* ({ signal, ...request }) {
    const draft = await text(first({ ...request, signal }));
    yield* second({ messages: [user(textPart(draft))], signal });
  };

// Every combinator returns a Model, so arbitrary nesting stays a single Model.
const resilient = [unreliable, cautious, steady].reduce((first, second) =>
  fallback(unlessRefused(first, second), second),
);
const flow: Model = pipeline(resilient, polish);

// Callers consume `flow` identically to a single base model call.
const question = { messages: [user(textPart("Capital of Peru?"))] };
assert.equal(await text(flow(question)), "Answer: Lima.");
// #endregion closure

// #region race
/** Runs `providers` concurrently and yields the first buffered completion, aborting the rest. */
const fastest =
  <R extends { signal?: AbortSignal }, Out extends Part>(
    ...providers: readonly Takes<R, Out>[]
  ): Takes<R, Out> =>
  async function* (request) {
    const winner = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, winner.signal])
      : winner.signal;

    const buffer = async (provider: Takes<R, Out>) => {
      const chunks: (Out | { type: "end"; reason: "stop" | "length" | "refusal" | "pause" | "unknown" })[] = [];
      for await (const chunk of provider({ ...request, signal })) {
        chunks.push(chunk);
      }
      return chunks;
    };

    try {
      const chunks = await Promise.any(providers.map(buffer));
      winner.abort();
      yield* chunks;
    } catch (error) {
      winner.abort();
      throw error;
    }
  };

let slowAborted = false;
const slow: Model = async function* ({ signal }) {
  await new Promise<void>((_, reject) => {
    signal?.addEventListener("abort", () => {
      slowAborted = true;
      reject(signal.reason);
    });
  });
};
const quick = standIn(() => [textPart("Quick answer")]);

assert.equal(
  await text(fastest(slow, quick)(question)),
  "Quick answer",
);
assert.equal(slowAborted, true);
// #endregion race

// #region fanout
/** Asks all `workers` in parallel, then asks `judge` to synthesize their answers. */
const fanOut =
  (workers: readonly Model[], judge: Model): Model =>
  async function* ({ signal, ...request }) {
    const drafts = await Promise.all(
      workers.map((worker) => text(worker({ ...request, signal }))),
    );
    const prompt = drafts
      .map((draft, i) => `Candidate ${i + 1}: ${draft}`)
      .join("\n");
    yield* judge({ messages: [user(textPart(prompt))], signal });
  };

const workerA = standIn(() => [textPart("Lima")]);
const workerB = standIn(() => [textPart("Lima, Peru")]);
const judge = standIn((messages) => [
  textPart(`Merged -> ${lastAsked(messages).replaceAll("\n", " | ")}`),
]);

const combined = fanOut([workerA, workerB], judge);
assert.equal(
  await text(combined(question)),
  "Merged -> Candidate 1: Lima | Candidate 2: Lima, Peru",
);
// #endregion fanout

// Verify that an `agent()` nests cleanly inside a combinator too.
const echoTool = tool(
  {
    name: "echo",
    description: "Echo input.",
    schema: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    },
  },
  async ({ value }) => [textPart(value)],
);
const miniAgent = agent(steady, [textPart("Helper")], [echoTool]);
assert.equal(await text(pipeline(miniAgent, polish)(question)), "Answer: Lima.");
