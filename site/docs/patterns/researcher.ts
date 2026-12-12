// The agent of the page "An agent": a researcher with one tool. The other
// pages' examples hand it around.

// #region tool
import {
  isSchemaError,
  parse,
  textPart,
  toolFailure,
  toolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { loop, type Answer } from "@ai-patterns/agent-loop";
import type { Model } from "./stand-ins.ts";

const lookUpTool = {
  name: "look_up",
  description: "Look a fact up.",
  schema: {
    type: "object",
    properties: { about: { type: "string" } },
    required: ["about"],
  },
} as const satisfies ToolSpec;

const facts: Record<string, string> = {
  "the capital of Peru": "Lima",
  "the capital of France": "Paris",
};

// The result of one call, or nothing for a call to some other tool.
const answer: Answer = (call, signal) => {
  if (call.name !== lookUpTool.name) return undefined;
  try {
    const { about } = parse(lookUpTool.schema, call.input);
    const found = facts[about];
    if (found === undefined) throw new Error(`nothing on ${about}`);
    return toolResult(call, [textPart(found)]);
  } catch (error) {
    // A mistake in the schema, or a cancelled call, is not for the model.
    if (isSchemaError(error)) throw error;
    signal?.throwIfAborted();
    return toolFailure(call, error);
  }
};
// #endregion tool

// #region researcher
/** A researcher, for any model: the loop, with its own filled in. */
export const researcherWith = (model: Model): Model => {
  const looped = loop(model, answer);
  return (request) =>
    looped({
      ...request,
      system: [
        textPart("You are a researcher. Look up what you need, then answer."),
      ],
      tools: [lookUpTool],
    });
};
// #endregion researcher
