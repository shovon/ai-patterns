// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all.

import assert from "node:assert/strict";
// #region lead
import {
  append,
  isSchemaError,
  parse,
  text,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { loop } from "@ai-patterns/agent-loop";
import { researcherWith } from "./researcher.ts";
import {
  leadModel,
  researcherModel,
  textIn,
  type Model,
} from "./stand-ins.ts";

const researchTool = {
  name: "research",
  description: "Give a researcher one thing to find out.",
  schema: {
    type: "object",
    properties: { task: { type: "string" } },
    required: ["task"],
  },
} as const satisfies ToolSpec;

/** A lead, for any model. `researcher` is any provider at all. */
const leadWith = (model: Model, researcher: Model): Model => {
  const looped = loop(model, async (call, signal) => {
    if (call.name !== researchTool.name) return undefined;
    try {
      const { task } = parse(researchTool.schema, call.input);
      // The researcher starts from the task alone, and is run to its end.
      const asked = { messages: [user(textPart(task))], signal };
      return toolResult(call, [textPart(await text(researcher(asked)))]);
    } catch (error) {
      if (isSchemaError(error)) throw error;
      signal?.throwIfAborted();
      return toolFailure(call, error);
    }
  });
  return (request) =>
    looped({
      ...request,
      system: [
        textPart("You are the lead. Hand out what has to be found out."),
      ],
      tools: [researchTool],
    });
};
// #endregion lead

// #region ask
const lead = leadWith(leadModel, researcherWith(researcherModel));

let history: readonly AnyMessage[] = [
  user(textPart("What are the capitals of Peru and France?")),
];
for await (const chunk of lead({ messages: history })) {
  history = append(history, chunk);
}

// The lead's history holds its two calls and their two results.
assert.deepEqual(
  history.map((message) => message.from),
  ["user", "model", "tool", "model"],
);
assert.equal(
  textIn(history.at(-1)!.content),
  "It is Lima. It is Paris.",
);
// #endregion ask

// Each researcher saw its own task first, and never the lead's question.
const sent: (readonly AnyMessage[])[] = [];
const watched: Model = (request) => {
  sent.push(request.messages);
  return researcherModel(request);
};
await text(leadWith(leadModel, researcherWith(watched))({ messages: history.slice(0, 1) }));
// Two researchers, and two requests from each: a call, then an answer.
assert.equal(sent.length, 4);
for (const messages of sent)
  assert.match(JSON.stringify(messages[0]), /What is the capital of/);

// A researcher that fails does not stop the lead: the lead reads the failure.
const broken: Model = () => {
  throw new Error("the researcher is away");
};
assert.equal(
  await text(leadWith(leadModel, broken)({ messages: history.slice(0, 1) })),
  "the researcher is away the researcher is away",
);
