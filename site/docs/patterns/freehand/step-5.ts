// Chapter 5: Hardened loop with in-flight reply protection, thinking stripping,
// pause/length continuation, combined validation, and HTTP 400 fallback rollback.

// #region run
import {
  collect,
  isText,
  isToolCall,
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
  isRevertable,
  read,
  revert,
  validateHistory,
  write,
  type Validate,
} from "./transcript.ts";

export type Step5Input = {
  model: Provider<AnyMessage, Part>;
  system: readonly TextPart[];
  specs: readonly ToolSpec[];
  answer: Answer;
  file: string;
  prompt: string;
  validate?: Validate;
  signal?: AbortSignal;
};

export async function run({
  model,
  system,
  specs,
  answer,
  file,
  prompt,
  validate,
  signal,
}: Step5Input): Promise<string> {
  const check = validate
    ? (messages: readonly AnyMessage[]) =>
        validate({ system, messages, tools: specs })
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
      if (fallback && isRevertable(err)) {
        revert(file, fallback.before, fallback.results, err);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    const paused = tail?.from === "model" && tail.end === "pause";
    const truncated = tail?.from === "model" && tail.end === "length";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused && !truncated) {
      write(file, [...read(file, check), ...reply]);
      break;
    }

    if (paused || truncated) {
      const cut = truncated
        ? reply.flatMap((m) =>
            m.from === "model" ? m.content.filter(isToolCall) : [],
          )
        : [];
      const next: AnyMessage[] =
        cut.length > 0
          ? [
              ...read(file, check),
              ...reply,
              {
                from: "tool",
                content: cut.map((c) =>
                  toolFailure(
                    c,
                    new Error("turn reached max_tokens; command was not run"),
                  ),
                ),
              },
            ]
          : [...read(file, check), ...reply];
      write(file, next);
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
      const edited = read(file, check, true);
      const next: AnyMessage[] = [
        ...edited,
        ...reply,
        { from: "tool", content: results },
      ];
      validateHistory(next, check);
      fallback =
        JSON.stringify(edited) !== JSON.stringify(before)
          ? { before: [...before, ...reply], results }
          : undefined;
      write(file, next);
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
