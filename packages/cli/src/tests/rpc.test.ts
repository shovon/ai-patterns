import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import {
  isText,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  buildCatalog,
  type ProtocolFactory,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import {
  createRpcServer,
  isValidSessionId,
  type RpcCommand,
  type RpcEvent,
  type RpcModelData,
  type RpcOptions,
  type RpcOutgoing,
  type RpcResponse,
  type RpcRunEndEvent,
  type RpcSessionListItem,
  type RpcStateData,
} from "../rpc.ts";
import { readTranscript } from "../session.ts";
import {
  newSessionFile,
  resolveXdgPaths,
  sessionsDirForCwd,
  type XdgPaths,
} from "../store.ts";
import { createTestShellTool } from "./test-tools.ts";

type FakeModelTurn = (
  providerId: string,
  settings: Record<string, unknown>,
  messages: readonly AnyMessage[],
  signal?: AbortSignal,
) => AsyncIterable<Part | End>;

function makeFakeCatalog(
  handler: FakeModelTurn,
  env: Record<string, string | undefined> = {
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENAI_API_KEY: "sk-oai-test",
  },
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
    env,
  );
  return { catalog, seenNative };
}

function makeTempEnv(prefix: string): {
  dir: string;
  cwd: string;
  xdgPaths: XdgPaths;
  sessionFile: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const cwd = join(dir, "workspace");
  mkdirSync(cwd, { recursive: true });
  const xdgPaths = resolveXdgPaths(
    {
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
    },
    dir,
  );
  const sessionFile = newSessionFile(cwd, xdgPaths);
  return {
    dir,
    cwd,
    xdgPaths,
    sessionFile,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Tiny test-only JSONL RPC harness over in-memory PassThrough pipes. */
function createTestHarness(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  options: RpcOptions,
) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const rawLines: string[] = [];
  const records: RpcOutgoing[] = [];
  const waiters: Array<() => void> = [];

  let buf = "";
  stdout.setEncoding("utf8");
  stdout.on("data", (chunk: string) => {
    buf += chunk;
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl === -1) break;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      rawLines.push(line);
      records.push(JSON.parse(line) as RpcOutgoing);
      while (waiters.length > 0) waiters.shift()!();
    }
  });

  const server = createRpcServer(
    catalog,
    xdgPaths,
    {
      log: () => {},
      tools: options.tools ?? [createTestShellTool({ cwd: options.cwd })],
      ...options,
    },
    stdin,
    stdout,
  );

  let nextId = 1;
  let cursor = 0;

  const waitForRecord = async (
    predicate: (r: RpcOutgoing) => boolean,
    fromIndex = 0,
    timeoutMs = 5000,
  ): Promise<RpcOutgoing> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = fromIndex; i < records.length; i++) {
        if (predicate(records[i]!)) return records[i]!;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for RPC record (seen ${records.length} records)`,
        );
      }
      await new Promise<void>((r) => {
        const timer = setTimeout(r, Math.min(remaining, 100));
        waiters.push(() => {
          clearTimeout(timer);
          r();
        });
      });
    }
  };

  const sendRaw = (raw: string) => {
    stdin.write(raw);
  };

  const send = async (cmd: RpcCommand): Promise<RpcResponse> => {
    const id = cmd.id ?? `req-${nextId++}`;
    const startIdx = records.length;
    stdin.write(`${JSON.stringify({ ...cmd, id })}\n`);
    return (await waitForRecord(
      (r) => r.type === "response" && r.id === id,
      startIdx,
    )) as RpcResponse;
  };

  const waitForRunEnd = async (
    fromIndex = cursor,
  ): Promise<{ end: RpcRunEndEvent; events: RpcEvent[] }> => {
    const end = (await waitForRecord(
      (r) => r.type === "run_end",
      fromIndex,
    )) as RpcRunEndEvent;
    const endIdx = records.indexOf(end, fromIndex);
    const events = records
      .slice(fromIndex, endIdx + 1)
      .filter((r): r is RpcEvent => r.type !== "response");
    cursor = endIdx + 1;
    return { end, events };
  };

  const close = async () => {
    stdin.end();
    await server.closed;
  };

  return {
    stdin,
    stdout,
    server,
    rawLines,
    records,
    send,
    sendRaw,
    waitForRecord,
    waitForRunEnd,
    mark: () => records.length,
    close,
  };
}

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

const waitForPidGone = async (pid: number, timeoutMs = 500): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return !isPidAlive(pid);
};

const waitForPidsFile = async (
  pidsFile: string,
  timeoutMs = 5000,
): Promise<{ bashPid: number; sleepPid: number }> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(pidsFile)) {
      const content = readFileSync(pidsFile, "utf8").trim();
      const match = /^(\d+)\s+(\d+)$/.exec(content);
      if (match) {
        return { bashPid: Number(match[1]), sleepPid: Number(match[2]) };
      }
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${pidsFile}`);
};

test("isValidSessionId rejects traversal and empty names", () => {
  assert.equal(isValidSessionId("2026-12-25T23-00-00-abcd1234"), true);
  assert.equal(isValidSessionId("../escape"), false);
  assert.equal(isValidSessionId("sub/dir"), false);
  assert.equal(isValidSessionId(".."), false);
  assert.equal(isValidSessionId("."), false);
  assert.equal(isValidSessionId(""), false);
});

test("RPC strict LF-only framing preserves U+2028/U+2029 inside JSON and recovers from malformed input", async () => {
  const env = makeTempEnv("freehand-rpc-framing-");
  try {
    let seenInput = "";
    const { catalog } = makeFakeCatalog(async function* (_p, _s, messages) {
      const last = messages.at(-1);
      if (last?.from === "user") {
        seenInput = last.content
          .filter(isText)
          .map((p) => p.text)
          .join("");
      }
      yield textPart("ok");
      yield { type: "end", reason: "stop" };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      // Malformed JSON and invalid command shape yield structured error responses without killing the server.
      const beforeBad = h.mark();
      h.sendRaw("{not valid json\n");
      const badJson = (await h.waitForRecord(
        (r) => r.type === "response" && !r.ok,
        beforeBad,
      )) as RpcResponse;
      assert.equal(badJson.ok, false);
      if (!badJson.ok) assert.match(badJson.error, /invalid JSON/);

      const badCmd = await h.send({
        type: "unknown_cmd" as unknown as "abort",
      });
      assert.equal(badCmd.ok, false);

      // Raw U+2028 and U+2029 inside a JSON string must NOT split the frame.
      const payload = `before\u2028middle\u2029after`;
      const before = h.mark();
      h.sendRaw(
        `{"id":"u1","type":"prompt","input":"${payload}"}\r\n`,
      );
      const ack = (await h.waitForRecord(
        (r) => r.type === "response" && r.id === "u1",
        before,
      )) as RpcResponse;
      assert.equal(ack.ok, true);
      const { end } = await h.waitForRunEnd(before);
      assert.equal(end.status, "done");
      assert.equal(seenInput, payload);
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC prompt gives immediate ACK, streams RunnerEvents in order, and supports multimodal parts", async () => {
  const env = makeTempEnv("freehand-rpc-basic-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield { type: "reasoning", text: "Checking..." };
      yield textPart("Hello ");
      yield textPart("world");
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 100, output: 20 },
      };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      const before = h.mark();
      const ack = await h.send({
        type: "prompt",
        input: [
          { type: "text", text: "Describe this image" },
          { type: "file", mediaType: "image/png", data: "aGVsbG8=" },
        ],
      });
      assert.equal(ack.ok, true);
      assert.equal(ack.command, "prompt");

      const { end, events } = await h.waitForRunEnd(before);
      assert.equal(end.status, "done");

      // ACK must precede run_start.
      const ackIdx = h.records.indexOf(ack);
      const startIdx = h.records.findIndex(
        (r, i) => i >= before && r.type === "run_start",
      );
      assert.ok(ackIdx < startIdx, "prompt ACK must precede run_start");

      const types = events.map((e) => e.type);
      assert.deepEqual(types, [
        "run_start",
        "turn_start",
        "reasoning_delta",
        "text_delta",
        "text_delta",
        "turn_end",
        "run_end",
      ]);

      // Issue #386: run_start carries enriched metadata (model, sessionId, sessionFile, cwd).
      const runStart = events[0]!;
      assert.equal(runStart.type, "run_start");
      if (runStart.type === "run_start") {
        assert.equal(typeof runStart.model, "string");
        assert.ok(runStart.model.length > 0);
        assert.equal(runStart.sessionFile, resolve(env.sessionFile));
        assert.equal(runStart.cwd, resolve(env.cwd));
        assert.ok(runStart.sessionId.length > 0);
      }

      // get_messages returns verbatim AnyMessage[] including the inline FilePart.
      const msgsRes = await h.send({ type: "get_messages" });
      assert.equal(msgsRes.ok, true);
      const { messages } = msgsRes.data as { messages: AnyMessage[] };
      assert.equal(messages.length, 2);
      assert.equal(messages[0]!.from, "user");
      assert.deepEqual(messages[0]!.content[1], {
        type: "file",
        mediaType: "image/png",
        data: "aGVsbG8=",
      });
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC stop-and-resume approval flow: safe auto-allow, pause on mutation, deny, allow, allow_session, and cancel_pending", async () => {
  const env = makeTempEnv("freehand-rpc-approval-");
  try {
    let step = 0;
    const { catalog } = makeFakeCatalog(async function* () {
      step++;
      if (step === 1) {
        // Safe read-only bash executes without pausing.
        yield {
          type: "tool_call",
          id: "c_ro",
          name: "bash",
          input: { command: "pwd" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      if (step === 2) {
        // First mutation -> client will deny.
        yield {
          type: "tool_call",
          id: "c_deny",
          name: "bash",
          input: { command: "touch denied.txt" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      if (step === 3) {
        // Second mutation -> client will allow_session.
        yield {
          type: "tool_call",
          id: "c_allow",
          name: "bash",
          input: { command: "touch allowed.txt" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      if (step === 4) {
        // Same command again -> auto-approved by allow_session without pausing.
        yield {
          type: "tool_call",
          id: "c_allow_2",
          name: "bash",
          input: { command: "touch allowed.txt" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      yield textPart("all done");
      yield { type: "end", reason: "stop" };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      const m1 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "go" })).ok, true);
      const r1 = await h.waitForRunEnd(m1);
      assert.equal(r1.end.status, "approval_needed");
      assert.equal(r1.end.call.id, "c_deny");
      assert.equal(r1.end.assessment?.concern?.level, "confirm");
      assert.ok(r1.end.assessment?.concern?.reason);
      assert.equal(r1.end.assessment?.presentation?.label, "$ touch denied.txt");
      assert.equal(r1.end.assessment?.scope?.key, "bash:touch denied.txt");
      const approvalEv = r1.events.find((e) => e.type === "approval_needed");
      assert.ok(approvalEv && approvalEv.type === "approval_needed");
      assert.equal(approvalEv.assessment?.concern?.level, "confirm");
      // Safe read-only tool ran and streamed output before pausing.
      assert.ok(r1.events.some((e) => e.type === "tool_start" && e.call.id === "c_ro"));
      assert.ok(r1.events.some((e) => e.type === "tool_output" && e.callId === "c_ro"));
      assert.ok(r1.events.some((e) => e.type === "tool_done" && e.call.id === "c_ro" && e.ok));

      // New prompt while approval is pending must be rejected.
      const blocked = await h.send({ type: "prompt", input: "another" });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.match(blocked.error, /awaiting approval/);

      // get_state exposes pendingApproval.
      const state = await h.send({ type: "get_state" });
      assert.equal(state.ok, true);
      assert.equal((state.data as RpcStateData).pendingApproval?.id, "c_deny");

      // Resume with deny -> advances to c_allow and pauses again.
      const m2 = h.mark();
      const resDeny = await h.send({
        type: "resume",
        callId: "c_deny",
        reply: { kind: "deny", reason: "no thanks" },
      });
      assert.equal(resDeny.ok, true);
      const r2 = await h.waitForRunEnd(m2);
      assert.equal(r2.end.status, "approval_needed");
      assert.equal(r2.end.call.id, "c_allow");
      assert.equal(existsSync(join(env.cwd, "denied.txt")), false);
      assert.ok(
        r2.events.some(
          (e) => e.type === "tool_done" && e.call.id === "c_deny" && e.denied,
        ),
      );

      // Resume with allow_session -> runs c_allow and auto-runs c_allow_2 without another pause.
      const m3 = h.mark();
      const resAllow = await h.send({
        type: "resume",
        callId: "c_allow",
        reply: { kind: "allow_session" },
      });
      assert.equal(resAllow.ok, true);
      const r3 = await h.waitForRunEnd(m3);
      assert.equal(r3.end.status, "done");
      assert.equal(existsSync(join(env.cwd, "allowed.txt")), true);
      assert.ok(
        r3.events.some(
          (e) => e.type === "tool_done" && e.call.id === "c_allow_2" && e.ok,
        ),
      );
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC rejects overlapping commands while active and abort kills detached bash process group cleanly", async () => {
  const env = makeTempEnv("freehand-rpc-abort-");
  const pidsFile = join(env.dir, "pids.txt");
  const cmd = `trap '' TERM; sleep 60 & printf '%s %s\\n' "$$" "$!" > ${JSON.stringify(pidsFile)}.tmp && mv ${JSON.stringify(pidsFile)}.tmp ${JSON.stringify(pidsFile)}; wait`;
  let bashPid: number | undefined;
  let sleepPid: number | undefined;

  try {
    const { catalog } = makeFakeCatalog(async function* () {
      const call: ToolCall = {
        type: "tool_call",
        id: "c_stubborn",
        name: "bash",
        input: { command: cmd },
      };
      yield call;
      yield { type: "end", reason: "stop" };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
      autoApprove: true,
    });
    try {
      const m = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "hang" })).ok, true);
      ({ bashPid, sleepPid } = await waitForPidsFile(pidsFile));
      assert.equal(isPidAlive(bashPid), true);
      assert.equal(isPidAlive(sleepPid), true);

      // Overlapping prompt, new_session, load_session, cancel_pending are rejected while busy.
      assert.equal((await h.send({ type: "prompt", input: "overlap" })).ok, false);
      assert.equal((await h.send({ type: "new_session" })).ok, false);
      assert.equal((await h.send({ type: "cancel_pending" })).ok, false);
      const busyState = await h.send({ type: "get_state" });
      assert.equal(busyState.ok, true);
      if (busyState.ok) {
        assert.equal((busyState.data as RpcStateData).active, true);
      }

      // Abort kills the detached bash process group and emits run_end { status: "aborted" }.
      const abortRes = await h.send({ type: "abort" });
      assert.equal(abortRes.ok, true);
      const { end } = await h.waitForRunEnd(m);
      assert.equal(end.status, "aborted");

      assert.equal(isPidAlive(bashPid), false);
      assert.equal(await waitForPidGone(sleepPid), true);
      assert.equal(pendingToolCalls(readTranscript(env.sessionFile)).length, 0);
    } finally {
      await h.close();
    }
  } finally {
    for (const pid of [bashPid ? -bashPid : undefined, bashPid, sleepPid]) {
      if (!pid) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already dead
      }
    }
    env.cleanup();
  }
});

test("RPC keyless startup, list_models, process-scoped set_model with cross-vendor cleanup, and set_auto_approve", async () => {
  const env = makeTempEnv("freehand-rpc-models-");
  try {
    // 1. Keyless startup: starts cleanly, rejects prompt until a model is set.
    const empty = makeFakeCatalog(async function* () {
      yield textPart("unused");
      yield { type: "end", reason: "stop" };
    }, {});
    const hEmpty = createTestHarness(empty.catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      const stateRes = await hEmpty.send({ type: "get_state" });
      assert.equal(stateRes.ok, true);
      assert.equal((stateRes.data as RpcStateData).modelId, undefined);
      const listRes = await hEmpty.send({ type: "list_models" });
      assert.equal(listRes.ok, true);
      assert.ok(Array.isArray((listRes.data as { models: unknown[] }).models));
      const promptRes = await hEmpty.send({ type: "prompt", input: "hello" });
      assert.equal(promptRes.ok, false);
      if (!promptRes.ok) assert.match(promptRes.error, /no model configured/);
    } finally {
      await hEmpty.close();
    }

    // 2. Cross-vendor set_model cleans foreign native parts.
    let turn = 0;
    const { catalog, seenNative } = makeFakeCatalog(async function* (providerId) {
      turn++;
      yield {
        type: "native",
        provider: providerId,
        value: { sig: `s${turn}` },
      } as NativePart;
      yield textPart(`from ${providerId}`);
      yield { type: "end", reason: "stop" };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
      initialModel: "anthropic",
    });
    try {
      const m1 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "hi" })).ok, true);
      assert.equal((await h.waitForRunEnd(m1)).end.status, "done");

      const setRes = await h.send({
        type: "set_model",
        model: "openai/gpt-6-astra:low",
      });
      assert.equal(setRes.ok, true);
      assert.equal((setRes.data as RpcModelData).model, "openai/gpt-6-astra:low");
      assert.equal((setRes.data as RpcModelData).variant, "low");

      const m2 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "swap" })).ok, true);
      const swapRun = await h.waitForRunEnd(m2);
      assert.equal(swapRun.end.status, "done");
      const swapStart = swapRun.events.find((e) => e.type === "run_start");
      assert.ok(swapStart && swapStart.type === "run_start");
      assert.equal(swapStart.model, "openai/gpt-6-astra:low");
      // Foreign anthropic native part was stripped before calling openai.
      assert.deepEqual(seenNative[1], []);

      const autoRes = await h.send({
        type: "set_auto_approve",
        autoApprove: true,
      });
      assert.equal(autoRes.ok, true);
      assert.equal(
        (autoRes.data as { autoApprove: boolean }).autoApprove,
        true,
      );

      // set_yolo is intentionally not supported on the RPC wire.
      const legacyYolo = await h.send({
        type: "set_yolo" as unknown as "abort",
      });
      assert.equal(legacyYolo.ok, false);
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC session management (new_session, list_sessions, load_session) and persisted pending approval", async () => {
  const env = makeTempEnv("freehand-rpc-sessions-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield textPart("reply");
      yield { type: "end", reason: "stop" };
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      const s1Res = await h.send({ type: "get_state" });
      assert.equal(s1Res.ok, true);
      const s1 = (s1Res as Extract<RpcResponse, { ok: true }>).data as RpcStateData;
      const m1 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "first session" })).ok, true);
      assert.equal((await h.waitForRunEnd(m1)).end.status, "done");

      // Create a second session; model & autoApprove preserved.
      await h.send({ type: "set_auto_approve", autoApprove: true });
      const newRes = await h.send({ type: "new_session" });
      assert.equal(newRes.ok, true);
      const s2Id = (newRes.data as { sessionId: string }).sessionId;
      assert.notEqual(s2Id, s1.sessionId);
      const s2StateRes = await h.send({ type: "get_state" });
      assert.equal(s2StateRes.ok, true);
      const s2State = (s2StateRes as Extract<RpcResponse, { ok: true }>).data as RpcStateData;
      assert.equal(s2State.autoApprove, true);
      assert.equal(s2State.modelId, s1.modelId);

      // list_sessions sees the first session.
      const listRes = await h.send({ type: "list_sessions" });
      assert.equal(listRes.ok, true);
      const listed = (listRes.data as { sessions: RpcSessionListItem[] }).sessions;
      assert.ok(listed.some((item) => item.sessionId === s1.sessionId));

      // Rejects traversal and nonexistent IDs.
      assert.equal(
        (await h.send({ type: "load_session", sessionId: "../escape" })).ok,
        false,
      );
      assert.equal(
        (await h.send({ type: "load_session", sessionId: "does-not-exist" })).ok,
        false,
      );

      // Persist a session with a stale pending tool_call and load it.
      const staleId = "2026-12-26T04-00-00-persisted";
      const staleFile = join(
        sessionsDirForCwd(env.cwd, env.xdgPaths),
        `${staleId}.json`,
      );
      writeFileSync(
        staleFile,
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

      const loadRes = await h.send({ type: "load_session", sessionId: staleId });
      assert.equal(loadRes.ok, true);
      const loaded = loadRes.data as {
        sessionId: string;
        messages: AnyMessage[];
        pendingApproval: ToolCall | null;
      };
      assert.equal(loaded.sessionId, staleId);
      assert.equal(loaded.pendingApproval?.id, "c_stale");

      // cancel_pending clears it, then prompt succeeds without running stale tool.
      assert.equal((await h.send({ type: "cancel_pending" })).ok, true);
      const m2 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "fresh" })).ok, true);
      assert.equal((await h.waitForRunEnd(m2)).end.status, "done");
      assert.equal(existsSync(join(env.cwd, "should-not-run.txt")), false);
      assert.equal(pendingToolCalls(readTranscript(staleFile)).length, 0);
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC serializes Error instances in notice and run_end error payloads", async () => {
  const env = makeTempEnv("freehand-rpc-errors-");
  try {
    let attempts = 0;
    const { catalog } = makeFakeCatalog(async function* () {
      attempts++;
      if (attempts === 1) {
        const transient = Object.assign(new Error("upstream 503"), {
          status: 503,
        });
        throw transient;
      }
      throw new Error("fatal boom");
    });

    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    try {
      const m = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "fail" })).ok, true);
      const { end, events } = await h.waitForRunEnd(m);
      assert.equal(end.status, "error");
      if (end.status === "error") {
        assert.match(end.error, /fatal boom/);
      }
      const retryNotice = events.find(
        (e) => e.type === "notice" && e.notice.type === "retry_transient",
      );
      assert.ok(retryNotice && retryNotice.type === "notice");
      assert.equal(retryNotice.notice.type, "retry_transient");
      if (retryNotice.notice.type === "retry_transient") {
        assert.equal(typeof retryNotice.notice.error, "string");
        assert.match(retryNotice.notice.error, /upstream 503/);
      }
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("aip --mode rpc CLI subprocess serves JSONL over stdio cleanly and rejects invalid mode combos", async () => {
  const bin = resolve(import.meta.dirname, "../bin.ts");
  const env = makeTempEnv("freehand-rpc-cli-");

  try {
    const child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", bin, "--mode", "rpc"],
      {
        cwd: env.cwd,
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(env.dir, "config"),
          XDG_DATA_HOME: join(env.dir, "data"),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    child.stdout.on("data", (buf: Buffer) =>
      stdoutChunks.push(buf.toString("utf8")),
    );
    child.stderr.on("data", (buf: Buffer) =>
      stderrChunks.push(buf.toString("utf8")),
    );

    try {
      child.stdin.write(`${JSON.stringify({ id: "s1", type: "get_state" })}\n`);
      child.stdin.write(`${JSON.stringify({ id: "m1", type: "list_models" })}\n`);
      child.stdin.end();

      const exitCode = await new Promise<number | null>((resolveExit) => {
        if (child.exitCode !== null) resolveExit(child.exitCode);
        else child.once("close", (code) => resolveExit(code));
      });
      assert.equal(
        exitCode,
        0,
        `expected exit 0, stderr=${stderrChunks.join("")}`,
      );

      const lines = stdoutChunks
        .join("")
        .split("\n")
        .filter((l) => l.length > 0);
      assert.equal(lines.length, 2);
      const r1 = JSON.parse(lines[0]!) as RpcResponse;
      const r2 = JSON.parse(lines[1]!) as RpcResponse;
      assert.equal(r1.ok, true);
      assert.equal(r1.id, "s1");
      assert.equal((r1.data as RpcStateData).cwd, realpathSync(env.cwd));
      assert.equal(r2.ok, true);
      assert.equal(r2.id, "m1");
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
    }

    // Invalid flag combinations exit 1 with a clear error message.
    for (const badArgs of [
      ["--mode", "invalid"],
      ["--mode", "rpc", "--emit-events"],
      ["--mode", "rpc", "positional"],
    ]) {
      const bad = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", bin, ...badArgs],
        { cwd: env.cwd, stdio: ["ignore", "pipe", "pipe"] },
      );
      const errOut: string[] = [];
      bad.stderr.on("data", (b: Buffer) => errOut.push(b.toString("utf8")));
      const code = await new Promise<number | null>((r) =>
        bad.once("close", (c) => r(c)),
      );
      assert.equal(code, 1, `expected exit 1 for ${badArgs.join(" ")}`);
      assert.match(errOut.join(""), /Error:/);
    }
  } finally {
    env.cleanup();
  }
});

test("RPC recovers input chain when a command handler throws and keeps serving subsequent commands", async () => {
  const env = makeTempEnv("freehand-rpc-recover-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield textPart("ok");
      yield { type: "end", reason: "stop" };
    });

    // Block `new_session` by placing a regular file where `sessionsRoot` expects a directory.
    const blockedRoot = join(env.dir, "blocked-sessions-root");
    writeFileSync(blockedRoot, "not-a-directory");
    const brokenXdg: XdgPaths = {
      ...env.xdgPaths,
      sessionsRoot: blockedRoot,
    };

    const h = createTestHarness(catalog, brokenXdg, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
    });
    try {
      const failed = await h.send({ id: "bad-1", type: "new_session" });
      assert.equal(failed.ok, false);
      assert.equal(failed.id, "bad-1");
      assert.equal(failed.command, "new_session");
      if (!failed.ok) assert.ok(failed.error.length > 0);

      // Subsequent commands must still execute normally and shutdown must stay fulfilled.
      const state = await h.send({ id: "after-1", type: "get_state" });
      assert.equal(state.ok, true);
      assert.equal(state.id, "after-1");
      const autoApprove = await h.send({
        id: "after-2",
        type: "set_auto_approve",
        autoApprove: true,
      });
      assert.equal(autoApprove.ok, true);
      assert.equal(autoApprove.id, "after-2");
    } finally {
      await h.close();
    }
  } finally {
    env.cleanup();
  }
});

test("RPC honors stdout backpressure during streaming and still unblocks immediately on abort", async () => {
  const env = makeTempEnv("freehand-rpc-backpressure-");
  try {
    const { catalog } = makeFakeCatalog(async function* (_p, _s, _m, signal) {
      for (let i = 0; i < 40; i++) {
        signal?.throwIfAborted();
        await new Promise((r) => setTimeout(r, 2));
        yield textPart(`chunk-${i}-${"x".repeat(64)}`);
      }
      yield { type: "end", reason: "stop" };
    });

    const stdin = new PassThrough();
    const lines: RpcOutgoing[] = [];
    const pendingCallbacks: Array<() => void> = [];
    let pauseAfter = Number.POSITIVE_INFINITY;
    let writeCalls = 0;

    const slowOut = new Writable({
      highWaterMark: 16,
      write(chunk: Buffer | string, _enc, cb) {
        writeCalls++;
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        for (const l of text.split("\n")) {
          if (l) lines.push(JSON.parse(l) as RpcOutgoing);
        }
        if (writeCalls >= pauseAfter) {
          pendingCallbacks.push(() => cb());
        } else {
          cb();
        }
      },
    });

    const server = createRpcServer(
      catalog,
      env.xdgPaths,
      { cwd: env.cwd, sessionFile: env.sessionFile, log: () => {} },
      stdin,
      slowOut,
    );

    const waitForStall = async (target: number, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (writeCalls < target && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      // Give the producer extra time to ensure backpressure keeps writes halted.
      await new Promise((r) => setTimeout(r, 40));
    };

    try {
      // Allow ack + run_start + turn_start + first delta, then stall mid-stream.
      pauseAfter = 4;
      stdin.write(`${JSON.stringify({ id: "bp-1", type: "prompt", input: "stream" })}\n`);
      await waitForStall(4);

      // Mid-stream backpressure must halt further writes to stdout until drain.
      const stalledWrites = writeCalls;
      assert.equal(stalledWrites, 4, `expected mid-stream stall at 4 writes, got ${stalledWrites}`);
      assert.equal(pendingCallbacks.length, 1);

      // Releasing buffered writes drains and lets the run finish cleanly.
      pauseAfter = Number.POSITIVE_INFINITY;
      while (pendingCallbacks.length > 0) pendingCallbacks.shift()!();

      const deadline = Date.now() + 5000;
      while (
        !lines.some((r) => r.type === "run_end") &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.ok(lines.some((r) => r.type === "run_end" && r.status === "done"));
      assert.equal(
        lines.filter((r) => r.type === "text_delta").length,
        40,
      );

      // Now stall mid-stream again and verify `abort` unblocks immediately without deadlocking.
      lines.length = 0;
      writeCalls = 0;
      pauseAfter = 4;
      stdin.write(`${JSON.stringify({ id: "bp-2", type: "prompt", input: "stall-and-abort" })}\n`);
      await waitForStall(4);
      assert.equal(writeCalls, 4);

      stdin.write(`${JSON.stringify({ id: "bp-abort", type: "abort" })}\n`);
      await new Promise((r) => setTimeout(r, 30));

      // Release stdout to flush buffered abort response + run_end.
      pauseAfter = Number.POSITIVE_INFINITY;
      while (pendingCallbacks.length > 0) pendingCallbacks.shift()!();
      const abortDeadline = Date.now() + 5000;
      while (
        !lines.some((r) => r.type === "run_end") &&
        Date.now() < abortDeadline
      ) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.ok(
        lines.some((r) => r.type === "run_end" && r.status === "aborted"),
      );
      assert.ok(
        lines.filter((r) => r.type === "text_delta").length < 40,
        "expected abort to stop streaming before all 40 chunks",
      );
    } finally {
      pauseAfter = Number.POSITIVE_INFINITY;
      while (pendingCallbacks.length > 0) pendingCallbacks.shift()!();
      stdin.end();
      await server.closed;
    }
  } finally {
    env.cleanup();
  }
});

test("issue #367: RPC emits post_turn_error notice on fail-soft error and run_end error on exit 2", async () => {
  const env = makeTempEnv("aip-rpc-post-turn-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield textPart("rpc reply");
      yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
    });

    // 1. Non-zero hook exit emits RpcNotice post_turn_error and completes with status: "done"
    const hErr = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
      postTurnCmd: 'echo "rpc hook err" >&2; exit 1',
    });
    try {
      const ack = await hErr.send({ id: "pt-err", type: "prompt", input: "hi" });
      assert.equal(ack.ok, true);
      const { end, events } = await hErr.waitForRunEnd();
      assert.equal(end.status, "done");
      assert.ok(
        events.some(
          (e) =>
            e.type === "notice" &&
            e.notice.type === "post_turn_error" &&
            e.notice.message.includes("rpc hook err"),
        ),
      );
    } finally {
      await hErr.close();
    }

    // 2. Exit 2 emits run_end { status: "error", error } and preserves committed turn in get_messages
    const hStop = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: join(env.cwd, "rpc-stop.json"),
      postTurnCmd: 'echo "rpc stop reason" >&2; exit 2',
    });
    try {
      const ack = await hStop.send({ id: "pt-stop", type: "prompt", input: "hi" });
      assert.equal(ack.ok, true);
      const { end } = await hStop.waitForRunEnd();
      assert.equal(end.status, "error");
      if (end.status === "error") {
        assert.equal(end.error, "rpc stop reason");
      }
      const msgs = await hStop.send({ id: "pt-msgs", type: "get_messages" });
      assert.equal(msgs.ok, true);
      const data = msgs.data as { messages: readonly unknown[] };
      assert.equal(data.messages.length, 2);
    } finally {
      await hStop.close();
    }
  } finally {
    env.cleanup();
  }
});

test("issue #386: RPC run_start omits sessionFile when ephemeral and includes it after load_session", async () => {
  const env = makeTempEnv("aip-rpc-ephemeral-start-");
  try {
    const { catalog } = makeFakeCatalog(async function* () {
      yield textPart("ok");
      yield { type: "end", reason: "stop" };
    });

    const savedId = "saved-session-1";
    const savedFile = join(
      sessionsDirForCwd(env.cwd, env.xdgPaths),
      `${savedId}.json`,
    );
    mkdirSync(sessionsDirForCwd(env.cwd, env.xdgPaths), { recursive: true });
    writeFileSync(savedFile, "[]\n");

    let ephSeq = 0;
    const h = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: join(env.dir, "ephemeral-0.json"),
      ephemeral: true,
      createSessionFile: () => join(env.dir, `ephemeral-${++ephSeq}.json`),
      initialModel: "anthropic",
    });
    try {
      const m1 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "first" })).ok, true);
      const r1 = await h.waitForRunEnd(m1);
      const start1 = r1.events.find((e) => e.type === "run_start");
      assert.ok(start1 && start1.type === "run_start");
      assert.equal("sessionFile" in start1, false);
      assert.equal(start1.sessionId, "ephemeral-0");
      assert.equal(start1.cwd, resolve(env.cwd));

      // new_session keeps ephemeral mode
      assert.equal((await h.send({ type: "new_session" })).ok, true);
      const m2 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "second" })).ok, true);
      const r2 = await h.waitForRunEnd(m2);
      const start2 = r2.events.find((e) => e.type === "run_start");
      assert.ok(start2 && start2.type === "run_start");
      assert.equal("sessionFile" in start2, false);
      assert.equal(start2.sessionId, "ephemeral-1");

      // load_session switches to persisted session and includes sessionFile
      assert.equal((await h.send({ type: "load_session", sessionId: savedId })).ok, true);
      const m3 = h.mark();
      assert.equal((await h.send({ type: "prompt", input: "third" })).ok, true);
      const r3 = await h.waitForRunEnd(m3);
      const start3 = r3.events.find((e) => e.type === "run_start");
      assert.ok(start3 && start3.type === "run_start");
      assert.equal(start3.sessionId, savedId);
      assert.equal(start3.sessionFile, resolve(savedFile));
    } finally {
      await h.close();
    }

    // Programmatic { ephemeral: true } without createSessionFile: new_session falls back
    // to a persisted XDG session file, so run_start must include sessionFile.
    const hNoFactory = createTestHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: join(env.dir, "ephemeral-only.json"),
      ephemeral: true,
      initialModel: "anthropic",
    });
    try {
      const mInit = hNoFactory.mark();
      assert.equal((await hNoFactory.send({ type: "prompt", input: "ephemeral" })).ok, true);
      const rInit = await hNoFactory.waitForRunEnd(mInit);
      const sInit = rInit.events.find((e) => e.type === "run_start");
      assert.ok(sInit && sInit.type === "run_start");
      assert.equal("sessionFile" in sInit, false);

      const newRes = await hNoFactory.send({ type: "new_session" });
      assert.equal(newRes.ok, true);
      const newSessionData = newRes.data as { sessionId: string; sessionFile: string };
      assert.equal(newSessionData.sessionFile, resolve(newSessionData.sessionFile));

      const mPersisted = hNoFactory.mark();
      assert.equal((await hNoFactory.send({ type: "prompt", input: "persisted" })).ok, true);
      const rPersisted = await hNoFactory.waitForRunEnd(mPersisted);
      const sPersisted = rPersisted.events.find((e) => e.type === "run_start");
      assert.ok(sPersisted && sPersisted.type === "run_start");
      assert.equal(sPersisted.sessionFile, newSessionData.sessionFile);
    } finally {
      await hNoFactory.close();
    }
  } finally {
    env.cleanup();
  }
});
