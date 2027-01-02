// Harness-agnostic `Runner` interface + concrete `createRunner()` implementation
// built on `agentWith()`'s native stop-and-resume via `pendingToolCalls`.
// Strictly one-way `Frontend --> Runner --> Session`:
// - Zero built-in tool, `catalog.ts`, `store.ts`, or UI imports
// - Zero reverse callbacks (`askApproval`, `NoticeSink`) across the frontend seam
// - Streams canonical turn deltas, live tool output, notices, assessments, and
//   approval pauses over one `AsyncIterable<RunnerEvent>`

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
  type Request,
  type ShapeSpec,
  type TextPart,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  answerWith,
  createThread,
  firstAnswer,
  loopWith,
  type Answer,
  type Execute,
} from "@ai-patterns/agent-loop";
import {
  createMeter,
  ZERO_PRICE,
  type HistoryCheck,
  type MeterStats,
  type Price,
} from "@ai-patterns/catalog";
import {
  createTriage,
  sessionScopeKey,
  type ApprovalReply,
} from "./approval.ts";
import {
  DEFAULT_MAX_DOLLARS,
  DEFAULT_MAX_TURNS,
  HookStopError,
  resilientWithFallbacks,
  TurnLimitError,
  type FailoverCandidate,
  type HarnessNotice,
  type ResilientOptions,
} from "./decorators.ts";
import {
  runPostTurnHook,
  toPostTurnContext,
  type MeterContext,
} from "./meter.ts";
import { composeSystemPrompt } from "./prompt.ts";
import type { DiskSession } from "./session.ts";
import {
  defaultPresentation,
  resolvePresentation,
  type HarnessTool,
  type HarnessToolRuntime,
  type ToolAssessment,
} from "./tools.ts";
import {
  createRunTrace,
  parsePromptInput,
  sanitizePromptInput,
  type RunTrace,
  type SanitizedPromptInput,
  type TraceFields,
} from "./trace.ts";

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

type RunnerEventBody =
  | { readonly type: "turn_start"; readonly turn: number }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_call";
      readonly call: ToolCall;
      readonly needsApproval: boolean;
      readonly assessment?: ToolAssessment;
    }
  | {
      readonly type: "tool_start";
      readonly call: ToolCall;
      readonly assessment?: ToolAssessment;
    }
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
  | {
      readonly type: "approval_needed";
      readonly call: ToolCall;
      readonly assessment?: ToolAssessment;
    }
  | {
      readonly type: "steer_applied";
      readonly input: SanitizedPromptInput;
      readonly count: number;
    }
  | { readonly type: "notice"; readonly notice: HarnessNotice }
  | { readonly type: "turn_end"; readonly end: End };

export type RunnerEvent = RunnerEventBody & Partial<TraceFields>;

export type RunnerSnapshot = {
  readonly modelId?: string;
  readonly lastServedModelId?: string;
  readonly fallbacks?: readonly string[];
  readonly contextWindow?: number;
  readonly stats: MeterStats;
  readonly autoApprove: boolean;
  readonly queuedSteers: number;
};

export type DynamicTools = {
  readonly getTools: () => readonly HarnessTool[];
  readonly waitForRefresh?: (signal?: AbortSignal) => Promise<void>;
};

export type RunnerTools =
  | readonly HarnessTool[]
  | (() => readonly HarnessTool[])
  | DynamicTools;

export const DEFAULT_MAX_TOOL_CONCURRENCY = 8;

export type RunnerOptions = {
  readonly cwd: string;
  readonly session: DiskSession;
  readonly tools?: RunnerTools;
  readonly model?: RunnerModel;
  readonly fallbacks?: readonly RunnerModel[];
  readonly system?: string;
  readonly appendSystem?: string;
  readonly shape?: ShapeSpec;
  readonly shapeDefaultName?: string;
  readonly postTurnCmd?: string;
  readonly postTurnTimeoutMs?: number;
  readonly autoApprove?: boolean;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly maxToolConcurrency?: number;
  readonly resilient?: ResilientOptions;
  readonly env?: NodeJS.ProcessEnv;
  /** Propagated `AIP_OBSERVER` value for `--post-turn` hooks when observers are active. */
  readonly observerEnv?: string;
};

export type RunnerRunOptions = {
  readonly trace?: RunTrace;
};

export type TranscriptState = "empty" | "resumable" | "completed";

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const providerIdFromModelId = (modelId: string): string | undefined => {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : undefined;
};

/**
 * Applies the CLI's default `shape.settings[providerId].name` fallback for the
 * active model right before calling the provider, while leaving `@ai-patterns/catalog`
 * and provider adapters verbatim.
 *
 * Injects `name` only when:
 * - `shape.settings` is absent or empty, OR
 * - `shape.settings[providerId]` is undefined or a plain object whose `name` is `undefined`.
 *
 * Guardrail: if the caller explicitly supplied `settings` for other providers
 * (e.g., `settings.openai`) and runs against a different provider, returns
 * `shape` untouched so vendor hints are never silently dropped.
 */
export function resolveShapeForModel(
  shape: ShapeSpec,
  modelId: string,
  defaultName = "response",
): ShapeSpec {
  const providerId = providerIdFromModelId(modelId);
  if (!providerId) return shape;

  const settings = shape.settings;
  if (settings === undefined) {
    return {
      ...shape,
      settings: { [providerId]: { name: defaultName } },
    };
  }
  if (!isPlainObject(settings)) return shape;

  if (Object.hasOwn(settings, providerId)) {
    const own = settings[providerId];
    if (own === undefined) {
      return {
        ...shape,
        settings: {
          ...settings,
          [providerId]: { name: defaultName },
        },
      };
    }
    if (!isPlainObject(own)) return shape;
    if (own.name !== undefined) return shape;
    return {
      ...shape,
      settings: {
        ...settings,
        [providerId]: {
          ...own,
          name: defaultName,
        },
      },
    };
  }

  const hasOtherProviderSettings = Object.entries(settings).some(
    ([key, val]) => key !== providerId && val !== undefined,
  );
  if (hasOtherProviderSettings) return shape;

  return {
    ...shape,
    settings: {
      ...settings,
      [providerId]: { name: defaultName },
    },
  };
}

/**
 * Classifies a persisted transcript for prompt-less continuation:
 * - `"empty"`: no messages yet
 * - `"resumable"`: pending tool calls, trailing `user`/`tool` message, or trailing `model` with `end === "pause"`
 * - `"completed"`: trailing `model` message with no pending tool calls and `end !== "pause"`
 */
export function classifyTranscript(
  messages: readonly AnyMessage[],
): TranscriptState {
  if (messages.length === 0) return "empty";
  if (pendingToolCalls(messages).length > 0) return "resumable";
  const last = messages.at(-1)!;
  if (last.from === "user" || last.from === "tool") return "resumable";
  if (last.from === "model" && last.end === "pause") return "resumable";
  return "completed";
}

export type Runner = {
  readonly run: (
    input: string | readonly (TextPart | FilePart)[],
    signal?: AbortSignal,
    options?: RunnerRunOptions,
  ) => AsyncIterable<RunnerEvent>;
  readonly resume: (
    callId: string,
    reply: ApprovalReply,
    signal?: AbortSignal,
    options?: RunnerRunOptions,
  ) => AsyncIterable<RunnerEvent>;
  readonly continue: (
    signal?: AbortSignal,
    options?: RunnerRunOptions,
  ) => AsyncIterable<RunnerEvent>;
  readonly steer: (
    input: string | readonly (TextPart | FilePart)[],
  ) => number;
  readonly clearSteers: () => number;
  readonly consumeDroppedSteers: () => number;
  readonly cancelPending: () => Promise<void>;
  readonly pendingApproval: (signal?: AbortSignal) => Promise<ToolCall | undefined>;
  readonly describeCall: (call: ToolCall) => ToolAssessment;
  readonly setModel: (entry: RunnerModel | undefined) => void;
  readonly setAutoApprove: (next: boolean) => void;
  readonly snapshot: () => RunnerSnapshot;
  readonly messages: () => Promise<readonly AnyMessage[]>;
};

const isPlainTextPart = (part: TextPart | FilePart): part is TextPart => {
  if (part.type !== "text") return false;
  for (const [key, val] of Object.entries(part)) {
    if (key === "type" || key === "text") continue;
    if (val !== undefined) return false;
  }
  return true;
};

const coalesceSteers = (
  steers: readonly (string | readonly (TextPart | FilePart)[])[],
): {
  readonly parts: readonly (TextPart | FilePart)[];
  readonly sanitizedInput: SanitizedPromptInput;
  readonly count: number;
} => {
  const rawParts: (TextPart | FilePart)[] = [];
  for (const steer of steers) {
    if (typeof steer === "string") {
      rawParts.push(textPart(steer));
    } else {
      rawParts.push(...steer);
    }
  }

  const coalesced: (TextPart | FilePart)[] = [];
  for (const part of rawParts) {
    const prev = coalesced.at(-1);
    if (prev && isPlainTextPart(prev) && isPlainTextPart(part)) {
      coalesced[coalesced.length - 1] = textPart(`${prev.text}\n\n${part.text}`);
    } else {
      coalesced.push(part);
    }
  }

  const first = coalesced[0];
  const sanitizedInput: SanitizedPromptInput =
    coalesced.length === 1 && first && isPlainTextPart(first)
      ? first.text
      : sanitizePromptInput(coalesced);

  return {
    parts: coalesced,
    sanitizedInput,
    count: steers.length,
  };
};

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

export function createRunner(options: RunnerOptions): Runner {
  const {
    cwd,
    session,
    shape,
    shapeDefaultName = "response",
    maxTurns = DEFAULT_MAX_TURNS,
    maxDollars = DEFAULT_MAX_DOLLARS,
    maxToolConcurrency = DEFAULT_MAX_TOOL_CONCURRENCY,
  } = options;
  if (!Number.isSafeInteger(maxToolConcurrency) || maxToolConcurrency < 1) {
    throw new Error(
      `Invalid maxToolConcurrency value "${String(maxToolConcurrency)}": expected a positive integer.`,
    );
  }

  let activeModel: RunnerModel | undefined = options.model;
  const startupFallbacks: readonly RunnerModel[] = options.fallbacks ?? [];
  let stickyIndex = 0;
  let lastServedModel: RunnerModel | undefined;
  const meter = createMeter(activeModel?.price ?? ZERO_PRICE);

  const orderedCandidates = (): readonly RunnerModel[] => {
    if (!activeModel) return [];
    const seen = new Set<string>([activeModel.id]);
    const list: RunnerModel[] = [activeModel];
    for (const fb of startupFallbacks) {
      if (seen.has(fb.id)) continue;
      seen.add(fb.id);
      list.push(fb);
    }
    return list;
  };

  const effectiveModel = (): RunnerModel | undefined =>
    lastServedModel ?? activeModel;
  const triage = createTriage(options.autoApprove ?? false);
  const toolsInput = options.tools ?? [];
  const isDynamicTools = (v: RunnerTools): v is DynamicTools =>
    typeof v === "object" && !Array.isArray(v) && "getTools" in v;
  const getHarnessTools = (): readonly HarnessTool[] =>
    typeof toolsInput === "function"
      ? toolsInput()
      : isDynamicTools(toolsInput)
        ? toolsInput.getTools()
        : toolsInput;
  const waitForToolRefresh = async (signal?: AbortSignal): Promise<void> => {
    if (isDynamicTools(toolsInput) && toolsInput.waitForRefresh) {
      await toolsInput.waitForRefresh(signal);
    }
  };
  const findTool = (name: string): HarnessTool | undefined =>
    getHarnessTools().find((t) => t.name === name);
  const postTurnCmd = options.postTurnCmd;
  const postTurnTimeoutMs = options.postTurnTimeoutMs;
  const baseHookEnv = options.env ?? process.env;
  const observerEnv = options.observerEnv;
  let currentPromptTurns = 0;

  // Per-stream event sink, signal & trace bound only while a single run/resume is in flight.
  let activeEmit: ((ev: RunnerEventBody) => void) | undefined;
  let activeSignal: AbortSignal | undefined;
  let activeTrace: RunTrace | undefined;
  let acceptingSteers = false;
  const pendingSteers: (string | readonly (TextPart | FilePart)[])[] = [];
  let droppedSteers = 0;

  const dropPendingSteers = (): void => {
    if (pendingSteers.length > 0) {
      droppedSteers += pendingSteers.length;
      pendingSteers.length = 0;
    }
  };

  const applyQueuedSteers = async (): Promise<void> => {
    const drained = pendingSteers.splice(0, pendingSteers.length);
    if (drained.length === 0) return;
    try {
      const { parts, sanitizedInput, count } = coalesceSteers(drained);
      const current = await session.messages();
      await session.set([...current, user(...parts)]);
      emit({ type: "steer_applied", input: sanitizedInput, count });
    } catch (err) {
      droppedSteers += drained.length;
      throw err;
    }
  };

  const meterContext = (forTool = true, callId?: string): MeterContext => {
    const traceparent = forTool
      ? activeTrace?.toolTraceparent(callId)
      : activeTrace?.runTraceparent();
    const current = effectiveModel();
    return {
      ...meter.stats(),
      promptTurn: currentPromptTurns,
      maxTurns,
      maxDollars,
      ...(current?.meta?.contextWindow !== undefined && {
        contextWindow: current.meta.contextWindow,
      }),
      ...(current !== undefined && { modelId: current.id }),
      sessionFile: session.file,
      cwd,
      ...(traceparent !== undefined && { traceparent }),
    };
  };

  const emit = (ev: RunnerEventBody) => {
    activeEmit?.(ev);
  };

  const runtime: HarnessToolRuntime = {
    emitOutput(callId, chunk) {
      emit({
        type: "tool_output",
        callId,
        ...(chunk.stream !== undefined && { stream: chunk.stream }),
        text: chunk.text,
      });
    },
    meterContext: (callId) => meterContext(true, callId),
  };

  const builtCache = new WeakMap<
    HarnessTool,
    { readonly spec: ToolSpec; readonly answer: Answer }
  >();
  const getBuilt = (
    h: HarnessTool,
  ): { readonly spec: ToolSpec; readonly answer: Answer } => {
    const cached = builtCache.get(h);
    if (cached) return cached;
    let built: { readonly spec: ToolSpec; readonly answer: Answer };
    if (h.answer) {
      const spec = h.spec ?? h.build(runtime).spec;
      built = { spec, answer: h.answer(runtime) };
    } else {
      const toolInstance = h.build(runtime);
      built = { spec: toolInstance.spec, answer: answerWith([toolInstance]) };
    }
    builtCache.set(h, built);
    return built;
  };

  const currentSpecs = (): ToolSpec[] =>
    getHarnessTools().map((h) => getBuilt(h).spec);

  const checkUniqueSpecs = (specs: readonly ToolSpec[]): void => {
    const seen = new Set<string>();
    for (const s of specs) {
      if (seen.has(s.name)) {
        throw new Error(
          `two tools are named ${s.name}: each tool in an agent loop needs a name of its own`,
        );
      }
      seen.add(s.name);
    }
  };

  // Validate initial tool list synchronously at runner creation (matching withTools()).
  const initialSpecs = currentSpecs();
  checkUniqueSpecs(initialSpecs);

  const combinedAnswer: Answer = async (call, signal) => {
    const entries = getHarnessTools().map((h) => getBuilt(h).answer);
    return firstAnswer(...entries)(call, signal);
  };

  // Keep the system prompt immutable from `initialSpecs` so provider prompt-cache
  // prefixes remain stable across turns even if `notifications/tools/list_changed`
  // dynamically updates `request.tools`.
  const system = composeSystemPrompt({
    cwd,
    tools: initialSpecs,
    ...(options.system !== undefined && { system: options.system }),
    ...(options.appendSystem !== undefined && {
      appendSystem: options.appendSystem,
    }),
  });

  const isPromiseLike = <T>(v: T | Promise<T>): v is Promise<T> =>
    typeof v === "object" &&
    v !== null &&
    "then" in v &&
    typeof (v as PromiseLike<T>).then === "function";

  // Per-run cache so tool assessments (which may inspect the filesystem or run
  // an external async assessment) run once per call.
  const callAssessments = new Map<string, ToolAssessment>();
  const assessCall = async (
    call: ToolCall,
    signal?: AbortSignal,
  ): Promise<ToolAssessment> => {
    const cached = callAssessments.get(call.id);
    if (cached) return cached;
    const raw = await findTool(call.name)?.assess?.(call, {
      sessionFile: session.file,
      ...(signal !== undefined && { signal }),
    });
    const resolved: ToolAssessment = {
      ...raw,
      presentation: resolvePresentation(call, raw),
    };
    callAssessments.set(call.id, resolved);
    return resolved;
  };

  const emitNotice = (notice: HarnessNotice) => {
    if (notice.type === "turn_start") {
      emit({ type: "turn_start", turn: notice.turn });
    } else {
      emit({ type: "notice", notice });
    }
  };

  const deriveTurnOutcome = (
    messages: readonly AnyMessage[],
    fallbackEndReason?: string,
  ): { readonly endReason?: string; readonly toolCount: number } => {
    let endReason = fallbackEndReason;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      if (msg.from === "model") {
        endReason = msg.end ?? endReason;
        break;
      }
    }
    const last = messages.at(-1);
    const toolCount = last?.from === "tool" ? last.content.length : 0;
    return {
      ...(endReason !== undefined && { endReason }),
      toolCount,
    };
  };

  const invokePostTurn = async (
    willContinue: boolean,
    fallbackEndReason?: string,
  ): Promise<void> => {
    if (!postTurnCmd || activeSignal?.aborted) return;
    const msgs = await session.messages();
    const { endReason, toolCount } = deriveTurnOutcome(msgs, fallbackEndReason);
    const hookCtx = toPostTurnContext(meterContext(false), {
      willContinue,
      ...(endReason !== undefined && { endReason }),
      toolCount,
    });
    const outcome = await runPostTurnHook(postTurnCmd, hookCtx, baseHookEnv, {
      ...(postTurnTimeoutMs !== undefined && { timeoutMs: postTurnTimeoutMs }),
      ...(activeSignal !== undefined && { signal: activeSignal }),
      ...(observerEnv !== undefined && { observerEnv }),
    });
    if (outcome.kind === "aborted" || activeSignal?.aborted) {
      session.restoreDiskIfChanged?.();
      return;
    }
    if (outcome.kind === "error") {
      emitNotice({ type: "post_turn_error", message: outcome.message });
      if (session.restoreDiskIfChanged?.()) {
        emitNotice({
          type: "transcript_reverted",
          error: new Error("reverted changes from failed --post-turn hook"),
        });
      }
      return;
    }

    const check = effectiveModel()?.makeCheck?.(system, currentSpecs());
    const footer =
      outcome.kind === "ok" && willContinue ? outcome.footer : undefined;
    if (session.reconcile) {
      const reconciled = session.reconcile({
        ...(check !== undefined && { check }),
        ...(footer !== undefined && { footer }),
        source: "hook",
      });
      if (reconciled.kind === "edited") {
        emitNotice({
          type: "transcript_edited",
          before: reconciled.before,
          after: reconciled.after,
        });
      } else if (reconciled.kind === "reverted") {
        emitNotice({
          type: "transcript_reverted",
          error: reconciled.error,
        });
      }
    }

    if (outcome.kind === "stop") {
      throw new HookStopError(outcome.reason);
    }
  };

  // One-way wrapper around `session`: feeds per-call check, flushes before
  // `--post-turn`, reconciles disk edits/footers, and converts outcomes into
  // RunnerEvents without Session calling back.
  const boundSession: DiskSession = {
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
      } else {
        const check = effectiveModel()?.makeCheck?.(system, currentSpecs());
        const outcome = session.commit(reply, results, {
          ...(check !== undefined && { check }),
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
      }
      if (
        !activeSignal?.aborted &&
        pendingToolCalls(await session.messages()).length === 0
      ) {
        if (postTurnCmd) {
          await invokePostTurn(true);
        }
        if (
          !activeSignal?.aborted &&
          pendingSteers.length > 0 &&
          pendingToolCalls(await session.messages()).length === 0
        ) {
          await applyQueuedSteers();
        }
      }
    },
  };

  const wrapCandidate = (entry: RunnerModel): FailoverCandidate => ({
    id: entry.id,
    price: entry.price,
    model: (req) => {
      const nextReq =
        req.shape !== undefined
          ? {
              ...req,
              shape: resolveShapeForModel(req.shape, entry.id, shapeDefaultName),
            }
          : req;
      return entry.model(nextReq);
    },
  });

  const model = resilientWithFallbacks(
    () => {
      const all = orderedCandidates();
      if (all.length === 0) return [];
      const start = Math.min(stickyIndex, all.length - 1);
      return all.slice(start).map(wrapCandidate);
    },
    boundSession,
    meter,
    emitNotice,
    {
      ...options.resilient,
      onCandidateServed(candidate) {
        const all = orderedCandidates();
        const idx = all.findIndex((entry) => entry.id === candidate.id);
        if (idx >= 0) {
          stickyIndex = idx;
          lastServedModel = all[idx]!;
        }
      },
    },
  );

  type RunnerApproval = {
    readonly callId: string;
    readonly reply: ApprovalReply;
  };
  type RunnerRequest = Request<AnyMessage> & {
    readonly approval?: RunnerApproval;
  };

  type PlannedToolCall = {
    readonly call: ToolCall;
    readonly assessment: ToolAssessment;
  };
  type CompletedParallelCall = {
    readonly call: ToolCall;
    readonly res: ToolResult | null;
    readonly elapsedMs: number;
  };

  const emitAndBuildResult = (
    call: ToolCall,
    res: ToolResult | null,
    elapsedMs: number,
  ): ToolResult => {
    if (res !== null) {
      const output = res.content
        .map((p) => (isText(p) ? p.text : `[file: ${p.mediaType}]`))
        .join("\n");
      emit({
        type: "tool_done",
        call,
        ok: !res.error,
        elapsedMs,
        output,
      });
      return res;
    }
    const msg = `unknown tool: ${call.name}`;
    emit({
      type: "tool_done",
      call,
      ok: false,
      elapsedMs,
      output: msg,
    });
    return toolFailure(call, new Error(msg));
  };

  const execute = (answer: Answer): Execute<RunnerRequest> => {
    const runSerialCall = async (
      call: ToolCall,
      assessment: ToolAssessment,
      callSignal?: AbortSignal,
    ): Promise<ToolResult> => {
      const startedAt = Date.now();
      activeTrace?.beginTool(call.id);
      emit({ type: "tool_start", call, assessment });
      let res: ToolResult | null;
      let completed = false;
      try {
        res = await answer(call, callSignal);
        completed = true;
      } finally {
        activeTrace?.endTool(call.id, completed ? undefined : { discard: true });
      }
      return emitAndBuildResult(call, res, Date.now() - startedAt);
    };

    const runParallelSlice = async function* (
      slice: readonly PlannedToolCall[],
      parentSignal?: AbortSignal,
    ): AsyncGenerator<ToolResult> {
      const sliceAc = new AbortController();
      const ready: CompletedParallelCall[] = [];
      let notify: (() => void) | undefined;
      const wake = () => {
        const fn = notify;
        notify = undefined;
        fn?.();
      };

      const onParentAbort = () => {
        if (!sliceAc.signal.aborted) {
          sliceAc.abort(
            parentSignal?.reason ?? new DOMException("Aborted", "AbortError"),
          );
        }
        wake();
      };
      if (parentSignal) {
        if (parentSignal.aborted) {
          onParentAbort();
        } else {
          parentSignal.addEventListener("abort", onParentAbort, { once: true });
        }
      }

      let nextToLaunch = 0;
      let activeCount = 0;
      let failure: { readonly err: unknown } | undefined;
      const launched: Promise<void>[] = [];

      const failSlice = (err: unknown) => {
        if (!failure && !sliceAc.signal.aborted) failure = { err };
        if (!sliceAc.signal.aborted) {
          sliceAc.abort(err);
        }
      };

      const launchNext = (): void => {
        while (
          !sliceAc.signal.aborted &&
          !failure &&
          activeCount < maxToolConcurrency &&
          nextToLaunch < slice.length
        ) {
          const { call, assessment } = slice[nextToLaunch++]!;
          activeCount++;
          const startedAt = Date.now();
          activeTrace?.beginTool(call.id);
          emit({ type: "tool_start", call, assessment });

          const task = (async () => {
            let enqueued = false;
            try {
              const res = await answer(call, sliceAc.signal);
              const elapsedMs = Date.now() - startedAt;
              if (!sliceAc.signal.aborted && !failure) {
                ready.push({ call, res, elapsedMs });
                enqueued = true;
              }
            } catch (err) {
              failSlice(err);
            } finally {
              activeTrace?.endTool(
                call.id,
                enqueued ? undefined : { discard: true },
              );
              activeCount--;
              wake();
            }
          })();
          launched.push(task);
        }
      };

      try {
        if (sliceAc.signal.aborted) {
          throw (
            sliceAc.signal.reason ?? new DOMException("Aborted", "AbortError")
          );
        }

        for (;;) {
          while (ready.length > 0 && !failure && !sliceAc.signal.aborted) {
            const item = ready.shift()!;
            yield emitAndBuildResult(item.call, item.res, item.elapsedMs);
          }

          if (!failure && !sliceAc.signal.aborted) {
            launchNext();
          }

          if (failure || sliceAc.signal.aborted) {
            await Promise.allSettled(launched);
            throw (
              failure?.err ??
              sliceAc.signal.reason ??
              new DOMException("Aborted", "AbortError")
            );
          }

          if (ready.length > 0) {
            continue;
          }

          if (activeCount === 0 && nextToLaunch >= slice.length) {
            break;
          }

          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
      } finally {
        if (!sliceAc.signal.aborted && activeCount > 0) {
          sliceAc.abort(new DOMException("Consumer stopped", "AbortError"));
        }
        await Promise.allSettled(launched);
        while (ready.length > 0) {
          const dropped = ready.shift()!;
          activeTrace?.endTool(dropped.call.id, { discard: true });
        }
        parentSignal?.removeEventListener("abort", onParentAbort);
      }
    };

    return async function* (calls, signal, request) {
      let approval = request?.approval;
      let idx = 0;
      while (idx < calls.length) {
        signal?.throwIfAborted();

        const call = calls[idx]!;
        const assessment = await assessCall(call, signal);
        const decision =
          approval?.callId === call.id ? approval.reply : undefined;
        if (decision) {
          approval = undefined;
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
            idx++;
            continue;
          }
          if (decision.kind === "allow_session") {
            triage.allowForSession(sessionScopeKey(call, assessment));
          }
        } else {
          const verdict = triage.decide(call, assessment);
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
            idx++;
            continue;
          }
          if (verdict === "ask") {
            // Stop the batch here; `loopWith` persists pending
            // `tool_call`s into `session` and exits cleanly for resume().
            return;
          }
        }

        if (!assessment.parallel) {
          yield await runSerialCall(call, assessment, signal);
          idx++;
          continue;
        }

        // Build contiguous parallel slice lazily, stopping at the first
        // non-parallel, deny, or approval ("ask") barrier.
        const slice: PlannedToolCall[] = [{ call, assessment }];
        let nextIdx = idx + 1;
        let hitAskBarrier = false;

        while (nextIdx < calls.length) {
          signal?.throwIfAborted();
          const nextCall = calls[nextIdx]!;
          const nextAssessment = await assessCall(nextCall, signal);
          const nextVerdict = triage.decide(nextCall, nextAssessment);
          if (nextVerdict === "ask") {
            hitAskBarrier = true;
            break;
          }
          if (nextVerdict !== "allow" || !nextAssessment.parallel) {
            break;
          }
          slice.push({ call: nextCall, assessment: nextAssessment });
          nextIdx++;
        }

        if (slice.length === 1) {
          yield await runSerialCall(call, assessment, signal);
        } else {
          yield* runParallelSlice(slice, signal);
        }
        idx = nextIdx;
        if (hitAskBarrier) {
          return;
        }
      }
    };
  };

  const dynamicModel = async function* (req: RunnerRequest) {
    await waitForToolRefresh(req.signal);
    const specs = currentSpecs();
    checkUniqueSpecs(specs);
    const own = new Set(specs.map((s) => s.name));
    const shared = req.tools?.find((t) => own.has(t.name));
    if (shared) {
      throw new Error(
        `the request has a tool named ${shared.name}, and so does the agent loop: each tool needs a name of its own`,
      );
    }
    yield* model({
      ...req,
      tools: [...specs, ...(req.tools ?? [])],
    });
  };
  const agent = loopWith(
    dynamicModel,
    execute(combinedAnswer),
    boundSession,
    { checkpoint: "tool" },
  );
  const thread = createThread(agent, boundSession);

  const drive = (
    openStream: (signal: AbortSignal) => Promise<{
      readonly stream: AsyncIterable<Part | End>;
      readonly initialTurns: number;
      readonly approvedCallId?: string;
    }>,
    externalSignal?: AbortSignal,
    runOptions?: RunnerRunOptions,
  ): AsyncIterable<RunnerEvent> => ({
    async *[Symbol.asyncIterator]() {
      if (activeEmit) {
        throw new Error("Runner already has an active run.");
      }

      const localAc = new AbortController();
      const signal = externalSignal
        ? AbortSignal.any([localAc.signal, externalSignal])
        : localAc.signal;
      const trace = runOptions?.trace ?? createRunTrace();
      const ch = createChannel<RunnerEvent>();
      const push = (ev: RunnerEventBody) => {
        ch.push({ ...ev, ...trace.stampEvent(ev) });
      };
      activeEmit = push;
      activeSignal = signal;
      activeTrace = trace;
      pendingSteers.length = 0;
      droppedSteers = 0;
      acceptingSteers = true;

      const pump = (async () => {
        try {
          const { stream, initialTurns, approvedCallId } =
            await openStream(signal);
          let completedTurns = initialTurns;
          currentPromptTurns = initialTurns;
          let turnHadToolCalls = false;
          let currentStream = stream;
          let currentApprovedCallId = approvedCallId;

          for (;;) {
            for await (const chunk of currentStream) {
              if (isReasoning(chunk)) {
                push({ type: "reasoning_delta", text: chunk.text });
              } else if (isText(chunk)) {
                push({ type: "text_delta", text: chunk.text });
              } else if (isToolCall(chunk)) {
                turnHadToolCalls = true;
                const assessment = await assessCall(chunk, signal);
                const needsApproval =
                  triage.decide(chunk, assessment) === "ask" &&
                  currentApprovedCallId !== chunk.id;
                push({
                  type: "tool_call",
                  call: chunk,
                  needsApproval,
                  assessment,
                });
              } else if (isEnd(chunk)) {
                push({ type: "turn_end", end: chunk });
                completedTurns++;
                currentPromptTurns = completedTurns;
                const hadTools = turnHadToolCalls;
                const willContinue =
                  hadTools ||
                  chunk.reason === "pause" ||
                  pendingSteers.length > 0;
                turnHadToolCalls = false;
                if (willContinue) {
                  if (completedTurns >= maxTurns) {
                    throw new TurnLimitError(maxTurns);
                  }
                  if (meter.stats().dollars >= maxDollars) {
                    throw new Error(`maxDollars ($${maxDollars}) reached`);
                  }
                }
                if (!hadTools) {
                  await invokePostTurn(willContinue, chunk.reason);
                }
              }
            }

            const remaining = pendingToolCalls(await thread.messages());
            if (remaining.length > 0) {
              acceptingSteers = false;
              const nextPending = remaining[0]!;
              push({
                type: "approval_needed",
                call: nextPending,
                assessment: await assessCall(nextPending, signal),
              });
              break;
            }

            if (!signal.aborted && pendingSteers.length > 0) {
              if (completedTurns >= maxTurns) {
                throw new TurnLimitError(maxTurns);
              }
              if (meter.stats().dollars >= maxDollars) {
                throw new Error(`maxDollars ($${maxDollars}) reached`);
              }
              await applyQueuedSteers();
              currentApprovedCallId = undefined;
              currentStream = thread.send([], {
                system,
                ...(shape !== undefined && { shape }),
                signal,
              });
              continue;
            }

            break;
          }

          acceptingSteers = false;
          dropPendingSteers();
          ch.close();
        } catch (err) {
          acceptingSteers = false;
          dropPendingSteers();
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
        acceptingSteers = false;
        dropPendingSteers();
        activeEmit = undefined;
        activeSignal = undefined;
        activeTrace = undefined;
      }
    },
  });

  return {
    run(input, signal, runOptions) {
      return drive(async (combinedSignal) => {
        const existing = await thread.messages();
        if (pendingToolCalls(existing).length > 0) {
          throw new Error(
            "Cannot start a new prompt while a tool call is awaiting approval. Call resume() or cancelPending() first.",
          );
        }
        callAssessments.clear();
        stickyIndex = 0;
        lastServedModel = undefined;
        return {
          stream: thread.send(input, {
            system,
            ...(shape !== undefined && { shape }),
            signal: combinedSignal,
          }),
          initialTurns: 0,
        };
      }, signal, runOptions);
    },

    resume(callId, reply, signal, runOptions) {
      return drive(async (combinedSignal) => {
        const existing = await thread.messages();
        const pending = pendingToolCalls(existing);
        const target = pending[0];
        if (!target || target.id !== callId) {
          throw new Error(`No pending approval for call "${callId}".`);
        }
        return {
          stream: thread.resume([], {
            system,
            ...(shape !== undefined && { shape }),
            approval: { callId, reply },
            signal: combinedSignal,
          }),
          initialTurns: turnsSinceLastUser(existing),
          approvedCallId: callId,
        };
      }, signal, runOptions);
    },

    continue(signal, runOptions) {
      return drive(async (combinedSignal) => {
        const existing = await thread.messages();
        const state = classifyTranscript(existing);
        if (state === "empty") {
          throw new Error(
            "Cannot continue an empty session; pass a prompt to start a conversation.",
          );
        }
        if (state === "completed") {
          throw new Error(
            "Session already completed; pass a prompt to start a new turn.",
          );
        }
        callAssessments.clear();
        stickyIndex = 0;
        lastServedModel = undefined;
        const pending = pendingToolCalls(existing);
        return {
          stream:
            pending.length > 0
              ? thread.resume([], {
                  system,
                  ...(shape !== undefined && { shape }),
                  signal: combinedSignal,
                })
              : thread.send([], {
                  system,
                  ...(shape !== undefined && { shape }),
                  signal: combinedSignal,
                }),
          initialTurns: turnsSinceLastUser(existing),
        };
      }, signal, runOptions);
    },

    steer(input) {
      if (!acceptingSteers || activeSignal?.aborted) {
        throw new Error("No active run accepting steer messages.");
      }
      const parsed = parsePromptInput(input);
      if (!parsed) {
        throw new Error(
          'steer requires non-empty string or (TextPart | FilePart)[] "input".',
        );
      }
      pendingSteers.push(parsed);
      return pendingSteers.length;
    },

    clearSteers() {
      const cleared = pendingSteers.length;
      pendingSteers.length = 0;
      return cleared;
    },

    consumeDroppedSteers() {
      const dropped = droppedSteers;
      droppedSteers = 0;
      return dropped;
    },

    async cancelPending() {
      if (activeEmit) {
        throw new Error("Cannot cancel pending approval while a run is active.");
      }
      pendingSteers.length = 0;
      await thread.cancel("user cancelled command");
    },

    async pendingApproval(signal) {
      signal?.throwIfAborted();
      const pending = pendingToolCalls(await thread.messages());
      const first = pending[0];
      if (first) {
        signal?.throwIfAborted();
        await assessCall(first, signal);
      }
      return first;
    },

    describeCall(call) {
      const cached = callAssessments.get(call.id);
      if (cached) return cached;
      const toolEntry = findTool(call.name);
      if (!toolEntry?.assess || toolEntry.assessAsync) {
        return { presentation: defaultPresentation(call) };
      }
      const raw = toolEntry.assess(call, { sessionFile: session.file });
      if (raw !== undefined && isPromiseLike(raw)) {
        void raw.catch(() => {});
        return { presentation: defaultPresentation(call) };
      }
      return {
        ...raw,
        presentation: resolvePresentation(call, raw),
      };
    },

    setModel(entry) {
      activeModel = entry;
      stickyIndex = 0;
      lastServedModel = undefined;
      meter.setPrice(entry?.price ?? ZERO_PRICE);
    },

    setAutoApprove(next) {
      triage.setAutoApprove(next);
    },

    snapshot() {
      const effectiveFallbacks = orderedCandidates()
        .slice(1)
        .map((entry) => entry.id);
      return {
        ...(activeModel !== undefined && { modelId: activeModel.id }),
        ...(lastServedModel !== undefined && {
          lastServedModelId: lastServedModel.id,
        }),
        ...(effectiveFallbacks.length > 0 && { fallbacks: effectiveFallbacks }),
        ...(activeModel?.meta?.contextWindow !== undefined && {
          contextWindow: activeModel.meta.contextWindow,
        }),
        stats: meter.stats(),
        autoApprove: triage.isAutoApprove(),
        queuedSteers: pendingSteers.length,
      };
    },

    messages() {
      return thread.messages();
    },
  };
}
