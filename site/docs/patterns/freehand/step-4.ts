// Chapter 4: Boundary parsing on read and local revert on corrupt or structurally invalid edits.

// #region run
import type { AnyMessage } from "@ai-patterns/conversation";
import { attachTurn, type Session } from "@ai-patterns/agent-loop";
import {
  appendRevertNotice,
  read,
  validateHistory,
  writeNaive,
} from "./transcript.ts";

export const validatedDiskSession = (
  file: string,
  check?: (messages: readonly AnyMessage[]) => void,
): Session => {
  let live: readonly AnyMessage[] = read(file, check);

  const save = (next: readonly AnyMessage[]) => {
    live = next;
    writeNaive(file, next);
  };

  return {
    messages: () => live,
    set: save,
    commitTurn(reply, results) {
      const before = live;
      try {
        const edited = read(file, check, true);
        const next = attachTurn(edited, reply, results);
        validateHistory(next, check);
        save(next);
      } catch (err) {
        save(appendRevertNotice(attachTurn(before, reply, results), file, err));
      }
    },
  };
};
// #endregion run
