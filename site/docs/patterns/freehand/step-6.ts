// Chapter 6: Complete Freehand composition combining `freehandSession`, `withRollback`,
// `agentWith(..., strictSequential)`, `meter.counting`, and `capped`.

// #region run
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import { agentWith } from "@ai-patterns/agent-loop";
import { capped, type createMeter } from "./meter.ts";
import { isRevertable } from "./transcript.ts";
import {
  freehandSession,
  strictSequential,
  withRollback,
  type AnyTool,
  type FreehandSessionOptions,
} from "./step-5.ts";

export type FreehandOptions = {
  model: Provider<AnyMessage, Part>;
  tools: readonly AnyTool[];
  file: string;
  check?: (messages: readonly AnyMessage[]) => void;
  policy?: FreehandSessionOptions["policy"];
  meter?: ReturnType<typeof createMeter>;
  checkBudget?: () => void;
};

export function freehandWith({
  model,
  tools,
  file,
  check,
  policy,
  meter,
  checkBudget,
}: FreehandOptions) {
  const session = freehandSession({
    file,
    check,
    policy,
    footer: meter ? meter.line : undefined,
  });
  const counted = meter ? meter.counting(model) : model;
  const backed = withRollback(
    counted,
    session.accept,
    (err) => (isRevertable(err) ? session.rollback(err) : undefined),
  );
  const loop = agentWith(backed, tools, session, strictSequential);
  const agent = checkBudget ? capped(loop, checkBudget) : loop;
  return { agent, session };
}
// #endregion run
