import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { textPart, type ToolCall } from "@ai-patterns/conversation";
import { buildCatalog, type ProtocolFactory } from "@ai-patterns/catalog";
import {
  createRunTrace,
  encodeObserverEnv,
  formatTraceparent,
  loadToolServers,
  parseCliArgs,
  parseObserverCommand,
  parseObserverEnv,
  parseTraceparent,
  resolveObserverCommands,
  runPrint,
  sanitizePromptInput,
  startObservers,
  type PrintEvent,
} from "../cli.ts";
import { createRpcServer, type RpcOutgoing } from "../rpc.ts";
import { newSessionFile, resolveXdgPaths } from "../store.ts";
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

const parseJsonl = (raw: string): Record<string, unknown>[] =>
  raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const makeObserverScript = (dir: string, outFile: string, extraCode = ""): string => {
  const scriptPath = join(dir, `observer-${Math.random().toString(16).slice(2, 8)}.mjs`);
  writeFileSync(
    scriptPath,
    `
import { appendFileSync, writeFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
const outFile = ${JSON.stringify(outFile)};
${extraCode}
const dec = new StringDecoder("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += dec.write(chunk);
  for (let nl = buf.indexOf("\\n"); nl !== -1; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) appendFileSync(outFile, line + "\\n", "utf8");
  }
});
process.stdin.on("end", () => {
  buf += dec.end();
  if (buf.trim()) appendFileSync(outFile, buf.trim() + "\\n", "utf8");
});
`,
    "utf8",
  );
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`;
};

test("issue #387: parseTraceparent, formatTraceparent, sanitizePromptInput, and monotonic createRunTrace", () => {
  const valid = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  assert.deepEqual(parseTraceparent(`  ${valid}  `), {
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    parentSpanId: "00f067aa0ba902b7",
    flags: "01",
  });
  assert.equal(
    formatTraceparent(
      "4bf92f3577b34da6a3ce929d0e0e4736",
      "00f067aa0ba902b7",
      "01",
    ),
    valid,
  );

  // Rejects malformed & all-zero IDs
  assert.equal(parseTraceparent(undefined), undefined);
  assert.equal(parseTraceparent(""), undefined);
  assert.equal(parseTraceparent("01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"), undefined);
  assert.equal(parseTraceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01"), undefined);
  assert.equal(parseTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01"), undefined);
  assert.equal(parseTraceparent("00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01"), undefined);

  // sanitizePromptInput omits raw base64 data while keeping byte length & url
  assert.equal(sanitizePromptInput("hello world"), "hello world");
  const payload = Buffer.from("hello-image-bytes").toString("base64");
  assert.deepEqual(
    sanitizePromptInput([
      { type: "text", text: "inspect" },
      { type: "file", mediaType: "image/png", data: payload },
      { type: "file", mediaType: "application/pdf", url: "https://example.com/a.pdf" },
    ]),
    [
      { type: "text", text: "inspect" },
      { type: "file", mediaType: "image/png", bytes: 17 },
      { type: "file", mediaType: "application/pdf", url: "https://example.com/a.pdf" },
    ],
  );

  // Monotonic clock clamping & span hierarchy
  const ticks = [1000, 950, 1020, 1010, 1050, 1040, 1060];
  let tickIdx = 0;
  let spanSeq = 0;
  const trace = createRunTrace({
    traceparent: valid,
    now: () => ticks[tickIdx++] ?? 2000,
    makeSpanId: () => `000000000000000${++spanSeq}`,
  });
  assert.equal(trace.traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(trace.parentSpanId, "00f067aa0ba902b7");
  assert.equal(trace.runSpanId, "0000000000000001");

  const rs = trace.startRun();
  assert.equal(rs.ts, 1000);
  const ts1 = trace.stampEvent({ type: "turn_start" });
  assert.equal(ts1.ts, 1000, "clamped >= runStartTs when clock steps backwards");
  assert.equal(ts1.spanId, "0000000000000002");
  assert.equal(ts1.parentSpanId, trace.runSpanId);

  const delta = trace.stampEvent({ type: "text_delta" });
  assert.equal(delta.ts, 1020);
  assert.equal(delta.spanId, ts1.spanId);

  const te1 = trace.stampEvent({ type: "turn_end" });
  assert.equal(te1.ts, 1010);
  assert.equal(te1.spanId, ts1.spanId);

  const toolSpan = trace.beginTool("call_1");
  assert.equal(toolSpan, "0000000000000003");
  assert.equal(
    trace.activeToolTraceparent(),
    `00-4bf92f3577b34da6a3ce929d0e0e4736-${toolSpan}-01`,
  );
  const toolStart = trace.stampEvent({ type: "tool_start", call: { id: "call_1" } });
  assert.equal(toolStart.spanId, toolSpan);
  assert.equal(toolStart.parentSpanId, trace.runSpanId);
  assert.equal(toolStart.ts, 1050);

  const toolDone = trace.stampEvent({ type: "tool_done", call: { id: "call_1" } });
  assert.equal(toolDone.spanId, toolSpan);
  assert.equal(toolDone.ts, 1050, "clamped >= toolStart.ts");
  assert.equal(
    trace.activeToolTraceparent(),
    trace.runTraceparent(),
    "reverts to run traceparent after tool_done",
  );

  const re = trace.endRun();
  assert.equal(re.spanId, trace.runSpanId);
  assert.equal(re.ts, 1060);
});

test("issue #387: observer command parsing, AIP_OBSERVER encoding/decoding, precedence, and CLI flags", () => {
  assert.deepEqual(parseObserverCommand("aip-otel --flag 'a b'"), [
    "aip-otel",
    "--flag",
    "a b",
  ]);
  assert.throws(() => parseObserverCommand("   "), /--observer requires a non-empty/);

  // Single vs multi-observer encoding & round-trip
  assert.equal(encodeObserverEnv([]), undefined);
  assert.equal(encodeObserverEnv(["aip-otel --fast"]), "aip-otel --fast");
  assert.deepEqual(parseObserverEnv("aip-otel --fast"), ["aip-otel --fast"]);

  const encodedMulti = encodeObserverEnv(["aip-otel", "aip-sqlite /tmp/db.sqlite"]);
  assert.equal(
    encodedMulti,
    JSON.stringify(["aip-otel", "aip-sqlite /tmp/db.sqlite"]),
  );
  assert.deepEqual(parseObserverEnv(encodedMulti), [
    "aip-otel",
    "aip-sqlite /tmp/db.sqlite",
  ]);

  // Single command starting with `[` encodes as JSON array so round-trip is lossless
  const bracketEncoded = encodeObserverEnv(["[custom] arg"]);
  assert.equal(bracketEncoded, JSON.stringify(["[custom] arg"]));
  assert.deepEqual(parseObserverEnv(bracketEncoded), ["[custom] arg"]);

  assert.throws(() => parseObserverEnv("[not-json"), /Invalid AIP_OBSERVER JSON/);
  assert.throws(() => parseObserverEnv("[123]"), /array of command strings/);

  // Precedence: --no-observer > --observer > AIP_OBSERVER
  assert.deepEqual(
    resolveObserverCommands({
      cliObservers: ["obs-cli"],
      noObserver: true,
      env: { AIP_OBSERVER: "obs-env" },
    }),
    [],
  );
  assert.deepEqual(
    resolveObserverCommands({
      cliObservers: ["obs-a", "obs-b"],
      noObserver: false,
      env: { AIP_OBSERVER: "obs-env" },
    }),
    ["obs-a", "obs-b"],
  );
  assert.deepEqual(
    resolveObserverCommands({
      noObserver: false,
      env: { AIP_OBSERVER: "obs-env" },
    }),
    ["obs-env"],
  );
  assert.deepEqual(
    resolveObserverCommands({
      noObserver: false,
      env: { AIP_OBSERVER: "" },
    }),
    [],
  );

  // parseCliArgs supports repeatable --observer and --no-observer
  const parsed = parseCliArgs([
    "--observer",
    "obs-1",
    "--observer",
    "obs-2 --arg",
    "--no-observer",
    "hi",
  ]);
  assert.deepEqual(parsed.observers, ["obs-1", "obs-2 --arg"]);
  assert.equal(parsed.noObserver, true);
  assert.throws(() => parseCliArgs(["--observer", "  ", "hi"]), /--observer requires/);
});

test("issue #387: runPrint emits ts/traceId/spanId/parentSpanId + sanitized input to --emit-events and multiple --observer monitors without touching stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-observer-print-"));
  try {
    const out1 = join(dir, "obs1.jsonl");
    const out2 = join(dir, "obs2.jsonl");
    const envDump = join(dir, "obs-env.json");
    const cmd1 = makeObserverScript(
      dir,
      out1,
      `writeFileSync(${JSON.stringify(envDump)}, JSON.stringify({
        otel: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? null,
        aipObserver: process.env.AIP_OBSERVER ?? null,
        aipTurn: process.env.AIP_TURN ?? null,
      }));`,
    );
    const cmd2 = makeObserverScript(dir, out2);

    const inboundTp = "00-11111111111111111111111111111111-2222222222222222-01";
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      AIP_OBSERVER: "should-be-stripped-in-observer",
      AIP_TURN: "99",
      TRACEPARENT: inboundTp,
    };

    const observer = startObservers([cmd1, cmd2], { cwd: dir, env: baseEnv });
    let calls = 0;
    const catalog = makeCatalog(async function* () {
      calls++;
      if (calls === 1) {
        yield { type: "reasoning", text: "plan" };
        yield {
          type: "tool_call",
          id: "tc_1",
          name: "bash",
          input: { command: "echo hi" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
        return;
      }
      yield textPart("final reply");
      yield { type: "end", reason: "stop", usage: { input: 20, output: 8 } };
    });

    let stdout = "";
    const imgBase64 = Buffer.from("fake-png-data").toString("base64");
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "transcript.json"),
      [
        { type: "text", text: "describe image" },
        { type: "file", mediaType: "image/png", data: imgBase64 },
      ],
      "test/m1",
      true,
      {
        quiet: true,
        env: baseEnv,
        observer,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: (s: string | Uint8Array) => ((stdout += String(s)), true) },
        stderr: { write: () => true },
      },
    );
    await observer.dispose();

    assert.equal(code, 0);
    // Plain-text stdout remains untouched when observer is active
    assert.equal(stdout, "final reply\n");

    // Observer subprocess inherited OTEL_* and had ALL AIP_* stripped (recursion safety)
    assert.deepEqual(JSON.parse(readFileSync(envDump, "utf8")), {
      otel: "http://127.0.0.1:4318",
      aipObserver: null,
      aipTurn: null,
    });

    const evs1 = parseJsonl(readFileSync(out1, "utf8"));
    const evs2 = parseJsonl(readFileSync(out2, "utf8"));
    assert.equal(evs1.length, evs2.length);
    assert.ok(evs1.length >= 8);

    const runStart = evs1[0]!;
    const runEnd = evs1.at(-1)!;
    assert.equal(runStart.type, "run_start");
    assert.equal(runStart.traceId, "11111111111111111111111111111111");
    assert.equal(runStart.parentSpanId, "2222222222222222");
    assert.equal(runStart.cwd, dir);
    assert.deepEqual(runStart.input, [
      { type: "text", text: "describe image" },
      { type: "file", mediaType: "image/png", bytes: 13 },
    ]);
    assert.ok(typeof runStart.ts === "number" && runStart.ts > 0);
    assert.ok(typeof runStart.spanId === "string" && runStart.spanId.length === 16);

    assert.equal(runEnd.type, "run_end");
    assert.equal(runEnd.status, "done");
    assert.equal(runEnd.traceId, runStart.traceId);
    assert.equal(runEnd.spanId, runStart.spanId);
    assert.ok((runEnd.ts as number) >= (runStart.ts as number));

    // Full stream includes reasoning_delta, text_delta, tool_start, tool_done all correlated
    const types = evs1.map((e) => e.type);
    assert.ok(types.includes("turn_start"));
    assert.ok(types.includes("reasoning_delta"));
    assert.ok(types.includes("tool_start"));
    assert.ok(types.includes("tool_done"));
    assert.ok(types.includes("text_delta"));
    assert.ok(types.includes("turn_end"));

    const toolStart = evs1.find((e) => e.type === "tool_start")!;
    const toolDone = evs1.find((e) => e.type === "tool_done")!;
    assert.equal(toolStart.parentSpanId, runStart.spanId);
    assert.equal(toolDone.spanId, toolStart.spanId);
    assert.ok((toolDone.ts as number) >= (toolStart.ts as number));

    // Verify --emit-events also stamps ts/traceId/spanId/input cleanly
    let emitOut = "";
    calls = 0;
    const code2 = await runPrint(
      dir,
      catalog,
      join(dir, "t2.json"),
      "plain prompt",
      "test/m1",
      true,
      {
        quiet: true,
        emitEvents: true,
        env: { TRACEPARENT: inboundTp },
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: (s: string | Uint8Array) => ((emitOut += String(s)), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(code2, 0);
    const emitted = parseJsonl(emitOut) as unknown as PrintEvent[];
    assert.equal(emitted[0]!.type, "run_start");
    if (emitted[0]!.type === "run_start") {
      assert.equal(emitted[0]!.traceId, "11111111111111111111111111111111");
      assert.equal(emitted[0]!.parentSpanId, "2222222222222222");
      assert.equal(emitted[0]!.input, "plain prompt");
    }
    for (const ev of emitted) {
      assert.equal(typeof ev.ts, "number");
      assert.equal(ev.traceId, "11111111111111111111111111111111");
      assert.equal(typeof ev.spanId, "string");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #387: RPC preserves traceId/runSpanId across approval_needed -> resume, resets per prompt, honors prompt.traceparent, and streams to warm observer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-observer-rpc-"));
  try {
    const xdgPaths = resolveXdgPaths(
      { XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data") },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const obsFile = join(dir, "rpc-obs.jsonl");
    const obsCmd = makeObserverScript(dir, obsFile);
    const observer = startObservers([obsCmd], { cwd: dir, env: process.env });

    let step = 0;
    const catalog = makeCatalog(async function* () {
      step++;
      if (step === 1) {
        yield {
          type: "tool_call",
          id: "c_approve",
          name: "bash",
          input: { command: "touch approved.txt" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
        return;
      }
      if (step === 2) {
        yield textPart("created");
        yield { type: "end", reason: "stop", usage: { input: 15, output: 5 } };
        return;
      }
      yield textPart("second prompt answer");
      yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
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
        autoApprove: false,
        tools: [createTestShellTool({ cwd: dir })],
        env: {},
        observer,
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

    // Prompt 1 -> pauses for approval
    input.write(`${JSON.stringify({ type: "prompt", id: "p1", input: "create file" })}\n`);
    await waitFor(
      () => records.some((r) => r.type === "run_end" && r.status === "approval_needed"),
    );

    const p1Start = records.find((r) => r.type === "run_start");
    const p1Pause = records.find((r) => r.type === "run_end" && r.status === "approval_needed");
    assert.ok(p1Start && p1Start.type === "run_start");
    assert.ok(p1Pause && p1Pause.type === "run_end");
    assert.equal(p1Start.input, "create file");
    assert.equal(p1Pause.traceId, p1Start.traceId);
    assert.equal(p1Pause.spanId, p1Start.spanId);

    // Resume -> MUST reuse exact same traceId & runSpanId
    const beforeResume = records.length;
    input.write(
      `${JSON.stringify({ type: "resume", id: "r1", callId: "c_approve", reply: { kind: "allow" } })}\n`,
    );
    await waitFor(
      () =>
        records
          .slice(beforeResume)
          .some((r) => r.type === "run_end" && r.status === "done"),
    );

    const r1Records = records.slice(beforeResume);
    const r1Start = r1Records.find((r) => r.type === "run_start");
    const r1End = r1Records.find((r) => r.type === "run_end");
    assert.ok(r1Start && r1Start.type === "run_start");
    assert.ok(r1End && r1End.type === "run_end");
    assert.equal(r1Start.traceId, p1Start.traceId, "resume must keep prompt traceId");
    assert.equal(r1Start.spanId, p1Start.spanId, "resume must keep prompt runSpanId");
    assert.equal(r1Start.input, undefined, "resume run_start has no prompt input");
    assert.equal(r1End.traceId, p1Start.traceId);

    // Prompt 2 with explicit per-prompt traceparent -> fresh traceId attached to caller span
    const customTp = "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01";
    const beforeP2 = records.length;
    input.write(
      `${JSON.stringify({ type: "prompt", id: "p2", input: "second prompt", traceparent: customTp })}\n`,
    );
    await waitFor(
      () =>
        records
          .slice(beforeP2)
          .some((r) => r.type === "run_end" && r.status === "done"),
    );

    const p2Start = records.slice(beforeP2).find((r) => r.type === "run_start");
    assert.ok(p2Start && p2Start.type === "run_start");
    assert.notEqual(p2Start.traceId, p1Start.traceId);
    assert.equal(p2Start.traceId, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    assert.equal(p2Start.parentSpanId, "bbbbbbbbbbbbbbbb");
    assert.equal(p2Start.input, "second prompt");

    input.end();
    await server.closed;
    await observer.dispose();

    // Observer received all RpcEvents across both prompts & resume, and zero RPC `response` ACKs
    const obsRecords = parseJsonl(readFileSync(obsFile, "utf8"));
    assert.ok(obsRecords.length > 0);
    assert.equal(
      obsRecords.some((r) => r.type === "response"),
      false,
      "observer must not receive RPC control response ACKs",
    );
    const obsRunStarts = obsRecords.filter((r) => r.type === "run_start");
    assert.equal(obsRunStarts.length, 3);
    assert.equal(obsRunStarts[0]!.traceId, obsRunStarts[1]!.traceId);
    assert.equal(obsRunStarts[2]!.traceId, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #387: end-to-end nested child run correlates under parent MCP tool span via _meta.aip.traceparent, inherited AIP_OBSERVER, and --post-turn TRACEPARENT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-observer-nested-"));
  try {
    const parentObsFile = join(dir, "parent-obs.jsonl");
    const childObsDir = join(dir, "child-obs");
    const postTurnDump = join(dir, "post-turn.json");

    // Observer writes one file per PID so parent and child monitors never interleave on disk
    const obsScript = join(dir, "shared-observer.mjs");
    writeFileSync(
      obsScript,
      `
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
const outDir = ${JSON.stringify(childObsDir)};
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, "pid-" + process.pid + ".jsonl");
const dec = new StringDecoder("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += dec.write(chunk);
  for (let nl = buf.indexOf("\\n"); nl !== -1; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) appendFileSync(outFile, line + "\\n", "utf8");
  }
});
process.stdin.on("end", () => {
  buf += dec.end();
  if (buf.trim()) appendFileSync(outFile, buf.trim() + "\\n", "utf8");
});
`,
      "utf8",
    );
    const obsCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(obsScript)}`;
    const encodedObs = encodeObserverEnv([obsCmd])!;

    // Child script simulating a nested `aip` invocation reading inherited TRACEPARENT + AIP_OBSERVER
    const catalogUrl = import.meta.resolve("@ai-patterns/catalog");
    const convUrl = import.meta.resolve("@ai-patterns/conversation");
    const cliUrl = pathToFileURL(join(SRC_DIR, "cli.ts")).href;
    const childAgentScript = join(dir, "child-aip.mjs");
    writeFileSync(
      childAgentScript,
      `
import { join } from "node:path";
import { textPart } from ${JSON.stringify(convUrl)};
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { resolveObserverCommands, runPrint, startObservers } from ${JSON.stringify(cliUrl)};

const cmds = resolveObserverCommands({ env: process.env });
const observer = startObservers(cmds, { cwd: process.cwd(), env: process.env });
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  {
    anthropic: () => ({
      cleaned: (m) => m,
      provider: async function* () {
        yield textPart("child-done");
        yield { type: "end", reason: "stop", usage: { input: 3, output: 2 } };
      },
    }),
  },
  {},
);
let out = "";
try {
  await runPrint(
    process.cwd(),
    catalog,
    join(process.cwd(), "child-transcript.json"),
    "child task",
    "test/m1",
    true,
    {
      quiet: true,
      env: process.env,
      observer,
      stdout: { write: (s) => ((out += String(s)), true) },
      stderr: { write: () => true },
    },
  );
} finally {
  await observer.dispose();
}
process.stdout.write(out);
`,
      "utf8",
    );

    // Persistent MCP tool server that forwards params._meta.aip.traceparent as TRACEPARENT
    const mcpServerScript = join(dir, "subagent-mcp.mjs");
    writeFileSync(
      mcpServerScript,
      `
import { execFileSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
const dec = new StringDecoder("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += dec.write(chunk);
  for (let nl = buf.indexOf("\\n"); nl !== -1; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "sub", version: "1.0.0" } },
      }) + "\\n");
    } else if (msg.method === "tools/list") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { tools: [{ name: "delegate", description: "Run child", inputSchema: { type: "object", properties: {} } }] },
      }) + "\\n");
    } else if (msg.method === "tools/call") {
      const tp = msg.params?._meta?.aip?.traceparent;
      const out = execFileSync(
        process.execPath,
        ["-C", "@ai-patterns/source", ${JSON.stringify(childAgentScript)}],
        {
          cwd: process.cwd(),
          env: { ...process.env, ...(tp ? { TRACEPARENT: tp } : {}) },
          encoding: "utf8",
        },
      );
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: out.trim() }], isError: false },
      }) + "\\n");
    }
  }
});
`,
      "utf8",
    );

    const mcpCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(mcpServerScript)}`;
    const loadedTools = await loadToolServers([mcpCmd], {
      cwd: dir,
      env: process.env,
      observerEnv: encodedObs,
    });
    const parentObserver = startObservers([obsCmd], { cwd: dir, env: process.env });

    let turn = 0;
    const catalog = makeCatalog(async function* () {
      turn++;
      if (turn === 1) {
        yield {
          type: "tool_call",
          id: "call_delegate",
          name: "delegate",
          input: {},
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 4 } };
        return;
      }
      yield textPart("parent-done");
      yield { type: "end", reason: "stop", usage: { input: 15, output: 5 } };
    });

    const postTurnScript = join(dir, "post-turn.mjs");
    writeFileSync(
      postTurnScript,
      `
import { readFileSync, writeFileSync } from "node:fs";
const ctx = JSON.parse(readFileSync(0, "utf8"));
writeFileSync(${JSON.stringify(postTurnDump)}, JSON.stringify({
  envTraceparent: process.env.TRACEPARENT ?? null,
  envAipObserver: process.env.AIP_OBSERVER ?? null,
  ctxTraceparent: ctx.traceparent ?? null,
}));
`,
      "utf8",
    );

    try {
      let out = "";
      const code = await runPrint(
        dir,
        catalog,
        join(dir, "parent-transcript.json"),
        "parent task",
        "test/m1",
        true,
        {
          quiet: true,
          tools: loadedTools,
          observer: parentObserver,
          observerEnv: encodedObs,
          postTurnCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(postTurnScript)}`,
          env: process.env,
          stdout: { write: (s: string | Uint8Array) => ((out += String(s)), true) },
          stderr: { write: () => true },
        },
      );
      assert.equal(code, 0);
      assert.equal(out, "parent-done\n");
    } finally {
      await loadedTools.dispose();
      await parentObserver.dispose();
    }

    // Collect all observer files (parent + child)
    const { readdirSync } = await import("node:fs");
    const files = readdirSync(childObsDir).filter((f) => f.endsWith(".jsonl"));
    assert.equal(files.length, 2, `expected parent + child observer files, got ${files.join(", ")}`);
    const allEvents = files.flatMap((f) =>
      parseJsonl(readFileSync(join(childObsDir, f), "utf8")),
    );

    const parentStart = allEvents.find(
      (e) => e.type === "run_start" && e.input === "parent task",
    )!;
    const parentToolStart = allEvents.find(
      (e) =>
        e.type === "tool_start" &&
        (e.call as { name?: string })?.name === "delegate",
    )!;
    const childStart = allEvents.find(
      (e) => e.type === "run_start" && e.input === "child task",
    )!;

    assert.ok(parentStart, "parent run_start recorded");
    assert.ok(parentToolStart, "parent tool_start recorded");
    assert.ok(childStart, "child run_start recorded");

    assert.equal(
      childStart.traceId,
      parentStart.traceId,
      "child run must share parent traceId",
    );
    assert.equal(
      childStart.parentSpanId,
      parentToolStart.spanId,
      "child run must attach directly beneath parent tool_start spanId",
    );

    // --post-turn hook received run TRACEPARENT (env + stdin JSON) AND propagated AIP_OBSERVER
    const postTurnInfo = JSON.parse(readFileSync(postTurnDump, "utf8")) as {
      envTraceparent: string;
      envAipObserver: string;
      ctxTraceparent: string;
    };
    const expectedRunTp = `00-${String(parentStart.traceId)}-${String(parentStart.spanId)}-01`;
    assert.equal(postTurnInfo.envTraceparent, expectedRunTp);
    assert.equal(postTurnInfo.ctxTraceparent, expectedRunTp);
    assert.equal(postTurnInfo.envAipObserver, encodedObs);
    assert.equal(existsSync(parentObsFile), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #387: observers fail soft on crash and stalled backpressure, and bin.ts handles invalid AIP_OBSERVER cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-observer-failsoft-"));
  try {
    // 1. Crashing observer emits one warning on stderr and never fails runPrint
    const crashScript = join(dir, "crash.mjs");
    writeFileSync(
      crashScript,
      `process.stderr.write("boom from observer\\n"); process.exit(7);\n`,
      "utf8",
    );
    let warnErr = "";
    const crashObs = startObservers(
      [`${JSON.stringify(process.execPath)} ${JSON.stringify(crashScript)}`],
      {
        cwd: dir,
        env: process.env,
        stderr: { write: (s: string | Uint8Array) => ((warnErr += String(s)), true) },
      },
    );
    await new Promise((r) => setTimeout(r, 100));
    crashObs.emit({ type: "test", n: 1 });
    await crashObs.dispose();
    assert.match(warnErr, /\[observer\] warning:.*exited 7.*boom from observer/);

    // 2. Stalled observer (never reads stdin) drops events past bounded queue without hanging and tears down cleanly
    const stallScript = join(dir, "stall.mjs");
    writeFileSync(
      stallScript,
      `process.stdin.pause(); setInterval(() => {}, 10_000);\n`,
      "utf8",
    );
    let stallWarn = "";
    const stallObs = startObservers(
      [`${JSON.stringify(process.execPath)} ${JSON.stringify(stallScript)}`],
      {
        cwd: dir,
        env: process.env,
        maxQueueBytes: 1024,
        disposeGraceMs: 150,
        stderr: { write: (s: string | Uint8Array) => ((stallWarn += String(s)), true) },
      },
    );
    const bigPayload = "x".repeat(65_536);
    for (let i = 0; i < 40; i++) {
      stallObs.emit({ type: "text_delta", text: bigPayload, i });
    }
    const disposeStart = Date.now();
    await stallObs.dispose();
    const disposeElapsed = Date.now() - disposeStart;
    assert.ok(disposeElapsed < 2000, `stalled observer dispose took too long: ${disposeElapsed}ms`);
    assert.match(stallWarn, /\[observer\] warning:.*stalled; dropping observer events/);

    // 3. CLI bin.ts documents --observer/--no-observer and tolerates invalid AIP_OBSERVER in --list-models
    const binPath = resolve(SRC_DIR, "bin.ts");
    const runBin = (args: string[], env?: NodeJS.ProcessEnv) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((res) => {
        const child = spawn(
          process.execPath,
          ["-C", "@ai-patterns/source", binPath, ...args],
          { cwd: dir, env: env ?? process.env, stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
        child.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
        child.on("close", (code) => res({ code, stdout, stderr }));
      });

    const help = await runBin(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--observer <cmd>/);
    assert.match(help.stdout, /--no-observer/);

    const badEnv = await runBin(["--list-models"], {
      ...process.env,
      AIP_OBSERVER: "[not-valid-json",
    });
    assert.equal(badEnv.code, 0);
    assert.match(badEnv.stderr, /ignoring invalid AIP_OBSERVER/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #387: documented zero-dep aip-otel recipe in site/docs/packages/cli.md converts runPrint events into valid OTLP/HTTP JSON spans", async () => {
  const docPath = resolve(SRC_DIR, "..", "..", "..", "site", "docs", "packages", "cli.md");
  const doc = readFileSync(docPath, "utf8");
  const match = /```js\n(#!\/usr\/bin\/env node\n\/\/ ~\/\.local\/bin\/aip-otel[\s\S]*?)```/.exec(doc);
  assert.ok(match, "expected aip-otel recipe fenced code block in site/docs/packages/cli.md");
  const recipe = match[1]!;

  const dir = mkdtempSync(join(tmpdir(), "aip-otel-recipe-"));
  try {
    const otelScript = join(dir, "aip-otel.mjs");
    writeFileSync(otelScript, recipe, "utf8");

    const capturedFile = join(dir, "otlp-posts.jsonl");
    const fetchShim = join(dir, "fetch-shim.mjs");
    writeFileSync(
      fetchShim,
      `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (url, init) => {
  appendFileSync(${JSON.stringify(capturedFile)}, JSON.stringify({
    url: String(url),
    method: init?.method,
    headers: init?.headers,
    body: JSON.parse(String(init?.body ?? "{}")),
  }) + "\\n", "utf8");
  return new Response("{}", { status: 200 });
};
`,
      "utf8",
    );

    const obsCmd = `${JSON.stringify(process.execPath)} --import ${JSON.stringify(pathToFileURL(fetchShim).href)} ${JSON.stringify(otelScript)}`;
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer%20tok,x-bt-parent=project_name:demo",
      OTEL_SERVICE_NAME: "aip-test",
    };

    const observer = startObservers([obsCmd], { cwd: dir, env: baseEnv });
    let turn = 0;
    const catalog = makeCatalog(async function* () {
      turn++;
      if (turn === 1) {
        yield {
          type: "tool_call",
          id: "c_otel_1",
          name: "bash",
          input: { command: "echo otel-ok" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 12, output: 4, cacheRead: 6 } };
        return;
      }
      yield textPart("all clear");
      yield { type: "end", reason: "stop", usage: { input: 20, output: 6 } };
    });

    const code = await runPrint(
      dir,
      catalog,
      join(dir, "t.json"),
      "check otel",
      "test/m1",
      true,
      {
        quiet: true,
        env: baseEnv,
        observer,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: () => true },
        stderr: { write: () => true },
      },
    );
    await observer.dispose();

    assert.equal(code, 0);
    const posts = parseJsonl(readFileSync(capturedFile, "utf8")) as Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: {
        resourceSpans: Array<{
          resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
          scopeSpans: Array<{
            spans: Array<{
              traceId: string;
              spanId: string;
              parentSpanId?: string;
              name: string;
              startTimeUnixNano: string;
              endTimeUnixNano: string;
              attributes: Array<{ key: string; value: Record<string, unknown> }>;
            }>;
          }>;
        }>;
      };
    }>;

    // 2 chat turns + 1 execute_tool + 1 invoke_agent = 4 OTLP spans
    assert.equal(posts.length, 4);
    for (const p of posts) {
      assert.equal(p.url, "http://127.0.0.1:4318/v1/traces");
      assert.equal(p.method, "POST");
      assert.equal(p.headers.Authorization, "Bearer tok");
      assert.equal(p.headers["x-bt-parent"], "project_name:demo");
    }

    const spans = posts.map((p) => p.body.resourceSpans[0]!.scopeSpans[0]!.spans[0]!);
    const root = spans.find((s) => s.name.startsWith("invoke_agent"))!;
    const tool = spans.find((s) => s.name === "execute_tool bash")!;
    const chats = spans.filter((s) => s.name.startsWith("chat turn "));
    assert.ok(root);
    assert.ok(tool);
    assert.equal(chats.length, 2);
    assert.equal(tool.traceId, root.traceId);
    assert.equal(tool.parentSpanId, root.spanId);
    for (const c of chats) {
      assert.equal(c.traceId, root.traceId);
      assert.equal(c.parentSpanId, root.spanId);
      assert.ok(BigInt(c.endTimeUnixNano) >= BigInt(c.startTimeUnixNano));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
