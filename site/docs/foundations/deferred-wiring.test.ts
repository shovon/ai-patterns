// Runnable examples for `deferred-wiring.md`. Each `#region` is included on
// the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Output,
  type Part,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agentLoop, tool, type Tool } from "@ai-patterns/agent-loop";
import { traced } from "@ai-patterns/observer";
import {
  calls,
  lastAsked,
  researcherModel,
  standIn,
  toldSince,
  type Model,
} from "../patterns/stand-ins.ts";

// #region plain-data
/** Factory returning plain `{ system, tools }` data before closing over a model. */
const lookUpIn = (capitals: Record<string, string>) =>
  tool(
    {
      name: "look_up",
      description: "Look up a fact.",
      schema: {
        type: "object",
        properties: { about: { type: "string" } },
        required: ["about"],
      },
    },
    async ({ about }): Promise<Output> => [
      textPart(capitals[about] ?? "unknown"),
    ],
  );

const researcherIn = (capitals: Record<string, string>) => ({
  system: [textPart("You are a researcher.")] as const,
  tools: [lookUpIn(capitals)] as const,
});

// Caller keeps both seams open before wiring `agentLoop()`:
// 1. Wrap any tool (e.g., audit logging)
// 2. Swap or wrap the model (e.g., test stand-in or fallback)
const audited: string[] = [];
const audit = <S extends ToolSpec>(known: Tool<S>): Tool<S> => ({
  ...known,
  run: async (input, context) => {
    audited.push(known.spec.name);
    return known.run(input, context);
  },
});

const def = researcherIn({ "the capital of Peru": "Lima" });
const researcher = agentLoop(researcherModel, def.tools.map(audit));

assert.equal(
  await text(
    researcher({
      system: def.system,
      messages: [user(textPart("What is the capital of Peru?"))],
    }),
  ),
  "It is Lima.",
);
assert.deepEqual(audited, ["look_up"]);
// #endregion plain-data

// #region app-factory
type RunOptions = {
  model: Model;
  capitals: Record<string, string>;
  prompt: string;
};

/** Application entrypoint: takes collaborators as arguments instead of reading globals. */
const runResearch = async ({ model, capitals, prompt }: RunOptions) => {
  const def = researcherIn(capitals);
  const worker = agentLoop(model, def.tools);
  return text(worker({ system: def.system, messages: [user(textPart(prompt))] }));
};

// Deterministic $0 test: inject a fake model and in-memory data directly.
const answer = await runResearch({
  model: researcherModel,
  capitals: { "the capital of France": "Paris" },
  prompt: "What is the capital of France?",
});
assert.equal(answer, "It is Paris.");
// #endregion app-factory

// #region capability-passing
type SubAgentEvent = { by: string; chunk: Part | End };

// Accept an optional sink capability when building the lead; omit it for normal runs.
const leadWith = (onSubAgent?: (event: SubAgentEvent) => void) => {
  const specialistDef = researcherIn({ "the capital of Peru": "Lima" });
  const baseSpecialist = agentLoop(researcherModel, specialistDef.tools);
  const specialist = onSubAgent
    ? traced(baseSpecialist, (seen) => {
        if (seen.type === "chunk") onSubAgent({ by: "specialist", chunk: seen.chunk });
      })
    : baseSpecialist;

  const delegate = tool(
    {
      name: "delegate",
      description: "Delegate a lookup to the specialist.",
      schema: {
        type: "object",
        properties: { question: { type: "string" } },
        required: ["question"],
      },
    },
    async ({ question }, { signal }) => [
      textPart(
        await text(
          specialist({
            system: specialistDef.system,
            messages: [user(textPart(question))],
            signal,
          }),
        ),
      ),
    ],
  );

  const leadModel = standIn((messages: readonly AnyMessage[]) => {
    const [found] = toldSince(messages);
    return found === undefined
      ? [calls("d1", "delegate", { question: lastAsked(messages) })]
      : [textPart(`Lead confirmed: ${found}`)];
  });

  return agentLoop(leadModel, [delegate]);
};

const question = { messages: [user(textPart("What is the capital of Peru?"))] };

// Normal caller: wires no observer; reads the lead's stream directly.
assert.equal(await text(leadWith()(question)), "Lead confirmed: It is Lima.");

// Observing caller: supplies a per-request sink while the lead's stream stays pure.
const events: SubAgentEvent[] = [];
assert.equal(
  await text(leadWith((event) => events.push(event))(question)),
  "Lead confirmed: It is Lima.",
);
assert.ok(events.length > 0);
assert.ok(events.every((event) => event.by === "specialist"));
// #endregion capability-passing
