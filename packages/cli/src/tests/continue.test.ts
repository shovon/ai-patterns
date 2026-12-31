import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  parseMessages,
  textPart,
  type AnyMessage,
  type ToolCall,
} from "@ai-patterns/conversation";
import { buildCatalog, ZERO_PRICE, type ProtocolFactory } from "@ai-patterns/catalog";
import {
  classifyTranscript,
  parseMessagesStdin,
  runPrint,
  type PrintEvent,
  type PrintResult,
} from "../cli.ts";
import { createRpcServer, type RpcOutgoing } from "../rpc.ts";
import { createRunner, type RunnerEvent } from "../runner.ts";
import { diskSession } from "../session.ts";
import { newSessionFile, resolveXdgPaths, sessionsDirForCwd } from "../store.ts";
import { createTestShellTool } from "./test-tools.ts";

const SRC_DIR = resolve(import.meta.dirname, "..");

const makeCatalog = (
  provider: ProtocolFactory extends (...args: never[]) => infer R
    ? R extends { provider: infer P }
      ? P
      : never
    : never,
) =>
  buildCatalog(
    {
      default: "test/m1",
      providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
    },
    {
      anthropic: () => ({
        cleaned: (messages) => messages,
        provider,
      }),
    },
    {},
  );

const capture = () => {
  let out = "";
  let err = "";
  return {
    stdout: { write: (s: string | Uint8Array) => ((out += String(s)), true) },
    stderr: { write: (s: string | Uint8Array) => ((err += String(s)), true) },
    getOut: () => out,
    getErr: () => err,
  };
};

const parseJsonl = <T = Record<string, unknown>>(raw: string): T[] =>
  raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

test("issue #391: classifyTranscript and parseMessagesStdin handle resumable, completed, and empty transcripts", () => {
  assert.equal(classifyTranscript([]), "empty");

  const trailingUser: AnyMessage[] = [
    { from: "user", content: [textPart("hello")] },
  ];
  assert.equal(classifyTranscript(trailingUser), "resumable");

  const c1: ToolCall = { type: "tool_call", id: "c1", name: "bash", input: { command: "pwd" } };
  const trailingTool: AnyMessage[] = [
    { from: "user", content: [textPart("run")] },
    {
      from: "model",
      content: [c1],
      end: "stop",
    },
    {
      from: "tool",
      content: [{ type: "tool_result", id: "c1", content: [textPart("/tmp")] }],
    },
  ];
  assert.equal(classifyTranscript(trailingTool), "resumable");

  const trailingPause: AnyMessage[] = [
    { from: "user", content: [textPart("write")] },
    { from: "model", content: [textPart("part 1 ")], end: "pause" },
  ];
  assert.equal(classifyTranscript(trailingPause), "resumable");

  const pendingCall: AnyMessage[] = [
    { from: "user", content: [textPart("run")] },
    {
      from: "model",
      content: [c1],
      end: "stop",
    },
  ];
  assert.equal(classifyTranscript(pendingCall), "resumable");

  const completed: AnyMessage[] = [
    { from: "user", content: [textPart("hi")] },
    { from: "model", content: [textPart("done")], end: "stop" },
  ];
  assert.equal(classifyTranscript(completed), "completed");

  // parseMessagesStdin preserves trailing-user split verbatim
  assert.deepEqual(parseMessagesStdin(JSON.stringify(trailingUser)), {
    seedMessages: [],
    prompt: [textPart("hello")],
  });

  // parseMessagesStdin returns prompt: undefined for prompt-less resumable tool / pause / pending_call
  assert.deepEqual(parseMessagesStdin(JSON.stringify(trailingTool)), {
    seedMessages: trailingTool,
  });
  assert.deepEqual(parseMessagesStdin(JSON.stringify(trailingPause)), {
    seedMessages: trailingPause,
  });
  assert.deepEqual(parseMessagesStdin(JSON.stringify(pendingCall)), {
    seedMessages: pendingCall,
  });

  // Explicit positional prompt alongside resumable history keeps existing behavior
  assert.deepEqual(parseMessagesStdin(JSON.stringify(trailingTool), "extra"), {
    seedMessages: trailingTool,
    prompt: "extra",
  });
  assert.deepEqual(parseMessagesStdin(JSON.stringify(pendingCall), "next"), {
    seedMessages: pendingCall,
    prompt: "next",
  });

  // Empty and completed histories without a prompt still throw
  assert.throws(() => parseMessagesStdin("[]"), /empty array requires a positional prompt/i);
  assert.throws(
    () => parseMessagesStdin(JSON.stringify(completed)),
    /ending in a model message requires a positional prompt/i,
  );
});

test("issue #391: Runner.continue() resumes user, tool, pause, and pending tool_call transcripts without synthetic user messages and preserves pre-crash turns on abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-continue-runner-"));
  try {
    // 1. Resume trailing `tool` transcript without appending a synthetic user turn
    const toolFile = join(dir, "tool.json");
    const c1: ToolCall = { type: "tool_call", id: "c1", name: "bash", input: { command: "pwd" } };
    const initialToolHistory: AnyMessage[] = [
      { from: "user", content: [textPart("check dir")] },
      {
        from: "model",
        content: [c1],
        end: "stop",
      },
      {
        from: "tool",
        content: [{ type: "tool_result", id: "c1", content: [textPart("/repo")] }],
      },
    ];
    writeFileSync(toolFile, JSON.stringify(initialToolHistory));

    let seenMessages: readonly AnyMessage[] | undefined;
    const runner = createRunner({
      cwd: dir,
      session: diskSession(toolFile),
      tools: [createTestShellTool({ cwd: dir })],
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* ({ messages }) {
          seenMessages = messages;
          yield textPart("continued answer");
          yield { type: "end", reason: "stop", usage: { input: 10, output: 4 } };
        },
      },
    });

    const evs: RunnerEvent[] = [];
    for await (const ev of runner.continue()) evs.push(ev);
    assert.ok(seenMessages);
    assert.equal(seenMessages.length, 3, "no synthetic user message appended");
    assert.equal(seenMessages.at(-1)!.from, "tool");
    assert.ok(evs.some((e) => e.type === "text_delta" && e.text === "continued answer"));
    const saved = parseMessages(JSON.parse(readFileSync(toolFile, "utf8")));
    assert.equal(saved.length, 4);
    assert.equal(saved.at(-1)!.from, "model");

    // Calling continue() on the now-completed session rejects
    await assert.rejects(async () => {
      for await (const _ of runner.continue()) {
        // unreachable
      }
    }, /Session already completed/i);

    // Calling continue() on an empty session rejects
    const emptyRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "empty.json")),
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield textPart("x");
          yield { type: "end", reason: "stop" };
        },
      },
    });
    await assert.rejects(async () => {
      for await (const _ of emptyRunner.continue()) {
        // unreachable
      }
    }, /empty session/i);

    // 2. Aborting mid-turn during continue() preserves pre-crash committed turns intact
    const abortFile = join(dir, "abort.json");
    writeFileSync(abortFile, JSON.stringify(initialToolHistory));
    const ac = new AbortController();
    const abortRunner = createRunner({
      cwd: dir,
      session: diskSession(abortFile),
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* ({ signal }) {
          yield textPart("partial");
          ac.abort(new DOMException("Aborted", "AbortError"));
          signal?.throwIfAborted();
          yield { type: "end", reason: "stop" };
        },
      },
    });
    await assert.rejects(async () => {
      for await (const _ of abortRunner.continue(ac.signal)) {
        // aborted
      }
    });
    const afterAbort = parseMessages(JSON.parse(readFileSync(abortFile, "utf8")));
    assert.equal(afterAbort.length, 3, "all 3 pre-crash turns remain intact after abort");
    assert.equal(afterAbort.at(-1)!.from, "tool");

    // 3. --max-turns accounts for turnsSinceLastUser across restarts
    const capFile = join(dir, "cap.json");
    writeFileSync(capFile, JSON.stringify(initialToolHistory));
    const capRunner = createRunner({
      cwd: dir,
      session: diskSession(capFile),
      maxTurns: 2,
      autoApprove: true,
      tools: [createTestShellTool({ cwd: dir })],
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield {
            type: "tool_call",
            id: "c_loop",
            name: "bash",
            input: { command: "pwd" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 5, output: 3 } };
        },
      },
    });
    await assert.rejects(async () => {
      for await (const _ of capRunner.continue()) {
        // initialTurns = 1, turn 2 has tool_call -> hits maxTurns (2)
      }
    }, /maxTurns \(2\) reached/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #391: runPrint prompt-less continuation covers user/tool/pause/pending_call, idempotent completed exit 0, and empty/corrupt errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-continue-print-"));
  try {
    // 1. Trailing `user` transcript resumes cleanly with no `input` on `run_start`
    const userFile = join(dir, "user.json");
    writeFileSync(
      userFile,
      JSON.stringify([{ from: "user", content: [textPart("crashed turn 1")] }]),
    );
    const catalog1 = makeCatalog(async function* () {
      yield textPart("recovered user turn");
      yield { type: "end", reason: "stop", usage: { input: 8, output: 4 } };
    });
    const cap1 = capture();
    const code1 = await runPrint(dir, catalog1, userFile, undefined, "test/m1", true, {
      quiet: true,
      emitEvents: true,
      stdout: cap1.stdout,
      stderr: cap1.stderr,
    });
    assert.equal(code1, 0);
    const evs1 = parseJsonl<PrintEvent>(cap1.getOut());
    assert.equal(evs1[0]!.type, "run_start");
    if (evs1[0]!.type === "run_start") {
      assert.equal("input" in evs1[0]!, false, "continued run_start omits input");
    }
    const end1 = evs1.at(-1)!;
    assert.equal(end1.type, "run_end");
    if (end1.type === "run_end") {
      assert.equal(end1.status, "done");
      assert.equal(end1.text, "recovered user turn");
    }

    // 2. Trailing `model` with `end: "pause"` seeds finalText while streaming only new deltas
    const pauseFile = join(dir, "pause.json");
    writeFileSync(
      pauseFile,
      JSON.stringify([
        { from: "user", content: [textPart("long answer")] },
        { from: "model", content: [textPart("Part 1 ")], end: "pause" },
      ]),
    );
    const catalog2 = makeCatalog(async function* () {
      yield textPart("Part 2");
      yield { type: "end", reason: "stop", usage: { input: 10, output: 3 } };
    });
    const cap2 = capture();
    const code2 = await runPrint(dir, catalog2, pauseFile, undefined, "test/m1", true, {
      quiet: true,
      emitEvents: true,
      stdout: cap2.stdout,
      stderr: cap2.stderr,
    });
    assert.equal(code2, 0);
    const evs2 = parseJsonl<PrintEvent>(cap2.getOut());
    const deltas2 = evs2
      .filter((e): e is Extract<PrintEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.text)
      .join("");
    assert.equal(deltas2, "Part 2", "only newly generated deltas stream");
    const end2 = evs2.at(-1)!;
    assert.equal(end2.type, "run_end");
    if (end2.type === "run_end") {
      assert.equal(end2.text, "Part 1 Part 2", "finalText preserves paused prefix");
    }

    // 3. Pending tool_call with --auto-approve executes tool and completes
    const pendingFile = join(dir, "pending.json");
    writeFileSync(
      pendingFile,
      JSON.stringify([
        { from: "user", content: [textPart("run echo")] },
        {
          from: "model",
          content: [{ type: "tool_call", id: "c_pend", name: "bash", input: { command: "echo hi-resumed" } }],
          end: "stop",
        },
      ]),
    );
    let sawToolResult = false;
    const catalog3 = makeCatalog(async function* ({ messages }) {
      const last = messages.at(-1);
      if (last?.from === "tool") sawToolResult = true;
      yield textPart("tool finished");
      yield { type: "end", reason: "stop", usage: { input: 12, output: 4 } };
    });
    const cap3 = capture();
    const code3 = await runPrint(dir, catalog3, pendingFile, undefined, "test/m1", true, {
      quiet: true,
      tools: [createTestShellTool({ cwd: dir })],
      stdout: cap3.stdout,
      stderr: cap3.stderr,
    });
    assert.equal(code3, 0);
    assert.equal(sawToolResult, true);
    assert.equal(cap3.getOut(), "tool finished\n");

    // 4. Already-completed session exits 0 idempotently with ZERO LLM calls (including pause + stop reconstruction)
    const doneFile = join(dir, "done.json");
    writeFileSync(
      doneFile,
      JSON.stringify([
        { from: "user", content: [textPart("write")] },
        { from: "model", content: [textPart("Alpha ")], end: "pause" },
        { from: "model", content: [textPart("Beta")], end: "stop" },
      ]),
    );
    let llmCalls = 0;
    const neverCalledCatalog = makeCatalog(async function* () {
      llmCalls++;
      yield textPart("should not run");
      yield { type: "end", reason: "stop" };
    });

    // Plain mode
    const capPlain = capture();
    assert.equal(
      await runPrint(dir, neverCalledCatalog, doneFile, undefined, "test/m1", true, {
        quiet: true,
        stdout: capPlain.stdout,
        stderr: capPlain.stderr,
      }),
      0,
    );
    assert.equal(llmCalls, 0);
    assert.equal(capPlain.getOut(), "Alpha Beta\n");

    // --emit-events + --emit-messages + --observer + TRACEPARENT
    const obsRecords: Record<string, unknown>[] = [];
    const capEvents = capture();
    const tp = "00-1234567890abcdef1234567890abcdef-fedcba0987654321-01";
    assert.equal(
      await runPrint(dir, neverCalledCatalog, doneFile, undefined, "test/m1", true, {
        quiet: true,
        emitEvents: true,
        emitMessages: true,
        env: { TRACEPARENT: tp },
        observer: {
          emit: (r) => obsRecords.push(r as Record<string, unknown>),
          dispose: async () => {},
        },
        stdout: capEvents.stdout,
        stderr: capEvents.stderr,
      }),
      0,
    );
    assert.equal(llmCalls, 0);
    const doneEvs = parseJsonl<PrintEvent>(capEvents.getOut());
    assert.equal(doneEvs.length, 2, "balanced run_start -> run_end");
    assert.equal(doneEvs[0]!.type, "run_start");
    assert.equal(doneEvs[0]!.traceId, "1234567890abcdef1234567890abcdef");
    assert.equal(doneEvs[0]!.parentSpanId, "fedcba0987654321");
    assert.equal(doneEvs[1]!.type, "run_end");
    if (doneEvs[1]!.type === "run_end") {
      assert.equal(doneEvs[1]!.status, "done");
      assert.equal(doneEvs[1]!.text, "Alpha Beta");
      assert.equal(doneEvs[1]!.stats.turn, 0);
      assert.equal(doneEvs[1]!.messages?.length, 3);
    }
    assert.equal(obsRecords.length, 2);
    assert.equal("messages" in obsRecords[1]!, false, "observer omits messages on idempotent replay");

    // 5. Empty session [] with no prompt exits 1 and emits structured error
    const emptyFile = join(dir, "empty.json");
    writeFileSync(emptyFile, "[]");
    const capEmpty = capture();
    const emptyCode = await runPrint(
      dir,
      neverCalledCatalog,
      emptyFile,
      undefined,
      "test/m1",
      true,
      {
        quiet: true,
        emitResult: true,
        stdout: capEmpty.stdout,
        stderr: capEmpty.stderr,
      },
    );
    assert.equal(emptyCode, 1);
    const emptyResult = JSON.parse(capEmpty.getOut()) as PrintResult;
    assert.equal(emptyResult.status, "error");
    assert.match(emptyResult.error ?? "", /empty session/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #391: RPC continue command validates synchronously, clears pausedTrace, honors traceparent, and streams to observer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-continue-rpc-"));
  try {
    const xdgPaths = resolveXdgPaths(
      { XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data") },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const obsRecords: Record<string, unknown>[] = [];

    const catalog = makeCatalog(async function* () {
      yield textPart("rpc continued");
      yield { type: "end", reason: "stop", usage: { input: 9, output: 3 } };
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const records: RpcOutgoing[] = [];
    let buf = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      buf += chunk;
      for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) records.push(JSON.parse(line) as RpcOutgoing);
      }
    });

    const server = createRpcServer(
      catalog,
      xdgPaths,
      {
        cwd: dir,
        sessionFile,
        initialModel: "test/m1",
        env: {},
        observer: {
          emit: (r) => obsRecords.push(r as Record<string, unknown>),
          dispose: async () => {},
        },
      },
      input,
      output,
    );

    const waitFor = async (pred: () => boolean, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("Timed out waiting for RPC record");
    };

    // 1. Empty session -> immediate { ok: false } ACK, zero run_start/run_end
    input.write(`${JSON.stringify({ type: "continue", id: "c-empty" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "c-empty"));
    const rEmpty = records.find((r) => r.type === "response" && r.id === "c-empty");
    assert.ok(rEmpty && rEmpty.type === "response" && !rEmpty.ok);
    assert.match(rEmpty.error, /empty session/i);
    assert.equal(records.some((r) => r.type === "run_start"), false);

    // 2. Load a crashed tool-ended session -> continue with custom traceparent succeeds
    const crashedFile = join(sessionsDirForCwd(dir, xdgPaths), "crashed-tool.json");
    writeFileSync(
      crashedFile,
      JSON.stringify([
        { from: "user", content: [textPart("check")] },
        {
          from: "model",
          content: [{ type: "tool_call", id: "tc1", name: "bash", input: { command: "pwd" } }],
          end: "stop",
        },
        {
          from: "tool",
          content: [{ type: "tool_result", id: "tc1", content: [textPart("/repo")] }],
        },
      ]),
    );
    input.write(`${JSON.stringify({ type: "load_session", id: "ld1", sessionId: "crashed-tool" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "ld1"));

    const tp = "00-abcdef0123456789abcdef0123456789-1122334455667788-01";
    const beforeCont = records.length;
    input.write(`${JSON.stringify({ type: "continue", id: "c-ok", traceparent: tp })}\n`);
    await waitFor(() =>
      records.slice(beforeCont).some((r) => r.type === "run_end" && r.status === "done"),
    );
    const contSlice = records.slice(beforeCont);
    const ack = contSlice.find((r) => r.type === "response" && r.id === "c-ok");
    assert.ok(ack && ack.type === "response" && ack.ok);
    const start = contSlice.find((r) => r.type === "run_start");
    assert.ok(start && start.type === "run_start");
    assert.equal(start.traceId, "abcdef0123456789abcdef0123456789");
    assert.equal(start.parentSpanId, "1122334455667788");
    assert.equal("input" in start, false);
    assert.ok(obsRecords.some((r) => r.type === "run_start" && r.traceId === start.traceId));

    // 3. Calling continue again on the now-completed session returns immediate { ok: false }
    const beforeDone = records.length;
    input.write(`${JSON.stringify({ type: "continue", id: "c-done" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "c-done"));
    const rDone = records.find((r) => r.type === "response" && r.id === "c-done");
    assert.ok(rDone && rDone.type === "response" && !rDone.ok);
    assert.match(rDone.error, /already completed/i);
    assert.equal(records.slice(beforeDone).some((r) => r.type === "run_start"), false);

    // 4. Load a session with pending approval -> continue rejects directing caller to resume/cancel_pending
    const pendingFile = join(sessionsDirForCwd(dir, xdgPaths), "pending-call.json");
    writeFileSync(
      pendingFile,
      JSON.stringify([
        { from: "user", content: [textPart("run")] },
        {
          from: "model",
          content: [{ type: "tool_call", id: "tc_wait", name: "bash", input: { command: "rm -f x" } }],
          end: "stop",
        },
      ]),
    );
    input.write(`${JSON.stringify({ type: "load_session", id: "ld2", sessionId: "pending-call" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "ld2"));

    input.write(`${JSON.stringify({ type: "continue", id: "c-pend" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "c-pend"));
    const rPend = records.find((r) => r.type === "response" && r.id === "c-pend");
    assert.ok(rPend && rPend.type === "response" && !rPend.ok);
    assert.match(rPend.error, /awaiting approval; call resume or cancel_pending/i);

    input.end();
    await server.closed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #391: CLI bin.ts fails fast on prompt-less -c with no prior sessions without creating empty files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-continue-bin-"));
  try {
    const xdgData = join(dir, "data");
    const xdgCfg = join(dir, "cfg");
    const binPath = resolve(SRC_DIR, "bin.ts");
    const res = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolveExit) => {
        const child = spawn(
          process.execPath,
          ["-C", "@ai-patterns/source", binPath, "-c", "--cwd", dir],
          {
            cwd: dir,
            env: {
              ...process.env,
              XDG_DATA_HOME: xdgData,
              XDG_CONFIG_HOME: xdgCfg,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
        child.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
        child.on("close", (code) => resolveExit({ code, stdout, stderr }));
      },
    );
    assert.equal(res.code, 1);
    assert.equal(res.stdout, "");
    assert.match(res.stderr, /no saved sessions/i);
    const sDir = sessionsDirForCwd(dir, resolveXdgPaths({ XDG_DATA_HOME: xdgData, XDG_CONFIG_HOME: xdgCfg }, dir));
    assert.equal(existsSync(sDir) ? readdirSync(sDir).length : 0, 0, "no empty session created");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
