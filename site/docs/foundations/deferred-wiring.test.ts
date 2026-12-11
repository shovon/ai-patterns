// Runnable examples for `deferred-wiring.md`. Each `#region` is included on
// the page and verified by `cd site && npm test`.

import assert from "node:assert/strict";
import {
  text,
  textPart,
  user,
  type AnyMessage,
  type Output,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agent, tool, type Tool } from "@ai-patterns/agent";
import { heard, inView, isWork, open, type Work } from "@ai-patterns/observer";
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

// Caller keeps both seams open before wiring `agent()`:
// 1. Wrap any tool (e.g., audit logging)
// 2. Swap or wrap the model (e.g., test stand-in or fallback)
const audited: string[] = [];
const audit = <S extends ToolSpec>(known: Tool<S>): Tool<S> => ({
  ...known,
  run: async (input, signal) => {
    audited.push(known.spec.name);
    return known.run(input, signal);
  },
});

const def = researcherIn({ "the capital of Peru": "Lima" });
const researcher = agent(
  researcherModel,
  def.system,
  def.tools.map(audit),
);

assert.equal(
  await text(
    researcher({ messages: [user(textPart("What is the capital of Peru?"))] }),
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
  const worker = agent(model, def.system, def.tools);
  return text(worker({ messages: [user(textPart(prompt))] }));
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
// `open` receives a `say` capability only when a caller asks to hear via `inView`.
const lead = open((say) => {
  const specialistDef = researcherIn({ "the capital of Peru": "Lima" });
  const specialist = agent(
    researcherModel,
    specialistDef.system,
    specialistDef.tools,
  );
  // `heard` forwards every chunk from the specialist into `say` without changing its return value.
  const watchedSpecialist = heard(() => "specialist", specialist, say);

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
    async ({ question }, signal) => [
      textPart(
        await text(
          watchedSpecialist({ messages: [user(textPart(question))], signal }),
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

  return agent(leadModel, [textPart("You coordinate specialists.")], [delegate]);
});

const question = { messages: [user(textPart("What is the capital of Peru?"))] };

// Normal caller: sees only the lead's stream; `say` is a no-op.
assert.equal(await text(lead(question)), "Lead confirmed: It is Lima.");

// Observing caller: `inView` injects `hear` and surfaces nested `Work` chunks inline.
const workEvents: Work[] = [];
for await (const chunk of inView(lead)(question)) {
  if (isWork(chunk)) workEvents.push(chunk);
}
assert.ok(workEvents.length > 0);
assert.ok(workEvents.every((event) => event.by === "specialist"));
// #endregion capability-passing
