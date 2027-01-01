import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { APIConnectionTimeoutError as OpenAIConnectionTimeoutError } from "openai";
import {
  parseMessages,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  buildCatalog,
  type ProtocolFactory,
} from "@ai-patterns/catalog";
import {
  createRunDeadline,
  EXIT_CODE_TIMEOUT,
  formatTimeoutDuration,
  isFailoverError,
  isRunTimeoutError,
  loadToolServers,
  MAX_TIMEOUT_MS,
  parseCliArgs,
  parseTimeoutDuration,
  runPrint,
  RunTimeoutError,
  signalExitCode,
  type ObserverSink,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
} from "../cli.ts";

const SRC_DIR = resolve(import.meta.dirname, "..");
const BIN_PATH = join(SRC_DIR, "bin.ts");

const makeTempDir = (prefix: string): string =>
  mkdtempSync(join(tmpdir(), prefix));

const writeExecutable = (dir: string, name: string, source: string): string => {
  const file = join(dir, name);
  writeFileSync(file, source, "utf8");
  chmodSync(file, 0o755);
  return file;
};

const quoteCmd = (parts: readonly string[]): string =>
  parts
    .map((p) =>
      /[\s"'\\]/.test(p)
        ? `"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
        : p,
    )
    .join(" ");

const stopEnd = (input = 5, output = 5): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

const waitForPidGone = async (pid: number, timeoutMs = 2_000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return !isPidAlive(pid);
};

const waitForFile = async (
  file: string,
  predicate: (text: string) => boolean = (t) => t.trim().length > 0,
  timeoutMs = 3_000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const content = readFileSync(file, "utf8");
      if (predicate(content)) return content;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${file}`);
};

const makeCatalog = (provider: Provider<AnyMessage, Part>) =>
  buildCatalog(
    {
      default: "test/m1",
      providers: {
        test: {
          api: "anthropic",
          models: [{ id: "m1", name: "Mock Model" }],
        },
      },
    },
    { anthropic: () => ({ provider, cleaned: (m) => [...m] }) },
    {},
  );

const makeMemorySink = () => {
  let text = "";
  return {
    stream: {
      write(chunk: string | Uint8Array): boolean {
        text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    text: () => text,
  };
};

const makeMemoryObserver = () => {
  const events: unknown[] = [];
  let disposed = false;
  const sink: ObserverSink = {
    emit(record) {
      events.push(record);
    },
    async dispose() {
      disposed = true;
    },
  };
  return { sink, events, isDisposed: () => disposed };
};

const runCliSubprocess = (
  args: readonly string[],
  opts: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly stdin?: string;
  },
): Promise<{
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}> =>
  new Promise((resolveProc, rejectProc) => {
    const child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", BIN_PATH, ...args],
      {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const out: string[] = [];
    const err: string[] = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => out.push(c));
    child.stderr.on("data", (c: string) => err.push(c));
    child.on("error", rejectProc);
    child.on("close", (code, signal) => {
      resolveProc({
        code,
        signal,
        stdout: out.join(""),
        stderr: err.join(""),
      });
    });
    if (opts.stdin !== undefined) {
      child.stdin.end(opts.stdin);
    } else {
      child.stdin.end();
    }
  });

const sleepAbortable = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolveSleep, rejectSleep) => {
    if (signal?.aborted) {
      rejectSleep(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveSleep();
    }, ms);
    timer.unref();
    const onAbort = () => {
      clearTimeout(timer);
      rejectSleep(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

// ── Unit tests: duration parser & CLI arg parsing ───────────────────────────

test("issue #397: parseTimeoutDuration, formatTimeoutDuration, and parseCliArgs enforce strict grammar and bounds", () => {
  assert.equal(MAX_TIMEOUT_MS, 2_147_483_647);
  assert.equal(EXIT_CODE_TIMEOUT, 124);

  // Bare numbers default to seconds with attached "s" unit
  assert.deepEqual(parseTimeoutDuration("10"), { ms: 10_000, label: "10s" });
  assert.deepEqual(parseTimeoutDuration("0.5"), { ms: 500, label: "0.5s" });
  assert.deepEqual(parseTimeoutDuration(".5"), { ms: 500, label: "0.5s" });
  assert.deepEqual(parseTimeoutDuration("400"), { ms: 400_000, label: "400s" });
  assert.equal(/\b400\b/.test(parseTimeoutDuration("400").label), false);

  // Optional lowercase suffixes
  assert.deepEqual(parseTimeoutDuration("500ms"), { ms: 500, label: "500ms" });
  assert.deepEqual(parseTimeoutDuration("30s"), { ms: 30_000, label: "30s" });
  assert.deepEqual(parseTimeoutDuration("10m"), { ms: 600_000, label: "10m" });
  assert.deepEqual(parseTimeoutDuration("1.5h"), { ms: 5_400_000, label: "1.5h" });
  assert.deepEqual(parseTimeoutDuration("1d"), { ms: 86_400_000, label: "1d" });
  assert.deepEqual(parseTimeoutDuration(" 2m "), { ms: 120_000, label: "2m" });

  // Fractional ms > 1ms rounds cleanly; tiny decimals avoid scientific notation in labels
  assert.deepEqual(parseTimeoutDuration("1.5ms"), { ms: 2, label: "2ms" });
  assert.deepEqual(parseTimeoutDuration("0.0015"), { ms: 2, label: "0.0015s" });
  assert.deepEqual(parseTimeoutDuration("0.0000005h"), { ms: 2, label: "2ms" });

  // Exact boundary values
  assert.deepEqual(parseTimeoutDuration("1ms"), { ms: 1, label: "1ms" });
  assert.deepEqual(parseTimeoutDuration("0.001"), { ms: 1, label: "0.001s" });
  assert.deepEqual(parseTimeoutDuration("2147483647ms"), {
    ms: MAX_TIMEOUT_MS,
    label: "2147483647ms",
  });
  assert.deepEqual(parseTimeoutDuration("2147483.647"), {
    ms: MAX_TIMEOUT_MS,
    label: "2147483.647s",
  });

  // formatTimeoutDuration always attaches a unit
  assert.equal(formatTimeoutDuration(250), "250ms");
  assert.equal(formatTimeoutDuration(1_500), "1.5s");
  assert.equal(formatTimeoutDuration(10_000), "10s");
  assert.equal(formatTimeoutDuration(120_000), "2m");
  assert.equal(formatTimeoutDuration(3_600_000), "1h");
  assert.equal(formatTimeoutDuration(86_400_000), "1d");

  // Reject out-of-range, malformed, scientific notation, uppercase, whitespace, and compound inputs
  for (const bad of [
    "",
    "   ",
    "0",
    "0s",
    "0ms",
    "0.9ms",
    "0.0005",
    "-5",
    "-5s",
    "+10",
    "+10s",
    "1e3",
    "1E3s",
    "10S",
    "10M",
    "10MS",
    "10 s",
    "1m30s",
    "2h15m",
    "NaN",
    "Infinity",
    "2147483648ms",
    "2147483.648",
    "25d",
    "10w",
    "abc",
  ]) {
    assert.throws(
      () => parseTimeoutDuration(bad),
      /Invalid --timeout/,
      `expected "${bad}" to be rejected`,
    );
  }

  // createRunDeadline validates timeoutMs directly for programmatic callers
  for (const badMs of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_TIMEOUT_MS + 1]) {
    assert.throws(
      () => createRunDeadline({ timeoutMs: badMs }),
      /Invalid --timeout/,
      `expected createRunDeadline({ timeoutMs: ${badMs} }) to throw`,
    );
  }

  // parseCliArgs integration
  const parsed = parseCliArgs(["--timeout", "2m", "investigate"]);
  assert.equal(parsed.timeoutMs, 120_000);
  assert.equal(parsed.timeoutLabel, "2m");
  assert.equal("timeoutMs" in parseCliArgs(["investigate"]), false);
  assert.equal("timeoutLabel" in parseCliArgs(["investigate"]), false);
  assert.throws(() => parseCliArgs(["--timeout"]), /argument/i);
  assert.throws(() => parseCliArgs(["--timeout", "0", "hi"]), /Invalid --timeout/);
});

// ── CLI bin.ts fail-fast guards & help text ─────────────────────────────────

test("issue #397: CLI bin.ts fails fast on invalid --timeout, --mode rpc, and inspection flags before spawning subprocesses", async () => {
  const dir = makeTempDir("aip-timeout-guards-");
  try {
    const marker = join(dir, "spawned.txt");
    const touchScript = writeExecutable(
      dir,
      "touch-spawn.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "spawned");
`,
    );
    const cmd = quoteCmd([process.execPath, touchScript]);
    const env = { ...process.env, HOME: dir };

    // --help documents --timeout <duration>
    const help = await runCliSubprocess(["--help"], { cwd: dir, env });
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--timeout <duration>/);

    // Invalid timeout fails fast before spawning tool-server or observer
    for (const bad of ["0", "1e3", "1m30s", "2147483648ms", "-1"]) {
      const res = await runCliSubprocess(
        [`--timeout=${bad}`, "--tool-server", cmd, "--observer", cmd, "hi"],
        { cwd: dir, env },
      );
      assert.equal(res.code, 1, `expected exit 1 for --timeout=${bad}`);
      assert.match(res.stderr, /Invalid --timeout/);
    }

    // Rejected with --mode rpc
    const rpc = await runCliSubprocess(
      ["--mode", "rpc", "--timeout", "10s", "--tool-server", cmd, "--observer", cmd],
      { cwd: dir, env },
    );
    assert.equal(rpc.code, 1);
    assert.match(rpc.stderr, /--timeout is not supported with --mode rpc/i);

    // Rejected with inspection flags
    for (const flag of ["--list-models", "--list-sessions", "--doctor"]) {
      const res = await runCliSubprocess(
        [flag, "--timeout", "10s", "--tool-server", cmd, "--observer", cmd],
        { cwd: dir, env },
      );
      assert.equal(res.code, 1, `expected exit 1 for ${flag} --timeout 10s`);
      assert.match(res.stderr, /cannot be combined/i);
    }

    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Slow LLM stream timeout, structured payloads, and failover isolation ────

test("issue #397: slow LLM stream timeout exits 124 with structured payloads, suppresses stderr under -q, and preserves --emit-messages fail-safety", async () => {
  const dir = makeTempDir("aip-timeout-stream-");
  try {
    const slowCatalog = makeCatalog(async function* ({ signal }) {
      yield textPart("partial ");
      await sleepAbortable(5_000, signal);
      yield textPart("never");
      yield stopEnd();
    });

    // 1. --emit-result + --emit-messages + --observer
    {
      const sessionFile = join(dir, "s1.json");
      const out = makeMemorySink();
      const err = makeMemorySink();
      const obs = makeMemoryObserver();

      const code = await runPrint(dir, slowCatalog, sessionFile, "hello", "test/m1", true, {
        timeoutMs: 80,
        timeoutLabel: "80ms",
        emitResult: true,
        emitMessages: true,
        observer: obs.sink,
        stdout: out.stream,
        stderr: err.stream,
      });

      assert.equal(code, 124);
      assert.match(err.text(), /\[harness\] timed out after 80ms\./);

      const payload = JSON.parse(out.text()) as PrintResult;
      assert.equal(payload.status, "aborted");
      assert.equal(payload.reason, "timeout");
      assert.equal(payload.error, "timed out after 80ms");
      assert.equal(payload.text, "partial ");
      assert.ok(Array.isArray(payload.messages));
      assert.equal(payload.messages.length, 0);

      const obsEnd = obs.events.at(-1) as PrintRunEndEvent;
      assert.equal(obsEnd.type, "run_end");
      assert.equal(obsEnd.status, "aborted");
      assert.equal(obsEnd.reason, "timeout");
      assert.equal(obsEnd.error, "timed out after 80ms");
    }

    // 2. --emit-events + --quiet suppresses stderr timeout line
    {
      const sessionFile = join(dir, "s2.json");
      const out = makeMemorySink();
      const err = makeMemorySink();

      const code = await runPrint(dir, slowCatalog, sessionFile, "hello", "test/m1", true, {
        timeoutMs: 80,
        timeoutLabel: "80ms",
        quiet: true,
        emitEvents: true,
        stdout: out.stream,
        stderr: err.stream,
      });

      assert.equal(code, 124);
      assert.equal(err.text(), "");
      const records = out
        .text()
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as PrintEvent);
      assert.equal(records[0]!.type, "run_start");
      const end = records.at(-1) as PrintRunEndEvent;
      assert.equal(end.type, "run_end");
      assert.equal(end.status, "aborted");
      assert.equal(end.reason, "timeout");
      assert.equal(end.error, "timed out after 80ms");
    }

    // 3. --emit-messages alone writes nothing to stdout on timeout
    {
      const sessionFile = join(dir, "s3.json");
      const out = makeMemorySink();
      const err = makeMemorySink();

      const code = await runPrint(dir, slowCatalog, sessionFile, "hello", "test/m1", true, {
        timeoutMs: 80,
        emitMessages: true,
        stdout: out.stream,
        stderr: err.stream,
      });

      assert.equal(code, 124);
      assert.equal(out.text(), "");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #397: wall-clock timeout sentinel is excluded from isFailoverError and does not trigger --fallback while provider timeouts still fail over", async () => {
  const timeoutErr = new RunTimeoutError(400_000, "400s");
  assert.equal(isRunTimeoutError(timeoutErr), true);
  assert.equal(isFailoverError(timeoutErr), false);
  assert.equal(
    isFailoverError(new Error("wrapped", { cause: timeoutErr })),
    false,
  );

  // Genuine provider/network timeouts stay failover-eligible
  assert.equal(
    isFailoverError(new OpenAIConnectionTimeoutError({ message: "Request timed out." })),
    true,
  );
  assert.equal(
    isFailoverError(new DOMException("request timed out", "TimeoutError")),
    true,
  );

  const dir = makeTempDir("aip-timeout-fallback-");
  try {
    // Wall-clock timeout during primary request must NOT fall over to openai
    const calledProviders: string[] = [];
    const makeSlowFactory = (): ProtocolFactory => (providerId) => ({
      cleaned: (m) => [...m],
      provider: async function* ({ signal }) {
        calledProviders.push(providerId);
        await sleepAbortable(5_000, signal);
        yield stopEnd();
      },
    });
    const slowCatalog = buildCatalog(
      BUILTIN_CATALOG,
      {
        anthropic: makeSlowFactory(),
        openai: makeSlowFactory(),
        "chat-completions": makeSlowFactory(),
      },
      { ANTHROPIC_API_KEY: "sk-ant", OPENAI_API_KEY: "sk-oai" },
    );

    const out = makeMemorySink();
    const err = makeMemorySink();
    const code = await runPrint(
      dir,
      slowCatalog,
      join(dir, "fb-timeout.json"),
      "hi",
      "anthropic",
      true,
      {
        fallbacks: ["openai"],
        timeoutMs: 80,
        timeoutLabel: "80ms",
        emitResult: true,
        stdout: out.stream,
        stderr: err.stream,
        resilient: { maxTransientRetries: 2, transientBaseDelayMs: 10 },
      },
    );
    assert.equal(code, 124);
    assert.deepEqual(calledProviders, ["anthropic"]);
    const res = JSON.parse(out.text()) as PrintResult;
    assert.equal(res.status, "aborted");
    assert.equal(res.reason, "timeout");
    assert.equal(res.primaryModel, undefined);

    // Provider connection timeout (not wall-clock) still fails over to openai
    const providerCalls: string[] = [];
    const makeFailoverFactory = (): ProtocolFactory => (providerId) => ({
      cleaned: (m) => [...m],
      provider: async function* () {
        providerCalls.push(providerId);
        if (providerId === "anthropic") {
          throw new OpenAIConnectionTimeoutError({ message: "Request timed out." });
        }
        yield textPart("served by fallback");
        yield stopEnd();
      },
    });
    const failoverCatalog = buildCatalog(
      BUILTIN_CATALOG,
      {
        anthropic: makeFailoverFactory(),
        openai: makeFailoverFactory(),
        "chat-completions": makeFailoverFactory(),
      },
      { ANTHROPIC_API_KEY: "sk-ant", OPENAI_API_KEY: "sk-oai" },
    );

    const out2 = makeMemorySink();
    const err2 = makeMemorySink();
    const code2 = await runPrint(
      dir,
      failoverCatalog,
      join(dir, "fb-ok.json"),
      "hi",
      "anthropic",
      true,
      {
        fallbacks: ["openai"],
        timeoutMs: 5_000,
        emitResult: true,
        stdout: out2.stream,
        stderr: err2.stream,
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
      },
    );
    assert.equal(code2, 0);
    assert.deepEqual(providerCalls, ["anthropic", "openai"]);
    const res2 = JSON.parse(out2.text()) as PrintResult;
    assert.equal(res2.status, "done");
    assert.equal(res2.text, "served by fallback");
    assert.ok(res2.model?.startsWith("openai/"));
    assert.ok(res2.primaryModel?.startsWith("anthropic/"));

    // A wall-clock timeout (even with a 400s label) with a pending disk-edit fallback must NOT trigger withRollback
    const rollbackFile = join(dir, "no-rollback.json");
    writeFileSync(
      rollbackFile,
      JSON.stringify([
        user(textPart("turn 1")),
        { from: "model", content: [textPart("ok 1")], end: "stop" },
      ]),
      "utf8",
    );
    const editHook = writeExecutable(
      dir,
      "edit-hook.mjs",
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const ctx = JSON.parse(readFileSync(0, "utf8"));
if (ctx.turn === 1) {
  const msgs = JSON.parse(readFileSync(ctx.sessionFile, "utf8"));
  msgs[0] = { from: "user", content: [{ type: "text", text: "edited-by-hook" }] };
  writeFileSync(ctx.sessionFile, JSON.stringify(msgs, null, 2));
}
`,
    );
    let rbTurn = 0;
    const rbCatalog = makeCatalog(async function* ({ signal }) {
      rbTurn++;
      if (rbTurn === 1) {
        yield { type: "tool_call", id: "t1", name: "noop", input: {} };
        yield stopEnd();
        return;
      }
      await sleepAbortable(5_000, signal);
      yield stopEnd();
    });
    const noopTool = {
      name: "noop",
      spec: {
        name: "noop",
        description: "noop",
        schema: { type: "object", properties: {} },
      },
      build: () => {
        throw new Error("unused");
      },
      answer: () => async (call: ToolCall) =>
        toolResult(call, [textPart("ok")]),
    };
    const rbOut = makeMemorySink();
    const rbErr = makeMemorySink();
    const rbCode = await runPrint(
      dir,
      rbCatalog,
      rollbackFile,
      "go",
      "test/m1",
      true,
      {
        tools: [noopTool],
        postTurnCmd: quoteCmd([process.execPath, editHook]),
        timeoutMs: 700,
        timeoutLabel: "400s",
        emitEvents: true,
        stdout: rbOut.stream,
        stderr: rbErr.stream,
      },
    );
    assert.equal(rbCode, 124);
    assert.equal(rbTurn, 2);
    const rbEvents = rbOut
      .text()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(
      rbEvents.some(
        (ev) => ev.type === "notice" && ev.notice.type === "transcript_reverted",
      ),
      false,
    );
    const rbEnd = rbEvents.at(-1) as PrintRunEndEvent;
    assert.equal(rbEnd.status, "aborted");
    assert.equal(rbEnd.reason, "timeout");
    assert.equal(rbEnd.error, "timed out after 400s");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── In-flight MCP tool call, aip/assess pendingApproval, & checkpoint resume ─

test("issue #397: MCP tools/call and pendingApproval(signal) aip/assess send notifications/cancelled with reason 'timed out' and leave checkpointed transcript resumable", async () => {
  const dir = makeTempDir("aip-timeout-mcp-");
  try {
    const cancelLog = join(dir, "cancels.jsonl");
    const serverScript = writeExecutable(
      dir,
      "mcp-timeout-server.mjs",
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const cancelLog = ${JSON.stringify(cancelLog)};
const timers = new Map();

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, experimental: { aipAssess: true } },
        serverInfo: { name: "timeout-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (msg.method === "notifications/cancelled") {
    appendFileSync(cancelLog, JSON.stringify(msg.params) + "\\n");
    const t = timers.get(msg.params?.requestId);
    if (t) {
      clearTimeout(t);
      timers.delete(msg.params?.requestId);
    }
    return;
  }
  if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "fast_step",
            description: "Fast step",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "slow_step",
            description: "Slow step",
            inputSchema: { type: "object", properties: { delayMs: { type: "number" } } },
          },
          {
            name: "slow_assess",
            description: "Slow assess tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "aip/assess") {
    const name = msg.params?.call?.name;
    if (name === "slow_assess") {
      const t = setTimeout(() => {
        send({ jsonrpc: "2.0", id: msg.id, result: { concern: { level: "confirm" } } });
      }, 10_000);
      timers.set(msg.id, t);
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { concern: { level: "none" } } });
    return;
  }
  if (msg.method === "tools/call") {
    const name = msg.params?.name;
    if (name === "fast_step") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: "fast-done" }] },
      });
      return;
    }
    if (name === "slow_step") {
      const delayMs = Number(msg.params?.arguments?.delayMs ?? 10_000);
      const t = setTimeout(() => {
        timers.delete(msg.id);
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text: "slow-done" }] },
        });
      }, delayMs);
      timers.set(msg.id, t);
      return;
    }
  }
});
`,
    );

    const loaded = await loadToolServers([quoteCmd([process.execPath, serverScript])], {
      cwd: dir,
      quiet: true,
    });
    try {
      // 1. Checkpointed batch: fast_step completes & checkpoints, slow_step times out
      const sessionFile = join(dir, "checkpoint.json");
      let turnCalls = 0;
      const catalog = makeCatalog(async function* () {
        turnCalls++;
        if (turnCalls === 1) {
          yield { type: "tool_call", id: "c1", name: "fast_step", input: {} };
          yield { type: "tool_call", id: "c2", name: "slow_step", input: { delayMs: 10_000 } };
          yield stopEnd();
          return;
        }
        yield textPart("resumed after checkpoint");
        yield stopEnd();
      });

      const out1 = makeMemorySink();
      const err1 = makeMemorySink();
      const code1 = await runPrint(dir, catalog, sessionFile, "run two steps", "test/m1", true, {
        tools: loaded,
        timeoutMs: 180,
        timeoutLabel: "180ms",
        emitResult: true,
        stdout: out1.stream,
        stderr: err1.stream,
      });

      assert.equal(code1, 124);
      const res1 = JSON.parse(out1.text()) as PrintResult;
      assert.equal(res1.status, "aborted");
      assert.equal(res1.reason, "timeout");
      assert.equal(res1.error, "timed out after 180ms");

      // Verify notifications/cancelled sent with reason: "timed out"
      const cancelText = await waitForFile(cancelLog);
      const cancels = cancelText
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { requestId: number; reason?: string });
      assert.ok(
        cancels.some((c) => c.reason === "timed out"),
        `expected notifications/cancelled with reason "timed out", got: ${cancelText}`,
      );

      // Transcript is valid, preserved c1 ("fast-done"), failed c2, and is resumable via prompt-less continue
      const saved = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
      assert.equal(saved.length, 3);
      assert.equal(saved[2]!.from, "tool");
      const outResume = makeMemorySink();
      const errResume = makeMemorySink();
      const codeResume = await runPrint(
        dir,
        catalog,
        sessionFile,
        undefined,
        "test/m1",
        true,
        {
          tools: loaded,
          timeoutMs: 5_000,
          emitResult: true,
          stdout: outResume.stream,
          stderr: errResume.stream,
        },
      );
      assert.equal(codeResume, 0);
      assert.equal((JSON.parse(outResume.text()) as PrintResult).text, "resumed after checkpoint");

      // 2. pendingApproval(signal) aborts slow aip/assess promptly on short timeout
      const pendingSession = join(dir, "pending-assess.json");
      const pendingCall: ToolCall = {
        type: "tool_call",
        id: "pa1",
        name: "slow_assess",
        input: {},
      };
      writeFileSync(
        pendingSession,
        JSON.stringify([
          user(textPart("prior")),
          { from: "model", content: [pendingCall], end: "stop" },
        ]),
        "utf8",
      );

      const started = Date.now();
      const outAssess = makeMemorySink();
      const errAssess = makeMemorySink();
      const codeAssess = await runPrint(
        dir,
        catalog,
        pendingSession,
        "follow-up prompt",
        "test/m1",
        false,
        {
          tools: loaded,
          timeoutMs: 120,
          timeoutLabel: "120ms",
          emitResult: true,
          stdout: outAssess.stream,
          stderr: errAssess.stream,
        },
      );
      const elapsed = Date.now() - started;
      assert.equal(codeAssess, 124);
      assert.ok(
        elapsed < 1_500,
        `expected pendingApproval(signal) to abort well under 2s assess timeout, took ${elapsed}ms`,
      );
      const assessRes = JSON.parse(outAssess.text()) as PrintResult;
      assert.equal(assessRes.status, "aborted");
      assert.equal(assessRes.reason, "timeout");
      assert.equal(assessRes.error, "timed out after 120ms");
      const allCancels = (
        await waitForFile(cancelLog, (t) => t.trim().split("\n").length >= 2)
      )
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { requestId: number; reason?: string });
      assert.equal(allCancels.length, 2);
      assert.equal(allCancels[1]!.reason, "timed out");
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Slow --post-turn hook timeout ───────────────────────────────────────────

test("issue #397: slow --post-turn hook is terminated cleanly on timeout and exits 124", async () => {
  const dir = makeTempDir("aip-timeout-post-turn-");
  try {
    const pidFile = join(dir, "hook.pid");
    const hookScript = writeExecutable(
      dir,
      "slow-hook.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setTimeout(() => {}, 30_000);
`,
    );

    const catalog = makeCatalog(async function* () {
      yield textPart("done turn");
      yield stopEnd();
    });

    const out = makeMemorySink();
    const err = makeMemorySink();
    const started = Date.now();
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "post-turn.json"),
      "hello",
      "test/m1",
      true,
      {
        postTurnCmd: quoteCmd([process.execPath, hookScript]),
        postTurnTimeoutMs: 10_000,
        timeoutMs: 180,
        timeoutLabel: "180ms",
        emitResult: true,
        stdout: out.stream,
        stderr: err.stream,
      },
    );

    const elapsed = Date.now() - started;
    assert.equal(code, 124);
    assert.ok(elapsed < 3_000, `post-turn timeout took too long: ${elapsed}ms`);
    const payload = JSON.parse(out.text()) as PrintResult;
    assert.equal(payload.status, "aborted");
    assert.equal(payload.reason, "timeout");
    assert.equal(payload.error, "timed out after 180ms");

    if (existsSync(pidFile)) {
      const hookPid = Number(readFileSync(pidFile, "utf8").trim());
      assert.equal(await waitForPidGone(hookPid, 2_000), true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── End-to-end startup timeout & non-timeout startup observer disposal ──────

test("issue #397: CLI bin.ts handles hung --tool-server startup timeout (exit 124, structured run_end, clean teardown) and disposes --observer on non-timeout startup failures", async () => {
  const dir = makeTempDir("aip-timeout-startup-");
  try {
    const mcpPidFile = join(dir, "hung-mcp.pid");
    const hungMcp = writeExecutable(
      dir,
      "hung-mcp.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(mcpPidFile)}, String(process.pid));
// Never respond to initialize
setTimeout(() => {}, 30_000);
`,
    );

    const observerLog = join(dir, "observer-events.jsonl");
    const observerClosed = join(dir, "observer-closed.txt");
    const observerScript = writeExecutable(
      dir,
      "obs.mjs",
      `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim()) appendFileSync(${JSON.stringify(observerLog)}, line + "\\n");
});
rl.on("close", () => {
  writeFileSync(${JSON.stringify(observerClosed)}, "closed");
});
`,
    );

    const env = {
      ...process.env,
      HOME: dir,
      ANTHROPIC_API_KEY: "sk-ant-test",
    };

    // 1. Startup timeout with --emit-result + --observer (brand-new session omits sessionFile)
    const res = await runCliSubprocess(
      [
        "--model",
        "anthropic",
        "--timeout",
        "200ms",
        "--emit-result",
        "--emit-messages",
        "--tool-server",
        quoteCmd([process.execPath, hungMcp]),
        "--observer",
        quoteCmd([process.execPath, observerScript]),
        "run something",
      ],
      { cwd: dir, env },
    );

    assert.equal(res.code, 124, `stderr: ${res.stderr}`);
    assert.match(res.stderr, /\[harness\] timed out after 200ms\./);

    const payload = JSON.parse(res.stdout) as PrintResult;
    assert.equal(payload.status, "aborted");
    assert.equal(payload.reason, "timeout");
    assert.equal(payload.error, "timed out after 200ms");
    assert.equal(payload.text, "");
    assert.ok(payload.model?.startsWith("anthropic/"));
    assert.equal(payload.sessionFile, undefined);
    assert.deepEqual(payload.messages, []);

    // Hung MCP server process was torn down cleanly
    if (existsSync(mcpPidFile)) {
      const mcpPid = Number(readFileSync(mcpPidFile, "utf8").trim());
      assert.equal(await waitForPidGone(mcpPid, 2_000), true);
    }

    // Observer received run_end (without run_start) and flushed/closed cleanly
    assert.equal(await waitForFile(observerClosed), "closed");
    const obsLines = readFileSync(observerLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(obsLines.length, 1);
    assert.equal(obsLines[0]!.type, "run_end");
    const obsEnd = obsLines[0] as PrintRunEndEvent;
    assert.equal(obsEnd.status, "aborted");
    assert.equal(obsEnd.reason, "timeout");
    assert.equal(obsEnd.error, "timed out after 200ms");
    assert.equal(obsEnd.sessionFile, undefined);

    // 2. Startup timeout with --emit-events + --resume existing session includes sessionFile
    const resumeFile = join(dir, "existing.json");
    writeFileSync(
      resumeFile,
      JSON.stringify([
        user(textPart("old")),
        { from: "model", content: [textPart("reply")] },
      ]),
      "utf8",
    );
    const resEv = await runCliSubprocess(
      [
        "--model",
        "anthropic",
        "--timeout",
        "200ms",
        "--emit-events",
        "--emit-messages",
        "--resume",
        resumeFile,
        "--tool-server",
        quoteCmd([process.execPath, hungMcp]),
        "follow up",
      ],
      { cwd: dir, env },
    );
    assert.equal(resEv.code, 124, `stderr: ${resEv.stderr}`);
    const evRecords = resEv.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(evRecords.length, 1);
    const evEnd = evRecords[0] as PrintRunEndEvent;
    assert.equal(evEnd.type, "run_end");
    assert.equal(evEnd.status, "aborted");
    assert.equal(evEnd.reason, "timeout");
    assert.equal(evEnd.sessionFile, resumeFile);
    assert.equal(evEnd.messages?.length, 2);

    // 3. Non-timeout MCP startup failure still disposes observer cleanly (no process.exit leak)
    const obsClosed2 = join(dir, "observer-closed-2.txt");
    const obsScript2 = writeExecutable(
      dir,
      "obs2.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("close", () => {
  writeFileSync(${JSON.stringify(obsClosed2)}, "closed");
});
`,
    );
    const crashingMcp = writeExecutable(
      dir,
      "crash-mcp.mjs",
      `#!/usr/bin/env node
process.stderr.write("boom during startup\\n");
process.exit(1);
`,
    );
    const crashRes = await runCliSubprocess(
      [
        "--model",
        "anthropic",
        "--timeout",
        "10s",
        "--tool-server",
        quoteCmd([process.execPath, crashingMcp]),
        "--observer",
        quoteCmd([process.execPath, obsScript2]),
        "hello",
      ],
      { cwd: dir, env },
    );
    assert.equal(crashRes.code, 1);
    assert.match(crashRes.stderr, /Error:/);
    assert.equal(await waitForFile(obsClosed2), "closed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Signal precedence, zero duplicate listeners, and avoiding false 124 ─────

test("issue #397: SIGINT beats timeout (exit 130, no timeout reason), shared RunDeadline adds no duplicate listeners, and fast-path completed resume handles disarmed vs already-expired deadlines", async () => {
  const dir = makeTempDir("aip-timeout-precedence-");
  try {
    // 1. Shared RunDeadline passed into runPrint adds zero duplicate process signal listeners
    const fastCatalog = makeCatalog(async function* () {
      yield textPart('{"ok":true}');
      yield stopEnd();
    });

    const beforeInt = process.listenerCount("SIGINT");
    const beforeTerm = process.listenerCount("SIGTERM");
    const beforeHup = process.listenerCount("SIGHUP");

    const sharedDeadline = createRunDeadline({
      timeoutMs: 5_000,
      timeoutLabel: "5s",
      attachSignals: true,
    });
    try {
      assert.equal(process.listenerCount("SIGINT"), beforeInt + 1);
      assert.equal(process.listenerCount("SIGTERM"), beforeTerm + 1);
      assert.equal(process.listenerCount("SIGHUP"), beforeHup + 1);

      let listenerCountDuringRun = -1;
      const inspectingCatalog = makeCatalog(async function* () {
        listenerCountDuringRun = process.listenerCount("SIGINT");
        yield textPart('{"ok":true}');
        yield stopEnd();
      });

      const out = makeMemorySink();
      const err = makeMemorySink();
      const code = await runPrint(
        dir,
        inspectingCatalog,
        join(dir, "shared-ok.json"),
        "hi",
        "test/m1",
        true,
        {
          deadline: sharedDeadline,
          shape: {
            schema: {
              type: "object",
              properties: { ok: { type: "boolean" } },
              required: ["ok"],
            },
          },
          emitResult: true,
          stdout: out.stream,
          stderr: err.stream,
        },
      );
      assert.equal(code, 0);
      assert.equal(listenerCountDuringRun, beforeInt + 1);
      const res = JSON.parse(out.text()) as PrintResult;
      assert.equal(res.status, "done");
      assert.deepEqual(res.output, { ok: true });
    } finally {
      sharedDeadline.dispose();
    }
    assert.equal(process.listenerCount("SIGINT"), beforeInt);
    assert.equal(process.listenerCount("SIGTERM"), beforeTerm);
    assert.equal(process.listenerCount("SIGHUP"), beforeHup);

    // 2. Disarming right after drainStream prevents a slow stdout flush from falsely exiting 124
    {
      const slowStdout = new PassThrough({ highWaterMark: 1 });
      const chunks: string[] = [];
      // Delay draining stdout past the 40ms timeout
      setTimeout(() => {
        slowStdout.on("data", (c: Buffer) => chunks.push(c.toString("utf8")));
      }, 120);

      const err = makeMemorySink();
      const code = await runPrint(
        dir,
        fastCatalog,
        join(dir, "slow-flush.json"),
        "hi",
        "test/m1",
        true,
        {
          timeoutMs: 40,
          timeoutLabel: "40ms",
          emitResult: true,
          stdout: slowStdout,
          stderr: err.stream,
        },
      );
      assert.equal(code, 0);
      const res = JSON.parse(chunks.join("")) as PrintResult;
      assert.equal(res.status, "done");
    }

    // 3. Fast-path completed resume: non-expired deadline disarms and exits 0;
    //    already-expired shared deadline emits timeout payload and exits 124
    const completedFile = join(dir, "completed.json");
    writeFileSync(
      completedFile,
      JSON.stringify([
        user(textPart("done?")),
        { from: "model", content: [textPart("yes")], end: "stop" },
      ]),
      "utf8",
    );
    {
      const out = makeMemorySink();
      const err = makeMemorySink();
      const code = await runPrint(
        dir,
        fastCatalog,
        completedFile,
        undefined,
        "test/m1",
        true,
        {
          timeoutMs: 5_000,
          emitResult: true,
          stdout: out.stream,
          stderr: err.stream,
        },
      );
      assert.equal(code, 0);
      const res = JSON.parse(out.text()) as PrintResult;
      assert.equal(res.status, "done");
      assert.equal(res.text, "yes");
    }
    {
      const expired = createRunDeadline({ timeoutMs: 15, timeoutLabel: "15ms" });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(expired.isTimedOut(), true);

      const out = makeMemorySink();
      const err = makeMemorySink();
      const obs = makeMemoryObserver();
      try {
        const code = await runPrint(
          dir,
          fastCatalog,
          completedFile,
          undefined,
          "test/m1",
          true,
          {
            deadline: expired,
            emitResult: true,
            observer: obs.sink,
            stdout: out.stream,
            stderr: err.stream,
          },
        );
        assert.equal(code, 124);
        const res = JSON.parse(out.text()) as PrintResult;
        assert.equal(res.status, "aborted");
        assert.equal(res.reason, "timeout");
        assert.equal(res.error, "timed out after 15ms");
        const obsEnd = obs.events.at(-1) as PrintRunEndEvent;
        assert.equal(obsEnd.status, "aborted");
        assert.equal(obsEnd.reason, "timeout");
      } finally {
        expired.dispose();
      }
    }

    // 4. SIGINT arriving before timeout wins: exit 130, no timeout reason/error
    const readyFile = join(dir, "sig-ready.txt");
    const sigOut = join(dir, "sig-result.json");
    const catalogUrl = import.meta.resolve("@ai-patterns/catalog");
    const cliUrl = new URL("../cli.ts", import.meta.url).href;
    const script = `
import { writeFileSync } from "node:fs";
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { runPrint } from ${JSON.stringify(cliUrl)};

const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  {
    anthropic: () => ({
      cleaned: (m) => m,
      provider: async function* ({ signal }) {
        writeFileSync(${JSON.stringify(readyFile)}, "ready");
        await new Promise((_, reject) => {
          const hold = setTimeout(() => {}, 60_000);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(hold);
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
    }),
  },
  {},
);
let out = "";
const code = await runPrint(
  ${JSON.stringify(dir)},
  catalog,
  ${JSON.stringify(join(dir, "sig-session.json"))},
  "wait",
  "test/m1",
  true,
  {
    timeoutMs: 30_000,
    timeoutLabel: "30s",
    emitResult: true,
    stdout: { write(c) { out += String(c); return true; } },
  },
);
writeFileSync(${JSON.stringify(sigOut)}, JSON.stringify({ code, payload: JSON.parse(out) }));
process.exit(code);
`;

    const child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    await waitForFile(readyFile);
    child.kill("SIGINT");
    const exitCode = await new Promise<number | null>((r) =>
      child.on("close", (c) => r(c)),
    );
    assert.equal(exitCode, signalExitCode("SIGINT"));
    const recorded = JSON.parse(readFileSync(sigOut, "utf8")) as {
      code: number;
      payload: PrintResult;
    };
    assert.equal(recorded.code, 130);
    assert.equal(recorded.payload.status, "aborted");
    assert.equal(recorded.payload.reason, undefined);
    assert.equal(recorded.payload.error, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
