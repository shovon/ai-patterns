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
import { agentLoop, tool } from "@ai-patterns/agent-loop";
import { fallback } from "@ai-patterns/fallback";
import { lastAsked, standIn, type Model } from "../patterns/stand-ins.ts";

// #region closure
const unreliable = standIn(() => {
  throw new Error("primary unavailable");
});
const overloaded = standIn(() => {
  throw new Error("backup overloaded");
});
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
const resilient = [unreliable, overloaded, steady].reduce(fallback);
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

// #region refine-until
/** Runs `initial`, then chains `refine` until `done(output)` holds or `maxIterations` runs finish. */
const refineUntil =
  (
    initial: Model,
    refine: Model,
    done: (output: string) => boolean,
    maxIterations = 3,
  ): Model =>
  async function* ({ signal, ...request }) {
    if (maxIterations < 1) {
      throw new RangeError("maxIterations must be at least 1");
    }

    const run = async (provider: Model, input: Parameters<Model>[0]) => {
      signal?.throwIfAborted();
      const chunks: Part[] = [];
      for await (const chunk of provider(input)) {
        chunks.push(chunk);
      }
      const output = await text(
        (async function* () {
          yield* chunks;
        })(),
      );
      return { chunks, output };
    };

    let current = await run(initial, { ...request, signal });
    for (let attempt = 1; attempt < maxIterations && !done(current.output); attempt += 1) {
      current = await run(refine, {
        messages: [user(textPart(current.output))],
        signal,
      });
    }
    yield* current.chunks;
  };

const draft = standIn(() => [textPart("lima")]);
const polishOnce = standIn((messages) => {
  const prev = lastAsked(messages);
  return [textPart(prev === "lima" ? "Lima" : `${prev}.`)];
});

const refined = refineUntil(
  draft,
  polishOnce,
  (output) => output.endsWith("."),
  3,
);
assert.equal(await text(refined(question)), "Lima.");
// #endregion refine-until

// Verify `refineUntil` honors `maxIterations` and `signal`, and `fallback` folds empty arrays with a pre-chunk throwing identity.
assert.equal(
  await text(refineUntil(draft, polishOnce, (output) => output.endsWith("."), 2)(question)),
  "Lima",
);
await assert.rejects(
  text(refineUntil(draft, polishOnce, () => false, 0)(question)),
  RangeError,
);
const aborted = new AbortController();
aborted.abort(new Error("cancelled"));
await assert.rejects(
  text(refined({ ...question, signal: aborted.signal })),
  /cancelled/,
);
const failEmpty: Model = async function* ({ signal }) {
  signal?.throwIfAborted();
  throw new Error("no providers configured");
};
await assert.rejects(
  text(([] as Model[]).reduce(fallback, failEmpty)(question)),
  /no providers configured/,
);
assert.equal(
  await text(([steady] as Model[]).reduce(fallback, failEmpty)(question)),
  "Lima",
);
// Left fold preserves the final provider's own error on non-aborted requests,
// whereas right-composing `failEmpty` replaces `unreliable`'s error.
await assert.rejects(
  text(([unreliable] as Model[]).reduce(fallback, failEmpty)(question)),
  /primary unavailable/,
);
await assert.rejects(
  text(fallback(unreliable, failEmpty)(question)),
  /no providers configured/,
);
// Associativity: left-associated and right-associated folds preserve operand order and match.
const stages = [steady, polish, polishOnce];
assert.equal(
  await text(stages.reduce(pipeline)(question)),
  await text(stages.reduceRight((right, left) => pipeline(left, right))(question)),
);
const backups = [unreliable, overloaded, steady];
assert.equal(
  await text(backups.reduce(fallback)(question)),
  await text(backups.reduceRight((right, left) => fallback(left, right))(question)),
);

// Verify that an `agentLoop()` nests cleanly inside a combinator too.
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
const miniAgent = agentLoop(steady, [echoTool]);
assert.equal(await text(pipeline(miniAgent, polish)(question)), "Answer: Lima.");

// #region nesting
// `fallback()` and `pipeline()` do not distribute: nesting order sets the failure boundary.
let callsToBackup = 0;
const stage1Primary = standIn(() => [textPart("draft-1")]);
const stage1Backup = standIn(() => {
  callsToBackup += 1;
  return [textPart("draft-2")];
});
const pickyStage2 = standIn((messages) => {
  if (lastAsked(messages) === "draft-1") {
    throw new Error("stage 2 rejected draft-1");
  }
  return [textPart(`accepted: ${lastAsked(messages)}`)];
});

// Per-stage failover: stage 1 succeeded with `stage1Primary`, so a stage 2 failure throws.
const perStage = pipeline(fallback(stage1Primary, stage1Backup), pickyStage2);
await assert.rejects(text(perStage(question)), /rejected draft-1/);
assert.equal(callsToBackup, 0);

// Whole-pipeline failover: because buffered `pipeline()` has not yielded yet when stage 2 throws,
// the outer `fallback()` retries from `stage1Backup`.
const wholePipeline = fallback(
  pipeline(stage1Primary, pickyStage2),
  pipeline(stage1Backup, pickyStage2),
);
assert.equal(await text(wholePipeline(question)), "accepted: draft-2");
assert.equal(callsToBackup, 1);
// #endregion nesting
