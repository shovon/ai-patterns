// Pi-style single-session bidirectional JSONL RPC server over stdin/stdout.
// Thin serialization seam over `createRunner()`:
// - Strict LF-delimited JSONL framing (never splits on U+2028/U+2029)
// - Immediate command ACKs with optional `id` correlation
// - Streams `run_start`, canonical `RunnerEvent`s, and terminal `run_end`
// - Stop-and-resume approval flow (`approval_needed` -> `resume` / `cancel_pending`)

import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type {
  AnyMessage,
  FilePart,
  Reason,
  ShapeSpec,
  TextPart,
  ToolCall,
} from "@ai-patterns/conversation";
import type {
  CatalogListItem,
  MeterStats,
  ModelEntry,
  ResolvedCatalog,
} from "@ai-patterns/catalog";
import type { ApprovalReply } from "./approval.ts";
import {
  DEFAULT_MAX_DOLLARS,
  DEFAULT_MAX_TURNS,
  type ResilientOptions,
} from "./decorators.ts";
import {
  extractTrailingModelEndReason,
  extractTrailingModelText,
  parsePromptInput,
  resolveStartupFallbacks,
  serializeRunnerEvent,
  validateSchemaDefinition,
  validateStructuredOutput,
  type SerializedNotice,
  type SerializedRunnerEvent,
} from "./io.ts";
import type { ObserverSink } from "./observer.ts";
import {
  classifyTranscript,
  createRunner,
  type Runner,
  type RunnerEvent,
  type RunnerSnapshot,
  type RunnerTools,
} from "./runner.ts";
import { diskSession, readTranscript } from "./session.ts";
import { listSessions, newSessionFile, sessionsDirForCwd, type XdgPaths } from "./store.ts";
import type { HarnessTool, ToolAssessment } from "./tools.ts";
import {
  createRunTrace,
  sanitizePromptInput,
  type RunTrace,
  type SanitizedPromptInput,
  type TraceFields,
} from "./trace.ts";

const VALID_SESSION_ID = /^[A-Za-z0-9._-]+$/;

export const isValidSessionId = (id: string): boolean =>
  id.length > 0 && id !== "." && id !== ".." && VALID_SESSION_ID.test(id);

export type RpcNotice = SerializedNotice;

export type RpcRunEndEvent =
  | (TraceFields & {
      readonly type: "run_end";
      readonly status: "done";
      readonly model?: string;
      readonly primaryModel?: string;
      readonly output?: unknown;
      readonly droppedSteers?: number;
      readonly stats: MeterStats;
    })
  | (TraceFields & {
      readonly type: "run_end";
      readonly status: "approval_needed";
      readonly model?: string;
      readonly primaryModel?: string;
      readonly call: ToolCall;
      readonly assessment?: ToolAssessment;
      readonly droppedSteers?: number;
      readonly stats: MeterStats;
    })
  | (TraceFields & {
      readonly type: "run_end";
      readonly status: "aborted";
      readonly model?: string;
      readonly primaryModel?: string;
      readonly droppedSteers?: number;
      readonly stats: MeterStats;
    })
  | (TraceFields & {
      readonly type: "run_end";
      readonly status: "error";
      readonly model?: string;
      readonly primaryModel?: string;
      readonly error: string;
      readonly droppedSteers?: number;
      readonly stats: MeterStats;
    });

export type RpcRunStartEvent = TraceFields & {
  readonly type: "run_start";
  readonly model: string;
  readonly fallbacks?: readonly string[];
  readonly sessionId: string;
  readonly sessionFile?: string;
  readonly cwd: string;
  readonly input?: SanitizedPromptInput;
};

export type RpcEvent =
  | RpcRunStartEvent
  | SerializedRunnerEvent
  | RpcRunEndEvent;

export type RpcCommand =
  | {
      readonly type: "prompt";
      readonly id?: string;
      readonly input: string | readonly (TextPart | FilePart)[];
      readonly traceparent?: string;
    }
  | {
      readonly type: "steer";
      readonly id?: string;
      readonly input: string | readonly (TextPart | FilePart)[];
    }
  | { readonly type: "clear_steer"; readonly id?: string }
  | { readonly type: "resume"; readonly id?: string; readonly callId: string; readonly reply: ApprovalReply }
  | { readonly type: "continue"; readonly id?: string; readonly traceparent?: string }
  | { readonly type: "cancel_pending"; readonly id?: string }
  | { readonly type: "abort"; readonly id?: string }
  | { readonly type: "get_state"; readonly id?: string }
  | { readonly type: "get_messages"; readonly id?: string }
  | { readonly type: "list_models"; readonly id?: string }
  | { readonly type: "set_model"; readonly id?: string; readonly model: string }
  | { readonly type: "set_auto_approve"; readonly id?: string; readonly autoApprove: boolean }
  | { readonly type: "new_session"; readonly id?: string }
  | { readonly type: "load_session"; readonly id?: string; readonly sessionId: string }
  | { readonly type: "list_sessions"; readonly id?: string };

export type RpcResponse =
  | { readonly type: "response"; readonly id?: string; readonly command: RpcCommand["type"]; readonly ok: true; readonly data?: unknown }
  | { readonly type: "response"; readonly id?: string; readonly command?: string; readonly ok: false; readonly error: string };

export type RpcOutgoing = RpcResponse | RpcEvent;

export type RpcStateData = RunnerSnapshot & {
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly cwd: string;
  readonly active: boolean;
  readonly pendingApproval: ToolCall | null;
};

export type RpcSessionListItem = {
  readonly sessionId: string;
  readonly file: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly preview: string;
};

export type RpcModelData = {
  readonly model: string;
  readonly baseId: string;
  readonly variant?: string;
  readonly variants: readonly string[];
  readonly name: string;
};

export type RpcOptions = {
  readonly cwd: string;
  readonly sessionFile: string;
  readonly ephemeral?: boolean;
  readonly createSessionFile?: () => string;
  readonly tools?: RunnerTools;
  readonly initialModel?: string;
  readonly fallbacks?: readonly string[];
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
  readonly observer?: ObserverSink;
  readonly observerEnv?: string;
  readonly now?: () => number;
  readonly makeTraceId?: () => string;
  readonly makeSpanId?: () => string;
  readonly log?: (line: string) => void;
};

export type RpcServer = {
  readonly closed: Promise<void>;
  readonly dispose: () => Promise<void>;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

const parseApprovalReply = (v: unknown): ApprovalReply | undefined => {
  if (!isPlainObject(v)) return undefined;
  if (v.kind === "allow") return { kind: "allow" };
  if (v.kind === "allow_session") return { kind: "allow_session" };
  if (v.kind === "deny" && (v.reason === undefined || typeof v.reason === "string")) {
    return v.reason !== undefined ? { kind: "deny", reason: v.reason } : { kind: "deny" };
  }
  return undefined;
};

/** Strict LF-only reader (splits only on `\n`, stripping optional `\r`). */
function attachLfReader(
  input: Readable,
  onLine: (line: string) => void,
): { readonly eof: Promise<void>; readonly stop: () => void } {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let done = false;
  let resolveEof!: () => void;
  const eof = new Promise<void>((r) => {
    resolveEof = r;
  });

  const emitLine = (raw: string) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim().length > 0) onLine(line);
  };

  const drain = () => {
    for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
      emitLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  };

  const cleanup = () => {
    if (done) return;
    done = true;
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("close", onEnd);
    input.off("error", onEnd);
    resolveEof();
  };

  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    drain();
  };

  const onEnd = () => {
    buffer += decoder.end();
    drain();
    if (buffer) {
      emitLine(buffer);
      buffer = "";
    }
    cleanup();
  };

  input.on("data", onData);
  input.on("end", onEnd);
  input.on("close", onEnd);
  input.on("error", onEnd);

  return {
    eof,
    stop() {
      if (!done) {
        input.pause();
        cleanup();
      }
    },
  };
}

type ActiveRun = {
  readonly ac: AbortController;
  readonly done: Promise<void>;
  droppedSteers: number;
};

export function createRpcServer(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  options: RpcOptions,
  input: Readable,
  output: Writable,
): RpcServer {
  const cwd = resolve(options.cwd);
  if (options.shape !== undefined) {
    validateSchemaDefinition(options.shape.schema);
  }
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxDollars = options.maxDollars ?? DEFAULT_MAX_DOLLARS;
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));

  const startupFallbacks: readonly ModelEntry[] = resolveStartupFallbacks(
    catalog,
    options.fallbacks,
  );

  let activeEntry: ModelEntry | undefined;
  try {
    activeEntry = catalog.resolve(options.initialModel);
  } catch (err) {
    if (options.initialModel !== undefined) log(`[rpc] warning: ${errorMessage(err)}`);
  }

  let autoApprove = options.autoApprove ?? false;
  let sessionFile = resolve(options.sessionFile);
  let sessionId = basename(sessionFile, ".json");
  let sessionEphemeral = options.ephemeral ?? false;

  const makeRunner = (file: string): Runner =>
    createRunner({
      cwd,
      session: diskSession(file),
      ...(options.tools !== undefined && { tools: options.tools }),
      ...(activeEntry !== undefined && { model: activeEntry }),
      ...(startupFallbacks.length > 0 && { fallbacks: startupFallbacks }),
      ...(options.system !== undefined && { system: options.system }),
      ...(options.appendSystem !== undefined && {
        appendSystem: options.appendSystem,
      }),
      ...(options.shape !== undefined && { shape: options.shape }),
      ...(options.shapeDefaultName !== undefined && {
        shapeDefaultName: options.shapeDefaultName,
      }),
      ...(options.postTurnCmd !== undefined && {
        postTurnCmd: options.postTurnCmd,
      }),
      ...(options.postTurnTimeoutMs !== undefined && {
        postTurnTimeoutMs: options.postTurnTimeoutMs,
      }),
      autoApprove,
      maxTurns,
      maxDollars,
      ...(options.maxToolConcurrency !== undefined && {
        maxToolConcurrency: options.maxToolConcurrency,
      }),
      ...(options.resilient !== undefined && { resilient: options.resilient }),
      ...(options.env !== undefined && { env: options.env }),
      ...(options.observerEnv !== undefined && {
        observerEnv: options.observerEnv,
      }),
    });

  let runner = makeRunner(sessionFile);
  let activeRun: ActiveRun | undefined;
  let pausedTrace: RunTrace | undefined;
  let disposed = false;
  const serverAc = new AbortController();
  const observer = options.observer;

  const makeTrace = (traceparent?: string): RunTrace => {
    const envTp = (options.env ?? process.env).TRACEPARENT;
    return createRunTrace({
      ...(traceparent !== undefined
        ? { traceparent }
        : envTp !== undefined
          ? { traceparent: envTp }
          : {}),
      ...(options.now !== undefined && { now: options.now }),
      ...(options.makeTraceId !== undefined && {
        makeTraceId: options.makeTraceId,
      }),
      ...(options.makeSpanId !== undefined && {
        makeSpanId: options.makeSpanId,
      }),
    });
  };

  const waitForDrain = (signal?: AbortSignal): Promise<void> => {
    if (
      output.writableEnded ||
      output.destroyed ||
      !output.writableNeedDrain ||
      serverAc.signal.aborted ||
      signal?.aborted
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolveWait) => {
      const finish = () => {
        output.off("drain", finish);
        output.off("close", finish);
        output.off("error", finish);
        serverAc.signal.removeEventListener("abort", finish);
        signal?.removeEventListener("abort", finish);
        resolveWait();
      };
      output.once("drain", finish);
      output.once("close", finish);
      output.once("error", finish);
      serverAc.signal.addEventListener("abort", finish, { once: true });
      signal?.addEventListener("abort", finish, { once: true });
    });
  };

  const writeRecord = (record: RpcOutgoing, signal?: AbortSignal): Promise<void> => {
    if (output.writableEnded || output.destroyed) return Promise.resolve();
    const ok = output.write(`${JSON.stringify(record)}\n`);
    return ok ? Promise.resolve() : waitForDrain(signal);
  };

  const sendOk = (
    command: RpcCommand["type"],
    id?: string,
    data?: unknown,
    signal?: AbortSignal,
  ): Promise<void> =>
    writeRecord(
      {
        type: "response",
        ...(id !== undefined && { id }),
        command,
        ok: true,
        ...(data !== undefined && { data }),
      },
      signal,
    );

  const sendError = (error: string, command?: string, id?: string): Promise<void> =>
    writeRecord({
      type: "response",
      ...(id !== undefined && { id }),
      ...(command !== undefined && { command }),
      ok: false,
      error,
    });

  const emitEvent = (ev: RpcEvent, signal?: AbortSignal): Promise<void> => {
    observer?.emit(ev);
    return writeRecord(ev, signal);
  };

  const launchRun = (
    command: "prompt" | "resume" | "continue",
    id: string | undefined,
    modelId: string,
    trace: RunTrace,
    sanitizedInput: SanitizedPromptInput | undefined,
    startStream: (signal: AbortSignal, trace: RunTrace) => AsyncIterable<RunnerEvent>,
  ): void => {
    const ac = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => {
      resolveDone = r;
    });
    const run: ActiveRun = { ac, done, droppedSteers: 0 };
    activeRun = run;

    const effectiveFallbacks = startupFallbacks
      .filter((fb) => fb.id !== modelId)
      .map((fb) => fb.id);
    const runStart: RpcRunStartEvent = {
      type: "run_start",
      ...trace.startRun(),
      model: modelId,
      ...(effectiveFallbacks.length > 0 && { fallbacks: effectiveFallbacks }),
      sessionId,
      ...(!sessionEphemeral && { sessionFile }),
      cwd,
      ...(sanitizedInput !== undefined && { input: sanitizedInput }),
    };

    // Enter `Runner.drive()`'s synchronous preamble immediately (after `trace.startRun()`
    // stamps `run_start`) so `acceptingSteers` is active before `handleLine` returns and
    // pipelined `prompt` + `steer` commands never race. `createChannel()` buffers early
    // events until consumed after `ack` and `run_start`.
    const iter = startStream(ac.signal, trace)[Symbol.asyncIterator]();
    const firstNext = iter.next();
    firstNext.catch(() => {});

    const ack = sendOk(command, id, undefined, ac.signal);

    void (async () => {
      let approvalCall: ToolCall | undefined;
      let approvalAssessment: ToolAssessment | undefined;
      let lastEndReason: Reason | undefined;
      let validatedOutput: { readonly value: unknown } | undefined;
      let runError: unknown;
      let failed = false;
      let iterDone = false;
      try {
        await ack;
        await emitEvent(runStart, ac.signal);
        try {
          for (let step = await firstNext; ; step = await iter.next()) {
            if (step.done) {
              iterDone = true;
              break;
            }
            const serialized = serializeRunnerEvent(step.value);
            if (!serialized) continue;
            if (serialized.type === "approval_needed") {
              approvalCall = serialized.call;
              approvalAssessment = serialized.assessment;
            } else if (serialized.type === "turn_end") {
              lastEndReason = serialized.end.reason;
            }
            await emitEvent(serialized, ac.signal);
          }
        } finally {
          if (!iterDone) {
            await iter.return?.().catch(() => {});
          }
        }
        if (
          options.shape !== undefined &&
          !ac.signal.aborted &&
          !approvalCall
        ) {
          const finalMessages = await runner.messages();
          const completedText = extractTrailingModelText(finalMessages);
          const finalEndReason = extractTrailingModelEndReason(
            finalMessages,
            lastEndReason,
          );
          validatedOutput = {
            value: validateStructuredOutput(
              options.shape,
              completedText,
              finalEndReason,
            ),
          };
        }
      } catch (err) {
        failed = true;
        runError = err;
      } finally {
        // Clear `activeRun` BEFORE emitting `run_end` so immediate client follow-ups never race.
        if (activeRun === run) activeRun = undefined;
        const snap = runner.snapshot();
        const stats = snap.stats;
        const droppedSteers = run.droppedSteers + runner.consumeDroppedSteers();
        const droppedFields = droppedSteers > 0 ? { droppedSteers } : {};
        const servedModelId = snap.lastServedModelId ?? modelId;
        const failoverFields =
          servedModelId !== modelId
            ? { model: servedModelId, primaryModel: modelId }
            : {};
        const endTrace = trace.endRun();
        if (ac.signal.aborted) {
          pausedTrace = undefined;
          await emitEvent(
            {
              type: "run_end",
              ...endTrace,
              status: "aborted",
              ...failoverFields,
              ...droppedFields,
              stats,
            },
            ac.signal,
          );
        } else if (failed) {
          pausedTrace = undefined;
          await emitEvent(
            {
              type: "run_end",
              ...endTrace,
              status: "error",
              ...failoverFields,
              error: errorMessage(runError),
              ...droppedFields,
              stats,
            },
            ac.signal,
          );
        } else if (approvalCall) {
          pausedTrace = trace;
          await emitEvent(
            {
              type: "run_end",
              ...endTrace,
              status: "approval_needed",
              ...failoverFields,
              call: approvalCall,
              ...(approvalAssessment !== undefined && {
                assessment: approvalAssessment,
              }),
              ...droppedFields,
              stats,
            },
            ac.signal,
          );
        } else {
          pausedTrace = undefined;
          await emitEvent(
            {
              type: "run_end",
              ...endTrace,
              status: "done",
              ...failoverFields,
              ...(validatedOutput !== undefined && {
                output: validatedOutput.value,
              }),
              ...droppedFields,
              stats,
            },
            ac.signal,
          );
        }
        resolveDone();
      }
    })();
  };

  const handleLine = async (rawLine: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch (err) {
      return sendError(`invalid JSON: ${errorMessage(err)}`);
    }
    if (!isPlainObject(parsed) || typeof parsed.type !== "string") {
      return sendError('command must be a JSON object with a string "type" field');
    }

    const command = parsed.type;
    if (parsed.id !== undefined && typeof parsed.id !== "string") {
      return sendError('optional "id" field must be a string', command);
    }
    const id = parsed.id;
    const fail = (msg: string) => sendError(msg, command, id);

    try {
      switch (command) {
      case "prompt": {
        if (activeRun) return fail("a run is already active");
        if (!activeEntry) return fail("no model configured; call set_model or configure an API key first");
        if (parsed.traceparent !== undefined && typeof parsed.traceparent !== "string") {
          return fail('optional "traceparent" field must be a string');
        }
        const promptInput = parsePromptInput(parsed.input);
        if (!promptInput) return fail('prompt requires non-empty string or (TextPart | FilePart)[] "input"');
        const pending = await runner.pendingApproval();
        if (pending) return fail(`tool call "${pending.id}" is awaiting approval; call resume or cancel_pending first`);
        pausedTrace = undefined;
        const trace = makeTrace(parsed.traceparent);
        launchRun(
          "prompt",
          id,
          activeEntry.id,
          trace,
          sanitizePromptInput(promptInput),
          (signal, t) => runner.run(promptInput, signal, { trace: t }),
        );
        return;
      }

      case "resume": {
        if (activeRun) return fail("a run is already active");
        if (!activeEntry) return fail("no model configured; call set_model or configure an API key first");
        if (typeof parsed.callId !== "string" || parsed.callId.length === 0) return fail('resume requires non-empty string "callId"');
        const reply = parseApprovalReply(parsed.reply);
        if (!reply) return fail('resume requires "reply" with kind "allow", "allow_session", or "deny"');
        const pending = await runner.pendingApproval();
        if (!pending || pending.id !== parsed.callId) return fail(`no pending approval for call "${parsed.callId}"`);
        const callId = parsed.callId;
        const trace = pausedTrace ?? makeTrace();
        pausedTrace = undefined;
        launchRun("resume", id, activeEntry.id, trace, undefined, (signal, t) =>
          runner.resume(callId, reply, signal, { trace: t }),
        );
        return;
      }

      case "continue": {
        if (activeRun) return fail("a run is already active");
        if (!activeEntry) return fail("no model configured; call set_model or configure an API key first");
        if (parsed.traceparent !== undefined && typeof parsed.traceparent !== "string") {
          return fail('optional "traceparent" field must be a string');
        }
        const pending = await runner.pendingApproval();
        if (pending) {
          return fail(
            `tool call "${pending.id}" is awaiting approval; call resume or cancel_pending first`,
          );
        }
        const existing = await runner.messages();
        const state = classifyTranscript(existing);
        if (state === "empty") {
          return fail(
            "cannot continue an empty session; send a prompt to start a conversation",
          );
        }
        if (state === "completed") {
          return fail(
            "session already completed; send a prompt to start a new turn",
          );
        }
        pausedTrace = undefined;
        const trace = makeTrace(parsed.traceparent);
        launchRun("continue", id, activeEntry.id, trace, undefined, (signal, t) =>
          runner.continue(signal, { trace: t }),
        );
        return;
      }

      case "steer": {
        if (!activeRun) {
          const pending = await runner.pendingApproval();
          if (pending) {
            return fail(
              `no active run to steer; tool call "${pending.id}" is awaiting approval — call resume or cancel_pending instead`,
            );
          }
          return fail("no active run to steer; use prompt instead");
        }
        const steerInput = parsePromptInput(parsed.input);
        if (!steerInput) {
          return fail(
            'steer requires non-empty string or (TextPart | FilePart)[] "input"',
          );
        }
        const queued = runner.steer(steerInput);
        return sendOk("steer", id, { queued });
      }

      case "clear_steer": {
        const cleared = runner.clearSteers();
        return sendOk("clear_steer", id, { cleared });
      }

      case "cancel_pending": {
        if (activeRun) return fail("cannot cancel pending approval while a run is active");
        pausedTrace = undefined;
        runner.clearSteers();
        await runner.cancelPending();
        return sendOk("cancel_pending", id);
      }

      case "abort": {
        if (activeRun) {
          activeRun.droppedSteers += runner.clearSteers();
          if (!activeRun.ac.signal.aborted) {
            activeRun.ac.abort(new DOMException("Aborted by client", "AbortError"));
          }
        }
        return sendOk("abort", id, { aborted: activeRun !== undefined });
      }

      case "get_state": {
        const pending = await runner.pendingApproval();
        const data: RpcStateData = {
          sessionId,
          sessionFile,
          cwd,
          active: activeRun !== undefined,
          ...runner.snapshot(),
          pendingApproval: pending ?? null,
        };
        return sendOk("get_state", id, data);
      }

      case "get_messages": {
        const messages: readonly AnyMessage[] = await runner.messages();
        return sendOk("get_messages", id, { messages });
      }

      case "list_models": {
        const models: readonly CatalogListItem[] = catalog.list();
        return sendOk("list_models", id, { models });
      }

      case "set_model": {
        if (typeof parsed.model !== "string" || parsed.model.trim().length === 0) {
          return fail('set_model requires non-empty string "model"');
        }
        try {
          const next = catalog.resolve(parsed.model.trim());
          activeEntry = next;
          runner.setModel(next);
          const data: RpcModelData = {
            model: next.id,
            baseId: next.baseId,
            ...(next.variant !== undefined && { variant: next.variant }),
            variants: next.variants,
            name: next.name,
          };
          return sendOk("set_model", id, data);
        } catch (err) {
          return fail(errorMessage(err));
        }
      }

      case "set_auto_approve": {
        if (typeof parsed.autoApprove !== "boolean") {
          return fail('set_auto_approve requires boolean "autoApprove"');
        }
        autoApprove = parsed.autoApprove;
        runner.setAutoApprove(autoApprove);
        return sendOk("set_auto_approve", id, { autoApprove });
      }

      case "new_session": {
        if (activeRun) return fail("cannot switch session while a run is active");
        pausedTrace = undefined;
        runner.clearSteers();
        const hasCustomFactory = options.createSessionFile !== undefined;
        sessionFile = resolve(
          hasCustomFactory
            ? options.createSessionFile!()
            : newSessionFile(cwd, xdgPaths),
        );
        sessionId = basename(sessionFile, ".json");
        sessionEphemeral = hasCustomFactory ? (options.ephemeral ?? false) : false;
        runner = makeRunner(sessionFile);
        return sendOk("new_session", id, { sessionId, sessionFile });
      }

      case "load_session": {
        if (activeRun) return fail("cannot load session while a run is active");
        if (typeof parsed.sessionId !== "string" || !isValidSessionId(parsed.sessionId)) {
          return fail("invalid sessionId format");
        }
        const targetFile = join(sessionsDirForCwd(cwd, xdgPaths), `${parsed.sessionId}.json`);
        if (!existsSync(targetFile)) return fail(`session not found: ${parsed.sessionId}`);
        try {
          const messages = readTranscript(targetFile);
          runner.clearSteers();
          sessionFile = targetFile;
          sessionId = parsed.sessionId;
          sessionEphemeral = false;
          pausedTrace = undefined;
          runner = makeRunner(sessionFile);
          const pending = await runner.pendingApproval();
          return sendOk("load_session", id, {
            sessionId,
            sessionFile,
            messages,
            pendingApproval: pending ?? null,
          });
        } catch (err) {
          return fail(`failed to load session: ${errorMessage(err)}`);
        }
      }

      case "list_sessions": {
        const sessions: RpcSessionListItem[] = listSessions(cwd, xdgPaths).map((s) => ({
          sessionId: s.id,
          file: s.file,
          updatedAt: s.updatedAt.toISOString(),
          messageCount: s.messageCount,
          preview: s.preview,
        }));
        return sendOk("list_sessions", id, { sessions });
      }

      default:
        return fail(`unknown command: ${command}`);
      }
    } catch (err) {
      return fail(errorMessage(err));
    }
  };

  let lineChain = Promise.resolve();
  const reader = attachLfReader(input, (line) => {
    lineChain = lineChain
      .then(() => (disposed ? undefined : handleLine(line)))
      .catch((err) => sendError(errorMessage(err)));
  });

  let disposePromise: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (disposePromise) return disposePromise;
    disposed = true;
    serverAc.abort();
    disposePromise = (async () => {
      reader.stop();
      await lineChain;
      const run = activeRun;
      if (run) {
        run.droppedSteers += runner.clearSteers();
        if (!run.ac.signal.aborted) {
          run.ac.abort(new DOMException("Server shutting down", "AbortError"));
        }
        await run.done;
      }
    })();
    return disposePromise;
  };

  const closed = reader.eof.then(() => lineChain).finally(() => dispose());

  return { closed, dispose };
}

export async function startRpc(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  options: RpcOptions,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<NodeJS.Signals | undefined> {
  const server = createRpcServer(catalog, xdgPaths, options, input, output);

  let exitSignal: NodeJS.Signals | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    if (exitSignal) return;
    exitSignal = sig;
    void server.dispose();
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  const onSighup = () => onSignal("SIGHUP");

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("SIGHUP", onSighup);

  try {
    await server.closed;
    return exitSignal;
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGHUP", onSighup);
  }
}
