// Runnable examples for `decorators-and-middleware.md`. Each `#region` is
// included on the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  collect,
  isEnd,
  isReasoning,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Takes,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agent, tool, type Tool } from "@ai-patterns/agent";
import { fallback } from "@ai-patterns/fallback";
import { traced, type Seen } from "@ai-patterns/observer";
import { researcherModel, standIn, type Model } from "../patterns/stand-ins.ts";

// #region adapters
/** Input adapter: forwards at most the last `limit` messages to `provider`. */
const lastMessages =
  <R extends { messages: readonly AnyMessage[] }, Out extends Part>(
    provider: Takes<R, Out>,
    limit: number,
  ): Takes<R, Out> =>
  (request) =>
    provider({ ...request, messages: request.messages.slice(-limit) });

/** Output adapter: removes `reasoning` parts from `provider`'s stream. */
const withoutReasoning =
  <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
  async function* (request) {
    for await (const chunk of provider(request)) {
      if (!isReasoning(chunk)) yield chunk;
    }
  };

const seenCounts: number[] = [];
const verboseModel: Model = async function* ({ messages }) {
  seenCounts.push(messages.length);
  yield { type: "reasoning", text: "checking memory" };
  yield textPart("Lima");
  yield { type: "end", reason: "stop" };
};

const adapted = withoutReasoning(lastMessages(verboseModel, 2));
const history: AnyMessage[] = [
  user(textPart("turn 1")),
  user(textPart("turn 2")),
  user(textPart("turn 3")),
];

const reply = await collect(adapted({ messages: history }));
assert.deepEqual(seenCounts, [2]);
assert.deepEqual(
  reply.flatMap((message) => message.content.map((part) => part.type)),
  ["text"],
);
// #endregion adapters

// #region onion
type Middleware<R, Out extends Part> = (
  request: R,
  next: Takes<R, Out>,
) => AsyncIterable<Out | End>;

/** Composes onion middlewares around `base` from outermost (first) to innermost (last). */
const withMiddleware = <R, Out extends Part>(
  base: Takes<R, Out>,
  ...middlewares: readonly Middleware<R, Out>[]
): Takes<R, Out> =>
  middlewares.reduceRight<Takes<R, Out>>(
    (next, wrap) => (request) => wrap(request, next),
    base,
  );

const events: string[] = [];

const timing: Middleware<{ messages: readonly AnyMessage[] }, Part> =
  async function* (request, next) {
    events.push("timing:before");
    yield* next(request);
    events.push("timing:after");
  };

const tagSystem: Middleware<
  { messages: readonly AnyMessage[]; system?: readonly Part[] },
  Part
> = async function* (request, next) {
  events.push("tag:before");
  yield* next({
    ...request,
    system: [...(request.system ?? []), textPart("Be brief.")],
  });
  events.push("tag:after");
};

const echo = standIn(() => [textPart("ok")]);
const wrapped = withMiddleware(echo, timing, tagSystem);

assert.equal(await text(wrapped({ messages: [user(textPart("hi"))] })), "ok");
assert.deepEqual(events, [
  "timing:before",
  "tag:before",
  "tag:after",
  "timing:after",
]);
// #endregion onion

// #region pipe-order
type Wrap<R, Out extends Part> = (provider: Takes<R, Out>) => Takes<R, Out>;

/** Applies decorators left-to-right: the first wrapper is innermost, the last is outermost. */
const pipe = <R, Out extends Part>(
  base: Takes<R, Out>,
  ...wraps: readonly Wrap<R, Out>[]
): Takes<R, Out> => wraps.reduce((current, wrap) => wrap(current), base);

const down: Model = async function* () {
  throw new Error("503 overloaded");
};
const backup = standIn(() => [textPart("It is Lima.")]);
const question = { messages: [user(textPart("What is the capital of Peru?"))] };

// Trace INSIDE fallback: observes the primary's failure.
const innerLog: Seen<unknown, Part>["type"][] = [];
const tracedInner = pipe(
  down,
  (p) => traced(p, (seen) => void innerLog.push(seen.type)),
  (p) => fallback(p, backup),
);
assert.equal(await text(tracedInner(question)), "It is Lima.");
assert.deepEqual(innerLog, ["asked", "failed"]);

// Trace OUTSIDE fallback: observes only the recovered stream.
const outerLog: Seen<unknown, Part>["type"][] = [];
const tracedOuter = pipe(
  down,
  (p) => fallback(p, backup),
  (p) => traced(p, (seen) => void outerLog.push(seen.type)),
);
assert.equal(await text(tracedOuter(question)), "It is Lima.");
assert.deepEqual(outerLog, ["asked", "chunk", "chunk", "finished"]);
// #endregion pipe-order

// #region paired-meter
/** Pure core: adds one turn's usage to running totals. */
const addTurn = (
  totals: { turns: number; output: number },
  output: number,
) => ({ turns: totals.turns + 1, output: totals.output + output });

/** Thin stateful decorator shell pairing a `Provider` decorator with a `Tool` decorator. */
const createTurnMeter = () => {
  let totals = { turns: 0, output: 0 };

  return {
    stats: () => ({ ...totals }),
    counting: <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
      async function* (request) {
        for await (const chunk of provider(request)) {
          if (isEnd(chunk)) {
            totals = addTurn(totals, chunk.usage?.output ?? 0);
          }
          yield chunk;
        }
      },
    annotate: <S extends ToolSpec>(known: Tool<S>): Tool<S> => ({
      ...known,
      run: async (input, signal) => [
        ...(await known.run(input, signal)),
        textPart(` [turn ${totals.turns}]`),
      ],
    }),
  };
};

const lookUp = tool(
  {
    name: "look_up",
    description: "Look up a fact.",
    schema: {
      type: "object",
      properties: { about: { type: "string" } },
      required: ["about"],
    },
  },
  async () => [textPart("Lima")],
);

const meter = createTurnMeter();
const meteredAgent = agent(
  meter.counting(researcherModel),
  [textPart("You are a researcher.")],
  [meter.annotate(lookUp)],
);

assert.equal(await text(meteredAgent(question)), "It is Lima [turn 1].");
assert.deepEqual(meter.stats(), { turns: 2, output: 10 });
// #endregion paired-meter
