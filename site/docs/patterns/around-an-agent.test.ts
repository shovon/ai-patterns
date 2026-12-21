// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all. Lines are kept short
// enough to be read on the page without scrolling sideways.

import assert from "node:assert/strict";
// #region agent
import {
  append,
  isEnd,
  pendingToolCalls,
  text,
  textPart,
  totalUsage,
  user,
  type AnyMessage,
  type Output,
  type Part,
  type Takes,
  type ToolSpec,
  type Usage,
} from "@ai-patterns/conversation";
import { agentLoop, tool, type Tool } from "@ai-patterns/agent-loop";
import { researcherModel, textIn, type Model } from "./stand-ins.ts";

const capitals: Record<string, string> = {
  "the capital of Peru": "Lima",
  "the capital of France": "Paris",
};

const lookUp = tool(
  {
    name: "look_up",
    description: "Look a fact up.",
    schema: {
      type: "object",
      properties: { about: { type: "string" } },
      required: ["about"],
    },
  },
  async ({ about }) => {
    const found = capitals[about];
    if (found === undefined) throw new RangeError(`nothing on ${about}`);
    return [textPart(found)];
  },
);

const question = [user(textPart("What is the capital of Peru?"))];

const researcher = agentLoop(researcherModel, [lookUp]);
// #endregion agent

// What the plain researcher comes to, for each example to be held against.
const folded = async (
  provider: Model,
  messages: readonly AnyMessage[] = question,
) => {
  let history = messages;
  for await (const chunk of provider({ messages: history })) {
    history = append(history, chunk);
  }
  return history;
};
const plain = await folded(researcher);

// #region sent
/** `model`, asked with what `change` makes of each request. */
const askedWith =
  <R, Out extends Part>(
    model: Takes<R, Out>,
    change: (request: R) => R,
  ): Takes<R, Out> =>
  (request) =>
    model(change(request));

const sent: { messages: number; system: string; tools: string[] }[] = [];

// A change that changes nothing, and looks.
const inView = askedWith(researcherModel, (request) => {
  sent.push({
    messages: request.messages.length,
    system: textIn(request.system ?? []),
    tools: (request.tools ?? []).map((known) => known.name),
  });
  return request;
});

const askAPerson = {
  name: "ask_a_person",
  description: "Ask the person a question.",
  schema: { type: "object", properties: {} },
} as const satisfies ToolSpec;

await text(
  agentLoop(inView, [lookUp])({
    messages: question,
    system: [textPart("Answer in French.")],
    tools: [askAPerson],
  }),
);

// Two requests: the question, and then the question with the call and its result.
assert.deepEqual(sent, [
  {
    messages: 1,
    system: "Answer in French.",
    tools: ["look_up", "ask_a_person"],
  },
  {
    messages: 3,
    system: "Answer in French.",
    tools: ["look_up", "ask_a_person"],
  },
]);
// #endregion sent

// #region change
const told: string[][] = [];
const seen = askedWith(researcherModel, (request) => {
  told.push((request.tools ?? []).map((known) => known.name));
  return request;
});

// Once the model has had a turn, it is told of no tools, so it has to answer.
const spoken = (messages: readonly AnyMessage[]) =>
  messages.filter((message) => message.from === "model").length;
const oneTurnOfTools = askedWith(seen, (request) =>
  spoken(request.messages) < 1 ? request : { ...request, tools: [] },
);

const history = await folded(agentLoop(oneTurnOfTools, [lookUp]));

assert.deepEqual(told, [["look_up"], []]);
// What the caller folds is as it was: only what was sent differs.
assert.deepEqual(history, plain);
// #endregion change

// #region reported
type Run = { name: string; input: unknown; gave?: Output; threw?: unknown };

/** `known`, with every run of it handed to `see` as well. */
const reported = <S extends ToolSpec>(
  known: Tool<S>,
  see: (run: Run) => void,
): Tool<S> => ({
  spec: known.spec,
  run: async (input, context) => {
    const run = { name: known.spec.name, input };
    try {
      const gave = await known.run(input, context);
      see({ ...run, gave });
      return gave;
    } catch (threw) {
      see({ ...run, threw });
      throw threw;
    }
  },
});

const runs: Run[] = [];
const watchful = agentLoop(researcherModel, [
  reported(lookUp, (run) => void runs.push(run)),
]);

await text(watchful({ messages: question }));
const lost = [user(textPart("What is the capital of Atlantis?"))];
const failed = await folded(watchful, lost);

assert.deepEqual(runs[0], {
  name: "look_up",
  input: { about: "the capital of Peru" },
  gave: [textPart("Lima")],
});

// The history holds what the model was told of the failure: its message.
const [result] = failed[2]!.from === "tool" ? failed[2]!.content : [];
assert.equal(result?.error, true);
assert.match(textIn(result!.content), /^nothing on/);
// `see` was given the error itself.
assert.ok(runs[1]!.threw instanceof RangeError);
// #endregion reported

// #region guarded
/** `known`, which runs only where `allow` says it may. */
const guarded = <S extends ToolSpec>(
  known: Tool<S>,
  allow: (name: string, input: unknown) => Promise<boolean>,
): Tool<S> => ({
  spec: known.spec,
  run: async (input, context) => {
    if (!(await allow(known.spec.name, input)))
      throw new Error(`${known.spec.name} was not allowed`);
    return known.run(input, context);
  },
});

const wary = agentLoop(researcherModel, [
  guarded(lookUp, async (_, input) => !JSON.stringify(input).includes("Peru")),
]);

// The model reads a failed call, and goes on. Here it says what it was told.
assert.equal(
  await text(wary({ messages: question })),
  "It is look_up was not allowed.",
);
// #endregion guarded

// #region capped
/** `provider`, read no further once its turns have cost `limit` tokens of output. */
const capped = (provider: Model, limit: number): Model =>
  async function* (request) {
    let spent = 0;
    for await (const chunk of provider(request)) {
      yield chunk;
      if (isEnd(chunk) && (spent += chunk.usage?.output ?? 0) >= limit) return;
    }
  };

// Each of the stand-in's turns costs 5. The first turn is the model's call.
const stopped = await folded(capped(researcher, 5));

assert.equal(totalUsage(stopped).output, 5);
assert.deepEqual(
  pendingToolCalls(stopped).map((call) => call.name),
  ["look_up"],
);

// Asked again with what was folded, it comes to the end it would have.
assert.deepEqual(await folded(researcher, stopped), plain);
// #endregion capped

// #region meter
type Price = {
  /** Dollars per 1M tokens. */
  input: number;
  cached: number;
  caching: number;
  output: number;
};

type Spent = {
  turn: number;
  context: number;
  in: number;
  cached: number;
  out: number;
  dollars: number;
};

type MeterStats = Spent & { elapsedMs: number };

const EMPTY_SPENT: Spent = {
  turn: 0,
  context: 0,
  in: 0,
  cached: 0,
  out: 0,
  dollars: 0,
};

/** Pure core: folds one turn's normalized `Usage` into cumulative spend. */
const addUsage = (
  spent: Spent,
  usage: Usage | undefined,
  price: Price,
): Spent => {
  const {
    input = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
  } = usage ?? {};
  // `Usage.input` already includes `cacheRead` and `cacheWrite`.
  const fresh = Math.max(0, input - cacheRead - cacheWrite);
  const turnDollars =
    (fresh * price.input +
      cacheRead * price.cached +
      cacheWrite * price.caching +
      output * price.output) /
    1e6;
  return {
    turn: spent.turn + 1,
    context: input,
    in: spent.in + input,
    cached: spent.cached + cacheRead,
    out: spent.out + output,
    dollars: spent.dollars + turnDollars,
  };
};

const defaultLine = (s: MeterStats) =>
  `[harness] turn ${s.turn} | context ${s.context} tokens | ` +
  `total in ${s.in} (cached ${s.cached}) out ${s.out} | ` +
  `$${s.dollars.toFixed(2)} | ${(s.elapsedMs / 60_000).toFixed(1)} min elapsed`;

/** Pairs a `Provider` counter with a `Tool` wrapper sharing per-run metrics. */
const createMeter = (
  price: Price,
  format: (stats: MeterStats) => string = defaultLine,
) => {
  const began = Date.now();
  let spent: Spent = EMPTY_SPENT;

  const stats = (): MeterStats => ({ ...spent, elapsedMs: Date.now() - began });
  const line = () => format(stats());

  return {
    stats,
    line,

    counting: <R, Out extends Part>(provider: Takes<R, Out>): Takes<R, Out> =>
      async function* (request) {
        for await (const chunk of provider(request)) {
          if (isEnd(chunk)) spent = addUsage(spent, chunk.usage, price);
          yield chunk;
        }
      },

    wrap: <S extends ToolSpec>(known: Tool<S>): Tool<S> => ({
      spec: known.spec,
      run: async (input, context) => {
        context?.signal?.throwIfAborted();
        try {
          const out = await known.run(input, context);
          return [...out, textPart(`\n${line()}`)];
        } catch (err) {
          context?.signal?.throwIfAborted();
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`${msg}\n${line()}`, { cause: err });
        }
      },
    }),
  };
};

// Zero loop changes: wire `counting` on `model` and `wrap` on each tool.
const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 });
const metered = agentLoop(meter.counting(researcherModel), [
  meter.wrap(lookUp),
]);

const meteredHistory = await folded(metered);
const [meteredResult] =
  meteredHistory[2]?.from === "tool" ? meteredHistory[2].content : [];
assert.match(
  textIn(meteredResult!.content),
  /^Lima\n\[harness\] turn 1 \| context 10 tokens \| total in 10 \(cached 0\) out 5/,
);
assert.equal(meter.stats().turn, 2);
// #endregion meter

// Verify inclusive cache math (`input` includes `cacheRead` and `cacheWrite`).
{
  const price: Price = { input: 4, cached: 0.2, caching: 5, output: 20 };
  const s1 = addUsage(
    EMPTY_SPENT,
    { input: 1000, output: 200, cacheRead: 600, cacheWrite: 100 },
    price,
  );
  // fresh = 1000 - 600 - 100 = 300 -> (300*4 + 600*0.2 + 100*5 + 200*20) / 1e6 = 0.00582
  assert.equal(s1.turn, 1);
  assert.equal(s1.context, 1000);
  assert.equal(s1.in, 1000);
  assert.equal(s1.cached, 600);
  assert.equal(s1.out, 200);
  assert.ok(Math.abs(s1.dollars - 0.00582) < 1e-12);

  // Clamps fresh tokens at 0 if a provider reports cacheRead + cacheWrite > input.
  const s2 = addUsage(
    EMPTY_SPENT,
    { input: 100, output: 10, cacheRead: 120, cacheWrite: 50 },
    price,
  );
  assert.ok(Math.abs(s2.dollars - (120 * 0.2 + 50 * 5 + 10 * 20) / 1e6) < 1e-12);

  // Undefined usage still counts the turn cleanly with zero NaN drift.
  const s3 = addUsage(EMPTY_SPENT, undefined, price);
  assert.deepEqual(s3, { ...EMPTY_SPENT, turn: 1 });
}

// Verify thrown tool errors get the meter footer, `reported` inside `wrap` sees raw errors,
// custom `format` works, and the underlying tool stays unmodified.
{
  const errRuns: Run[] = [];
  const errMeter = createMeter(
    { input: 4, cached: 0.2, caching: 5, output: 20 },
    (s) => `[m] t=${s.turn} ctx=${s.context}`,
  );
  const meteredErr = agentLoop(errMeter.counting(researcherModel), [
    errMeter.wrap(reported(lookUp, (run) => void errRuns.push(run))),
  ]);
  const failedMetered = await folded(meteredErr, lost);
  const [errResult] =
    failedMetered[2]?.from === "tool" ? failedMetered[2].content : [];
  assert.equal(errResult?.error, true);
  assert.equal(
    textIn(errResult!.content),
    "nothing on What is the capital of Atlantis?\n[m] t=1 ctx=10",
  );
  assert.ok(errRuns[0]?.threw instanceof RangeError);
  assert.deepEqual(await lookUp.run({ about: "the capital of Peru" }), [
    textPart("Lima"),
  ]);
}

// Verify cancellations abort cleanly without being rewrapped with a meter footer.
{
  const abortMeter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 });
  const abortReason = new DOMException("user cancelled", "AbortError");

  // Pre-aborted signal before `known.run`.
  let ran = false;
  const slowTool = tool(
    { name: "slow", description: "Slow tool.", schema: { type: "object", properties: {} } },
    async (_input, context) => {
      ran = true;
      context.signal?.throwIfAborted();
      return [textPart("done")];
    },
  );
  const preAborted = new AbortController();
  preAborted.abort(abortReason);
  await assert.rejects(
    () => abortMeter.wrap(slowTool).run({}, { signal: preAborted.signal }),
    (err) => err === abortReason,
  );
  assert.equal(ran, false);

  // Mid-execution abort inside `known.run`.
  const midController = new AbortController();
  const midTool = tool(
    { name: "mid", description: "Aborts mid-run.", schema: { type: "object", properties: {} } },
    async (_input, context) => {
      midController.abort(abortReason);
      context.signal?.throwIfAborted();
      return [textPart("unreachable")];
    },
  );
  await assert.rejects(
    () => abortMeter.wrap(midTool).run({}, { signal: midController.signal }),
    (err) => err === abortReason,
  );
}

// A cap that is never reached changes nothing that is read.
assert.deepEqual(await folded(capped(researcher, 1000)), plain);
// Nor does a tool that is reported, or one that is allowed.
assert.deepEqual(
  await folded(
    agentLoop(researcherModel, [
      guarded(reported(lookUp, () => {}), async () => true),
    ]),
  ),
  plain,
);
