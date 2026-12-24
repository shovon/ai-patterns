// Watermark-triggered context compaction: pure structural tool-result pruner + `Session -> Session` shell.
// Uses hysteresis (`highWatermark` -> `lowWatermark`) so prompt-cache prefixes stay stable between epochs,
// while preserving `parseMessages()` validity, `ToolCall`/`ToolResult` pairing, and native blocks.

import {
  isText,
  isToolCall,
  parseMessages,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Session } from "@ai-patterns/agent-loop";

export type PruneOptions = {
  /** Target estimated token count to prune down to. */
  readonly targetTokens: number;
  /** Number of trailing model/tool turns to always leave untouched. Default: 4. */
  readonly keepRecentTurns?: number;
  /** Minimum character length of a single `ToolResult` before it is eligible for pruning. Default: 1_000. */
  readonly minResultChars?: number;
  /** Approximate characters per token used for structural size estimates. Default: 4. */
  readonly charsPerToken?: number;
};

export type PruneOutcome = {
  readonly messages: readonly AnyMessage[];
  readonly prunedResults: number;
  readonly savedChars: number;
};

export type CompactFn = (
  messages: readonly AnyMessage[],
) => Promise<readonly AnyMessage[]> | readonly AnyMessage[];

export type CompactionStats = {
  readonly compactions: number;
  readonly prunedResults: number;
  readonly savedChars: number;
  readonly lastTriggerTokens: number;
};

export type CompactingSessionOptions = {
  /** Context token threshold that triggers compaction (e.g. 75% of model context window). */
  readonly highWatermark: number;
  /** Target token level to compact down to (must be < `highWatermark`). */
  readonly lowWatermark: number;
  /**
   * Returns the latest exact context token count reported by the provider (e.g. `() => meter.stats().context`).
   * Falls back to `estimateTokens(messages)` when omitted or returning `0`.
   */
  readonly contextTokens?: () => number;
  /** Trailing model/tool turns protected from structural pruning. Default: 4. */
  readonly keepRecentTurns?: number;
  /** Minimum characters in a `ToolResult` before structural pruning touches it. Default: 1_000. */
  readonly minResultChars?: number;
  /**
   * Optional custom compactor (e.g. Tier 2 LLM summarizer) invoked if structural pruning
   * alone does not bring estimated size below `lowWatermark` (or to replace structural pruning).
   * Its output is validated with `parseMessages()` before committing.
   */
  readonly fallbackCompact?: CompactFn;
  /** Called with the uncompacted snapshot immediately before compaction commits (for archival logs). */
  readonly onBeforeCompact?: (snapshot: readonly AnyMessage[]) => void;
  /** Telemetry hook invoked whenever compaction modifies history. */
  readonly onCompact?: (info: {
    readonly triggerTokens: number;
    readonly beforeTokens: number;
    readonly afterTokens: number;
    readonly prunedResults: number;
    readonly savedChars: number;
    readonly usedFallback: boolean;
  }) => void;
};

export type CompactingSession = Session & {
  readonly stats: () => CompactionStats;
};

// ── Pure estimation & structural pruning core ────────────────────────────────

const resultCharLength = (result: ToolResult): number => {
  let chars = 0;
  for (const part of result.content) {
    if (isText(part)) {
      chars += part.text.length;
    } else if ("data" in part) {
      chars += part.data.length;
    } else {
      chars += part.url.length;
    }
  }
  return chars;
};

/** Fast, deterministic token estimate over plain-JSON conversation history. */
export const estimateTokens = (
  messages: readonly AnyMessage[],
  charsPerToken = 4,
): number => {
  const bytes = JSON.stringify(messages).length;
  return Math.ceil(bytes / charsPerToken);
};

const isAlreadyTombstone = (result: ToolResult): boolean =>
  result.content.length === 1 &&
  isText(result.content[0]) &&
  result.content[0].text.startsWith("[pruned ");

/**
 * Pure Tier 1 compactor: replaces oversized old `ToolResult` payloads with compact
 * tombstones from oldest to newest until estimated tokens reach `targetTokens`.
 *
 * Invariants preserved:
 * - Every `UserMessage`, `ModelMessage`, `NativePart`, and `ToolCall`/`ToolResult` pairing stays intact.
 * - The last `keepRecentTurns` `ToolMessage`s are never modified.
 * - Output always passes `parseMessages()`.
 */
export const pruneToolOutputs = (
  messages: readonly AnyMessage[],
  opts: PruneOptions,
): PruneOutcome => {
  const keepRecentTurns = opts.keepRecentTurns ?? 4;
  const minResultChars = opts.minResultChars ?? 1_000;
  const charsPerToken = opts.charsPerToken ?? 4;

  // Map tool call IDs to names for informative tombstones.
  const callNames = new Map<string, string>();
  for (const msg of messages) {
    if (msg.from !== "model") continue;
    for (const part of msg.content) {
      if (isToolCall(part)) callNames.set(part.id, part.name);
    }
  }

  // Locate indices of ToolMessages eligible for pruning (everything before the last `keepRecentTurns`).
  const toolMessageIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].from === "tool") toolMessageIndices.push(i);
  }
  const cutoffCount = Math.max(0, toolMessageIndices.length - keepRecentTurns);
  const eligibleIndices = new Set(toolMessageIndices.slice(0, cutoffCount));

  if (eligibleIndices.size === 0) {
    return { messages, prunedResults: 0, savedChars: 0 };
  }

  let estimated = estimateTokens(messages, charsPerToken);
  if (estimated <= opts.targetTokens) {
    return { messages, prunedResults: 0, savedChars: 0 };
  }

  let prunedResults = 0;
  let savedChars = 0;
  let changed = false;

  const next = messages.map((msg, idx): AnyMessage => {
    if (
      msg.from !== "tool" ||
      !eligibleIndices.has(idx) ||
      estimated <= opts.targetTokens
    ) {
      return msg;
    }

    let msgChanged = false;
    const nextContent = msg.content.map((result): ToolResult => {
      if (estimated <= opts.targetTokens) return result;
      if (isAlreadyTombstone(result)) return result;

      const chars = resultCharLength(result);
      if (chars < minResultChars) return result;

      const toolName = callNames.get(result.id) ?? "tool";
      const status = result.error ? " error" : "";
      const tombstone = textPart(
        `[pruned ${chars.toLocaleString("en-US")} chars from ${toolName}${status} result; id=${result.id}]`,
      );
      const saved = Math.max(0, chars - tombstone.text.length);
      if (saved <= 0) return result;

      msgChanged = true;
      changed = true;
      prunedResults++;
      savedChars += saved;
      estimated = Math.max(0, estimated - Math.floor(saved / charsPerToken));

      return {
        ...result,
        content: [tombstone],
      };
    });

    return msgChanged ? { ...msg, content: nextContent } : msg;
  });

  return {
    messages: changed ? next : messages,
    prunedResults,
    savedChars,
  };
};

// ── Session -> Session combinator ────────────────────────────────────────────

/**
 * Wraps any `Session` with watermark-triggered compaction.
 * Checks context pressure after each `commitTurn()`; stays completely inert below
 * `highWatermark` so provider prompt caches hit uninterrupted.
 */
export function compactingSession(
  inner: Session,
  opts: CompactingSessionOptions,
): CompactingSession {
  const { highWatermark, lowWatermark } = opts;
  if (!(highWatermark > 0) || !(lowWatermark > 0) || lowWatermark >= highWatermark) {
    throw new RangeError(
      `invalid watermarks: require 0 < lowWatermark (${lowWatermark}) < highWatermark (${highWatermark})`,
    );
  }

  let compactions = 0;
  let totalPrunedResults = 0;
  let totalSavedChars = 0;
  let lastTriggerTokens = 0;
  // Prevents re-triggering on the exact same stale provider usage reading before the next model turn.
  let staleUsageGuard: number | undefined;

  const maybeCompact = async () => {
    const current = await inner.messages();
    if (pendingToolCalls(current).length > 0) return;

    const reported = opts.contextTokens?.() ?? 0;
    if (staleUsageGuard !== undefined && reported !== staleUsageGuard) {
      staleUsageGuard = undefined;
    }

    const estimated = estimateTokens(current);
    const activeTokens =
      reported > 0 && reported !== staleUsageGuard ? reported : estimated;

    if (activeTokens < highWatermark) return;

    const pruned = pruneToolOutputs(current, {
      targetTokens: lowWatermark,
      keepRecentTurns: opts.keepRecentTurns,
      minResultChars: opts.minResultChars,
    });

    let candidate: readonly AnyMessage[] = pruned.messages;
    let usedFallback = false;

    const afterPruneEstimate = estimateTokens(candidate);
    if (afterPruneEstimate > lowWatermark && opts.fallbackCompact) {
      const summarized = await opts.fallbackCompact(candidate);
      parseMessages(summarized);
      if (pendingToolCalls(summarized).length === 0) {
        candidate = summarized;
        usedFallback = true;
      }
    }

    if (candidate === current) return;

    parseMessages(candidate);
    opts.onBeforeCompact?.(current);
    await inner.set(candidate);

    const afterTokens = estimateTokens(candidate);
    compactions++;
    totalPrunedResults += pruned.prunedResults;
    totalSavedChars += pruned.savedChars;
    lastTriggerTokens = activeTokens;
    if (reported > 0) staleUsageGuard = reported;

    opts.onCompact?.({
      triggerTokens: activeTokens,
      beforeTokens: estimated,
      afterTokens,
      prunedResults: pruned.prunedResults,
      savedChars: pruned.savedChars,
      usedFallback,
    });
  };

  return {
    messages: () => inner.messages(),
    set: (next) => inner.set(next),
    async commitTurn(reply, results) {
      await inner.commitTurn(reply, results);
      await maybeCompact();
    },
    stats: () => ({
      compactions,
      prunedResults: totalPrunedResults,
      savedChars: totalSavedChars,
      lastTriggerTokens,
    }),
  };
}
