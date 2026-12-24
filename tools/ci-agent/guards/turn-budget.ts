// Turn-budget wind-down guard (`Execute -> Execute`).
// Keeps the model aware of remaining turns before an outer `capped()` hard-kills the run,
// warning on the final exploration turn and reserving the penultimate turn for `submitTool`.

import {
  toolFailure,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { Execute } from "@ai-patterns/agent-loop";
import { appendFooter } from "./footer.ts";

export type TurnBudgetOptions = {
  /** Total logical turns allowed by the outer `capped()` limit. */
  readonly maxTurns: number;
  /** Returns the 1-indexed current turn number (e.g. `() => meter.stats().turn`). */
  readonly currentTurn: () => number;
  /**
   * Optional terminal submission tool name (e.g. `"submit_triage"` or `"submit_report"`).
   * Remains allowed during the reserved final tool turn while other tools are blocked.
   */
  readonly submitTool?: string;
  /** Turns remaining at or below which a wind-down footer is attached. Default: 2. */
  readonly warnRemaining?: number;
};

/**
 * `Execute -> Execute` combinator providing graceful turn-budget wind-down:
 * - While `remaining > warnRemaining`: transparent pass-through.
 * - When `remaining === 2` (or `<= warnRemaining` with `> 1` left): runs tools and appends
 *   a clear remaining-turns footer so the model wraps up next turn.
 * - When `remaining <= 1`: lets `submitTool` (if configured) execute, while refusing other
 *   tools with a `toolFailure` directing the model to finalize without more exploration.
 */
export const withTurnBudget =
  (opts: TurnBudgetOptions) =>
  (inner: Execute): Execute => {
    const warnRemaining = opts.warnRemaining ?? 2;
    const targetAction = opts.submitTool
      ? `call \`${opts.submitTool}\` immediately`
      : "stop calling tools and write your final summary";

    return async function* (calls, signal) {
      if (calls.length === 0) return;

      const turn = opts.currentTurn();
      const remaining = opts.maxTurns - turn;

      // Reserve the final tool turn: only `submitTool` may run; refuse further exploration.
      if (remaining <= 1) {
        const allowed: ToolCall[] = [];
        for (const call of calls) {
          if (opts.submitTool && call.name === opts.submitTool) {
            allowed.push(call);
          } else {
            yield toolFailure(
              call,
              new Error(
                `[harness] turn ${turn}/${opts.maxTurns} reached — exploration tools are now closed. Do not explore further; ${targetAction}.`,
              ),
            );
          }
        }
        if (allowed.length > 0) {
          yield* inner(allowed, signal);
        }
        return;
      }

      let pending: ToolResult | undefined;
      for await (const result of inner(calls, signal)) {
        if (pending) yield pending;
        pending = result;
      }

      if (!pending) return;

      if (remaining <= warnRemaining) {
        const label =
          remaining === 2
            ? `turn ${turn}/${opts.maxTurns} (final exploration turn)`
            : `turn ${turn}/${opts.maxTurns} (${remaining} turns remaining)`;
        yield appendFooter(
          pending,
          `[harness] ${label} — wrap up and ${targetAction} on your next turn.`,
        );
        return;
      }

      yield pending;
    };
  };
