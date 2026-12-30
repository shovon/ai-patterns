// Chapter 5: Hardened `freehandSession` implementing `Session & RollbackHandle`
// using `@ai-patterns/conversation`'s `stripForStorage` / `restoreNative` and
// `@ai-patterns/resilience`'s `withRollback`.

// #region run
import {
  restoreNative,
  stripForStorage,
  toolFailure,
  type AnyMessage,
} from "@ai-patterns/conversation";
import {
  attachTurn,
  sequential,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import type { RollbackHandle } from "@ai-patterns/resilience";
import {
  appendRevertNotice,
  read,
  validateHistory,
  withFooter,
  write,
} from "./transcript.ts";

export type FreehandSessionOptions = {
  file: string;
  check?: (messages: readonly AnyMessage[]) => void;
  policy?: (
    before: readonly AnyMessage[],
    after: readonly AnyMessage[],
  ) => void;
  footer?: () => string;
};

export type FreehandSession = Session & RollbackHandle;

export function freehandSession({
  file,
  check,
  policy,
  footer,
}: FreehandSessionOptions): FreehandSession {
  let live: readonly AnyMessage[] = read(file, check);
  let disk: readonly AnyMessage[] = stripForStorage(live);
  let fallback: readonly AnyMessage[] | undefined;

  // Single sync point: every transition updates memory AND re-projects transcript.json.
  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForStorage(next);
    write(file, disk);
  };

  return {
    messages: () => live,

    set(next) {
      fallback = undefined;
      project(next);
    },

    commitTurn(reply, results) {
      const beforeDisk = disk;
      const beforeLive = live;
      // Attach Channel 3 `[harness]` footer to a copy so already-yielded UI results stay pure.
      const committed = footer ? withFooter(results, footer()) : results;

      try {
        const edited = read(file, check, true);
        const changed = JSON.stringify(edited) !== JSON.stringify(beforeDisk);
        if (changed) policy?.(beforeDisk, edited);

        const base = changed ? restoreNative(edited, beforeLive) : beforeLive;
        const next = attachTurn(base, reply, committed);
        if (changed) validateHistory(next, check);

        fallback = changed ? attachTurn(beforeLive, reply, committed) : undefined;
        project(next);
      } catch (err) {
        fallback = undefined;
        project(
          appendRevertNotice(
            attachTurn(beforeLive, reply, committed),
            file,
            err,
          ),
        );
      }
    },

    accept() {
      fallback = undefined;
    },

    rollback(err) {
      if (!fallback) return undefined;
      const restored = appendRevertNotice(fallback, file, err);
      fallback = undefined;
      project(restored);
      return live;
    },
  };
}

export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) =>
    (await answer(call, signal)) ??
    toolFailure(call, new Error(`unknown tool: ${call.name}`)),
  );
// #endregion run
