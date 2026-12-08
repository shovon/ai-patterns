// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all. Lines are kept short
// enough to be read on the page without scrolling sideways.

import assert from "node:assert/strict";
// #region agents
import {
  append,
  isText,
  isToolCall,
  text,
  textPart,
  totalUsage,
  user,
  type AnyMessage,
  type Part,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import { heard, inView, isWork, open } from "@ai-patterns/observer";
import {
  calls,
  lastAsked,
  leadModel,
  researcherModel,
  standIn,
  textIn,
  toldSince,
  type Model,
} from "./stand-ins.ts";

const capitals: Record<string, string> = {
  "the capital of Peru": "Lima",
  "the capital of France": "Paris",
};

const researcher = agent(
  researcherModel,
  [textPart("You are a researcher. Look up what you need, then answer.")],
  [
    tool(
      {
        name: "look_up",
        description: "Look a fact up.",
        schema: {
          type: "object",
          properties: { about: { type: "string" } },
          required: ["about"],
        },
      },
      async ({ about }) => [textPart(capitals[about] ?? "not known")],
    ),
  ],
);

/** A lead, for any researcher: its one tool hands a task to it. */
const leadWith = (researcher: Model) =>
  agent(
    leadModel,
    [textPart("You are the lead. Hand out what has to be found out.")],
    [
      tool(
        {
          name: "research",
          description: "Give a researcher one thing to find out.",
          schema: {
            type: "object",
            properties: { task: { type: "string" } },
            required: ["task"],
          },
        },
        async ({ task }, signal) => {
          const asked = { messages: [user(textPart(task))], signal };
          return [textPart(await text(researcher(asked)))];
        },
      ),
    ],
  );
// #endregion agents

// #region together
/** A run of the researcher is named by what it was asked. */
const named = ({ messages }: { messages: readonly AnyMessage[] }) =>
  `the researcher, on "${lastAsked(messages)}"`;

const lead = open((say) => leadWith(heard(named, researcher, say)));

const question = [user(textPart("What are the capitals of Peru and France?"))];
// #endregion together

// #region as-ever
let history: readonly AnyMessage[] = question;
for await (const chunk of lead({ messages: history })) {
  history = append(history, chunk);
}

// The lead's two calls, their results, and its answer. Nothing else.
assert.deepEqual(
  history.map((message) => message.from),
  ["user", "model", "tool", "model"],
);
assert.equal(textIn(history.at(-1)!.content), "It is Lima. It is Paris.");
// #endregion as-ever

// #region in-view
const lines: string[] = [];

let seen: readonly AnyMessage[] = question;
for await (const chunk of inView(lead)({ messages: seen })) {
  if (isWork(chunk)) {
    // What was done for the lead: looked at, and not kept.
    const { by, part } = chunk;
    if (isToolCall(part)) lines.push(`${by} calls ${part.name}`);
    if (isText(part)) lines.push(`${by} says ${part.text}`);
  } else {
    // The lead's own: folded as ever.
    seen = append(seen, chunk);
  }
}

// The lead's own history is what it was with nothing asked for.
assert.deepEqual(seen, history);

// The two researchers worked at once, so their lines are mixed together.
// Each one's own are in order, under its name.
const of = (task: string) =>
  lines.filter((line) => line.startsWith(`the researcher, on "${task}"`));
assert.deepEqual(of("What is the capital of Peru?"), [
  'the researcher, on "What is the capital of Peru?" calls look_up',
  'the researcher, on "What is the capital of Peru?" says It is Lima.',
]);
assert.deepEqual(of("What is the capital of France?"), [
  'the researcher, on "What is the capital of France?" calls look_up',
  'the researcher, on "What is the capital of France?" says It is Paris.',
]);
// #endregion in-view

// #region keep
// What each run did, under its name: a history of its own.
const runs = new Map<string, readonly AnyMessage[]>();

let own: readonly AnyMessage[] = question;
for await (const chunk of inView(lead)({ messages: own })) {
  if (isWork(chunk)) {
    const soFar = runs.get(chunk.by) ?? [];
    runs.set(chunk.by, append(soFar, chunk.part));
  } else {
    own = append(own, chunk);
  }
}

// Two runs, and each is a call, its result, and an answer.
assert.equal(runs.size, 2);
for (const work of runs.values())
  assert.deepEqual(
    work.map((message) => message.from),
    ["model", "tool", "model"],
  );

// The lead's history counts the lead's two requests alone. Each stand-in
// turn costs 5 tokens of output, and the researchers made four more.
const theirs = [...runs.values()].map((work) => totalUsage(work).output);
assert.equal(totalUsage(own).output, 10);
assert.deepEqual(theirs, [10, 10]);
// #endregion keep

// #region deeper
// A chief hands the whole question to the lead.
const chiefModel = standIn((messages) => {
  const [found] = toldSince(messages);
  return found === undefined
    ? [calls("all", "delegate", { task: lastAsked(messages) })]
    : [textPart(`Reported: ${found}`)];
});
const chiefWith = (lead: Model) =>
  agent(chiefModel, [textPart("You are the chief.")], [
    tool(
      {
        name: "delegate",
        description: "Hand the whole of it to the lead.",
        schema: {
          type: "object",
          properties: { task: { type: "string" } },
          required: ["task"],
        },
      },
      async ({ task }, signal) => {
        const asked = { messages: [user(textPart(task))], signal };
        return [textPart(await text(lead(asked)))];
      },
    ),
  ]);

const chief = open((say) => chiefWith(heard(() => "the lead", lead, say)));

// Every call that was made, with who made it, and for whom.
const made: string[] = [];
for await (const chunk of inView(chief)({ messages: question })) {
  const path: string[] = [];
  let part: Part = chunk;
  while (isWork(part)) {
    path.push(part.by);
    part = part.part;
  }
  if (isToolCall(part)) made.push([...path, `calls ${part.name}`].join(" › "));
}

assert.deepEqual(made.slice(0, 3), [
  "calls delegate",
  "the lead › calls research",
  "the lead › calls research",
]);
assert.deepEqual(made.slice(3).sort(), [
  'the lead › the researcher, on "What is the capital of France?" › calls look_up',
  'the lead › the researcher, on "What is the capital of Peru?" › calls look_up',
]);
// #endregion deeper

// It is still read as a model is.
assert.equal(
  await text(lead({ messages: question })),
  "It is Lima. It is Paris.",
);

// With nothing asked for, its stream is that of the same two with nothing
// heard, chunk for chunk.
const read = async (provider: Model) => {
  const chunks: Part[] = [];
  for await (const chunk of provider({ messages: question })) chunks.push(chunk);
  return chunks;
};
assert.deepEqual(await read(lead), await read(leadWith(researcher)));
