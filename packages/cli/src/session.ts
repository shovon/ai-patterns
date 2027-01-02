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
  parseMessages,
  pendingToolCalls,
  restoreNative,
  stripForStorage,
  textPart,
  toolResult,
  type AnyMessage,
  type Part,
  type ToolResult,
} from "@ai-patterns/conversation";
import { attachTurn, type Session } from "@ai-patterns/agent-loop";
import type { HistoryCheck } from "@ai-patterns/catalog";
import type { NoticeSink } from "./decorators.ts";

export type { HistoryCheck } from "@ai-patterns/catalog";

const writeAtomic = (file: string, messages: readonly AnyMessage[]): void => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(stripForStorage(messages), null, 2), "utf8");
  renameSync(tmp, file);
};

/** Standard `TextPart.details` tag marking harness- or `--post-turn`-injected tool result footers. */
export const INJECTED_FOOTER_DETAILS = { aip: { footer: true } } as const;

export const isInjectedFooterPart = (part: Part): boolean => {
  const aip = part.details?.aip;
  return (
    typeof aip === "object" &&
    aip !== null &&
    (aip as { readonly footer?: unknown }).footer === true
  );
};

const withFooter = (
  results: readonly ToolResult[],
  line: string,
): ToolResult[] => {
  if (results.length === 0) return [];
  const last = results.at(-1)!;
  return [
    ...results.slice(0, -1),
    {
      ...last,
      content: [
        ...last.content,
        { ...textPart(`\n${line}`), details: INJECTED_FOOTER_DETAILS },
      ],
    },
  ];
};

const appendFooterToMessages = (
  messages: readonly AnyMessage[],
  line: string,
): readonly AnyMessage[] => {
  const last = messages.at(-1);
  if (last?.from !== "tool" || last.content.length === 0) return messages;
  return [
    ...messages.slice(0, -1),
    { ...last, content: withFooter(last.content, line) },
  ];
};

const appendRevertNotice = (
  messages: readonly AnyMessage[],
  file: string,
  err: unknown,
): AnyMessage[] => {
  const last = messages.at(-1);
  const targetIdx =
    last?.from === "tool"
      ? messages.length - 1
      : last?.from === "user" && messages.at(-2)?.from === "tool"
        ? messages.length - 2
        : -1;
  if (targetIdx < 0) return [...messages];
  const target = messages[targetIdx]!;
  if (target.from !== "tool" || target.content.length === 0) return [...messages];
  const why = err instanceof Error ? err.message : String(err);
  const note = `[harness] your edit to ${file} was reverted: ${why.slice(0, 350)}`;
  return [
    ...messages.slice(0, targetIdx),
    { ...target, content: withFooter(target.content, note) },
    ...messages.slice(targetIdx + 1),
  ];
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

export type ReconcileOptions = {
  readonly check?: HistoryCheck;
  readonly footer?: string;
  readonly source?: "external" | "hook";
};

export type DiskSession = Session & {
  readonly file: string;
  commit?: (
    reply: readonly AnyMessage[],
    results: readonly ToolResult[],
    opts?: CommitOptions,
  ) => CommitOutcome;
  reconcile?: (opts?: ReconcileOptions) => CommitOutcome;
  restoreDiskIfChanged?: () => boolean;
  accept: () => void;
  rollback: (err: unknown) => readonly AnyMessage[] | undefined;
};

export type DiskSessionHooks = {
  check?: () => HistoryCheck | undefined;
  footer?: () => string | undefined;
  onNotice?: NoticeSink;
  onEdit?: (beforeCount: number, afterCount: number) => void;
  onRevert?: (err: unknown) => void;
};

export function diskSession(
  file: string,
  hooks: DiskSessionHooks = {},
): DiskSession {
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
  let disk: readonly AnyMessage[] = stripForStorage(live);
  let fallback: readonly AnyMessage[] | undefined;
  let fallbackFromHook = false;

  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForStorage(next);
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
    let resolvedFooter: { readonly value: string | undefined } | undefined;
    const getFooterLine = (): string | undefined => {
      if (resolvedFooter === undefined) {
        resolvedFooter = { value: opts?.footer ?? footer?.() };
      }
      return resolvedFooter.value;
    };

    const maybeAttachFooter = (
      messages: readonly AnyMessage[],
    ): readonly AnyMessage[] => {
      if (pendingToolCalls(messages).length > 0) return messages;
      const line = getFooterLine();
      return line ? appendFooterToMessages(messages, line) : messages;
    };

    const advanceFallback = (
      baseFallback: readonly AnyMessage[],
    ): readonly AnyMessage[] =>
      maybeAttachFooter(attachTurn(baseFallback, reply, results));

    try {
      const edited = readTranscript(file, undefined, true);
      const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
      const base = changed ? restoreNative(edited, beforeLive) : beforeLive;
      const next = maybeAttachFooter(attachTurn(base, reply, results));
      if (changed) {
        parseMessages(next);
        if (check) {
          const pending = pendingToolCalls(next);
          const checkable =
            pending.length > 0
              ? attachTurn(
                  next,
                  [],
                  pending.map((call) => toolResult(call, [textPart("")])),
                )
              : next;
          check(checkable);
        }
        emitEdit(beforeDisk.length, edited.length);
      }
      if (fallback !== undefined) {
        fallback = advanceFallback(fallback);
      } else if (changed) {
        fallback = advanceFallback(beforeLive);
        fallbackFromHook = false;
      }
      project(next);
      return changed
        ? { kind: "edited", before: beforeDisk.length, after: edited.length }
        : { kind: "ok" };
    } catch (err) {
      if (fallback !== undefined) {
        fallback = advanceFallback(fallback);
      }
      emitRevert(err);
      project(
        appendRevertNotice(
          maybeAttachFooter(attachTurn(beforeLive, reply, results)),
          file,
          err,
        ),
      );
      return { kind: "reverted", error: err };
    }
  };

  const reconcile = (opts?: ReconcileOptions): CommitOutcome => {
    const check = opts?.check ?? getCheck?.();
    const beforeDisk = disk;
    const beforeLive = live;
    const footerLine = opts?.footer;
    const fromHook = opts?.source === "hook";

    try {
      const edited = readTranscript(file, check, true);
      const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
      const base = changed ? restoreNative(edited, beforeLive) : beforeLive;
      const next = footerLine ? appendFooterToMessages(base, footerLine) : base;
      if (changed) {
        parseMessages(next);
        check?.(next);
        emitEdit(beforeDisk.length, edited.length);
        const hadFallback = fallback !== undefined;
        const fallbackBase = fallback ?? beforeLive;
        fallback = footerLine
          ? appendFooterToMessages(fallbackBase, footerLine)
          : fallbackBase;
        if (!hadFallback) {
          fallbackFromHook = fromHook;
        }
        project(next);
        return {
          kind: "edited",
          before: beforeDisk.length,
          after: edited.length,
        };
      }
      if (footerLine && next !== base) {
        if (fallback) {
          fallback = appendFooterToMessages(fallback, footerLine);
        }
        project(next);
      }
      return { kind: "ok" };
    } catch (err) {
      emitRevert(err);
      const revertedBase = footerLine
        ? appendFooterToMessages(beforeLive, footerLine)
        : beforeLive;
      const restored = fromHook
        ? revertedBase
        : appendRevertNotice(revertedBase, file, err);
      project(restored);
      return { kind: "reverted", error: err };
    }
  };

  const restoreDiskIfChanged = (): boolean => {
    try {
      const current = readTranscript(file, undefined, true);
      if (JSON.stringify(current) === JSON.stringify(disk)) return false;
    } catch {
      // File was deleted or corrupted on disk.
    }
    writeAtomic(file, disk);
    return true;
  };

  return {
    file,
    messages: () => live,

    set(next) {
      const isAppend =
        fallback !== undefined &&
        next.length >= live.length &&
        live.every((msg, i) => next[i] === msg);
      if (isAppend) {
        fallback = [...fallback!, ...next.slice(live.length)];
      } else {
        fallback = undefined;
        fallbackFromHook = false;
      }
      project(next);
    },

    commit,

    reconcile,

    restoreDiskIfChanged,

    commitTurn(reply, results) {
      commit(reply, results);
    },

    accept() {
      fallback = undefined;
      fallbackFromHook = false;
    },

    rollback(err) {
      if (!fallback) return undefined;
      emitRevert(err);
      const restored = fallbackFromHook
        ? [...fallback]
        : appendRevertNotice(fallback, file, err);
      fallback = undefined;
      fallbackFromHook = false;
      project(restored);
      return live;
    },
  };
}
