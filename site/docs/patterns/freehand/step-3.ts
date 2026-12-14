// Chapter 3: Naive disk-backed `Session` reading and writing `transcript.json` on every step.

// #region run
import type { AnyMessage } from "@ai-patterns/conversation";
import { attachTurn, type Session } from "@ai-patterns/agent-loop";
import { readNaive, writeNaive } from "./transcript.ts";

export const naiveDiskSession = (file: string): Session => ({
  messages: () => readNaive(file),
  set: (next: readonly AnyMessage[]) => {
    writeNaive(file, next);
  },
  commitTurn: (reply, results) => {
    writeNaive(file, attachTurn(readNaive(file), reply, results));
  },
});
// #endregion run
