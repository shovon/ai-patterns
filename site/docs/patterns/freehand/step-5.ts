// Chapter 5: Hardened `freehandSession` (atomic writes, `stripForDisc`, `restoreNative`,
// policy checks, single `project()` sync point) paired with a generic `withRollback` decorator.

// #region run
import {
  isEnd,
  isText,
  isToolCall,
  toolFailure,
  type AnyMessage,
  type End,
  type Part,
  type Takes,
} from "@ai-patterns/conversation";
import {
  attachTurn,
  sequential,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import {
  appendRevertNotice,
  read,
  restoreNative,
  stripForDisc,
  validateHistory,
  withFooter,
  write,
} from "./transcript.ts";

/** Retries empty model replies (no text or tool calls) without committing empty turns. */
export const retryEmpty =
  <R, Out extends Part>(
    model: Takes<R, Out>,
    maxRetries = 2,
  ): Takes<R, Out> =>
  async function* (request) {
    for (let attempt = 0; ; attempt++) {
      const buffered: (Out | End)[] = [];
      let hasContent = false;
      let keepEmpty = false;
      for await (const chunk of model(request)) {
        if (
          (isText(chunk) && chunk.text.trim() !== "") ||
          isToolCall(chunk)
        ) {
          hasContent = true;
        }
        if (
          isEnd(chunk) &&
          (chunk.reason === "pause" || chunk.reason === "length")
        ) {
          keepEmpty = true;
        }
        if (hasContent) {
          if (buffered.length > 0) {
            yield* buffered;
            buffered.length = 0;
          }
          yield chunk;
        } else {
          buffered.push(chunk);
        }
      }
      if (hasContent || keepEmpty || attempt >= maxRetries) {
        yield* buffered;
        return;
      }
    }
  };

/** Pre-stream rejection recovery decorator (e.g., HTTP 400 rollback on a bad model edit). */
export const withRollback =
  <R extends { messages: readonly AnyMessage[] }, Out extends Part>(
    model: Takes<R, Out>,
    onAccept: () => void,
    onReject: (err: unknown) => readonly AnyMessage[] | undefined,
  ): Takes<R, Out> =>
  async function* (request) {
    let accepted = false;
    try {
      for await (const chunk of model(request)) {
        if (!accepted) {
          accepted = true;
          onAccept();
        }
        yield chunk;
      }
    } catch (err) {
      if (accepted) throw err;
      const recovered = onReject(err);
      if (!recovered) throw err;
      yield* model({ ...request, messages: recovered });
    }
  };

export type FreehandSessionOptions = {
  file: string;
  check?: (messages: readonly AnyMessage[]) => void;
  policy?: (
    before: readonly AnyMessage[],
    after: readonly AnyMessage[],
  ) => void;
  footer?: () => string;
};

export type FreehandSession = Session & {
  accept: () => void;
  rollback: (err: unknown) => readonly AnyMessage[] | undefined;
};

export function freehandSession({
  file,
  check,
  policy,
  footer,
}: FreehandSessionOptions): FreehandSession {
  let live: readonly AnyMessage[] = read(file, check);
  let disk: readonly AnyMessage[] = stripForDisc(live);
  let fallback: readonly AnyMessage[] | undefined;

  // Single sync point: every transition updates memory AND re-projects transcript.json.
  const project = (next: readonly AnyMessage[]) => {
    live = next;
    disk = stripForDisc(next);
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
