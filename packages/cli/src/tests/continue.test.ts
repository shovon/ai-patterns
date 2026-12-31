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
import { PassThrough, Writable } from "node:stream";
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

  const c2: ToolCall = { type: "tool_call", id: "c2", name: "bash", input: { command: "echo two" } };
  const partialTool: AnyMessage[] = [
    { from: "user", content: [textPart("run both")] },
    {
      from: "model",
      content: [c1, c2],
      end: "stop",
    },
    {
      from: "tool",
      content: [{ type: "tool_result", id: "c1", content: [textPart("/tmp")] }],
    },
  ];
  assert.equal(classifyTranscript(partialTool), "resumable");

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
  assert.deepEqual(parseMessagesStdin(JSON.stringify(partialTool)), {
    seedMessages: partialTool,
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

    // 4. Partially answered trailing `tool` message routes through thread.resume([]) and merges remaining results
    const partialFile = join(dir, "partial.json");
    const pc1: ToolCall = { type: "tool_call", id: "pc1", name: "bash", input: { command: "echo one" } };
    const pc2: ToolCall = { type: "tool_call", id: "pc2", name: "bash", input: { command: "echo two" } };
    writeFileSync(
      partialFile,
      JSON.stringify([
        { from: "user", content: [textPart("run both")] },
        { from: "model", content: [pc1, pc2], end: "stop" },
        {
          from: "tool",
          content: [{ type: "tool_result", id: "pc1", content: [textPart("already-ran")] }],
        },
      ] satisfies AnyMessage[]),
    );
    let partialSeen: readonly AnyMessage[] | undefined;
    const partialRunner = createRunner({
      cwd: dir,
      session: diskSession(partialFile),
      autoApprove: true,
      tools: [createTestShellTool({ cwd: dir })],
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* ({ messages }) {
          partialSeen = messages;
          yield textPart("merged both");
          yield { type: "end", reason: "stop", usage: { input: 10, output: 3 } };
        },
      },
    });
    const partialEvs: RunnerEvent[] = [];
    for await (const ev of partialRunner.continue()) partialEvs.push(ev);
    const executedIds = partialEvs
      .filter((e): e is Extract<RunnerEvent, { type: "tool_start" }> => e.type === "tool_start")
      .map((e) => e.call.id);
    assert.deepEqual(executedIds, ["pc2"], "only the unanswered call executes via thread.resume([])");
    assert.ok(partialSeen);
    assert.equal(partialSeen.length, 3);
    const mergedToolMsg = partialSeen[2]!;
    assert.equal(mergedToolMsg.from, "tool");
    assert.equal(mergedToolMsg.content.length, 2, "res2 merges into the existing trailing tool message");
    assert.deepEqual(
      mergedToolMsg.content.map((r) => r.id),
      ["pc1", "pc2"],
    );
    const partialSaved = parseMessages(JSON.parse(readFileSync(partialFile, "utf8")));
    assert.equal(partialSaved.length, 4);
    assert.equal(partialSaved[2]!.from, "tool");
    assert.equal(partialSaved[2]!.content.length, 2);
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

    // 3b. Pending tool_call with autoApprove = false denies via drainStream approval_needed -> printDenyReply
    const denyPendingFile = join(dir, "pending-deny.json");
    const markerFile = join(dir, "should-not-exist.txt");
    writeFileSync(
      denyPendingFile,
      JSON.stringify([
        { from: "user", content: [textPart("run shell")] },
        {
          from: "model",
          content: [
            {
              type: "tool_call",
              id: "c_deny",
              name: "bash",
              input: { command: `echo nope > ${JSON.stringify(markerFile)}` },
            },
          ],
          end: "stop",
        },
      ]),
    );
    let sawDeniedReason = false;
    const catalog3b = makeCatalog(async function* ({ messages }) {
      const last = messages.at(-1);
      if (last?.from === "tool") {
        const res = last.content[0];
        if (
          res?.error === true &&
          res.content.some((p) => p.type === "text" && /--auto-approve/i.test(p.text))
        ) {
          sawDeniedReason = true;
        }
      }
      yield textPart("handled denial");
      yield { type: "end", reason: "stop", usage: { input: 10, output: 3 } };
    });
    const cap3b = capture();
    const code3b = await runPrint(
      dir,
      catalog3b,
      denyPendingFile,
      undefined,
      "test/m1",
      false,
      {
        quiet: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: cap3b.stdout,
        stderr: cap3b.stderr,
      },
    );
    assert.equal(code3b, 0);
    assert.equal(sawDeniedReason, true, "drainStream denied pending tool via printDenyReply");
    assert.equal(existsSync(markerFile), false, "denied tool never executed");
    assert.equal(cap3b.getOut(), "handled denial\n");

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

    // EPIPE on completed fast-path reports aborted to observer and exits 141 (SIGPIPE)
    const epipeObs: Record<string, unknown>[] = [];
    const epipeOut = new Writable({
      write(_chunk, _enc, cb) {
        cb(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
      },
    });
    const capEpipeErr = capture();
    const epipeCode = await runPrint(
      dir,
      neverCalledCatalog,
      doneFile,
      undefined,
      "test/m1",
      true,
      {
        quiet: true,
        emitEvents: true,
        observer: {
          emit: (r) => epipeObs.push(r as Record<string, unknown>),
          dispose: async () => {},
        },
        stdout: epipeOut,
        stderr: capEpipeErr.stderr,
      },
    );
    assert.equal(epipeCode, 141, "SIGPIPE exits 141 on completed fast-path");
    assert.equal(epipeObs.length, 2);
    assert.equal(epipeObs[1]!.type, "run_end");
    assert.equal(epipeObs[1]!.status, "aborted");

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

    // 6. Corrupt transcript with no prompt exits 1 and emits structured error
    const corruptFile = join(dir, "corrupt.json");
    writeFileSync(corruptFile, "{not valid json");
    const capCorrupt = capture();
    const corruptCode = await runPrint(
      dir,
      neverCalledCatalog,
      corruptFile,
      undefined,
      "test/m1",
      true,
      {
        quiet: true,
        emitEvents: true,
        stdout: capCorrupt.stdout,
        stderr: capCorrupt.stderr,
      },
    );
    assert.equal(corruptCode, 1);
    const corruptEvs = parseJsonl<PrintEvent>(capCorrupt.getOut());
    assert.equal(corruptEvs.length, 1);
    assert.equal(corruptEvs[0]!.type, "run_end");
    if (corruptEvs[0]!.type === "run_end") {
      assert.equal(corruptEvs[0]!.status, "error");
      assert.equal(corruptEvs[0]!.model, "test/m1");
      assert.match(corruptEvs[0]!.error ?? "", /JSON|parse|Unexpected/i);
    }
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

    let releaseSlowRun: (() => void) | undefined;
    let slowRunStarted: (() => void) | undefined;
    const slowRunReady = new Promise<void>((r) => {
      slowRunStarted = r;
    });
    let holdNextTurn = false;
    const catalog = makeCatalog(async function* () {
      if (holdNextTurn) {
        holdNextTurn = false;
        slowRunStarted?.();
        await new Promise<void>((r) => {
          releaseSlowRun = r;
        });
      }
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

    // 5. Non-string traceparent rejects synchronously before launching a run
    const userResumable = join(sessionsDirForCwd(dir, xdgPaths), "user-resumable.json");
    writeFileSync(
      userResumable,
      JSON.stringify([{ from: "user", content: [textPart("resume me")] }]),
    );
    input.write(`${JSON.stringify({ type: "load_session", id: "ld3", sessionId: "user-resumable" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "ld3"));

    const beforeBadTp = records.length;
    input.write(`${JSON.stringify({ type: "continue", id: "c-bad-tp", traceparent: 123 })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "c-bad-tp"));
    const rBadTp = records.find((r) => r.type === "response" && r.id === "c-bad-tp");
    assert.ok(rBadTp && rBadTp.type === "response" && !rBadTp.ok);
    assert.match(rBadTp.error, /traceparent.*string/i);
    assert.equal(records.slice(beforeBadTp).some((r) => r.type === "run_start"), false);

    // 6. Overlapping continue while another run is active rejects synchronously
    holdNextTurn = true;
    const beforeSlow = records.length;
    input.write(`${JSON.stringify({ type: "continue", id: "c-slow" })}\n`);
    await slowRunReady;
    input.write(`${JSON.stringify({ type: "continue", id: "c-overlap" })}\n`);
    await waitFor(() => records.some((r) => r.type === "response" && r.id === "c-overlap"));
    const rOverlap = records.find((r) => r.type === "response" && r.id === "c-overlap");
    assert.ok(rOverlap && rOverlap.type === "response" && !rOverlap.ok);
    assert.match(rOverlap.error, /already active/i);
    releaseSlowRun?.();
    await waitFor(() =>
      records.slice(beforeSlow).some((r) => r.type === "run_end" && r.status === "done"),
    );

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
