// Pure transcript helpers and explicit-file I/O for the Freehand harness.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  isText,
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
    if (msg.from === "tool") {
      const prev = messages[i - 1];
      const ids = new Set(
        prev?.from === "model"
          ? prev.content.filter(isToolCall).map((c) => c.id)
          : [],
      );
      return msg.content.every((r) => ids.delete(r.id));
    }
    if (msg.from === "model" && i < messages.length - 1) {
      const callIds = msg.content.filter(isToolCall).map((c) => c.id);
      if (callIds.length === 0) return true;
      const next = messages[i + 1];
      if (next?.from !== "tool") return false;
      const answered = new Set(next.content.map((r) => r.id));
      return callIds.every((id) => answered.has(id));
    }
    return true;
  });
// #endregion check-tool-pairs

// #region parse-history
export type Validate = (req: {
  system: readonly TextPart[];
  messages: readonly AnyMessage[];
  tools: readonly ToolSpec[];
}) => void;

export const validateHistory = (
  messages: readonly AnyMessage[],
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  check?.(messages);
  if (!checkToolPairs(messages)) {
    throw new Error(
      "orphaned or duplicate tool_result, or unanswered tool_call",
    );
  }
  return messages;
};

export const parseHistory = (
  json: string,
  check?: (messages: readonly AnyMessage[]) => void,
): readonly AnyMessage[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("expected a JSON array");
  return validateHistory(parsed as AnyMessage[], check);
};

export const read = (
  file: string,
  check?: (messages: readonly AnyMessage[]) => void,
  required = false,
): readonly AnyMessage[] => {
  if (!required && !existsSync(file)) return [];
  return parseHistory(readFileSync(file, "utf8"), check);
};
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
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const { details: _d, usage: _u, ...rest } = m;
    const content = m.content
      .filter((p) => !isThinking(p))
      .map((p) => {
        if (isToolCall(p) && "details" in p) {
          const { details: _td, ...partRest } = p as Record<string, unknown>;
          return partRest as Part;
        }
        return p;
      });
    return content.length > 0 ? [{ ...rest, content }] : [];
  });

export const CONTINUE_PROMPT = "Continue.";

export const keepSendable = (
  messages: readonly AnyMessage[],
): AnyMessage[] =>
  messages.filter(
    (m) =>
      m.from !== "model" ||
      m.content.some((p) => p.type !== "reasoning" && p.type !== "tool_input"),
  );

export const finalAnswer = (history: readonly AnyMessage[]): string => {
  if (history.at(-1)?.from !== "model") return "";
  let start = history.length - 1;
  while (start > 0) {
    const prev = history[start - 1];
    const prior = history[start - 2];
    if (prev?.from === "model" && prev.end === "pause") {
      start--;
    } else if (
      prev?.from === "user" &&
      prev.content.length === 1 &&
      isText(prev.content[0]!) &&
      prev.content[0]!.text === CONTINUE_PROMPT &&
      prior?.from === "model" &&
      prior.end === "length"
    ) {
      start -= 2;
    } else {
      break;
    }
  }
  return history
    .slice(start)
    .flatMap((m) => (m.from === "model" ? m.content.filter(isText) : []))
    .map((p) => p.text)
    .join("");
};

export const write = (file: string, messages: readonly AnyMessage[]) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForDisc(messages), null, 2));
  renameSync(tmp, file);
};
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

export const isRevertable = (err: unknown): boolean =>
  isHttp400(err) ||
  err instanceof TypeError ||
  /^(anthropic|openai|gemini):/i.test(
    String((err as { message?: string } | null)?.message ?? ""),
  );
// #endregion is-http-400

// #region revert
export const revert = (
  file: string,
  before: readonly AnyMessage[],
  results: readonly ToolResult[],
  err: unknown,
  save: (file: string, messages: readonly AnyMessage[]) => void = write,
): AnyMessage[] => {
  const last = results.at(-1)!;
  const note = `\n[harness] edit to ${file} reverted: ${String((err as Error).message).slice(0, 300)}`;
  const annotated = [
    ...results.slice(0, -1),
    { ...last, content: [...last.content, textPart(note)] },
  ];
  const restored: AnyMessage[] = [...before, { from: "tool", content: annotated }];
  save(file, restored);
  return restored;
};
// #endregion revert
