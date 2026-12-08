// Stand-ins for models, so that every example on these pages is run without
// a key. A stand-in is a provider like any other: it reads the request and
// yields parts. What it says is decided here, where a model would decide.

// #region stand-ins
import {
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
} from "@ai-patterns/conversation";

/** Any provider at all: a model, or anything made from one. */
export type Model = Provider<AnyMessage, Part>;

export const calls = (
  id: string,
  name: string,
  input: unknown,
): ToolCall => ({ type: "tool_call", id, name, input });

const usage = { input: 10, output: 5 };
const stop: End = { type: "end", reason: "stop", usage };

/** A provider that says what `turn` gives for the history it is sent. */
export const standIn = (
  turn: (messages: readonly AnyMessage[]) => readonly Part[],
): Model =>
  async function* ({ messages }) {
    yield* turn(messages);
    yield stop;
  };
// #endregion stand-ins

/** The text among some parts, joined. */
export const textIn = (parts: readonly Part[]): string =>
  parts
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("");

/** What was last asked: the text of the last message from the user. */
export const lastAsked = (messages: readonly AnyMessage[]): string =>
  textIn(messages.findLast((message) => message.from === "user")?.content ?? []);

/** What the tools have said since that message, each result as text. */
export const toldSince = (messages: readonly AnyMessage[]): string[] =>
  messages
    .slice(messages.findLastIndex((message) => message.from === "user") + 1)
    .flatMap((message) =>
      message.from === "tool"
        ? message.content.map((result) => textIn(result.content))
        : [],
    );

/** A provider that says each of `turns` in order, one each time it is asked. */
export const scripted = (...turns: readonly (readonly Part[])[]): Model => {
  let asked = 0;
  return standIn(() => turns[asked++] ?? [textPart("I have nothing to add.")]);
};

// What the researcher's stand-in looks up for each question it knows.
const about: Record<string, string> = {
  "What is the capital of Peru?": "the capital of Peru",
  "What is the capital of France?": "the capital of France",
  "And of France?": "the capital of France",
};

/** Stands in for a researcher's model: it looks the question up, then says what it was told. */
export const researcherModel: Model = standIn((messages) => {
  const [found] = toldSince(messages);
  const asked = lastAsked(messages);
  return found === undefined
    ? [calls(`look-${asked}`, "look_up", { about: about[asked] ?? asked })]
    : [textPart(`It is ${found}.`)];
});

/** Stands in for a lead's model: it hands out two questions at once, then joins the answers. */
export const leadModel: Model = standIn((messages) => {
  const found = toldSince(messages);
  return found.length === 0
    ? [
        textPart("I will have both looked into."),
        calls("peru", "research", { task: "What is the capital of Peru?" }),
        calls("france", "research", { task: "What is the capital of France?" }),
      ]
    : [textPart(found.join(" "))];
});
