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
  type End,
  type Part,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import { traced } from "@ai-patterns/observer";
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

// #region watched
/** Wraps a provider with `traced()`, tagging each chunk with a per-run label. */
const watched = (
  label: (messages: readonly AnyMessage[]) => string,
  provider: Model,
  onChunk: (by: string, chunk: Part | End) => void,
): Model =>
  async function* (request) {
    const by = label(request.messages);
    const wrapped = traced(provider, (seen) => {
      if (seen.type === "chunk") onChunk(by, seen.chunk);
    });
    yield* wrapped(request);
  };
// #endregion watched

// #region steps
const question = [user(textPart("What are the capitals of Peru and France?"))];
const lines: string[] = [];

const lead = leadWith(
  watched(
    (messages) => `the researcher, on "${lastAsked(messages)}"`,
    researcher,
    (by, chunk) => {
      if (isToolCall(chunk)) lines.push(`${by} calls ${chunk.name}`);
      if (isText(chunk)) lines.push(`${by} says ${chunk.text}`);
    },
  ),
);

let history: readonly AnyMessage[] = question;
for await (const chunk of lead({ messages: history })) {
  history = append(history, chunk);
}

// The lead's stream contains only the lead's own turns and tool results.
assert.deepEqual(
  history.map((message) => message.from),
  ["user", "model", "tool", "model"],
);
assert.equal(textIn(history.at(-1)!.content), "It is Lima. It is Paris.");

// Both concurrent researcher runs reported their steps out-of-band.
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
// #endregion steps

// #region keep
// Fold each sub-agent run into its own history keyed by run label.
const runs = new Map<string, readonly AnyMessage[]>();

const trackedLead = leadWith(
  watched(
    (messages) => `the researcher, on "${lastAsked(messages)}"`,
    researcher,
    (by, chunk) => {
      const soFar = runs.get(by) ?? [];
      runs.set(by, append(soFar, chunk));
    },
  ),
);

let own: readonly AnyMessage[] = question;
for await (const chunk of trackedLead({ messages: own })) {
  own = append(own, chunk);
}

// Two runs, each with a model tool call, tool result, and final answer.
assert.equal(runs.size, 2);
for (const work of runs.values())
  assert.deepEqual(
    work.map((message) => message.from),
    ["model", "tool", "model"],
  );

// The lead's history counts only the lead's 10 output tokens; each researcher
// run adds another 10 output tokens.
const theirs = [...runs.values()].map((work) => totalUsage(work).output);
assert.equal(totalUsage(own).output, 10);
assert.deepEqual(theirs, [10, 10]);
// #endregion keep

// #region deeper
// Multi-level delegation: wrap each level with the same `watched` helper.
const chiefModel = standIn((messages) => {
  const [found] = toldSince(messages);
  return found === undefined
    ? [calls("all", "delegate", { task: lastAsked(messages) })]
    : [textPart(`Reported: ${found}`)];
});
const chiefWith = (subLead: Model) =>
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
        return [textPart(await text(subLead(asked)))];
      },
    ),
  ]);

const made: string[] = [];
const recordCall = (by: string, chunk: Part | End) => {
  if (isToolCall(chunk)) made.push(`${by} calls ${chunk.name}`);
};

const deepResearcher = watched(
  (messages) => `researcher (${lastAsked(messages)})`,
  researcher,
  recordCall,
);
const deepLead = watched(() => "lead", leadWith(deepResearcher), recordCall);
const chief = watched(() => "chief", chiefWith(deepLead), recordCall);

assert.equal(
  await text(chief({ messages: question })),
  "Reported: It is Lima. It is Paris.",
);
assert.deepEqual(made.slice(0, 3), [
  "chief calls delegate",
  "lead calls research",
  "lead calls research",
]);
assert.deepEqual(made.slice(3).sort(), [
  "researcher (What is the capital of France?) calls look_up",
  "researcher (What is the capital of Peru?) calls look_up",
]);
// #endregion deeper

// Without any observation wrapper, `leadWith(researcher)` streams identically.
const read = async (provider: Model) => {
  const chunks: Part[] = [];
  for await (const chunk of provider({ messages: question })) chunks.push(chunk);
  return chunks;
};
assert.deepEqual(await read(lead), await read(leadWith(researcher)));
