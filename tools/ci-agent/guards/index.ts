export {
  DoomLoopError,
  canonicalJson,
  createLoopTracker,
  defaultCallKey,
  defaultErrorKey,
  withDoomLoop,
  type BatchPair,
  type DoomLoopKind,
  type DoomLoopOptions,
  type LoopTracker,
  type LoopTrackerStats,
  type LoopVerdict,
} from "./doom-loop.ts";

export {
  DeadlineExceededError,
  createDeadline,
  withDeadline,
  type Deadline,
  type DeadlineOptions,
  type DeadlinePhase,
  type DeadlineStats,
} from "./deadline.ts";

export {
  compactingSession,
  estimateTokens,
  pruneToolOutputs,
  type CompactFn,
  type CompactingSession,
  type CompactingSessionOptions,
  type CompactionStats,
  type PruneOptions,
  type PruneOutcome,
} from "./compaction.ts";

export {
  BUILTIN_SECRET_PATTERNS,
  DEFAULT_MAX_OUTPUT_CHARS,
  clipText,
  createDiskSpillWriter,
  redactMessages,
  redactText,
  withEgressGuard,
  type EgressGuardOptions,
  type RedactOptions,
  type SpillWriter,
} from "./egress.ts";

export { appendFooter } from "./footer.ts";

export {
  withTurnBudget,
  type TurnBudgetOptions,
} from "./turn-budget.ts";
