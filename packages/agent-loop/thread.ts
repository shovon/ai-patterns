// Minimal interactive conversation handle (`Thread`) over a stateful `(Provider, Session)`.
//
// `Thread` is the first step out of `Provider`: it owns conversation-level transaction
// safety (delta `send`, durable stop-and-resume `resume`, teardown-awaiting `cancel` with
// `beforePrompt` rollback, and read-only `messages`) while streaming canonical `C | End`.

// #region thread
import {
  isEnd,
  isText,
  isToolResult,
  pendingToolCalls,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type End,
  type Part,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { LoopRequest } from "./loop.ts";
import { attachTurn, type Session } from "./session.ts";

/** Delta user input accepted by `Thread.send()`. */
export type ThreadInput = string | readonly Part[];

/** Per-call options forwarded to the underlying `Provider` (plus optional `signal`). */
export type ThreadOptions<Extra extends object = Record<never, never>> =
  Extra & {
    readonly signal?: AbortSignal;
  };

type ThreadOptionArgs<Extra extends object> =
  Record<never, never> extends Extra
    ? [options?: ThreadOptions<Extra>]
    : [options: ThreadOptions<Extra>];

/**
 * Minimal, domain-agnostic conversation handle over `(Provider, Session)`.
 *
 * - `send`: transitions `idle -> running` (appends `user(input)`, streams `C | End`).
 * - `resume`: transitions `awaiting -> running` (continues durable `pendingToolCalls`
 *   with optional caller-supplied `ToolResult[]` and/or per-call `Extra` request data).
 * - `cancel`: transitions `running | awaiting -> idle` (aborts + awaits teardown when
 *   running; rolls back turn-1 pause or fails remaining `pendingToolCalls` when paused).
 * - `messages`: read-only view of the authoritative transcript in `Session`.
 */
export type Thread<
  C extends Part = Part | ToolResult,
  Extra extends object = Record<never, never>,
> = {
  readonly send: (
    input: ThreadInput,
    ...args: ThreadOptionArgs<Extra>
  ) => AsyncIterable<C | End>;
  readonly resume: (
    results?: readonly ToolResult[],
    ...args: ThreadOptionArgs<Extra>
  ) => AsyncIterable<C | End>;
  readonly cancel: (reason?: string) => Promise<void>;
  readonly messages: () => Promise<readonly AnyMessage[]>;
};

const linkSignals = (
  local: AbortSignal,
  external?: AbortSignal,
): { readonly signal: AbortSignal; readonly unlink: () => void } => {
  if (!external) return { signal: local, unlink: () => {} };
  const combined = new AbortController();
  const onLocal = () => combined.abort(local.reason);
  const onExternal = () => combined.abort(external.reason);
  if (local.aborted) {
    onLocal();
    return { signal: combined.signal, unlink: () => {} };
  }
  if (external.aborted) {
    onExternal();
    return { signal: combined.signal, unlink: () => {} };
  }
  local.addEventListener("abort", onLocal, { once: true });
  external.addEventListener("abort", onExternal, { once: true });
  return {
    signal: combined.signal,
    unlink: () => {
      local.removeEventListener("abort", onLocal);
      external.removeEventListener("abort", onExternal);
    },
  };
};

const normalizeInput = (input: ThreadInput): readonly Part[] => {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed ? [textPart(trimmed)] : [];
  }
  return input;
};

type ActiveRun = {
  readonly ac: AbortController;
  readonly done: Promise<void>;
  readonly abortInYield: (reason?: string) => Promise<void>;
  inYield: boolean;
};

/**
 * Wraps an already-composed stateful `Provider` (such as `agentWith()` or `loopWith()`)
 * and its `Session` into a 4-method `Thread`.
 *
 * `createThread` is the Level 3 (mutable stateful) default over `Session`: it keeps
 * durable turn and pause state in plain JSON `AnyMessage[]`, enforces single-flight
 * execution, rolls back incomplete turns to `beforePrompt` on error/abort/turn-1 cancel,
 * and awaits full teardown on `cancel()`.
 */
export function createThread<R extends LoopRequest, C extends Part>(
  agent: (request: R) => AsyncIterable<C | End>,
  session: Session,
): Thread<C, Omit<R, "messages" | "signal">> {
  type Extra = Omit<R, "messages" | "signal">;

  let activeRun: ActiveRun | undefined;
  let beforePrompt: readonly AnyMessage[] | undefined;
  let promptProgressed = false;
  let promptHadToolResult = false;

  const rollbackOnFailure = async (reason = "aborted"): Promise<void> => {
    const current = await session.messages();
    if (!beforePrompt || promptHadToolResult) {
      const pending = pendingToolCalls(current);
      if (pending.length > 0) {
        const failures = pending.map((c) => toolFailure(c, new Error(reason)));
        await session.set(attachTurn(current, [], failures));
      }
      return;
    }
    const hasTrailingUnansweredUser =
      current.length > beforePrompt.length && current.at(-1)?.from === "user";
    if (
      !promptProgressed ||
      pendingToolCalls(current).length > 0 ||
      hasTrailingUnansweredUser
    ) {
      await session.set(beforePrompt);
    }
  };

  const drive = (
    buildMessages: () => Promise<readonly AnyMessage[]>,
    options?: ThreadOptions<Extra>,
  ): AsyncIterable<C | End> => ({
    async *[Symbol.asyncIterator]() {
      if (activeRun) {
        throw new Error(
          "Thread already has an active run; wait for it to finish or call cancel() first.",
        );
      }

      const { signal: externalSignal, ...extra } = (options ?? {}) as Record<
        string,
        unknown
      > & { signal?: AbortSignal };
      const localAc = new AbortController();
      const { signal, unlink } = linkSignals(localAc.signal, externalSignal);

      let resolveDone!: () => void;
      const done = new Promise<void>((r) => {
        resolveDone = r;
      });

      let iter: AsyncIterator<C | End> | undefined;
      let started = false;
      let completedNormally = false;
      let cleanedUp: Promise<void> | undefined;

      const teardown = (rollbackReason?: string): Promise<void> => {
        if (cleanedUp) return cleanedUp;
        cleanedUp = (async () => {
          try {
            await iter?.return?.();
          } catch {
            // ignore teardown errors from aborted iterator
          }
          if (started && !completedNormally) {
            const effectiveReason =
              rollbackReason ??
              (localAc.signal.aborted &&
              localAc.signal.reason instanceof Error &&
              localAc.signal.reason.message
                ? localAc.signal.reason.message
                : undefined);
            await rollbackOnFailure(effectiveReason);
            beforePrompt = undefined;
            promptProgressed = false;
            promptHadToolResult = false;
          }
          unlink();
          if (activeRun === run) activeRun = undefined;
        })();
        return cleanedUp;
      };

      const run: ActiveRun = {
        ac: localAc,
        done,
        inYield: false,
        abortInYield: (reason) => teardown(reason ?? "cancelled"),
      };
      activeRun = run;

      try {
        const messages = await buildMessages();
        started = true;
        const request = {
          ...extra,
          messages,
          signal,
        } as R;
        iter = agent(request)[Symbol.asyncIterator]();

        for (;;) {
          const next = await iter.next();
          if (next.done) break;
          const chunk = next.value;
          if (isText(chunk) || isEnd(chunk)) {
            promptProgressed = true;
          }
          if (isToolResult(chunk)) {
            promptProgressed = true;
            promptHadToolResult = true;
          }
          run.inYield = true;
          try {
            yield chunk;
          } finally {
            run.inYield = false;
          }
          if (localAc.signal.aborted) {
            throw (
              localAc.signal.reason ??
              new DOMException("Cancelled", "AbortError")
            );
          }
        }

        completedNormally = true;
        const remaining = pendingToolCalls(await session.messages());
        if (remaining.length === 0) {
          beforePrompt = undefined;
          promptProgressed = false;
          promptHadToolResult = false;
        }
      } catch (err) {
        await teardown();
        throw err;
      } finally {
        if (!completedNormally && !localAc.signal.aborted) {
          localAc.abort(new DOMException("Consumer stopped", "AbortError"));
        }
        await teardown();
        resolveDone();
      }
    },
  });

  return {
    send(input, ...args) {
      const options = args[0];
      const parts = normalizeInput(input);
      return drive(async () => {
        const existing = await session.messages();
        if (pendingToolCalls(existing).length > 0) {
          throw new Error(
            "Cannot send a new prompt while tool calls are pending. Call resume() or cancel() first.",
          );
        }
        beforePrompt = [...existing];
        promptProgressed = false;
        promptHadToolResult = false;
        return parts.length > 0 ? [...existing, user(...parts)] : existing;
      }, options);
    },

    resume(results, ...args) {
      const options = args[0];
      return drive(async () => {
        const existing = await session.messages();
        const pending = pendingToolCalls(existing);
        if (pending.length === 0) {
          throw new Error("No pending tool calls to resume.");
        }
        if (results && results.length > 0) {
          promptProgressed = true;
          promptHadToolResult = true;
          return attachTurn(existing, [], results);
        }
        return existing;
      }, options);
    },

    async cancel(reason) {
      const run = activeRun;
      if (run) {
        if (!run.ac.signal.aborted) {
          run.ac.abort(new DOMException(reason ?? "Cancelled", "AbortError"));
        }
        if (run.inYield) {
          await run.abortInYield(reason);
        } else {
          await run.done;
        }
        return;
      }

      const current = await session.messages();
      const pending = pendingToolCalls(current);
      if (pending.length === 0) {
        beforePrompt = undefined;
        promptProgressed = false;
        promptHadToolResult = false;
        return;
      }

      // If turn 1 itself paused before any tool completed, roll back cleanly to beforePrompt.
      if (
        beforePrompt !== undefined &&
        !promptHadToolResult &&
        current.length <= beforePrompt.length + 2
      ) {
        await session.set(beforePrompt);
      } else {
        const failures = pending.map((c) =>
          toolFailure(c, new Error(reason ?? "cancelled")),
        );
        await session.set(attachTurn(current, [], failures));
      }
      beforePrompt = undefined;
      promptProgressed = false;
      promptHadToolResult = false;
    },

    async messages() {
      return session.messages();
    },
  };
}
// #endregion thread
