// Session seam: disk-backed editable `transcript.json`, native/signature restoration,
// pre-flight boundary validation, and HTTP 400 rollback helpers.
// Zero knowledge of bash, approvals, models, or TUI rendering.

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  isNative,
  isReasoning,
  isToolCall,
  parseMessages,
  textPart,
  type AnyMessage,
  type Part,
  type ToolResult,
} from "@ai-patterns/conversation";
import { attachTurn, type Session } from "@ai-patterns/agent-loop";
import type { NoticeSink } from "./decorators.ts";

export type HistoryCheck = (messages: readonly AnyMessage[]) => void;

export const stripForDisc = (messages: readonly AnyMessage[]): AnyMessage[] =>
  messages.flatMap((m): AnyMessage[] => {
    if (m.from !== "model") return [m];
    const content = m.content
      .filter((p) => !isReasoning(p) && !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const { details: _td, ...rest } = p;
        return rest;
      });
    if (content.length === 0) return [];
    return [{ from: "model", content, end: m.end }];
  });

const callKey = (m: AnyMessage): string =>
  m.from === "model"
    ? m.content
        .filter(isToolCall)
        .map((c) => c.id)
        .join(",")
    : "";

export const restoreNative = (
  edited: readonly AnyMessage[],
  live: readonly AnyMessage[],
): AnyMessage[] => {
  const afterUser = live.findLastIndex((m) => m.from === "user");
  const liveByCalls = new Map<string, Extract<AnyMessage, { from: "model" }>>();
  for (const m of live.slice(afterUser + 1)) {
    const key = callKey(m);
    if (
      m.from === "model" &&
      key &&
      m.content.some(
        (p) => isNative(p) || (isToolCall(p) && p.details !== undefined),
      )
    ) {
      liveByCalls.set(key, m);
    }
  }
  if (liveByCalls.size === 0) return [...edited];

  const editedAfterUser = edited.findLastIndex((m) => m.from === "user");
  return edited.map((m, i): AnyMessage => {
    if (i <= editedAfterUser || m.from !== "model") return m;
    const orig = liveByCalls.get(callKey(m));
    if (!orig) return m;
    const strippedOrig = stripForDisc([orig])[0];
    if (
      strippedOrig &&
      JSON.stringify(strippedOrig.content) === JSON.stringify(m.content)
    ) {
      return orig;
    }
    const native = orig.content.filter(isNative);
    const detailsByCallId = new Map(
      orig.content
        .filter(isToolCall)
        .filter((c) => c.details !== undefined)
        .map((c) => [c.id, c.details]),
    );
    const restoredContent = m.content
      .filter((p) => !isNative(p))
      .map((p): Part => {
        if (!isToolCall(p)) return p;
        const details = detailsByCallId.get(p.id);
        return details !== undefined ? { ...p, details } : p;
      });
    return { ...m, content: [...native, ...restoredContent] };
  });
};

const writeAtomic = (file: string, messages: readonly AnyMessage[]): void => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForDisc(messages), null, 2), "utf8");
  renameSync(tmp, file);
};

const withFooter = (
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

const appendRevertNotice = (
  messages: readonly AnyMessage[],
  file: string,
  err: unknown,
): AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool" || last.content.length === 0) return [...messages];
  const why = err instanceof Error ? err.message : String(err);
  const note = `[harness] your edit to ${file} was reverted: ${why.slice(0, 350)}`;
  return [
    ...messages.slice(0, -1),
    { ...last, content: withFooter(last.content, note) },
  ];
};

export const isRevertable = (err: unknown): boolean => {
  const e = err as { status?: number; statusCode?: number; message?: string } | null;
  const msg = String(e?.message ?? "");
  if (/prohibited.?content/i.test(msg)) return false;
  return (
    e?.status === 400 ||
    e?.statusCode === 400 ||
    err instanceof TypeError ||
    /\b400\b|invalid_request_error|INVALID_ARGUMENT/i.test(msg)
  );
};

export const readTranscript = (
  file: string,
  check?: HistoryCheck,
  strict = false,
): AnyMessage[] => {
  if (!existsSync(file)) {
    if (strict) throw new Error(`${file} was deleted`);
    return [];
  }
  const messages = parseMessages(JSON.parse(readFileSync(file, "utf8")));
  check?.(messages);
  return messages;
};

export type CommitOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "edited"; readonly before: number; readonly after: number }
  | { readonly kind: "reverted"; readonly error: unknown };

export type CommitOptions = {
  readonly check?: HistoryCheck;
  readonly footer?: string;
};

export type FreehandSession = Session & {
  readonly file: string;
  commit?: (
    reply: readonly AnyMessage[],
    results: readonly ToolResult[],
    opts?: CommitOptions,
  ) => CommitOutcome;
  accept: () => void;
  rollback: (err: unknown) => readonly AnyMessage[] | undefined;
};

export type FreehandSessionHooks = {
  check?: () => HistoryCheck | undefined;
  footer?: () => string;
  onNotice?: NoticeSink;
  onEdit?: (beforeCount: number, afterCount: number) => void;
  onRevert?: (err: unknown) => void;
};

export function freehandSession(
  file: string,
  hooks: FreehandSessionHooks = {},
): FreehandSession {
  const { check: getCheck, footer, onNotice, onEdit, onRevert } = hooks;
  const emitEdit = (before: number, after: number) => {
    onNotice?.({ type: "transcript_edited", before, after });
    onEdit?.(before, after);
  };
  const emitRevert = (err: unknown) => {
    onNotice?.({ type: "transcript_reverted", error: err });
    onRevert?.(err);
  };
  let live: readonly AnyMessage[] = readTranscript(file);
  let disk: readonly AnyMessage[] = stripForDisc(live);
  let fallback: readonly AnyMessage[] | undefined;

  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForDisc(next);
    writeAtomic(file, disk);
  };

  const commit = (
    reply: readonly AnyMessage[],
    results: readonly ToolResult[],
    opts?: CommitOptions,
  ): CommitOutcome => {
    const check = opts?.check ?? getCheck?.();
    const beforeDisk = disk;
    const beforeLive = live;
    const footerLine = opts?.footer ?? footer?.();
    const committed = footerLine ? withFooter(results, footerLine) : results;

    try {
      const edited = readTranscript(file, check, true);
      const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
      const base = changed ? restoreNative(edited, beforeLive) : beforeLive;
      const next = attachTurn(base, reply, committed);
      if (changed) {
        parseMessages(next);
        check?.(next);
        emitEdit(beforeDisk.length, edited.length);
      }
      fallback = changed ? attachTurn(beforeLive, reply, committed) : undefined;
      project(next);
      return changed
        ? { kind: "edited", before: beforeDisk.length, after: edited.length }
        : { kind: "ok" };
    } catch (err) {
      fallback = undefined;
      emitRevert(err);
      project(
        appendRevertNotice(
          attachTurn(beforeLive, reply, committed),
          file,
          err,
        ),
      );
      return { kind: "reverted", error: err };
    }
  };

  return {
    file,
    messages: () => live,

    set(next) {
      fallback = undefined;
      project(next);
    },

    commit,

    commitTurn(reply, results) {
      commit(reply, results);
    },

    accept() {
      fallback = undefined;
    },

    rollback(err) {
      if (!fallback) return undefined;
      emitRevert(err);
      const restored = appendRevertNotice(fallback, file, err);
      fallback = undefined;
      project(restored);
      return live;
    },
  };
}
