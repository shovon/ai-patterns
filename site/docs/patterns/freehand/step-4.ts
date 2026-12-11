// Chapter 4: Boundary parsing on read and local revert on corrupt or structurally invalid edits.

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
import type { Answer } from "@ai-patterns/agent";
import {
  checkToolPairs,
  read,
  revert,
  writeNaive,
  type Prepare,
} from "./transcript.ts";

export type Step4Input = {
  model: Provider<AnyMessage, Part>;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  file: string;
  prompt: string;
  prepare?: Prepare;
  signal?: AbortSignal;
};

export async function run({
  model,
  system,
  specs,
  answer,
  file,
  prompt,
  prepare,
  signal,
}: Step4Input): Promise<string> {
  const check = prepare
    ? (messages: readonly AnyMessage[]) =>
        prepare({ system, messages, tools: specs })
    : undefined;

  writeNaive(file, [...read(file, check), user(textPart(prompt))]);

  for (;;) {
    const reply = await collect(
      model({ system, messages: read(file, check), tools: specs, signal }),
    );
    writeNaive(file, [...read(file, check), ...reply]);

    const calls = pendingToolCalls(read(file, check));
    if (calls.length === 0) break;

    const before = read(file, check);

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }

    try {
      const next: AnyMessage[] = [
        ...read(file, check),
        { from: "tool", content: results },
      ];
      // Verify the combined array (catches deleting the active tool_call turn).
      const ready = check ? check(next) : next;
      if (!checkToolPairs(ready)) {
        throw new Error(
          "orphaned or duplicate tool_result without matching tool_call",
        );
      }
      writeNaive(file, ready);
    } catch (err) {
      revert(file, before, results, err, writeNaive);
    }
  }

  const last = read(file, check).at(-1);
  return last?.from === "model"
    ? last.content.filter(isText).map((p) => p.text).join("")
    : "";
}
// #endregion run
