// Shared imperative Freehand turn runner used by CLI (-p), interactive TUI, and ACP server.
// Keeps the underlying `Provider` stream strictly canonical `Part | End` while handling
// transient/empty retries, HTTP 400 rollback, turn/dollar caps, bash approvals, and
// tool lifecycle sequentially top-to-bottom.

import {
  append,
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
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { answerWith } from "@ai-patterns/agent-loop";
import type { AskUser, BashPolicy } from "./approval.ts";
import { bashWith, commandOf, localExec, type ShellExecutor } from "./bash.ts";
import type { Meter } from "./meter.ts";
import { isRevertable, type FreehandSession } from "./session.ts";

export const DEFAULT_MAX_TURNS = 40;
export const DEFAULT_MAX_DOLLARS = 20;
export const DEFAULT_MAX_TRANSIENT_RETRIES = 2;
export const DEFAULT_TRANSIENT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_EMPTY_RETRIES = 2;

export class TurnLimitError extends Error {
  constructor(limit: number) {
    super(`maxTurns (${limit}) reached`);
    this.name = "TurnLimitError";
  }
}

export type RunnerEvent =
  | { type: "turn_start"; turn: number }
  | { type: "retry_transient"; attempt: number; max: number; error: unknown }
  | { type: "retry_empty"; attempt: number; max: number }
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "turn_end"; end: End }
  | { type: "tool_pending"; call: ToolCall; needsApproval: boolean }
  | { type: "tool_start"; call: ToolCall }
  | {
      type: "tool_output";
      callId: string;
      stream: "stdout" | "stderr";
      text: string;
    }
  | {
      type: "tool_end";
      call: ToolCall;
      result: ToolResult | undefined;
      elapsedMs: number;
      denied: boolean;
    };

export type RunTurnOptions = {
  /** User prompt text or multimodal parts to append before running the loop. */
  prompt: string | readonly (TextPart | FilePart)[];
  /** Returns the active model provider (re-read on each turn for mid-session swaps). */
  getModel: () => Provider<AnyMessage, Part>;
  session: FreehandSession;
  system?: readonly TextPart[];
  cwd: string;
  /** Optional shell executor override (defaults to `localExec(cwd)`). */
  exec?: ShellExecutor;
  meter: Meter;
  policy: BashPolicy;
  askUser: AskUser;
  maxTurns?: number;
  maxDollars?: number;
  maxTransientRetries?: number;
  transientBaseDelayMs?: number;
  maxEmptyRetries?: number;
  signal?: AbortSignal;
  onEvent?: (event: RunnerEvent) => void;
};

export type RunTurnResult = {
  readonly lastEnd: End | undefined;
  readonly progressed: boolean;
};

/** Combines a local abort signal with an optional external signal without leaking listeners. */
export const combineSignals = (
  local: AbortSignal,
  external?: AbortSignal,
): { signal: AbortSignal; unlink: () => void } => {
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

export const isTransientError = (err: unknown): boolean => {
  const e = err as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  } | null;
  const status = e?.status ?? e?.statusCode;
  if (
    status === 429 ||
    (typeof status === "number" && status >= 500 && status < 600)
  ) {
    return true;
  }
  const msg = String(e?.message ?? "");
  return /rate.?limit|overloaded|ECONNRESET|ETIMEDOUT|fetch failed|502|503|504/i.test(
    msg,
  );
};

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

const isPaused = (message: AnyMessage | undefined): boolean =>
  message?.from === "model" && message.end === "pause";

/**
 * Runs one user prompt through the Freehand agent loop until the model finishes
 * without tool calls, hits a cap, or is aborted.
 *
 * Safety invariant: if an error or abort occurs before any progress is made, or
 * would leave an orphaned `tool_call` in `session`, history rolls back to `beforePrompt`.
 */
export async function runTurn(opts: RunTurnOptions): Promise<RunTurnResult> {
  const {
    prompt,
    getModel,
    session,
    system,
    cwd,
    meter,
    policy,
    askUser,
    signal,
    onEvent,
  } = opts;
  const maxTurns = opts.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxDollars = opts.maxDollars ?? DEFAULT_MAX_DOLLARS;
  const maxTransientRetries =
    opts.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES;
  const transientBaseDelayMs =
    opts.transientBaseDelayMs ?? DEFAULT_TRANSIENT_BASE_DELAY_MS;
  const maxEmptyRetries = opts.maxEmptyRetries ?? DEFAULT_MAX_EMPTY_RETRIES;

  const emit = (ev: RunnerEvent) => {
    onEvent?.(ev);
  };

  const exec = opts.exec ?? localExec(cwd);
  const tools = [
    bashWith(exec, ({ callId, stream, text }) =>
      emit({ type: "tool_output", callId, stream, text }),
    ),
  ];
  const toolSpecs: readonly ToolSpec[] = tools.map((t) => t.spec);
  const answer = answerWith(tools);

  const userParts = typeof prompt === "string" ? [textPart(prompt)] : prompt;
  const beforePrompt = [...(await session.messages())];
  await session.set([...beforePrompt, user(...userParts)]);

  let progressed = false;
  let lastEnd: End | undefined;
  let promptTurns = 0;

  const checkBudget = () => {
    if (promptTurns >= maxTurns) {
      throw new TurnLimitError(maxTurns);
    }
    if (meter.stats().dollars >= maxDollars) {
      throw new Error(`maxDollars ($${maxDollars}) reached`);
    }
  };

  const emitChunk = (chunk: Part | End) => {
    if (isReasoning(chunk)) {
      emit({ type: "reasoning_delta", text: chunk.text });
    } else if (isText(chunk)) {
      progressed = true;
      emit({ type: "text_delta", text: chunk.text });
    } else if (isEnd(chunk)) {
      progressed = true;
      lastEnd = chunk;
      meter.record(chunk.usage, true);
      emit({ type: "turn_end", end: chunk });
    }
  };

  /** Executes one logical model hit with HTTP 400 rollback, transient retries, and empty-reply retries. */
  const askModel = async (): Promise<readonly AnyMessage[]> => {
    emit({ type: "turn_start", turn: meter.stats().turn + 1 });

    for (let emptyAttempt = 0; ; emptyAttempt++) {
      const buffered: (Part | End)[] = [];
      let reply: readonly AnyMessage[] = [];
      let hasContent = false;
      let keepEmpty = false;
      let discardedUsage: End["usage"];

      let messages = await session.messages();
      let rollbackUsed = false;

      for (let transientAttempt = 0; ; ) {
        let accepted = false;
        let yielded = false;
        try {
          for await (const chunk of getModel()({
            ...(system !== undefined && { system }),
            messages,
            tools: toolSpecs,
            ...(signal !== undefined && { signal }),
          })) {
            yielded = true;
            if (!accepted) {
              accepted = true;
              session.accept();
            }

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
            if (isEnd(chunk)) {
              discardedUsage = chunk.usage;
            }

            reply = append(reply, chunk);

            if (hasContent) {
              if (buffered.length > 0) {
                for (const b of buffered) emitChunk(b);
                buffered.length = 0;
              }
              emitChunk(chunk);
            } else {
              buffered.push(chunk);
            }
          }
          break;
        } catch (err) {
          // 1. Pre-stream HTTP 400 after a disk transcript edit -> rollback and retry once.
          if (!accepted && !rollbackUsed && isRevertable(err)) {
            const recovered = session.rollback(err);
            if (recovered) {
              messages = recovered;
              rollbackUsed = true;
              buffered.length = 0;
              reply = [];
              continue;
            }
          }

          // 2. Pre-stream transient 429/5xx/network error -> exponential backoff retry.
          if (
            !yielded &&
            !signal?.aborted &&
            transientAttempt < maxTransientRetries &&
            isTransientError(err)
          ) {
            transientAttempt++;
            emit({
              type: "retry_transient",
              attempt: transientAttempt,
              max: maxTransientRetries,
              error: err,
            });
            await sleep(
              transientBaseDelayMs * 2 ** (transientAttempt - 1),
              signal,
            );
            buffered.length = 0;
            reply = [];
            continue;
          }

          throw err;
        }
      }

      if (hasContent || keepEmpty || emptyAttempt >= maxEmptyRetries) {
        for (const b of buffered) emitChunk(b);
        return reply;
      }

      // Record any billed tokens from the empty attempt without advancing the turn counter.
      if (discardedUsage) meter.record(discardedUsage, false);
      emit({
        type: "retry_empty",
        attempt: emptyAttempt + 1,
        max: maxEmptyRetries,
      });
    }
  };

  try {
    for (;;) {
      let reply: readonly AnyMessage[] = [];
      let paused = false;

      do {
        if (paused) checkBudget();
        reply = await askModel();
        promptTurns++;
        const pending = pendingToolCalls(reply);
        if (pending.length === 0 && reply.length > 0) {
          await session.set([...(await session.messages()), ...reply]);
        }
        paused = isPaused(reply.at(-1));
      } while (paused);

      const calls = pendingToolCalls(reply);
      if (calls.length === 0) {
        return { lastEnd, progressed };
      }

      checkBudget();

      // Sequential approval + tool execution in explicit top-to-bottom order.
      const results: ToolResult[] = [];
      for (const call of calls) {
        const verdict = policy.policy(call);
        emit({ type: "tool_pending", call, needsApproval: verdict === "ask" });

        let started = 0;
        let result: ToolResult | undefined;
        let denied = false;
        try {
          if (verdict === "deny") {
            denied = true;
            result = toolFailure(call, new Error("blocked by policy"));
            results.push(result);
            continue;
          }

          if (verdict === "ask") {
            const approval = await askUser(call, signal);
            if (approval.kind === "deny") {
              denied = true;
              const msg = approval.reason
                ? `user denied command: ${approval.reason}`
                : "user denied command";
              result = toolFailure(call, new Error(msg));
              results.push(result);
              continue;
            }
            if (approval.kind === "allow_session") {
              policy.allowForSession(commandOf(call));
            }
          }

          started = Date.now();
          emit({ type: "tool_start", call });
          result =
            (await answer(call, signal)) ??
            toolFailure(call, new Error(`unknown tool: ${call.name}`));
          results.push(result);
        } finally {
          emit({
            type: "tool_end",
            call,
            result,
            elapsedMs: started > 0 ? Date.now() - started : 0,
            denied,
          });
        }
      }

      await session.commitTurn(reply, results);
    }
  } catch (err) {
    const current = await session.messages();
    if (!progressed || pendingToolCalls(current).length > 0) {
      await session.set(beforePrompt);
    }
    throw err;
  }
}
