// Pure transcript helpers and explicit-file I/O for the Freehand harness.

// #region imports
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  parseMessages,
  stripForStorage,
  textPart,
  type AnyMessage,
  type TextPart,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
// #endregion imports

// #region system-ch4
export const editableSystem = (file: string): readonly TextPart[] => [
  textPart(`Answer concisely. Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).`),
];
// #endregion system-ch4

// #region freehand-system
export const freehandSystem = (
  file: string,
  cwd?: string,
): readonly TextPart[] => [
  textPart(`You work in a loop through one tool: bash(command, timeout_s?). A turn with no command ends the run and returns your final answer.${cwd ? ` Commands run in ${cwd}.` : ""}

Your conversation history is stored in ${file} and re-read before every turn; you may edit it with bash to compact or reorganize context. Invalid edits or edits the API rejects are automatically reverted and reported back to you.

Rules for editing ${file}:
- Never redirect directly into ${file} (> ${file}); write to a temp file and mv it into place, or use node/python3 to read then write.
- Keep the message shape: { from: "user" | "model" | "tool", content: [{ type: "text", text: "..." }, ...] }. To inspect an image (such as a screenshot), add a "user" message with { type: "file", mediaType: "image/png", data: "<base64>" }.
- Always remove a "model" message containing tool_call parts together with its following "tool" message (never leave one half behind).

After each turn, a line beginning [harness] reports the turn, context size, cumulative tokens (and cached share), cost, and elapsed time.`),
];
// #endregion freehand-system

// #region naive-io
export const readNaive = (file: string): AnyMessage[] =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];

export const writeNaive = (file: string, messages: readonly AnyMessage[]) =>
  writeFileSync(file, JSON.stringify(messages, null, 2));
// #endregion naive-io

// #region parse-history
export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => void;

export const validateHistory = (
  messages: unknown,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  const valid = parseMessages(messages);
  check?.(valid);
  return valid;
};

export const parseHistory = (
  json: string,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => validateHistory(JSON.parse(json), check);

export const read = (
  file: string,
  check?: (messages: readonly AnyMessage[]) => void,
  required = false,
): readonly AnyMessage[] => {
  if (!required && !existsSync(file)) return [];
  return parseHistory(readFileSync(file, "utf8"), check);
};
// #endregion parse-history

// #region write-atomic
export const write = (file: string, messages: readonly AnyMessage[]) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForStorage(messages), null, 2));
  renameSync(tmp, file);
};
// #endregion write-atomic

// #region revert
/** Returns a copy of `results` with `line` appended onto the last ToolResult. */
export const withFooter = (
  results: readonly ToolResult[],
  line: string,
): ToolResult[] => {
  if (results.length === 0) return [];
  const last = results.at(-1)!;
  return [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(`\n${line}`)] },
  ];
};

/** Appends a `[harness] edit reverted` notice onto the trailing ToolResult. */
export const appendRevertNotice = (
  messages: readonly AnyMessage[],
  file: string,
  err: unknown,
): AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool" || last.content.length === 0) return [...messages];
  const note = `[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  return [
    ...messages.slice(0, -1),
    { ...last, content: withFooter(last.content, note) },
  ];
};
// #endregion revert
