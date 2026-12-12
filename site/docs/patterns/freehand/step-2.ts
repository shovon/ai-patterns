// Chapter 2: In-memory agent loop behind a parameterized `run()` function.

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

export type Step2Input = {
  model: Provider<AnyMessage, Part>;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  prompt: string;
  signal?: AbortSignal;
};

export async function run({
  model,
  system,
  specs,
  answer,
  prompt,
  signal,
}: Step2Input): Promise<string> {
  const messages: AnyMessage[] = [user(textPart(prompt))];

  for (;;) {
    messages.push(
      ...(await collect(
        model({ system, messages, tools: specs, signal }),
      )),
    );

    const calls = pendingToolCalls(messages);
    if (calls.length === 0) break;

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }
    messages.push({ from: "tool", content: results });
  }

  const last = messages.at(-1);
  return last?.from === "model"
    ? last.content.filter(isText).map((p) => p.text).join("")
    : "";
}
// #endregion run
