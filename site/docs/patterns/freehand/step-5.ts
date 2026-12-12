// Chapter 5: Hardened loop with in-flight reply protection, thinking stripping,
// pause/length continuation, combined validation, and HTTP 400 fallback rollback.

// #region run
import {
  collect,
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
import type { Answer } from "@ai-patterns/agent-loop";
import {
  CONTINUE_PROMPT,
  finalAnswer,
  isContextWindowExceeded,
  isRevertable,
  keepSendable,
  read,
  restoreThinking,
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

  // Keep unstripped history in memory across unedited turns so signed thinking
  // blocks survive tool loops and `pause_turn`; adopt disk whenever `file` changes.
  let history: readonly AnyMessage[] = [
    ...read(file, check),
    user(textPart(prompt)),
  ];
  write(file, history);

  let fallback:
    | { before: readonly AnyMessage[]; results: ToolResult[] }
    | undefined;

  for (;;) {
    let reply: readonly AnyMessage[];
    try {
      reply = await collect(
        model({ system, messages: history, tools: specs, signal }),
      );
      fallback = undefined;
    } catch (err) {
      if (fallback && isRevertable(err)) {
        history = revert(file, fallback.before, fallback.results, err, write);
        fallback = undefined;
        continue;
      }
      throw err;
    }

    const tail = reply.at(-1);
    if (isContextWindowExceeded(tail)) {
      history = [...history, ...reply];
      write(file, history);
      throw new Error("model context window exceeded");
    }
    const paused = tail?.from === "model" && tail.end === "pause";
    const truncated = tail?.from === "model" && tail.end === "length";
    const calls = pendingToolCalls(reply);
    if (calls.length === 0 && !paused && !truncated) {
      history = [...history, ...reply];
      write(file, history);
      break;
    }

    if (paused || truncated) {
      const cut = truncated
        ? reply.flatMap((m) =>
            m.from === "model" ? m.content.filter(isToolCall) : [],
          )
        : [];
      history =
        cut.length > 0
          ? [
              ...history,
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
          : truncated
            ? [
                ...history,
                ...keepSendable(reply),
                user(textPart(CONTINUE_PROMPT)),
              ]
            : [...history, ...keepSendable(reply)];
      write(file, history);
      continue;
    }

    // `transcript.json` holds only completed turns while tools run;
    // `reply` (the active tool_call turn) stays in memory and is re-attached after.
    const beforeDisk = read(file, check);
    const beforeLive = history;

    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(
        (await answer(call, signal)) ??
          toolFailure(call, new Error(`unknown tool: ${call.name}`)),
      );
    }

    try {
      const edited = read(file, check, true);
      const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
      const next: AnyMessage[] = [
        ...(changed ? restoreThinking(edited, beforeLive) : beforeLive),
        ...reply,
        { from: "tool", content: results },
      ];
      if (changed) validateHistory(next, check);
      fallback = changed
        ? { before: [...beforeLive, ...reply], results }
        : undefined;
      history = next;
      write(file, history);
    } catch (err) {
      fallback = undefined;
      history = revert(file, [...beforeLive, ...reply], results, err, write);
    }
  }

  return finalAnswer(history);
}
// #endregion run
