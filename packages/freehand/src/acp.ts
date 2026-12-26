// ACP (Agent Client Protocol, v1) stdio server frontend.
// Holds one `(FreehandSession, FreehandRunner)` dyad per sessionId and drives
// `runner.run()` / `runner.resume()` around `session/request_permission` over NDJSON.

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
  isReasoning,
  isText,
  isToolCall,
  isToolResult,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type TextPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import type { ApprovalReply } from "./approval.ts";
import { clipOutput, commandOf, MAX_OUTPUT_CHARS } from "./bash.ts";
import type { ModelEntry, ResolvedCatalog } from "./catalog.ts";
import {
  combineSignals,
  DEFAULT_MAX_DOLLARS,
  DEFAULT_MAX_TURNS,
  TurnLimitError,
  type HarnessNotice,
} from "./decorators.ts";
import {
  createFreehandRunner,
  type FreehandRunner,
} from "./runner.ts";
import { freehandSession, readTranscript } from "./session.ts";
import {
  listSessions,
  newSessionFile,
  sessionsDirForCwd,
  type XdgPaths,
} from "./store.ts";

const FREEHAND_VERSION = "0.1.0";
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
  readonly runner: FreehandRunner;
  activeEntry: ModelEntry;
  client: AgentContext;
  notifyChain: Promise<void>;
  activeTurn?: ActiveTurn;
  readonly liveTools: Map<string, LiveToolBuffer>;
};

const buildModeState = (s: AcpSession): SessionModeState => ({
  currentModeId: s.runner.snapshot().yolo ? "yolo" : "ask",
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
      currentValue: s.runner.snapshot().yolo ? "yolo" : "ask",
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
    const snap = s.runner.snapshot();
    const size = snap.contextWindow ?? 0;
    void emitUpdate(s, {
      sessionUpdate: "usage_update",
      used: snap.stats.context,
      size,
      cost: {
        amount: Number(snap.stats.dollars.toFixed(6)),
        currency: "USD",
      },
    });
  };

  const logNotice = (id: string, n: HarnessNotice) => {
    switch (n.type) {
      case "retry_transient":
        log(
          `[acp:${id}] transient error (${n.error instanceof Error ? n.error.message : String(n.error)}), retrying (${n.attempt}/${n.max})`,
        );
        break;
      case "retry_empty":
        log(`[acp:${id}] empty reply, retrying (${n.attempt}/${n.max})`);
        break;
      case "transcript_edited":
        log(
          `[acp:${id}] transcript edited on disk (${n.before} -> ${n.after} msgs)`,
        );
        break;
      case "transcript_reverted":
        log(
          `[acp:${id}] transcript edit reverted: ${n.error instanceof Error ? n.error.message : String(n.error)}`,
        );
        break;
      case "turn_start":
        break;
    }
  };

  const createSessionState = (
    id: string,
    cwd: string,
    file: string,
    client: AgentContext,
  ): AcpSession => {
    const activeEntry = catalog.resolve(config.defaultModel);
    const session = freehandSession(file);
    const runner = createFreehandRunner({
      cwd,
      session,
      model: activeEntry,
      yolo: defaultYolo,
      maxTurns,
      maxDollars,
    });
    return {
      id,
      cwd,
      file,
      runner,
      activeEntry,
      client,
      notifyChain: Promise.resolve(),
      liveTools: new Map<string, LiveToolBuffer>(),
    };
  };

  const askViaAcp = async (
    s: AcpSession,
    call: ToolCall,
    signal?: AbortSignal,
  ): Promise<ApprovalReply> => {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      // Guarantee the preceding `tool_call` notification is flushed first.
      await s.notifyChain;
      const cmd = commandOf(call);
      let res;
      try {
        res = await s.client.request(
          methods.client.session.requestPermission,
          {
            sessionId: s.id,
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
      return reply;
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
      const created = createSessionState(sessionId, cwd, file, client);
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
      const loaded = createSessionState(sessionId, cwd, file, client);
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
      s.runner.setYolo(params.modeId === "yolo");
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
            s.runner.setYolo(params.value === "yolo");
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
              s.runner.setModel(keepVariant);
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
              s.runner.setModel(next);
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

        const pendingToolIds = new Set<string>();
        const flushToolOutput = (callId: string) => {
          const buf = s.liveTools.get(callId);
          if (!buf) return;
          if (buf.timer) {
            clearTimeout(buf.timer);
            buf.timer = undefined;
          }
          if (buf.text) {
            void emitUpdate(s, {
              sessionUpdate: "tool_call_update",
              toolCallId: callId,
              status: "in_progress",
              content: textToolContent(clipOutput(buf.text, MAX_OUTPUT_CHARS)),
            });
          }
        };

        let lastEnd: End | undefined;
        let pendingCall: ToolCall | undefined;
        try {
          const persistedPending = pendingToolCalls(await s.runner.messages());
          if (persistedPending.length > 0) {
            await s.runner.cancelPending();
            for (const call of persistedPending) {
              void emitUpdate(s, {
                sessionUpdate: "tool_call_update",
                toolCallId: call.id,
                status: "failed",
                content: textToolContent("user cancelled command"),
                rawOutput: "user cancelled command",
              });
            }
          }

          let stream = s.runner.run(parts, signal);
          for (;;) {
            pendingCall = undefined;
            for await (const ev of stream) {
              switch (ev.type) {
                case "reasoning_delta":
                  void emitUpdate(s, {
                    sessionUpdate: "agent_thought_chunk",
                    content: { type: "text", text: ev.text },
                  });
                  break;
                case "text_delta":
                  void emitUpdate(s, {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: ev.text },
                  });
                  break;
                case "tool_call": {
                  const cmd = commandOf(ev.call);
                  s.liveTools.set(ev.call.id, { text: "" });
                  if (ev.needsApproval) pendingToolIds.add(ev.call.id);
                  void emitUpdate(s, {
                    sessionUpdate: "tool_call",
                    toolCallId: ev.call.id,
                    title: cmd ? `$ ${cmd}` : ev.call.name,
                    name: ev.call.name,
                    kind: "execute",
                    status: ev.needsApproval ? "pending" : "in_progress",
                    rawInput: ev.call.input,
                  });
                  break;
                }
                case "tool_start":
                  if (pendingToolIds.delete(ev.call.id)) {
                    void emitUpdate(s, {
                      sessionUpdate: "tool_call_update",
                      toolCallId: ev.call.id,
                      status: "in_progress",
                    });
                  }
                  break;
                case "bash_output": {
                  let buf = s.liveTools.get(ev.callId);
                  if (!buf) {
                    buf = { text: "" };
                    s.liveTools.set(ev.callId, buf);
                  }
                  buf.text += ev.chunk.text;
                  if (!buf.timer) {
                    buf.timer = setTimeout(
                      () => flushToolOutput(ev.callId),
                      TOOL_OUTPUT_THROTTLE_MS,
                    );
                    buf.timer.unref();
                  }
                  break;
                }
                case "tool_done": {
                  pendingToolIds.delete(ev.call.id);
                  const buf = s.liveTools.get(ev.call.id);
                  if (buf?.timer) clearTimeout(buf.timer);
                  s.liveTools.delete(ev.call.id);
                  const out = ev.output || buf?.text || "";
                  const clipped = out ? clipOutput(out, MAX_OUTPUT_CHARS) : "";
                  void emitUpdate(s, {
                    sessionUpdate: "tool_call_update",
                    toolCallId: ev.call.id,
                    status: ev.ok ? "completed" : "failed",
                    ...(clipped && {
                      content: textToolContent(clipped),
                      rawOutput: clipped,
                    }),
                  });
                  break;
                }
                case "approval_needed":
                  pendingCall = ev.call;
                  break;
                case "notice":
                  logNotice(s.id, ev.notice);
                  break;
                case "turn_end":
                  lastEnd = ev.end;
                  emitUsage(s);
                  break;
                case "turn_start":
                  break;
              }
            }
            if (!pendingCall) break;
            const reply = await askViaAcp(s, pendingCall, signal);
            const nextCallId = pendingCall.id;
            pendingCall = undefined;
            stream = s.runner.resume(nextCallId, reply, signal);
          }
          await s.notifyChain;
          if (signal.aborted) {
            return { stopReason: "cancelled" };
          }
          return { stopReason: endReasonToStopReason(lastEnd?.reason) };
        } catch (err) {
          for (const [callId, buf] of s.liveTools) {
            if (buf.timer) clearTimeout(buf.timer);
            const clipped = buf.text
              ? clipOutput(buf.text, MAX_OUTPUT_CHARS)
              : "";
            void emitUpdate(s, {
              sessionUpdate: "tool_call_update",
              toolCallId: callId,
              status: "failed",
              ...(clipped && {
                content: textToolContent(clipped),
                rawOutput: clipped,
              }),
            });
          }
          s.liveTools.clear();
          if (pendingCall) {
            await s.runner.cancelPending();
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
          for (const buf of s.liveTools.values()) {
            if (buf.timer) clearTimeout(buf.timer);
          }
          s.liveTools.clear();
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
