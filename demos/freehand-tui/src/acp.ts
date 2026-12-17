// ACP (Agent Client Protocol, v1) stdio server composition root.
// Composes the Freehand `Provider` directly from plain combinators per session
// and exposes it over JSON-RPC 2.0 NDJSON without loading any TUI dependencies.

import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION,
  RequestError,
  agent as createAcpApp,
  methods,
  ndJsonStream,
  type AgentApp,
  type AgentContext,
  type ContentBlock,
  type PermissionOption,
  type SessionConfigOption,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
  type Stream,
  type ToolCallContent,
} from "@agentclientprotocol/sdk";
import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  isToolResult,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import { agentWith } from "@ai-patterns/agent-loop";
import {
  createBashPolicy,
  strictSequential,
  withApproval,
  withToolLifecycle,
  type ApprovalReply,
  type AskUser,
} from "./approval.ts";
import { bashIn, clipOutput, commandOf, MAX_OUTPUT_CHARS } from "./bash.ts";
import type { ModelEntry, ResolvedCatalog } from "./catalog.ts";
import { retryEmpty, retryTransient } from "./decorators.ts";
import { capped, createMeter, type Meter } from "./meter.ts";
import { freehandSystem } from "./prompt.ts";
import {
  freehandSession,
  isRevertable,
  readTranscript,
  withRollback,
  type FreehandSession,
} from "./session.ts";
import {
  listSessions,
  newSessionFile,
  sessionsDirForCwd,
  type XdgPaths,
} from "./store.ts";

const FREEHAND_VERSION = "0.1.0";
const DEFAULT_MAX_TURNS = 40;
const DEFAULT_MAX_DOLLARS = 20;
const TOOL_OUTPUT_THROTTLE_MS = 80;
const VALID_SESSION_ID = /^[A-Za-z0-9._-]+$/;

const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  {
    optionId: "allow_session",
    name: "Allow command for session",
    kind: "allow_always",
  },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

class TurnLimitError extends Error {
  constructor(limit: number) {
    super(`maxTurns (${limit}) reached`);
    this.name = "TurnLimitError";
  }
}

export const isValidSessionId = (id: string): boolean =>
  id.length > 0 && id !== "." && id !== ".." && VALID_SESSION_ID.test(id);

export const endReasonToStopReason = (
  reason: End["reason"] | undefined,
): StopReason => {
  switch (reason) {
    case "length":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "stop":
    case "pause":
    case "unknown":
    case undefined:
      return "end_turn";
  }
};

const isInlineFile = (
  part: Part,
): part is Extract<FilePart, { data: string }> =>
  part.type === "file" &&
  "data" in part &&
  typeof part.data === "string" &&
  "mediaType" in part &&
  typeof part.mediaType === "string";

export const promptBlocksToParts = (
  blocks: readonly ContentBlock[],
): (TextPart | FilePart)[] => {
  const parts: (TextPart | FilePart)[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        if (block.text.length > 0) parts.push(textPart(block.text));
        break;
      case "image":
        parts.push({
          type: "file",
          mediaType: block.mimeType,
          data: block.data,
        });
        break;
      case "audio":
        parts.push({
          type: "file",
          mediaType: block.mimeType,
          data: block.data,
        });
        break;
      case "resource": {
        const res = block.resource;
        if ("text" in res) {
          parts.push(textPart(`[resource: ${res.uri}]\n${res.text}`));
        } else {
          parts.push({
            type: "file",
            mediaType: res.mimeType ?? "application/octet-stream",
            data: res.blob,
          });
        }
        break;
      }
      case "resource_link": {
        const label = block.title ?? block.name;
        const desc = block.description ? ` — ${block.description}` : "";
        parts.push(textPart(`[resource_link: ${label} (${block.uri})${desc}]`));
        break;
      }
    }
  }
  return parts;
};

const toolResultText = (result: ToolResult | undefined): string => {
  if (!result) return "";
  return result.content
    .filter(isText)
    .map((p) => p.text)
    .join("\n");
};

const textToolContent = (text: string): ToolCallContent[] =>
  text ? [{ type: "content", content: { type: "text", text } }] : [];

export const historyToSessionUpdates = (
  messages: readonly AnyMessage[],
): SessionUpdate[] => {
  const updates: SessionUpdate[] = [];
  for (const msg of messages) {
    if (msg.from === "user") {
      for (const part of msg.content) {
        if (isText(part) && part.text) {
          updates.push({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: part.text },
          });
        } else if (isInlineFile(part) && part.mediaType.startsWith("image/")) {
          updates.push({
            sessionUpdate: "user_message_chunk",
            content: {
              type: "image",
              mimeType: part.mediaType,
              data: part.data,
            },
          });
        }
      }
    } else if (msg.from === "model") {
      for (const part of msg.content) {
        if (isReasoning(part) && part.text) {
          updates.push({
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: part.text },
          });
        } else if (isText(part) && part.text) {
          updates.push({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: part.text },
          });
        } else if (isToolCall(part)) {
          const cmd = commandOf(part);
          updates.push({
            sessionUpdate: "tool_call",
            toolCallId: part.id,
            title: cmd ? `$ ${cmd}` : part.name,
            name: part.name,
            kind: "execute",
            status: "in_progress",
            rawInput: part.input,
          });
        }
      }
    } else if (msg.from === "tool") {
      for (const part of msg.content) {
        if (!isToolResult(part)) continue;
        const out = toolResultText(part);
        updates.push({
          sessionUpdate: "tool_call_update",
          toolCallId: part.id,
          status: part.error ? "failed" : "completed",
          ...(out && { content: textToolContent(out), rawOutput: out }),
        });
      }
    }
  }
  return updates;
};

const combineSignals = (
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

export type AcpConfig = {
  readonly defaultCwd?: string;
  readonly defaultModel?: string;
  readonly defaultYolo?: boolean;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly log?: (line: string) => void;
};

type LiveToolBuffer = {
  text: string;
  timer?: ReturnType<typeof setTimeout>;
};

type ActiveTurn = {
  readonly ac: AbortController;
  readonly done: Promise<void>;
};

type AcpSession = {
  readonly id: string;
  readonly cwd: string;
  readonly file: string;
  session: FreehandSession;
  readonly meter: Meter;
  readonly policyState: ReturnType<typeof createBashPolicy>;
  readonly system: readonly TextPart[];
  agent: Provider<AnyMessage, Part>;
  activeEntry: ModelEntry;
  client: AgentContext;
  notifyChain: Promise<void>;
  turnBaseline: number;
  activeTurn?: ActiveTurn;
  readonly liveTools: Map<string, LiveToolBuffer>;
};

const buildModeState = (s: AcpSession): SessionModeState => ({
  currentModeId: s.policyState.isYolo() ? "yolo" : "ask",
  availableModes: [
    {
      id: "ask",
      name: "Ask",
      description:
        "Auto-approve safe read-only bash commands; ask permission before mutations.",
    },
    {
      id: "yolo",
      name: "YOLO",
      description: "Auto-approve all bash commands without prompting.",
    },
  ],
});

const buildConfigOptions = (
  s: AcpSession,
  catalog: ResolvedCatalog,
): SessionConfigOption[] => {
  const models = catalog.list();
  const modelOptions = models.map((m) => ({
    value: m.id,
    name: m.name,
    description: m.available
      ? m.id
      : `${m.id} (missing $${m.missingEnv ?? "credentials"})`,
  }));
  // Ensure the active base model is present even if resolved via custom ref.
  if (!modelOptions.some((o) => o.value === s.activeEntry.baseId)) {
    modelOptions.unshift({
      value: s.activeEntry.baseId,
      name: s.activeEntry.name,
      description: s.activeEntry.baseId,
    });
  }

  const options: SessionConfigOption[] = [
    {
      id: "mode",
      name: "Approval Mode",
      description: "Controls whether mutating bash commands ask for approval.",
      category: "mode",
      type: "select",
      currentValue: s.policyState.isYolo() ? "yolo" : "ask",
      options: [
        {
          value: "ask",
          name: "Ask",
          description: "Auto-approve safe read-only commands; ask on mutations.",
        },
        {
          value: "yolo",
          name: "YOLO",
          description: "Auto-approve all bash commands without prompting.",
        },
      ],
    },
    {
      id: "model",
      name: "Model",
      description: "Active LLM model from the Freehand catalog.",
      category: "model",
      type: "select",
      currentValue: s.activeEntry.baseId,
      options: modelOptions,
    },
  ];

  if (s.activeEntry.variants.length > 0) {
    options.push({
      id: "thought_level",
      name: "Reasoning Effort",
      description: "Effort variant for the active model.",
      category: "thought_level",
      type: "select",
      currentValue: s.activeEntry.variant ?? "default",
      options: [
        { value: "default", name: "Default" },
        ...s.activeEntry.variants.map((v) => ({
          value: v,
          name: v.charAt(0).toUpperCase() + v.slice(1),
        })),
      ],
    });
  }

  return options;
};

export function createAcpServer(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  config: AcpConfig = {},
): { readonly app: AgentApp; readonly dispose: () => Promise<void> } {
  const defaultCwd = resolve(config.defaultCwd ?? process.cwd());
  const defaultYolo = config.defaultYolo ?? false;
  const maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxDollars = config.maxDollars ?? DEFAULT_MAX_DOLLARS;
  const log =
    config.log ?? ((line: string) => process.stderr.write(`${line}\n`));

  const sessions = new Map<string, AcpSession>();

  const emitUpdate = (s: AcpSession, update: SessionUpdate): Promise<void> => {
    const next = s.notifyChain
      .catch(() => {})
      .then(() =>
        s.client.notify(methods.client.session.update, {
          sessionId: s.id,
          update,
        }),
      )
      .catch(() => {});
    s.notifyChain = next;
    return next;
  };

  const emitUsage = (s: AcpSession): void => {
    const stats = s.meter.stats();
    const size = s.activeEntry.meta?.contextWindow ?? 0;
    void emitUpdate(s, {
      sessionUpdate: "usage_update",
      used: stats.context,
      size,
      cost: {
        amount: Number(stats.dollars.toFixed(6)),
        currency: "USD",
      },
    });
  };

  const composeSession = (
    id: string,
    cwd: string,
    file: string,
    client: AgentContext,
  ): AcpSession => {
    const activeEntry = catalog.resolve(config.defaultModel);
    const meter = createMeter(activeEntry.price);
    const policyState = createBashPolicy(defaultYolo);
    const system = freehandSystem(file, cwd);
    const liveTools = new Map<string, LiveToolBuffer>();

    const state: AcpSession = {
      id,
      cwd,
      file,
      session: undefined as unknown as FreehandSession,
      meter,
      policyState,
      system,
      agent: undefined as unknown as Provider<AnyMessage, Part>,
      activeEntry,
      client,
      notifyChain: Promise.resolve(),
      turnBaseline: 0,
      liveTools,
    };

    const flushToolOutput = (callId: string) => {
      const buf = liveTools.get(callId);
      if (!buf) return;
      if (buf.timer) {
        clearTimeout(buf.timer);
        buf.timer = undefined;
      }
      if (buf.text) {
        void emitUpdate(state, {
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status: "in_progress",
          content: textToolContent(clipOutput(buf.text, MAX_OUTPUT_CHARS)),
        });
      }
    };

    const tools = [
      bashIn(cwd, ({ callId, text }) => {
        if (!callId) return;
        let buf = liveTools.get(callId);
        if (!buf) {
          buf = { text: "" };
          liveTools.set(callId, buf);
        }
        buf.text += text;
        if (!buf.timer) {
          buf.timer = setTimeout(
            () => flushToolOutput(callId),
            TOOL_OUTPUT_THROTTLE_MS,
          );
          buf.timer.unref();
        }
      }),
    ];
    const toolSpecs = tools.map((t) => t.spec);

    const session = freehandSession(file, {
      check: () => state.activeEntry.makeCheck?.(system, toolSpecs),
      footer: meter.line,
      onEdit: (before, after) =>
        log(
          `[acp:${id}] transcript edited on disk (${before} -> ${after} msgs)`,
        ),
      onRevert: (err) =>
        log(
          `[acp:${id}] transcript edit reverted: ${err instanceof Error ? err.message : String(err)}`,
        ),
    });

    const askViaAcp: AskUser = async (call: ToolCall, signal?: AbortSignal) => {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      // Guarantee the preceding `tool_call` notification is flushed first.
      await state.notifyChain;
      const cmd = commandOf(call);
      let res;
      try {
        res = await state.client.request(
          methods.client.session.requestPermission,
          {
            sessionId: id,
            toolCall: {
              toolCallId: call.id,
              title: cmd ? `$ ${cmd}` : call.name,
              name: call.name,
              kind: "execute",
              status: "pending",
              rawInput: call.input,
            },
            options: [...PERMISSION_OPTIONS],
          },
          { cancellationSignal: signal, stopWaitingOnCancel: true },
        );
      } catch (err) {
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        throw err;
      }

      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }

      if (res.outcome.outcome === "cancelled") {
        return { kind: "deny", reason: "permission request cancelled" };
      }

      let reply: ApprovalReply;
      switch (res.outcome.optionId) {
        case "allow_once":
          reply = { kind: "allow" };
          break;
        case "allow_session":
          reply = { kind: "allow_session" };
          break;
        default:
          reply = { kind: "deny" };
          break;
      }

      if (reply.kind !== "deny") {
        void emitUpdate(state, {
          sessionUpdate: "tool_call_update",
          toolCallId: call.id,
          status: "in_progress",
        });
      }
      return reply;
    };

    const dynamicModel: Provider<AnyMessage, Part> = (req) =>
      state.activeEntry.model(req);

    const model = withRollback(
      retryEmpty(
        retryTransient(
          meter.counting(dynamicModel),
          2,
          1000,
          (attempt, max, err) =>
            log(
              `[acp:${id}] transient error (${err instanceof Error ? err.message : String(err)}), retrying (${attempt}/${max})`,
            ),
        ),
        2,
        (attempt, max) =>
          log(`[acp:${id}] empty reply, retrying (${attempt}/${max})`),
      ),
      session.accept,
      (err) => (isRevertable(err) ? session.rollback(err) : undefined),
    );

    // Order matters: `withToolLifecycle` runs outer `onStart` (emitting `tool_call`
    // in `pending` / `in_progress`) BEFORE `withApproval` calls `session/request_permission`,
    // and `onEnd` always emits the terminal `tool_call_update` in `finally`.
    const dispatch = withApproval(
      withToolLifecycle(
        strictSequential,
        (call) => {
          const cmd = commandOf(call);
          const initialStatus =
            policyState.policy(call) === "ask" ? "pending" : "in_progress";
          liveTools.set(call.id, { text: "" });
          void emitUpdate(state, {
            sessionUpdate: "tool_call",
            toolCallId: call.id,
            title: cmd ? `$ ${cmd}` : call.name,
            name: call.name,
            kind: "execute",
            status: initialStatus,
            rawInput: call.input,
          });
        },
        (call, result) => {
          const buf = liveTools.get(call.id);
          if (buf?.timer) clearTimeout(buf.timer);
          liveTools.delete(call.id);
          const out = toolResultText(result) || buf?.text || "";
          const clipped = out ? clipOutput(out, MAX_OUTPUT_CHARS) : "";
          const failed = !result || Boolean(result.error);
          void emitUpdate(state, {
            sessionUpdate: "tool_call_update",
            toolCallId: call.id,
            status: failed ? "failed" : "completed",
            ...(clipped && {
              content: textToolContent(clipped),
              rawOutput: clipped,
            }),
          });
        },
      ),
      policyState.policy,
      askViaAcp,
      (call) => policyState.allowForSession(commandOf(call)),
    );

    const agent = capped(agentWith(model, tools, session, dispatch), () => {
      const stats = meter.stats();
      if (stats.turn - state.turnBaseline >= maxTurns) {
        throw new TurnLimitError(maxTurns);
      }
      if (stats.dollars >= maxDollars) {
        throw new Error(`maxDollars ($${maxDollars}) reached`);
      }
    });

    state.session = session;
    state.agent = agent;
    return state;
  };

  const cancelSessionTurn = async (s: AcpSession): Promise<void> => {
    const turn = s.activeTurn;
    if (!turn) return;
    if (!turn.ac.signal.aborted) {
      turn.ac.abort(new DOMException("Cancelled by client", "AbortError"));
    }
    await turn.done;
  };

  let activeDispose: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    if (activeDispose) return activeDispose;
    activeDispose = (async () => {
      const closing = [...sessions.values()];
      await Promise.allSettled(closing.map((s) => cancelSessionTurn(s)));
      for (const s of closing) {
        for (const buf of s.liveTools.values()) {
          if (buf.timer) clearTimeout(buf.timer);
        }
        s.liveTools.clear();
      }
      sessions.clear();
    })().finally(() => {
      activeDispose = undefined;
    });
    return activeDispose;
  };

  const requireSession = (sessionId: string): AcpSession => {
    const s = sessions.get(sessionId);
    if (!s) throw RequestError.sessionNotFound(sessionId);
    return s;
  };

  const app = createAcpApp({ name: "freehand" })
    .onConnect((conn) => {
      conn.signal.addEventListener(
        "abort",
        () => {
          void dispose();
        },
        { once: true },
      );
    })
    .onRequest(methods.agent.initialize, ({ params }) => {
      if (params.protocolVersion < 1) {
        throw RequestError.unsupportedProtocolVersion(params.protocolVersion, [
          PROTOCOL_VERSION,
        ]);
      }
      const protocolVersion = Math.min(
        params.protocolVersion,
        PROTOCOL_VERSION,
      );
      return {
        protocolVersion,
        agentInfo: {
          name: "freehand",
          title: "Freehand",
          version: FREEHAND_VERSION,
        },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: {
            image: true,
            audio: false,
            embeddedContext: true,
          },
          mcpCapabilities: {
            http: false,
            sse: false,
          },
          sessionCapabilities: {
            list: {},
            close: {},
          },
        },
        authMethods: [],
      };
    })
    .onRequest(methods.agent.session.new, ({ params, client }) => {
      const cwd = resolve(params.cwd || defaultCwd);
      const file = newSessionFile(cwd, xdgPaths);
      const sessionId = basename(file, ".json");
      const created = composeSession(sessionId, cwd, file, client);
      sessions.set(sessionId, created);
      return {
        sessionId,
        modes: buildModeState(created),
        configOptions: buildConfigOptions(created, catalog),
      };
    })
    .onRequest(methods.agent.session.list, ({ params }) => {
      const targetCwd = resolve(params.cwd ?? defaultCwd);
      const listed = listSessions(targetCwd, xdgPaths);
      return {
        sessions: listed.map((s) => ({
          sessionId: s.id,
          cwd: targetCwd,
          title: s.preview,
          updatedAt: s.updatedAt.toISOString(),
        })),
      };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
      const { sessionId } = params;
      if (!isValidSessionId(sessionId)) {
        throw RequestError.invalidParams(
          { sessionId },
          "invalid sessionId format",
        );
      }
      const existing = sessions.get(sessionId);
      if (existing?.activeTurn) {
        throw RequestError.invalidParams(
          { sessionId },
          "cannot reload a session while a prompt turn is active",
        );
      }

      const cwd = resolve(params.cwd || defaultCwd);
      const file = join(sessionsDirForCwd(cwd, xdgPaths), `${sessionId}.json`);
      if (!existsSync(file)) {
        throw RequestError.sessionNotFound(sessionId);
      }

      const messages = readTranscript(file);
      const loaded = composeSession(sessionId, cwd, file, client);
      sessions.set(sessionId, loaded);

      for (const update of historyToSessionUpdates(messages)) {
        await emitUpdate(loaded, update);
      }

      return {
        modes: buildModeState(loaded),
        configOptions: buildConfigOptions(loaded, catalog),
      };
    })
    .onRequest(methods.agent.session.close, async ({ params }) => {
      const s = sessions.get(params.sessionId);
      if (!s) return {};
      await cancelSessionTurn(s);
      sessions.delete(params.sessionId);
      return {};
    })
    .onRequest(methods.agent.session.setMode, async ({ params, client }) => {
      const s = requireSession(params.sessionId);
      s.client = client;
      if (params.modeId !== "ask" && params.modeId !== "yolo") {
        throw RequestError.invalidParams(
          { modeId: params.modeId },
          `unsupported mode: ${params.modeId}`,
        );
      }
      s.policyState.setYolo(params.modeId === "yolo");
      await emitUpdate(s, {
        sessionUpdate: "current_mode_update",
        currentModeId: params.modeId,
      });
      await emitUpdate(s, {
        sessionUpdate: "config_option_update",
        configOptions: buildConfigOptions(s, catalog),
      });
      return {};
    })
    .onRequest(
      methods.agent.session.setConfigOption,
      async ({ params, client }) => {
        const s = requireSession(params.sessionId);
        s.client = client;
        if (typeof params.value !== "string") {
          throw RequestError.invalidParams(
            { configId: params.configId },
            "expected string value",
          );
        }

        switch (params.configId) {
          case "mode": {
            if (params.value !== "ask" && params.value !== "yolo") {
              throw RequestError.invalidParams(
                { value: params.value },
                `unsupported mode: ${params.value}`,
              );
            }
            s.policyState.setYolo(params.value === "yolo");
            await emitUpdate(s, {
              sessionUpdate: "current_mode_update",
              currentModeId: params.value,
            });
            break;
          }
          case "model": {
            try {
              const next = catalog.resolve(params.value);
              const keepVariant =
                !params.value.includes(":") &&
                s.activeEntry.variant &&
                next.variants.includes(s.activeEntry.variant)
                  ? catalog.resolve(`${next.baseId}:${s.activeEntry.variant}`)
                  : next;
              s.activeEntry = keepVariant;
              s.meter.setPrice(keepVariant.price);
            } catch (err) {
              throw RequestError.invalidParams(
                { value: params.value },
                err instanceof Error ? err.message : String(err),
              );
            }
            break;
          }
          case "thought_level": {
            const ref =
              params.value === "default"
                ? s.activeEntry.baseId
                : `${s.activeEntry.baseId}:${params.value}`;
            try {
              const next = catalog.resolve(ref);
              s.activeEntry = next;
              s.meter.setPrice(next.price);
            } catch (err) {
              throw RequestError.invalidParams(
                { value: params.value },
                err instanceof Error ? err.message : String(err),
              );
            }
            break;
          }
          default:
            throw RequestError.invalidParams(
              { configId: params.configId },
              `unknown config option: ${params.configId}`,
            );
        }

        const configOptions = buildConfigOptions(s, catalog);
        return { configOptions };
      },
    )
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      const s = sessions.get(params.sessionId);
      const turn = s?.activeTurn;
      if (turn && !turn.ac.signal.aborted) {
        turn.ac.abort(new DOMException("Cancelled by client", "AbortError"));
      }
    })
    .onRequest(
      methods.agent.session.prompt,
      async ({ params, client, signal: reqSignal }) => {
        const s = requireSession(params.sessionId);
        if (s.activeTurn) {
          throw RequestError.invalidParams(
            { sessionId: params.sessionId },
            "session already has an active prompt turn",
          );
        }
        s.client = client;

        const parts = promptBlocksToParts(params.prompt);
        if (parts.length === 0) {
          return { stopReason: "end_turn" };
        }

        const turnAc = new AbortController();
        const { signal, unlink } = combineSignals(turnAc.signal, reqSignal);
        let resolveDone!: () => void;
        const done = new Promise<void>((r) => {
          resolveDone = r;
        });
        s.activeTurn = { ac: turnAc, done };
        s.turnBaseline = s.meter.stats().turn;

        const beforePrompt = [...(await s.session.messages())];
        const inputHistory = [...beforePrompt, user(...parts)];
        let progressed = false;
        let lastEnd: End | undefined;

        try {
          for await (const chunk of s.agent({
            system: s.system,
            messages: inputHistory,
            signal,
          })) {
            if (isReasoning(chunk)) {
              void emitUpdate(s, {
                sessionUpdate: "agent_thought_chunk",
                content: { type: "text", text: chunk.text },
              });
            } else if (isText(chunk)) {
              progressed = true;
              void emitUpdate(s, {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: chunk.text },
              });
            } else if (isEnd(chunk)) {
              progressed = true;
              lastEnd = chunk;
              emitUsage(s);
            }
          }
          await s.notifyChain;
          if (signal.aborted) {
            return { stopReason: "cancelled" };
          }
          return { stopReason: endReasonToStopReason(lastEnd?.reason) };
        } catch (err) {
          const current = await s.session.messages();
          if (!progressed || pendingToolCalls(current).length > 0) {
            await s.session.set(beforePrompt);
          }
          await s.notifyChain;
          if (signal.aborted) {
            return { stopReason: "cancelled" };
          }
          if (err instanceof TurnLimitError) {
            return { stopReason: "max_turn_requests" };
          }
          throw err;
        } finally {
          unlink();
          s.activeTurn = undefined;
          resolveDone();
        }
      },
    );

  return { app, dispose };
}

export async function startAcp(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  config: AcpConfig = {},
  stream?: Stream,
): Promise<void> {
  const { app, dispose } = createAcpServer(catalog, xdgPaths, config);
  const transport =
    stream ??
    ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    );

  const conn = app.connect(transport);
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    conn.close();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    await conn.closed;
  } finally {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    await dispose();
  }
}
