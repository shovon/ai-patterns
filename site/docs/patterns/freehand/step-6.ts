// Chapter 6: Complete Freehand harness loop with budget hook (`checkBudget`).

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
  isHttp400,
  read,
  revert,
  write,
  type Prepare,
} from "./transcript.ts";

export type RunInput = {
  model: Provider<AnyMessage, Part>;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  file: string;
  prompt: string;
  prepare?: Prepare;
  checkBudget?: () => void;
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
  checkBudget,
  signal,
}: RunInput): Promise<string> {
  const check = prepare
    ? (messages: readonly AnyMessage[]) =>
        prepare({ system, messages, tools: specs })
    : undefined;

  write(file, [...read(file, check), user(textPart(prompt))]);

  let fallback:
    | { before: readonly AnyMessage[]; results: ToolResult[] }
    | undefined;

  for (;;) {
    let reply: readonly AnyMessage[];
    try {
      reply = await collect(
        model({ system, messages: read(file, check), tools: specs, signal }),
      );
      fallback = undefined;
    } catch (err) {
      if (fallback && isHttp400(err)) {
        revert(file, fallback.before, fallback.results, err);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    const paused = tail?.from === "model" && tail.end === "pause";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused) {
      write(file, [...read(file, check), ...reply]);
      break;
    }

    checkBudget?.();

    if (paused) {
      write(file, [...read(file, check), ...reply]);
      continue;
    }

    // `transcript.json` holds only completed turns while tools run;
    // `reply` (the active tool_call turn) stays in memory and is re-attached after.
    const before = read(file, check);

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }

    try {
      const edited = read(file, check);
      fallback =
        JSON.stringify(edited) !== JSON.stringify(before)
          ? { before: [...before, ...reply], results }
          : undefined;
      write(file, [...edited, ...reply, { from: "tool", content: results }]);
    } catch (err) {
      fallback = undefined;
      revert(file, [...before, ...reply], results, err);
    }
  }

  const history = read(file, check);
  const answerTurns = history.slice(
    history.findLastIndex((m) => m.from !== "model") + 1,
  );
  return answerTurns
    .flatMap((m) => (m.from === "model" ? m.content.filter(isText) : []))
    .map((p) => p.text)
    .join("");
}
// #endregion run
