// Pure transcript helpers and explicit-file I/O for the Freehand harness.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  isToolCall,
  textPart,
  type AnyMessage,
  type Part,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";

// #region system-ch4
export const editableSystem = (file: string): readonly TextPart[] => [
  textPart(`Answer concisely. Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).
- Never delete or modify the last message in ${file} (it is the active tool_call turn whose result is about to be appended).`),
];
// #endregion system-ch4

// #region freehand-system
export const freehandSystem = (file: string): readonly TextPart[] => [
  textPart(`Answer concisely. Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).

After each command, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];
// #endregion freehand-system

// #region naive-io
export const readNaive = (file: string): AnyMessage[] =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];

export const writeNaive = (file: string, messages: readonly AnyMessage[]) =>
  writeFileSync(file, JSON.stringify(messages, null, 2));
// #endregion naive-io

// #region check-tool-pairs
export const checkToolPairs = (messages: readonly AnyMessage[]): boolean =>
  messages.every((msg, i) => {
    if (msg.from !== "tool") return true;
    const prev = messages[i - 1];
    const ids = new Set(
      prev?.from === "model"
        ? prev.content.filter(isToolCall).map((c) => c.id)
        : [],
    );
    return msg.content.every((r) => ids.delete(r.id));
  });
// #endregion check-tool-pairs

// #region parse-history
export type Prepare = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => readonly AnyMessage[];

export const parseHistory = (
  json: string,
  prepare?: (messages: readonly AnyMessage[]) => readonly AnyMessage[],
): readonly AnyMessage[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("expected a JSON array");
  const ready = prepare ? prepare(parsed as AnyMessage[]) : (parsed as AnyMessage[]);
  if (!checkToolPairs(ready)) {
    throw new Error(
      "orphaned or duplicate tool_result without matching tool_call",
    );
  }
  return ready;
};

export const read = (
  file: string,
  prepare?: (messages: readonly AnyMessage[]) => readonly AnyMessage[],
): readonly AnyMessage[] =>
  existsSync(file) ? parseHistory(readFileSync(file, "utf8"), prepare) : [];
// #endregion parse-history

// #region strip-for-disc
export const isThinking = (part: Part): boolean =>
  part.type === "reasoning" ||
  (part.type === "native" &&
    /thinking$|^(reasoning|thought)$/.test(
      String((part as { value?: { type?: string } }).value?.type ?? ""),
    ));

export const stripForDisc = (
  messages: readonly AnyMessage[],
): AnyMessage[] =>
  messages.map((m) => {
    if (m.from !== "model") return m;
    const { details: _d, usage: _u, ...rest } = m;
    return { ...rest, content: m.content.filter((p) => !isThinking(p)) };
  });

export const write = (file: string, messages: readonly AnyMessage[]) =>
  writeFileSync(file, JSON.stringify(stripForDisc(messages), null, 2));
// #endregion strip-for-disc

// #region is-http-400
export const isHttp400 = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    message?: string;
  } | null;
  if (e?.status === 400 || e?.statusCode === 400) return true;
  return /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(
    String(e?.message ?? ""),
  );
};
// #endregion is-http-400

// #region revert
export const revert = (
  file: string,
  before: readonly AnyMessage[],
  results: readonly ToolResult[],
  err: unknown,
  save: (file: string, messages: readonly AnyMessage[]) => void = write,
) => {
  const last = results.at(-1)!;
  const note = `\n[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  const annotated = [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(note)] },
  ];
  save(file, [...before, { from: "tool", content: annotated }]);
};
// #endregion revert
