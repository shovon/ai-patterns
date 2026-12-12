// Chapter 3: Naive disk-backed loop reading and writing `transcript.json` on every step.

// #region run
import {
  collect,
  isText,
  pendingToolCalls,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type Part,
  type Provider,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import type { Answer } from "@ai-patterns/agent-loop";
import { readNaive, writeNaive } from "./transcript.ts";

export type Step3Input = {
  model: Provider<AnyMessage, Part>;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  file: string;
  prompt: string;
  signal?: AbortSignal;
};

export async function run({
  model,
  system,
  specs,
  answer,
  file,
  prompt,
  signal,
}: Step3Input): Promise<string> {
  writeNaive(file, [...readNaive(file), user(textPart(prompt))]);

  for (;;) {
    const reply = await collect(
      model({ system, messages: readNaive(file), tools: specs, signal }),
    );
    writeNaive(file, [...readNaive(file), ...reply]);

    const calls = pendingToolCalls(readNaive(file));
    if (calls.length === 0) break;

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }
    writeNaive(file, [...readNaive(file), { from: "tool", content: results }]);
  }

  const last = readNaive(file).at(-1);
  return last?.from === "model"
    ? last.content.filter(isText).map((p) => p.text).join("")
    : "";
}
// #endregion run
