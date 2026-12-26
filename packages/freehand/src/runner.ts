// Harness-agnostic `Runner` interface + concrete `createFreehandRunner()` implementation
// built on `agentWith()`'s native stop-and-resume via `pendingToolCalls`.
// Strictly one-way `Frontend --> Runner --> Session`:
// - Zero `catalog.ts`, `store.ts`, or UI imports
// - Zero reverse callbacks (`askApproval`, `NoticeSink`) across the frontend seam
// - Streams canonical turn deltas, live tool output, notices, and approval pauses
//   over one `AsyncIterable<RunnerEvent>`

import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  pendingToolCalls,
  textPart,
  toolFailure,
  user,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  type Answer,
  type Execute,
} from "@ai-patterns/agent-loop";
import { createBashPolicy, type ApprovalReply } from "./approval.ts";
import {
  BASH_TOOL_SPEC,
  bashWith,
  commandOf,
  localExec,
  type ShellExecutor,
} from "./bash.ts";
import {
  combineSignals,
  DEFAULT_MAX_DOLLARS,
  DEFAULT_MAX_TURNS,
  resilient,
  TurnLimitError,
  type HarnessNotice,
  type ResilientOptions,
} from "./decorators.ts";
import { createMeter, ZERO_PRICE, type MeterStats, type Price } from "./meter.ts";
import { freehandSystem } from "./prompt.ts";
import type { FreehandSession, HistoryCheck } from "./session.ts";

export type RunnerModel = {
  readonly id: string;
  readonly model: Provider<AnyMessage, Part>;
  readonly price: Price;
  readonly meta?: { readonly contextWindow?: number };
  readonly makeCheck?: (
    system: readonly TextPart[],
    tools: readonly ToolSpec[],
  ) => HistoryCheck;
};

export type RunnerEvent =
  | { readonly type: "turn_start"; readonly turn: number }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_call";
      readonly call: ToolCall;
      readonly needsApproval: boolean;
    }
  | { readonly type: "tool_start"; readonly call: ToolCall }
  | {
      readonly type: "tool_output";
      readonly callId: string;
      readonly stream?: "stdout" | "stderr";
      readonly text: string;
    }
  | {
      readonly type: "tool_done";
      readonly call: ToolCall;
      readonly ok: boolean;
      readonly denied?: boolean;
      readonly elapsedMs: number;
      readonly output: string;
    }
  | { readonly type: "approval_needed"; readonly call: ToolCall }
  | { readonly type: "notice"; readonly notice: HarnessNotice }
  | { readonly type: "turn_end"; readonly end: End };

export type RunnerSnapshot = {
  readonly modelId?: string;
  readonly contextWindow?: number;
  readonly stats: MeterStats;
  readonly autoApprove: boolean;
};

export type FreehandRunnerOptions = {
  readonly cwd: string;
  readonly session: FreehandSession;
  readonly model?: RunnerModel;
  readonly autoApprove?: boolean;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly resilient?: ResilientOptions;
  readonly exec?: ShellExecutor;
};

export type Runner = {
  readonly run: (
    input: string | readonly (TextPart | FilePart)[],
    signal?: AbortSignal,
  ) => AsyncIterable<RunnerEvent>;
  readonly resume: (
    callId: string,
    reply: ApprovalReply,
    signal?: AbortSignal,
  ) => AsyncIterable<RunnerEvent>;
  readonly cancelPending: () => Promise<void>;
  readonly pendingApproval: () => Promise<ToolCall | undefined>;
  readonly setModel: (entry: RunnerModel | undefined) => void;
  readonly setAutoApprove: (next: boolean) => void;
  readonly snapshot: () => RunnerSnapshot;
  readonly messages: () => Promise<readonly AnyMessage[]>;
};

/**
 * Formats a tool call for human-readable presentation without coupling Views to `bash.ts`.
 * Returns `{ prefix, detail, label }` (e.g. `bash` -> `$ <cmd>`; other tools -> `<name> <summary>`).
 */
export function formatToolCall(call: ToolCall): {
  readonly prefix: string;
  readonly detail: string;
  readonly label: string;
} {
  const input =
    typeof call.input === "object" &&
    call.input !== null &&
    !Array.isArray(call.input)
      ? (call.input as Record<string, unknown>)
      : undefined;

  if (call.name === "bash") {
    const cmd = typeof input?.command === "string" ? input.command : "";
    if (cmd) return { prefix: "$", detail: cmd, label: `$ ${cmd}` };
    return { prefix: "$", detail: "bash", label: "bash" };
  }

  const pathArg =
    typeof input?.path === "string"
      ? input.path
      : typeof input?.file_path === "string"
        ? input.file_path
        : typeof input?.file === "string"
          ? input.file
          : undefined;
  if (pathArg) {
    return {
      prefix: call.name,
      detail: pathArg,
      label: `${call.name} ${pathArg}`,
    };
  }
  if (input && Object.keys(input).length > 0) {
    const summary = JSON.stringify(input);
    return {
      prefix: call.name,
      detail: summary,
      label: `${call.name} ${summary}`,
    };
  }
  return { prefix: call.name, detail: "", label: call.name };
}

/** Counts completed `model` turns since the last `user` message (survives pauses & restarts). */
export function turnsSinceLastUser(messages: readonly AnyMessage[]): number {
  let turns = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const from = messages[i]!.from;
    if (from === "user") break;
    if (from === "model") turns++;
  }
  return turns;
}

type AsyncChannel<T> = {
  readonly push: (value: T) => void;
  readonly close: () => void;
  readonly fail: (err: unknown) => void;
  readonly [Symbol.asyncIterator]: () => AsyncGenerator<T>;
};

function createChannel<T>(): AsyncChannel<T> {
  const queue: T[] = [];
  let waiting: ((res: IteratorResult<T>) => void) | undefined;
  let closed = false;
  let failure: { err: unknown } | undefined;

  return {
    push(value) {
      if (closed) return;
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve({ value, done: false });
      } else {
        queue.push(value);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve({ value: undefined as never, done: true });
      }
    },
    fail(err) {
      if (closed) return;
      closed = true;
      failure = { err };
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve({ value: undefined as never, done: true });
      }
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (closed) {
          if (failure) throw failure.err;
          return;
        }
        const next = await new Promise<IteratorResult<T>>((resolve) => {
          waiting = resolve;
        });
        if (next.done) {
          if (failure) throw failure.err;
          return;
        }
        yield next.value;
      }
    },
  };
}

export function createFreehandRunner(options: FreehandRunnerOptions): Runner {
  const {
    cwd,
    session,
    maxTurns = DEFAULT_MAX_TURNS,
    maxDollars = DEFAULT_MAX_DOLLARS,
  } = options;

  let activeModel: RunnerModel | undefined = options.model;
  const meter = createMeter(activeModel?.price ?? ZERO_PRICE);
  const policy = createBashPolicy(options.autoApprove ?? false);
  const system = freehandSystem(session.file, cwd);
  const exec = options.exec ?? localExec(cwd);

  let inFlight = false;
  let beforePrompt: readonly AnyMessage[] | undefined;
  let promptProgressed = false;

  // Per-stream mutable slots (bound only while a single run/resume is in flight).
  let activeEmit: ((ev: RunnerEvent) => void) | undefined;
  let pendingDecision:
    | { readonly callId: string; readonly reply: ApprovalReply }
    | undefined;

  const emit = (ev: RunnerEvent) => {
    activeEmit?.(ev);
  };

  const emitNotice = (notice: HarnessNotice) => {
    if (notice.type === "turn_start") {
      emit({ type: "turn_start", turn: notice.turn });
    } else {
      emit({ type: "notice", notice });
    }
  };

  // One-way wrapper around `session`: feeds per-call check/footer and converts
  // commit/rollback outcomes into RunnerEvents without Session calling back.
  const boundSession: FreehandSession = {
    file: session.file,
    messages: () => session.messages(),
    set: (next) => session.set(next),
    accept: () => session.accept(),
    rollback(err) {
      const recovered = session.rollback(err);
      if (recovered) {
        emitNotice({ type: "transcript_reverted", error: err });
      }
      return recovered;
    },
    async commitTurn(reply, results) {
      if (!session.commit) {
        await session.commitTurn(reply, results);
        return;
      }
      const outcome = session.commit(reply, results, {
        ...(activeModel?.makeCheck
          ? { check: activeModel.makeCheck(system, [BASH_TOOL_SPEC]) }
          : {}),
        footer: meter.line(),
      });
      if (outcome.kind === "edited") {
        emitNotice({
          type: "transcript_edited",
          before: outcome.before,
          after: outcome.after,
        });
      } else if (outcome.kind === "reverted") {
        emitNotice({ type: "transcript_reverted", error: outcome.error });
      }
    },
  };

  const tools = [
    bashWith(exec, (callId, chunk) => {
      emit({
        type: "tool_output",
        callId,
        stream: chunk.stream,
        text: chunk.text,
      });
    }),
  ];

  const model = resilient(
    (req) => {
      if (!activeModel) {
        throw new Error(
          "No model configured. Run /model (or Ctrl+L) to pick a model and enter an API key.",
        );
      }
      return activeModel.model(req);
    },
    boundSession,
    meter,
    emitNotice,
    options.resilient,
  );

  const execute = (answer: Answer): Execute =>
    async function* (calls, signal) {
      for (const call of calls) {
        signal?.throwIfAborted();

        const decision =
          pendingDecision?.callId === call.id ? pendingDecision.reply : undefined;
        if (decision) {
          pendingDecision = undefined;
          if (decision.kind === "deny") {
            const msg = decision.reason
              ? `user denied command: ${decision.reason}`
              : "user denied command";
            emit({
              type: "tool_done",
              call,
              ok: false,
              denied: true,
              elapsedMs: 0,
              output: msg,
            });
            yield toolFailure(call, new Error(msg));
            continue;
          }
          if (decision.kind === "allow_session") {
            policy.allowForSession(commandOf(call));
          }
        } else {
          const verdict = policy.policy(call);
          if (verdict === "deny") {
            const msg = "blocked by policy";
            emit({
              type: "tool_done",
              call,
              ok: false,
              denied: true,
              elapsedMs: 0,
              output: msg,
            });
            yield toolFailure(call, new Error(msg));
            continue;
          }
          if (verdict === "ask") {
            // Stop the sequential batch here; `loopWith` persists pending
            // `tool_call`s into `session` and exits cleanly for resume().
            return;
          }
        }

        const startedAt = Date.now();
        emit({ type: "tool_start", call });
        const res = await answer(call, signal);
        const elapsedMs = Date.now() - startedAt;
        if (res !== null) {
          const output = res.content
            .filter(isText)
            .map((p) => p.text)
            .join("\n");
          emit({
            type: "tool_done",
            call,
            ok: !res.error,
            elapsedMs,
            output,
          });
          yield res;
        } else {
          const msg = `unknown tool: ${call.name}`;
          emit({
            type: "tool_done",
            call,
            ok: false,
            elapsedMs,
            output: msg,
          });
          yield toolFailure(call, new Error(msg));
        }
      }
    };

  const agent = agentWith(model, tools, boundSession, execute);

  const rollbackIfNeeded = async () => {
    const current = await session.messages();
    if (!beforePrompt) {
      const pending = pendingToolCalls(current);
      if (pending.length > 0) {
        const failures = pending.map((c) =>
          toolFailure(c, new Error("aborted")),
        );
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
    externalSignal?: AbortSignal,
  ): AsyncIterable<RunnerEvent> => ({
    async *[Symbol.asyncIterator]() {
      if (inFlight) {
        throw new Error("Runner already has an active run.");
      }
      inFlight = true;

      const localAc = new AbortController();
      const { signal, unlink } = combineSignals(
        localAc.signal,
        externalSignal,
      );
      const ch = createChannel<RunnerEvent>();
      activeEmit = (ev) => ch.push(ev);

      const pump = (async () => {
        let started = false;
        try {
          const messages = await buildMessages();
          started = true;
          let completedTurns = turnsSinceLastUser(messages);
          let turnHadToolCalls = false;

          for await (const chunk of agent({ system, messages, signal })) {
            if (isReasoning(chunk)) {
              ch.push({ type: "reasoning_delta", text: chunk.text });
            } else if (isText(chunk)) {
              promptProgressed = true;
              ch.push({ type: "text_delta", text: chunk.text });
            } else if (isToolCall(chunk)) {
              turnHadToolCalls = true;
              const needsApproval =
                policy.policy(chunk) === "ask" &&
                pendingDecision?.callId !== chunk.id;
              ch.push({ type: "tool_call", call: chunk, needsApproval });
            } else if (isEnd(chunk)) {
              promptProgressed = true;
              ch.push({ type: "turn_end", end: chunk });
              completedTurns++;
              const willContinue =
                turnHadToolCalls || chunk.reason === "pause";
              turnHadToolCalls = false;
              if (willContinue) {
                if (completedTurns >= maxTurns) {
                  throw new TurnLimitError(maxTurns);
                }
                if (meter.stats().dollars >= maxDollars) {
                  throw new Error(`maxDollars ($${maxDollars}) reached`);
                }
              }
            }
          }

          const remaining = pendingToolCalls(await session.messages());
          if (remaining.length > 0) {
            ch.push({ type: "approval_needed", call: remaining[0]! });
          } else {
            beforePrompt = undefined;
            promptProgressed = false;
          }
          ch.close();
        } catch (err) {
          pendingDecision = undefined;
          if (started) {
            await rollbackIfNeeded();
            beforePrompt = undefined;
            promptProgressed = false;
          }
          ch.fail(err);
        }
      })();

      try {
        for await (const ev of ch) {
          yield ev;
        }
      } finally {
        if (!localAc.signal.aborted) {
          localAc.abort(new DOMException("Consumer stopped", "AbortError"));
        }
        await pump.catch(() => {});
        unlink();
        activeEmit = undefined;
        pendingDecision = undefined;
        inFlight = false;
      }
    },
  });

  const normalizeParts = (
    input: string | readonly (TextPart | FilePart)[],
  ): readonly (TextPart | FilePart)[] => {
    if (typeof input === "string") {
      const trimmed = input.trim();
      return trimmed ? [textPart(trimmed)] : [];
    }
    return input;
  };

  return {
    run(input, signal) {
      const parts = normalizeParts(input);
      return drive(async () => {
        const existing = await session.messages();
        if (pendingToolCalls(existing).length > 0) {
          throw new Error(
            "Cannot start a new prompt while a tool call is awaiting approval. Call resume() or cancelPending() first.",
          );
        }
        beforePrompt = [...existing];
        promptProgressed = false;
        return parts.length > 0 ? [...existing, user(...parts)] : existing;
      }, signal);
    },

    resume(callId, reply, signal) {
      return drive(async () => {
        const existing = await session.messages();
        const pending = pendingToolCalls(existing);
        const target = pending[0];
        if (!target || target.id !== callId) {
          throw new Error(
            `No pending approval for call "${callId}".`,
          );
        }
        pendingDecision = { callId, reply };
        return existing;
      }, signal);
    },

    async cancelPending() {
      if (inFlight) {
        throw new Error("Cannot cancel pending approval while a run is active.");
      }
      const current = await session.messages();
      const pending = pendingToolCalls(current);
      if (pending.length === 0) {
        beforePrompt = undefined;
        promptProgressed = false;
        return;
      }
      // If turn 1 itself paused before any tool completed, roll back cleanly to beforePrompt.
      if (
        beforePrompt !== undefined &&
        current.length <= beforePrompt.length + 2
      ) {
        await session.set(beforePrompt);
      } else {
        const failures = pending.map((c) =>
          toolFailure(c, new Error("user cancelled command")),
        );
        await session.set(attachTurn(current, [], failures));
      }
      beforePrompt = undefined;
      promptProgressed = false;
    },

    async pendingApproval() {
      const pending = pendingToolCalls(await session.messages());
      return pending[0];
    },

    setModel(entry) {
      activeModel = entry;
      meter.setPrice(entry?.price ?? ZERO_PRICE);
    },

    setAutoApprove(next) {
      policy.setAutoApprove(next);
    },

    snapshot() {
      return {
        ...(activeModel !== undefined && { modelId: activeModel.id }),
        ...(activeModel?.meta?.contextWindow !== undefined && {
          contextWindow: activeModel.meta.contextWindow,
        }),
        stats: meter.stats(),
        autoApprove: policy.isAutoApprove(),
      };
    },

    async messages() {
      return session.messages();
    },
  };
}
