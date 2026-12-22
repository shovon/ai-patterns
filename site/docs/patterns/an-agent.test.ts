// The examples on the page beside this file. The page shows each one by the
// name of its `#region`, and `npm test` runs them all. Lines are kept short
// enough to be read on the page without scrolling sideways.

import assert from "node:assert/strict";
// #region ask
import {
  append,
  pendingToolCalls,
  text,
  textPart,
  toolResult,
  user,
  type AnyMessage,
} from "@ai-patterns/conversation";
import { loop } from "@ai-patterns/agent-loop";
import { researcherWith } from "./researcher.ts";
import {
  calls,
  researcherModel,
  scripted,
  textIn,
} from "./stand-ins.ts";

const researcher = researcherWith(researcherModel);

const said = await text(
  researcher({ messages: [user(textPart("What is the capital of Peru?"))] }),
);

assert.equal(said, "It is Lima.");
// #endregion ask

// #region stream
let history: readonly AnyMessage[] = [
  user(textPart("What is the capital of Peru?")),
];

for await (const chunk of researcher({ messages: history })) {
  // Show `chunk` here: a piece of text, a call, a result.
  history = append(history, chunk);
}

// The question, the model's call, the result, the model's answer.
assert.deepEqual(
  history.map((message) => message.from),
  ["user", "model", "tool", "model"],
);
// #endregion stream

// #region again
history = [...history, user(textPart("And of France?"))];

for await (const chunk of researcher({ messages: history })) {
  history = append(history, chunk);
}

// Four more messages: the second question, and three in answer to it.
assert.equal(history.length, 8);
assert.equal(textIn(history.at(-1)!.content), "It is Paris.");
// #endregion again

// #region waiting
// This model asks the person something. The agent has no such tool.
const unsure = scripted(
  [calls("1", "ask_person", { question: "Which country?" })],
  [textPart("Then it is Lima.")],
);
const careful = researcherWith(unsure);

let talk: readonly AnyMessage[] = [user(textPart("What is the capital?"))];
for await (const chunk of careful({ messages: talk })) {
  talk = append(talk, chunk);
}

// The agent stopped, and the call is waiting for whoever asked.
const [waiting] = pendingToolCalls(talk);
assert.equal(waiting?.name, "ask_person");

// Answer it, and ask again: the agent goes on from there.
talk = append(talk, toolResult(waiting!, [textPart("Peru")]));
assert.equal(await text(careful({ messages: talk })), "Then it is Lima.");
// #endregion waiting

// #region package
import { agentLoop, tool } from "@ai-patterns/agent-loop";

const capitals: Record<string, string> = {
  "the capital of Peru": "Lima",
  "the capital of France": "Paris",
};

// A tool, written whole: what the model is told, and what runs a call.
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
    if (found === undefined) throw new Error(`nothing on ${about}`);
    return [textPart(found)];
  },
);

const made = agentLoop(researcherModel, [lookUp]);

assert.equal(
  await text(
    made({
      system: [
        textPart("You are a researcher. Look up what you need, then answer."),
      ],
      messages: [user(textPart("What is the capital of Peru?"))],
    }),
  ),
  "It is Lima.",
);
// #endregion package

// #region first-answer
import { answerWith, firstAnswer, type Answer } from "@ai-patterns/agent-loop";

const clockAnswer: Answer = (call) =>
  call.name === "clock"
    ? toolResult(call, [textPart("2026-12-21T00:00:00Z")])
    : null;

const combinedAnswer = firstAnswer(answerWith([lookUp]), clockAnswer);

const mixedModel = scripted(
  [
    calls("1", "look_up", { about: "the capital of Peru" }),
    calls("2", "clock", {}),
  ],
  [textPart("Lima as of 2026-12-21.")],
);

const mixedAgent = loop(mixedModel, combinedAnswer);
assert.equal(
  await text(
    mixedAgent({ messages: [user(textPart("Capital of Peru and date?"))] }),
  ),
  "Lima as of 2026-12-21.",
);
// #endregion first-answer

// #region result-tool
import { file } from "@ai-patterns/conversation";
import { resultTool } from "@ai-patterns/agent-loop";

const screenshot = new Uint8Array([137, 80, 78, 71]);

const openPage = resultTool(
  {
    name: "open_page",
    description: "Open a URL and capture a screenshot.",
    schema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
  },
  async ({ url }) => {
    if (url.startsWith("file://")) return null;
    if (url.includes("broken")) {
      return {
        content: [textPart("Page failed to load."), file("image/png", screenshot)],
        error: true,
      };
    }
    return {
      content: [textPart(`Loaded ${url}`)],
      settings: { anthropic: { cache_control: { type: "ephemeral" } } },
    };
  },
);

const browserAgent = agentLoop(
  scripted(
    [calls("p1", "open_page", { url: "https://broken.example" })],
    [textPart("Could not load the page.")],
  ),
  [lookUp, openPage],
);

let browserHistory: readonly AnyMessage[] = [
  user(textPart("Open https://broken.example")),
];
for await (const chunk of browserAgent({ messages: browserHistory })) {
  browserHistory = append(browserHistory, chunk);
}
const browserToolMsg = browserHistory[2]!;
assert.equal(browserToolMsg.from, "tool");
assert.equal(browserToolMsg.content[0]?.error, true);
assert.equal(browserToolMsg.content[0]?.content[1]?.type, "file");
// #endregion result-tool

// A loop with nothing to answer its calls is the model itself.
const plain = loop(scripted([textPart("Hello.")]), () => null);
assert.equal(await text(plain({ messages: [user(textPart("Hi."))] })), "Hello.");
