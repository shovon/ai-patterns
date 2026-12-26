import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  client as createAcpClient,
  methods,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import {
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  createAcpServer,
  endReasonToStopReason,
  isValidSessionId,
  promptBlocksToParts,
  type AcpConfig,
} from "../acp.ts";
import {
  BUILTIN_CATALOG,
  buildCatalog,
  type ProtocolFactory,
  type ResolvedCatalog,
} from "../catalog.ts";
import { readTranscript } from "../session.ts";
import { resolveXdgPaths, sessionsDirForCwd, type XdgPaths } from "../store.ts";

type FakeModelTurn = (
  providerId: string,
  settings: Record<string, unknown>,
  messages: readonly AnyMessage[],
  signal?: AbortSignal,
) => AsyncIterable<Part | End>;

function makeFakeCatalog(
  handler: FakeModelTurn,
): { catalog: ResolvedCatalog; seenNative: string[][] } {
  const seenNative: string[][] = [];
  const factory: ProtocolFactory = (providerId) => ({
    cleaned: (messages) =>
      messages.map((m) =>
        m.from !== "model"
          ? m
          : {
              ...m,
              content: m.content.filter(
                (p) =>
                  p.type !== "native" ||
                  (p as NativePart).provider === providerId,
              ),
            },
      ),
    provider: async function* ({ messages, settings, signal }) {
      seenNative.push(
        messages.flatMap((m) =>
          m.from === "model"
            ? m.content
                .filter((p): p is NativePart => p.type === "native")
                .map((p) => p.provider)
            : [],
        ),
      );
      yield* handler(providerId, settings, messages, signal);
    },
  });

  const catalog = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: factory,
      openai: factory,
      "chat-completions": factory,
    },
    { ANTHROPIC_API_KEY: "sk-ant-test", OPENAI_API_KEY: "sk-oai-test" },
  );
  return { catalog, seenNative };
}

function makeDuplexStreams() {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  const rawAgentLines: string[] = [];

  // Tap every byte emitted by the agent to verify strict NDJSON stdout hygiene.
  const decoder = new TextDecoder();
  let buf = "";
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buf += decoder.decode(chunk, { stream: true });
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) rawAgentLines.push(line);
      }
      controller.enqueue(chunk);
    },
  });

  const agentStream = ndJsonStream(tap.writable, clientToAgent.readable);
  void tap.readable.pipeTo(agentToClient.writable).catch(() => {});
  const clientStream = ndJsonStream(
    clientToAgent.writable,
    agentToClient.readable,
  );
  return { agentStream, clientStream, rawAgentLines };
}

function makeTempEnv(prefix: string): {
  dir: string;
  cwd: string;
  xdgPaths: XdgPaths;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const cwd = join(dir, "workspace");
  const xdgPaths = resolveXdgPaths(
    {
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
    },
    dir,
  );
  return {
    dir,
    cwd,
    xdgPaths,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function connectPair(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  config: AcpConfig,
  onPermission?: (
    params: RequestPermissionRequest,
  ) => Promise<RequestPermissionResponse> | RequestPermissionResponse,
) {
  const { agentStream, clientStream, rawAgentLines } = makeDuplexStreams();
  const server = createAcpServer(catalog, xdgPaths, {
    ...config,
    log: () => {},
  });
  const updates: SessionNotification[] = [];

  const clientApp = createAcpClient({ name: "test-client" })
    .onNotification(methods.client.session.update, ({ params }) => {
      updates.push(params);
    })
    .onRequest(
      methods.client.session.requestPermission,
      async ({ params }) => {
        if (onPermission) return onPermission(params);
        return { outcome: { outcome: "selected", optionId: "allow_once" } };
      },
    );

  const agentConn = server.app.connect(agentStream);
  const clientConn = clientApp.connect(clientStream);

  const closeAll = async () => {
    clientConn.close();
    agentConn.close();
    await Promise.allSettled([clientConn.closed, agentConn.closed]);
    await server.dispose();
  };

  return {
    agent: clientConn.agent,
    updates,
    rawAgentLines,
    closeAll,
  };
}

test("pure helpers: isValidSessionId, endReasonToStopReason, promptBlocksToParts", () => {
  assert.equal(isValidSessionId("2026-12-17T10-00-00-abcd1234"), true);
  assert.equal(isValidSessionId("../escape"), false);
  assert.equal(isValidSessionId("sub/dir"), false);
  assert.equal(isValidSessionId(".."), false);
  assert.equal(isValidSessionId(""), false);

  assert.equal(endReasonToStopReason("stop"), "end_turn");
  assert.equal(endReasonToStopReason("length"), "max_tokens");
  assert.equal(endReasonToStopReason("refusal"), "refusal");
  assert.equal(endReasonToStopReason(undefined), "end_turn");

  const parts = promptBlocksToParts([
    { type: "text", text: "Look at these:" },
    { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
    {
      type: "resource",
      resource: { uri: "file:///a.ts", text: "export const x = 1;" },
    },
    {
      type: "resource",
      resource: {
        uri: "file:///b.bin",
        mimeType: "application/pdf",
        blob: "JVBERi0=",
      },
    },
    {
      type: "resource_link",
      uri: "file:///c.md",
      name: "c.md",
      title: "Guide",
      description: "Overview",
    },
  ]);
  assert.equal(parts.length, 5);
  assert.deepEqual(parts[0], { type: "text", text: "Look at these:" });
  assert.deepEqual(parts[1], {
    type: "file",
    mediaType: "image/png",
    data: "aGVsbG8=",
  });
  assert.match((parts[2] as { text: string }).text, /\[resource: file:\/\/\/a\.ts\]/);
  assert.deepEqual(parts[3], {
    type: "file",
    mediaType: "application/pdf",
    data: "JVBERi0=",
  });
  assert.match(
    (parts[4] as { text: string }).text,
    /\[resource_link: Guide \(file:\/\/\/c\.md\) — Overview\]/,
  );
});

test("ACP initialize, session/new, streaming reasoning/text/usage updates, and strict NDJSON output", async () => {
  const env = makeTempEnv("freehand-acp-basic-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield { type: "reasoning", text: "Checking..." };
      yield textPart("Hello ");
      yield textPart("from Freehand!");
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 120, output: 30, cacheRead: 20 },
      };
    });

    const pair = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
    });
    try {
      const init = await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "test-editor", version: "1.0.0" },
      });
      assert.equal(init.protocolVersion, 1);
      assert.equal(init.agentInfo?.name, "freehand");
      assert.equal(init.agentCapabilities?.loadSession, true);
      assert.ok(init.agentCapabilities?.sessionCapabilities?.list);
      assert.equal(init.agentCapabilities?.promptCapabilities?.image, true);
      assert.equal(
        init.agentCapabilities?.promptCapabilities?.embeddedContext,
        true,
      );

      const created = await pair.agent.request(methods.agent.session.new, {
        cwd: env.cwd,
        mcpServers: [],
      });
      assert.ok(created.sessionId);
      assert.equal(created.modes?.currentModeId, "ask");
      assert.ok(
        created.configOptions?.some(
          (o) => o.id === "model" && o.category === "model",
        ),
      );
      assert.ok(
        created.configOptions?.some(
          (o) => o.id === "mode" && o.category === "mode",
        ),
      );

      const res = await pair.agent.request(methods.agent.session.prompt, {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Say hi" }],
      });
      assert.equal(res.stopReason, "end_turn");

      const kinds = pair.updates.map((u) => u.update.sessionUpdate);
      assert.deepEqual(kinds, [
        "agent_thought_chunk",
        "agent_message_chunk",
        "agent_message_chunk",
        "usage_update",
      ]);

      const usage = pair.updates.at(-1)!.update;
      assert.equal(usage.sessionUpdate, "usage_update");
      if (usage.sessionUpdate === "usage_update") {
        assert.equal(usage.used, 120);
        assert.ok(usage.size > 0);
        assert.equal(usage.cost?.currency, "USD");
      }

      // Every single line written on the agent wire is valid JSON-RPC 2.0.
      assert.ok(pair.rawAgentLines.length >= 6);
      for (const line of pair.rawAgentLines) {
        const parsed = JSON.parse(line) as { jsonrpc?: string };
        assert.equal(parsed.jsonrpc, "2.0");
      }
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP tool_call precedes session/request_permission and respects deny, allow_once, allow_session, and safe read-only auto-allow", async () => {
  const env = makeTempEnv("freehand-acp-perm-");
  const workspace = join(env.dir, "ws");
  rmSync(workspace, { recursive: true, force: true });
  const { mkdirSync } = await import("node:fs");
  mkdirSync(workspace, { recursive: true });

  try {
    let step = 0;
    const { catalog } = makeFakeCatalog(async function* (_p, _s, messages) {
      const last = messages.at(-1);
      if (last?.from === "user") {
        step++;
        if (step === 1) {
          // Safe read-only command: auto-allowed without permission request.
          yield {
            type: "tool_call",
            id: "c_pwd",
            name: "bash",
            input: { command: "pwd" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop" };
          return;
        }
        if (step === 2) {
          // Mutating command: will be denied first.
          yield {
            type: "tool_call",
            id: "c_deny",
            name: "bash",
            input: { command: "touch denied.txt" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop" };
          return;
        }
        if (step === 3) {
          // Mutating command: allowed once.
          yield {
            type: "tool_call",
            id: "c_once",
            name: "bash",
            input: { command: "touch once.txt && echo ok_once" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop" };
          return;
        }
        if (step === 4 || step === 5) {
          // Same command twice: first prompts -> allow_session; second auto-allows.
          yield {
            type: "tool_call",
            id: `c_sess_${step}`,
            name: "bash",
            input: { command: "echo sticky_ok >> log.txt && echo done" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop" };
          return;
        }
      }
      // After tool result, summarize.
      yield textPart(`done-${step}`);
      yield { type: "end", reason: "stop" };
    });

    const timeline: string[] = [];
    const permissionCalls: string[] = [];
    const decisions: Record<string, string> = {
      c_deny: "deny",
      c_once: "allow_once",
      c_sess_4: "allow_session",
    };

    const { agentStream, clientStream } = makeDuplexStreams();
    const server = createAcpServer(catalog, env.xdgPaths, {
      defaultCwd: workspace,
      log: () => {},
    });
    const clientApp = createAcpClient({ name: "perm-client" })
      .onNotification(methods.client.session.update, ({ params }) => {
        const u = params.update;
        if (u.sessionUpdate === "tool_call") {
          timeline.push(`tool_call:${u.toolCallId}:${u.status}`);
        } else if (u.sessionUpdate === "tool_call_update") {
          timeline.push(`tool_call_update:${u.toolCallId}:${u.status}`);
        }
      })
      .onRequest(
        methods.client.session.requestPermission,
        ({ params }) => {
          timeline.push(`permission:${params.toolCall.toolCallId}`);
          permissionCalls.push(params.toolCall.toolCallId);
          const optionId = decisions[params.toolCall.toolCallId] ?? "deny";
          return { outcome: { outcome: "selected", optionId } };
        },
      );

    const agentConn = server.app.connect(agentStream);
    const clientConn = clientApp.connect(clientStream);

    try {
      await clientConn.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const { sessionId } = await clientConn.agent.request(
        methods.agent.session.new,
        { cwd: workspace, mcpServers: [] },
      );

      // 1. Safe read-only `pwd` -> zero permission prompts.
      await clientConn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "p1" }],
      });
      assert.deepEqual(permissionCalls, []);
      assert.ok(timeline.includes("tool_call:c_pwd:in_progress"));
      assert.ok(timeline.includes("tool_call_update:c_pwd:completed"));

      // 2. Denied command -> tool_call(pending) arrives BEFORE permission request.
      await clientConn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "p2" }],
      });
      assert.equal(existsSync(join(workspace, "denied.txt")), false);
      const tcIdx = timeline.indexOf("tool_call:c_deny:pending");
      const permIdx = timeline.indexOf("permission:c_deny");
      const failIdx = timeline.indexOf("tool_call_update:c_deny:failed");
      assert.ok(tcIdx !== -1 && permIdx > tcIdx && failIdx > permIdx);

      // 3. allow_once -> runs command and creates file.
      await clientConn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "p3" }],
      });
      assert.equal(existsSync(join(workspace, "once.txt")), true);
      assert.ok(timeline.includes("tool_call_update:c_once:completed"));

      // 4 & 5. allow_session -> prompts once on step 4, skips prompt on step 5.
      await clientConn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "p4" }],
      });
      await clientConn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "p5" }],
      });
      assert.deepEqual(permissionCalls, ["c_deny", "c_once", "c_sess_4"]);
    } finally {
      clientConn.close();
      agentConn.close();
      await Promise.allSettled([clientConn.closed, agentConn.closed]);
      await server.dispose();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP session/cancel terminates in-flight bash process group and leaves zero orphaned tool_calls", async () => {
  const env = makeTempEnv("freehand-acp-cancel-");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });

  try {
    let calls = 0;
    const { catalog } = makeFakeCatalog(async function* () {
      calls++;
      if (calls === 1) {
        yield {
          type: "tool_call",
          id: "c_slow",
          name: "bash",
          input: { command: "sleep 10" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop" };
        return;
      }
      yield textPart("recovered after cancel");
      yield { type: "end", reason: "stop" };
    });

    const pair = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
      defaultYolo: true,
    });
    try {
      await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const { sessionId } = await pair.agent.request(
        methods.agent.session.new,
        { cwd: env.cwd, mcpServers: [] },
      );

      const started = Date.now();
      const promptPromise = pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "run slow command" }],
      });

      // Wait briefly until bash has spawned, then send session/cancel.
      await new Promise((r) => setTimeout(r, 120));
      await pair.agent.notify(methods.agent.session.cancel, { sessionId });

      const cancelled = await promptPromise;
      assert.equal(cancelled.stopReason, "cancelled");
      assert.ok(Date.now() - started < 3000, "cancelled bash exited promptly");

      // Disk transcript must have zero orphaned tool_calls.
      const file = join(
        sessionsDirForCwd(env.cwd, env.xdgPaths),
        `${sessionId}.json`,
      );
      const saved = readTranscript(file);
      assert.equal(pendingToolCalls(saved).length, 0);

      // Follow-up prompt still succeeds cleanly on the same session.
      const next = await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "still alive?" }],
      });
      assert.equal(next.stopReason, "end_turn");
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP session/cancel unblocks a pending session/request_permission immediately", async () => {
  const env = makeTempEnv("freehand-acp-cancel-perm-");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });

  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield {
        type: "tool_call",
        id: "c_wait",
        name: "bash",
        input: { command: "touch never.txt" },
      } satisfies ToolCall;
      yield { type: "end", reason: "stop" };
    });

    let permArrived!: () => void;
    const permReady = new Promise<void>((r) => {
      permArrived = r;
    });

    const pair = await connectPair(
      catalog,
      env.xdgPaths,
      { defaultCwd: env.cwd, defaultYolo: false },
      () => {
        permArrived();
        // Never resolves on its own — tests cooperative cancellation.
        return new Promise<RequestPermissionResponse>(() => {});
      },
    );

    try {
      await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const { sessionId } = await pair.agent.request(
        methods.agent.session.new,
        { cwd: env.cwd, mcpServers: [] },
      );

      const promptPromise = pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "mutate something" }],
      });
      await permReady;
      await pair.agent.notify(methods.agent.session.cancel, { sessionId });

      const res = await promptPromise;
      assert.equal(res.stopReason, "cancelled");
      assert.equal(existsSync(join(env.cwd, "never.txt")), false);
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP configOptions (model, thought_level, mode) and cross-vendor history cleanup", async () => {
  const env = makeTempEnv("freehand-acp-config-");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });

  try {
    const calls: { providerId: string; settings: Record<string, unknown> }[] =
      [];
    const { catalog, seenNative } = makeFakeCatalog(async function* (
      providerId,
      settings,
    ) {
      calls.push({ providerId, settings });
      yield {
        type: "native",
        provider: providerId,
        value: { token: providerId },
      } satisfies NativePart;
      yield textPart(`reply-from-${providerId}`);
      yield { type: "end", reason: "stop" };
    });

    const pair = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
      defaultModel: "anthropic/claude-opus-5-5:low",
    });

    try {
      await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const created = await pair.agent.request(methods.agent.session.new, {
        cwd: env.cwd,
        mcpServers: [],
      });
      const { sessionId } = created;

      // Turn 1 on Anthropic (:low)
      await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "first" }],
      });
      assert.equal(calls[0]!.providerId, "anthropic");

      // Switch model to OpenAI (preserves :low variant since OpenAI also has :low)
      const afterModel = await pair.agent.request(
        methods.agent.session.setConfigOption,
        {
          sessionId,
          configId: "model",
          value: "openai/gpt-6-astra",
        },
      );
      const modelOpt = afterModel.configOptions.find((o) => o.id === "model");
      const thoughtOpt = afterModel.configOptions.find(
        (o) => o.id === "thought_level",
      );
      assert.equal(modelOpt?.currentValue, "openai/gpt-6-astra");
      assert.equal(thoughtOpt?.currentValue, "low");

      // Switch thought_level to high
      const afterEffort = await pair.agent.request(
        methods.agent.session.setConfigOption,
        {
          sessionId,
          configId: "thought_level",
          value: "high",
        },
      );
      assert.equal(
        afterEffort.configOptions.find((o) => o.id === "thought_level")
          ?.currentValue,
        "high",
      );

      // Turn 2 on OpenAI: foreign Anthropic native block must be stripped!
      await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "second" }],
      });
      assert.equal(calls[1]!.providerId, "openai");
      assert.deepEqual(seenNative.at(-1), []);

      // Toggle mode via setConfigOption and setMode
      const afterYolo = await pair.agent.request(
        methods.agent.session.setConfigOption,
        { sessionId, configId: "mode", value: "yolo" },
      );
      assert.equal(
        afterYolo.configOptions.find((o) => o.id === "mode")?.currentValue,
        "yolo",
      );
      await pair.agent.request(methods.agent.session.setMode, {
        sessionId,
        modeId: "ask",
      });
      assert.ok(
        pair.updates.some(
          (u) =>
            u.update.sessionUpdate === "current_mode_update" &&
            u.update.currentModeId === "ask",
        ),
      );
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP session/list and session/load replay transcript and validate sessionId", async () => {
  const env = makeTempEnv("freehand-acp-load-");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });

  try {
    let seenHistoryLengths: number[] = [];
    const { catalog } = makeFakeCatalog(async function* (_p, _s, messages) {
      seenHistoryLengths.push(messages.length);
      const last = messages.at(-1);
      if (last?.from === "user" && messages.length === 1) {
        yield {
          type: "tool_call",
          id: "c_ls",
          name: "bash",
          input: { command: "pwd" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop" };
        return;
      }
      yield textPart(`count=${messages.length}`);
      yield { type: "end", reason: "stop" };
    });

    // Server 1: create session and run a prompt with a tool call.
    let savedSessionId = "";
    const pair1 = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
    });
    try {
      await pair1.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const created = await pair1.agent.request(methods.agent.session.new, {
        cwd: env.cwd,
        mcpServers: [],
      });
      savedSessionId = created.sessionId;
      await pair1.agent.request(methods.agent.session.prompt, {
        sessionId: savedSessionId,
        prompt: [{ type: "text", text: "inspect working dir" }],
      });
    } finally {
      await pair1.closeAll();
    }

    // Server 2 (fresh process state): list, reject invalid/missing IDs, load & replay, then continue.
    const pair2 = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
    });
    try {
      await pair2.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });

      const listed = await pair2.agent.request(methods.agent.session.list, {
        cwd: env.cwd,
      });
      assert.equal(listed.sessions.length, 1);
      assert.equal(listed.sessions[0]!.sessionId, savedSessionId);
      assert.equal(listed.sessions[0]!.title, "inspect working dir");

      // Path traversal rejected (-32602).
      await assert.rejects(
        () =>
          pair2.agent.request(methods.agent.session.load, {
            sessionId: "../outside",
            cwd: env.cwd,
            mcpServers: [],
          }),
        (err: { code?: number }) => err.code === -32602,
      );

      // Missing session rejected (-32002).
      await assert.rejects(
        () =>
          pair2.agent.request(methods.agent.session.load, {
            sessionId: "does-not-exist",
            cwd: env.cwd,
            mcpServers: [],
          }),
        (err: { code?: number }) => err.code === -32002,
      );

      // Valid load replays user -> tool_call -> tool_call_update -> agent_message_chunk.
      const loaded = await pair2.agent.request(methods.agent.session.load, {
        sessionId: savedSessionId,
        cwd: env.cwd,
        mcpServers: [],
      });
      assert.ok(loaded.configOptions && loaded.configOptions.length >= 2);
      const replayedKinds = pair2.updates.map((u) => u.update.sessionUpdate);
      assert.deepEqual(replayedKinds, [
        "user_message_chunk",
        "tool_call",
        "tool_call_update",
        "agent_message_chunk",
      ]);

      // Continuing the loaded session preserves prior transcript messages.
      seenHistoryLengths = [];
      const cont = await pair2.agent.request(methods.agent.session.prompt, {
        sessionId: savedSessionId,
        prompt: [{ type: "text", text: "follow up" }],
      });
      assert.equal(cont.stopReason, "end_turn");
      // Prior history has 4 messages (user, model+tool_call, tool, model) + 1 new user = 5.
      assert.equal(seenHistoryLengths[0], 5);
    } finally {
      await pair2.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("ACP maps multimodal prompt blocks and stop reasons (max_tokens, refusal, max_turn_requests)", async () => {
  const env = makeTempEnv("freehand-acp-stops-");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });

  try {
    let mode: "image" | "length" | "refusal" | "loop" = "image";
    let receivedUserParts: readonly Part[] = [];
    const { catalog } = makeFakeCatalog(async function* (_p, _s, messages) {
      if (mode === "image") {
        const last = messages.at(-1);
        if (last?.from === "user") receivedUserParts = last.content;
        yield textPart("saw image");
        yield { type: "end", reason: "stop" };
        return;
      }
      if (mode === "length") {
        yield textPart("truncated");
        yield { type: "end", reason: "length" };
        return;
      }
      if (mode === "refusal") {
        yield textPart("cannot comply");
        yield { type: "end", reason: "refusal" };
        return;
      }
      // Endless tool loop to trip maxTurns = 2.
      yield {
        type: "tool_call",
        id: `c_${messages.length}`,
        name: "bash",
        input: { command: "pwd" },
      } satisfies ToolCall;
      yield { type: "end", reason: "stop" };
    });

    const pair = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
      maxTurns: 2,
    });
    try {
      await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      const { sessionId } = await pair.agent.request(
        methods.agent.session.new,
        { cwd: env.cwd, mcpServers: [] },
      );

      mode = "image";
      await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [
          { type: "text", text: "describe" },
          { type: "image", mimeType: "image/png", data: "AAAA" },
          {
            type: "resource",
            resource: { uri: "file:///x.txt", text: "hello" },
          },
        ],
      });
      assert.equal(receivedUserParts.length, 3);
      assert.equal(receivedUserParts[1]?.type, "file");

      mode = "length";
      const rLen = await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "long" }],
      });
      assert.equal(rLen.stopReason, "max_tokens");

      mode = "refusal";
      const rRef = await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "nope" }],
      });
      assert.equal(rRef.stopReason, "refusal");

      mode = "loop";
      const rCap = await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "spin" }],
      });
      assert.equal(rCap.stopReason, "max_turn_requests");
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});

test("freehand acp CLI subprocess responds to initialize over stdio without blocking on piped stdin or leaking stdout", async () => {
  const bin = resolve(import.meta.dirname, "../bin.ts");
  const child = spawn(
    process.execPath,
    ["-C", "@ai-patterns/source", bin, "acp"],
    {
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  const stderrChunks: string[] = [];
  child.stderr.on("data", (buf: Buffer) => stderrChunks.push(buf.toString("utf8")));

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );

  const clientApp = createAcpClient({ name: "cli-smoke-client" });
  try {
    const init = await clientApp.connectWith(stream, (agent) =>
      agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "smoke", version: "0.0.1" },
      }),
    );
    assert.equal(init.protocolVersion, 1);
    assert.equal(init.agentInfo?.name, "freehand");
    assert.equal(init.agentCapabilities?.loadSession, true);

    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolveExit) => {
      if (child.exitCode !== null) resolveExit(child.exitCode);
      else child.once("close", (code) => resolveExit(code));
    });
    assert.equal(
      exitCode,
      0,
      `expected clean exit 0, stderr: ${stderrChunks.join("")}`,
    );
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
});

test("ACP session/load resolves persisted pending approvals before running a new prompt", async () => {
  const env = makeTempEnv("freehand-acp-persisted-pending-");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(env.cwd, { recursive: true });
  const sessionsDir = sessionsDirForCwd(env.cwd, env.xdgPaths);
  mkdirSync(sessionsDir, { recursive: true });

  const sessionId = "2026-12-26T04-00-00-persisted";
  const file = join(sessionsDir, `${sessionId}.json`);
  writeFileSync(
    file,
    JSON.stringify([
      { from: "user", content: [{ type: "text", text: "old prompt" }] },
      {
        from: "model",
        content: [
          {
            type: "tool_call",
            id: "c_stale",
            name: "bash",
            input: { command: "touch should-not-run.txt" },
          },
        ],
        end: "stop",
      },
    ]),
  );

  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield textPart("accepted fresh prompt");
      yield { type: "end", reason: "stop" };
    });

    const pair = await connectPair(catalog, env.xdgPaths, {
      defaultCwd: env.cwd,
    });
    try {
      await pair.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
      });
      await pair.agent.request(methods.agent.session.load, {
        sessionId,
        cwd: env.cwd,
        mcpServers: [],
      });

      const res = await pair.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: "new prompt after restart" }],
      });
      assert.equal(res.stopReason, "end_turn");
      assert.equal(existsSync(join(env.cwd, "should-not-run.txt")), false);
      assert.ok(
        pair.updates.some(
          (u) =>
            u.update.sessionUpdate === "tool_call_update" &&
            u.update.toolCallId === "c_stale" &&
            u.update.status === "failed",
        ),
      );
      assert.equal(pendingToolCalls(readTranscript(file)).length, 0);
    } finally {
      await pair.closeAll();
    }
  } finally {
    env.cleanup();
  }
});
