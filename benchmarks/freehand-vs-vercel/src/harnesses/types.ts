import type { CommandExecutor } from "../container.ts";
import type { HarnessId, ModelSpec } from "../config.ts";
import type { EditStats, TokenTotals, TurnRecord } from "../metrics.ts";

export interface HarnessRunInput {
  taskPrompt: string;
  isDesktop: boolean;
  model: ModelSpec;
  executor: CommandExecutor;
  wireDir: string;
  maxTurns: number;
  maxDollars: number;
  verbose?: boolean;
}

export interface HarnessRunOutput {
  harness: HarnessId;
  turns: number;
  toolCalls: number;
  tokens: TokenTotals;
  peakContextTokens: number;
  dollars: number;
  durationMs: number;
  edits: EditStats;
  httpRequests: number;
  http4xxErrors: number;
  finalAnswer: string;
  error?: string;
  turnLog: TurnRecord[];
}
