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
} from "@ai-patterns/conversation";
import { agent, tool, type Tool } from "@ai-patterns/agent";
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

const instructions = [textPart("You are a researcher.")];
const question = [user(textPart("What is the capital of Peru?"))];

const researcher = agent(researcherModel, instructions, [lookUp]);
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
  agent(inView, instructions, [lookUp])({
    messages: question,
    system: [textPart("Answer in French.")],
    tools: [askAPerson],
  }),
);

// Two requests: the question, and then the question with the call and its result.
assert.deepEqual(sent, [
  {
    messages: 1,
    system: "You are a researcher.\n\nAnswer in French.",
    tools: ["look_up", "ask_a_person"],
  },
  {
    messages: 3,
    system: "You are a researcher.\n\nAnswer in French.",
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

const history = await folded(agent(oneTurnOfTools, instructions, [lookUp]));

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
  run: async (input, signal) => {
    const run = { name: known.spec.name, input };
    try {
      const gave = await known.run(input, signal);
      see({ ...run, gave });
      return gave;
    } catch (threw) {
      see({ ...run, threw });
      throw threw;
    }
  },
});

const runs: Run[] = [];
const watchful = agent(researcherModel, instructions, [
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
  run: async (input, signal) => {
    if (!(await allow(known.spec.name, input)))
      throw new Error(`${known.spec.name} was not allowed`);
    return known.run(input, signal);
  },
});

const wary = agent(researcherModel, instructions, [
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

// A cap that is never reached changes nothing that is read.
assert.deepEqual(await folded(capped(researcher, 1000)), plain);
// Nor does a tool that is reported, or one that is allowed.
assert.deepEqual(
  await folded(
    agent(researcherModel, instructions, [
      guarded(reported(lookUp, () => {}), async () => true),
    ]),
  ),
  plain,
);
