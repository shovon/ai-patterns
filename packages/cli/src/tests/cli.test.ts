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
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  parseMessages,
  pendingToolCalls,
  textPart,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  buildCatalog,
  type ProtocolFactory,
} from "@ai-patterns/catalog";
import { CLI_VERSION, parseCliArgs, runPrint, signalExitCode } from "../cli.ts";
import { createTestShellTool } from "./test-tools.ts";

const SRC_DIR = resolve(import.meta.dirname, "..");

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

test("parseCliArgs handles --mode, -m, -C/--cwd, -c, --resume, --max-turns, --max-dollars, -q, --auto-approve/--yolo, --models-file, -V, --, and strict errors", () => {
  assert.deepEqual(
    parseCliArgs([
      "-m",
      "openai/gpt-6-astra:low",
      "-c",
      "--auto-approve",
      "--models-file",
      "/tmp/m.json",
      "check",
      "status",
    ]),
    {
      model: "openai/gpt-6-astra:low",
      noObserver: false,
      continueLast: true,
      noSession: false,
      quiet: false,
      autoApprove: true,
      modelsFile: "/tmp/m.json",
      listModels: false,
      listSessions: false,
      doctor: false,
      parts: false,
      messages: false,
      emitMessages: false,
      emitResult: false,
      emitEvents: false,
      version: false,
      help: false,
      prompt: "check status",
    },
  );
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.equal(parseCliArgs(["-V"]).version, true);
  assert.equal(parseCliArgs(["--version"]).version, true);
  assert.deepEqual(parseCliArgs(["--mode", "rpc", "--yolo", "-m", "openai"]), {
    mode: "rpc",
    model: "openai",
    noObserver: false,
    continueLast: false,
    noSession: false,
    quiet: false,
    autoApprove: true,
    listModels: false,
    listSessions: false,
    doctor: false,
    parts: false,
    messages: false,
    emitMessages: false,
    emitResult: false,
    emitEvents: false,
    version: false,
    help: false,
    prompt: "",
  });
  assert.equal(parseCliArgs(["--mode=rpc"]).mode, "rpc");
  assert.equal(parseCliArgs(["--mode", "json"]).mode, "json");

  // --flag=value, new flags, and `--` separator
  assert.deepEqual(
    parseCliArgs([
      "-q",
      "--model=gemini/gemini-4-carbon",
      "--system=Base prompt",
      "--append-system=@freehand.md",
      "--post-turn=cat >> turns.jsonl",
      "--cwd=/tmp/repo",
      "--max-turns=12",
      "--max-dollars=2.5",
      "--",
      "--not-a-flag",
      "hello",
    ]),
    {
      model: "gemini/gemini-4-carbon",
      system: "Base prompt",
      appendSystem: "@freehand.md",
      postTurn: "cat >> turns.jsonl",
      noObserver: false,
      continueLast: false,
      noSession: false,
      cwd: "/tmp/repo",
      maxTurns: 12,
      maxDollars: 2.5,
      quiet: true,
      autoApprove: false,
      listModels: false,
      listSessions: false,
      doctor: false,
      parts: false,
      messages: false,
      emitMessages: false,
      emitResult: false,
      emitEvents: false,
      version: false,
      help: false,
      prompt: "--not-a-flag hello",
    },
  );
  assert.equal(parseCliArgs(["--post-turn", "echo ok"]).postTurn, "echo ok");

  // Removed legacy flags (-p/--print and --meter*) are rejected strictly
  assert.throws(() => parseCliArgs(["-p", "hello"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["--print", "hello"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["--meter"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["--meter-format", "t={turn}"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["--meter-cmd", "echo ok"]), /Unknown option/i);

  // Strict unknown flags, missing values, and invalid numeric flags throw
  assert.throws(() => parseCliArgs(["--modle", "openai"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["-m"]), /argument/i);
  assert.throws(() => parseCliArgs(["--max-turns", "0"]), /positive integer/i);
  assert.throws(() => parseCliArgs(["--max-turns", "abc"]), /positive integer/i);
  assert.throws(() => parseCliArgs(["--max-turns", "1.5"]), /positive integer/i);
  assert.throws(() => parseCliArgs(["--max-dollars", "0"]), /positive number/i);
  assert.throws(() => parseCliArgs(["--max-dollars=-1"]), /positive number/i);
  assert.throws(() => parseCliArgs(["--max-dollars", "NaN"]), /positive number/i);
});

const runSignalSubprocessTest = async (sig: "SIGTERM" | "SIGHUP" | "SIGINT") => {
  const dir = mkdtempSync(join(tmpdir(), `aip-print-${sig}-`));
  let bashPid: number | undefined;
  let sleepPid: number | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const pidsFile = join(dir, "pids.txt");
    const sessionFile = join(dir, "transcript.json");
    const cmd = `trap '' TERM; sleep 60 & printf '%s %s\\n' "$$" "$!" > ${JSON.stringify(pidsFile)}.tmp && mv ${JSON.stringify(pidsFile)}.tmp ${JSON.stringify(pidsFile)}; wait`;

    const catalogUrl = import.meta.resolve("@ai-patterns/catalog");
    const testToolsUrl = pathToFileURL(join(SRC_DIR, "tests", "test-tools.ts")).href;
    const cliUrl = pathToFileURL(join(SRC_DIR, "cli.ts")).href;

    const script = `
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { createTestShellTool } from ${JSON.stringify(testToolsUrl)};
import { runPrint } from ${JSON.stringify(cliUrl)};

const dir = ${JSON.stringify(dir)};
const sessionFile = ${JSON.stringify(sessionFile)};
const cmd = ${JSON.stringify(cmd)};

const factory = () => ({
  cleaned: (messages) => messages,
  provider: async function* () {
    yield { type: "tool_call", id: "sig_print", name: "bash", input: { command: cmd } };
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  },
});
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  { anthropic: factory },
  {},
);

const beforeInt = process.listenerCount("SIGINT");
const beforeTerm = process.listenerCount("SIGTERM");
const beforeHup = process.listenerCount("SIGHUP");
const code = await runPrint(dir, catalog, sessionFile, "run stubborn", "test/m1", true, { tools: [createTestShellTool({ cwd: dir })] });
process.stdout.write(JSON.stringify({
  code,
  intCleaned: process.listenerCount("SIGINT") === beforeInt,
  termCleaned: process.listenerCount("SIGTERM") === beforeTerm,
  hupCleaned: process.listenerCount("SIGHUP") === beforeHup,
}) + "\\n");
process.exit(code);
`;

    child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    child.stdout?.on("data", (buf: Buffer) =>
      stdoutChunks.push(buf.toString("utf8")),
    );
    child.stderr?.on("data", (buf: Buffer) =>
      stderrChunks.push(buf.toString("utf8")),
    );

    ({ bashPid, sleepPid } = await waitForPidsFile(pidsFile));
    assert.equal(isPidAlive(bashPid), true, `${sig}: bash should be alive`);
    assert.equal(isPidAlive(sleepPid), true, `${sig}: grandchild sleep should be alive`);

    const signaledAt = Date.now();
    child.kill(sig);
    // Send a duplicate signal mid-teardown to verify it does not cut off SIGKILL escalation.
    const dupTimer = setTimeout(() => {
      if (child?.exitCode === null) child.kill(sig);
    }, 50);

    const { code, signal } = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolveExit) => {
      child!.once("close", (c, s) => resolveExit({ code: c, signal: s }));
    });
    clearTimeout(dupTimer);

    const elapsed = Date.now() - signaledAt;
    const stdout = stdoutChunks.join("").trim();
    const stderr = stderrChunks.join("");

    assert.equal(signal, null, `${sig}: expected clean handled exit, stderr=${stderr}`);
    assert.equal(
      code,
      signalExitCode(sig),
      `${sig}: expected exit code ${signalExitCode(sig)}, got ${code}, stderr=${stderr}`,
    );
    assert.ok(
      elapsed >= 850,
      `${sig}: expected teardown to await 1s SIGKILL escalation, elapsed=${elapsed}ms`,
    );

    const report = JSON.parse(stdout) as Record<string, unknown>;
    assert.equal(report.code, signalExitCode(sig));
    assert.equal(report.intCleaned, true);
    assert.equal(report.termCleaned, true);
    assert.equal(report.hupCleaned, true);

    assert.equal(isPidAlive(bashPid), false, `${sig}: bash child must be dead`);
    assert.equal(
      await waitForPidGone(sleepPid),
      true,
      `${sig}: grandchild sleep must be dead with no orphan`,
    );

    if (existsSync(sessionFile)) {
      const onDisk = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
      assert.equal(pendingToolCalls(onDisk).length, 0);
      assert.deepEqual(onDisk, []);
    }
  } finally {
    if (child && child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
    }
    for (const pid of [bashPid ? -bashPid : undefined, bashPid, sleepPid]) {
      if (!pid) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already dead
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
};

test("issue #222: signalExitCode maps SIGHUP/SIGINT/SIGTERM and one-shot mode aborts cleanly with detached process group teardown", async () => {
  assert.equal(signalExitCode("SIGHUP"), 129);
  assert.equal(signalExitCode("SIGINT"), 130);
  assert.equal(signalExitCode("SIGTERM"), 143);

  await Promise.all([
    runSignalSubprocessTest("SIGTERM"),
    runSignalSubprocessTest("SIGHUP"),
    runSignalSubprocessTest("SIGINT"),
  ]);
});

test("runPrint returns exit code 1 with actionable message when unconfigured", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-unconfigured-"));
  try {
    const factory: ProtocolFactory = (providerId, client) => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart(`${providerId}:${String(client.apiKey ?? "")}`);
        yield { type: "end", reason: "stop", usage: { input: 5, output: 5 } };
      },
    });
    const catalog = buildCatalog(
      BUILTIN_CATALOG,
      {
        anthropic: factory,
        openai: factory,
        "chat-completions": factory,
      },
      {},
    );

    let err = "";
    const failCode = await runPrint(
      dir,
      catalog,
      join(dir, "session.json"),
      "ping",
      undefined,
      false,
      {
        stdout: { write: () => true },
        stderr: {
          write: (s: string | Uint8Array) => {
            err += String(s);
            return true;
          },
        },
      },
    );
    assert.equal(failCode, 1);
    assert.match(err, /\[harness\] error:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runPrint resolves persisted pending approval before running new prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-print-persisted-"));
  try {
    const sessionFile = join(dir, "transcript.json");
    writeFileSync(
      sessionFile,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "previous prompt" }] },
        {
          from: "model",
          content: [
            {
              type: "tool_call",
              id: "c_persisted_print",
              name: "bash",
              input: { command: "touch should-not-exist.txt" },
            },
          ],
          end: "stop",
        },
      ]),
    );

    const seenUserPrompts: string[] = [];
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* ({ messages }) {
        const last = messages.at(-1);
        if (last?.from === "user") {
          const txt = last.content
            .filter((p): p is { type: "text"; text: string } => p.type === "text")
            .map((p) => p.text)
            .join("");
          seenUserPrompts.push(txt);
        }
        yield textPart("ok");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: factory },
      {},
    );

    const code = await runPrint(
      dir,
      catalog,
      sessionFile,
      "follow-up prompt",
      "test/m1",
      false,
      {
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: () => true },
        stderr: { write: () => true },
      },
    );
    assert.equal(code, 0);
    assert.equal(existsSync(join(dir, "should-not-exist.txt")), false);
    assert.deepEqual(seenUserPrompts, ["follow-up prompt"]);
    const saved = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
    assert.equal(pendingToolCalls(saved).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI handles --version, empty args, unknown/removed flags, --resume missing file, -c/--resume conflict, and invalid --cwd", async () => {
  const binPath = resolve(import.meta.dirname, "..", "bin.ts");
  const runCli = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((res) => {
      const child = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", binPath, ...args],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => {
        stdout += c.toString("utf8");
      });
      child.stderr.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
      });
      child.on("close", (code) => res({ code, stdout, stderr }));
    });

  const ver = await runCli(["--version"]);
  assert.equal(ver.code, 0);
  assert.equal(ver.stdout.trim(), CLI_VERSION);

  const empty = await runCli([]);
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /prompt argument or piped stdin is required/i);

  const removedPrint = await runCli(["-p", "hi"]);
  assert.equal(removedPrint.code, 1);
  assert.match(removedPrint.stderr, /Unknown option/i);

  const unknown = await runCli(["--modle", "openai"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown option/i);

  const dir = mkdtempSync(join(tmpdir(), "aip-cli-flags-"));
  try {
    const missingResume = join(dir, "does-not-exist.json");
    const badResume = await runCli(["--resume", missingResume, "hi"]);
    assert.equal(badResume.code, 1);
    assert.match(badResume.stderr, /session file not found/i);
    assert.equal(existsSync(missingResume), false);

    const conflict = await runCli(["-c", "--resume", missingResume]);
    assert.equal(conflict.code, 1);
    assert.match(conflict.stderr, /cannot be combined/i);

    const badCwd = await runCli(["--cwd", join(dir, "no-such-dir"), "hi"]);
    assert.equal(badCwd.code, 1);
    assert.match(badCwd.stderr, /not an existing directory/i);

    const emptyPostTurn = await runCli(["--post-turn", "   ", "hi"]);
    assert.equal(emptyPostTurn.code, 1);
    assert.match(emptyPostTurn.stderr, /non-empty/i);

    const legacyMeter = await runCli(["--meter", "hi"]);
    assert.equal(legacyMeter.code, 1);
    assert.match(legacyMeter.stderr, /Unknown option/i);

    const missingPromptFile = await runCli([
      "--append-system",
      `@${join(dir, "no-such-prompt.md")}`,
      "hi",
    ]);
    assert.equal(missingPromptFile.code, 1);
    assert.match(missingPromptFile.stderr, /prompt file not found/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runPrint supports --quiet and enforces --max-turns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-print-quiet-"));
  try {
    let calls = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        calls++;
        if (calls === 1) {
          yield {
            type: "reasoning",
            text: "thinking silently",
          };
          yield textPart("clean answer");
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        yield {
          type: "tool_call",
          id: `c_${calls}`,
          name: "bash",
          input: { command: "pwd" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: factory },
      {},
    );

    let out = "";
    let err = "";
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "t1.json"),
      "hello",
      "test/m1",
      false,
      {
        quiet: true,
        stdout: { write: (s: string | Uint8Array) => { out += String(s); return true; } },
        stderr: { write: (s: string | Uint8Array) => { err += String(s); return true; } },
      },
    );
    assert.equal(code, 0);
    assert.equal(out, "clean answer\n");
    assert.equal(err, "");

    let err2 = "";
    const failCode = await runPrint(
      dir,
      catalog,
      join(dir, "t2.json"),
      "loop",
      "test/m1",
      false,
      {
        quiet: true,
        maxTurns: 1,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: () => true },
        stderr: { write: (s: string | Uint8Array) => { err2 += String(s); return true; } },
      },
    );
    assert.equal(failCode, 1);
    assert.match(err2, /maxTurns \(1\) reached/i);

    let toolCalls = 0;
    const toolFailFactory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        toolCalls++;
        if (toolCalls === 1) {
          yield {
            type: "tool_call",
            id: "c_ok_quiet",
            name: "bash",
            input: { command: "pwd" },
          } satisfies ToolCall;
          yield {
            type: "tool_call",
            id: "c_fail_quiet",
            name: "bash",
            input: { command: "cat missing-file.txt" },
          } satisfies ToolCall;
          yield {
            type: "tool_call",
            id: "c_deny_quiet",
            name: "bash",
            input: { command: "touch should-not-run.txt" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        yield textPart("recovered answer");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const toolFailCatalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: toolFailFactory },
      {},
    );

    let out3 = "";
    let err3 = "";
    const code3 = await runPrint(
      dir,
      toolFailCatalog,
      join(dir, "t3.json"),
      "check tools",
      "test/m1",
      false,
      {
        quiet: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: { write: (s: string | Uint8Array) => { out3 += String(s); return true; } },
        stderr: { write: (s: string | Uint8Array) => { err3 += String(s); return true; } },
      },
    );
    assert.equal(code3, 0);
    assert.equal(out3, "recovered answer\n");
    assert.ok(!err3.includes("$ pwd"), "successful tool stays silent in quiet mode");
    assert.ok(err3.includes("$ cat missing-file.txt"), "failed tool label shown in quiet mode");
    assert.match(err3, /\[bash error/i);
    assert.ok(err3.includes("$ touch should-not-run.txt"), "denied tool label shown in quiet mode");
    assert.match(err3, /\[bash denied\]/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #367 & #377: runPrint surfaces post_turn_error/revert/exit 2 under --quiet and defaults to tools: []", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-print-post-turn-"));
  try {
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart("clean answer");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: factory },
      {},
    );

    const capture = () => {
      let out = "";
      let err = "";
      return {
        stdout: { write: (s: string) => ((out += s), true) },
        stderr: { write: (s: string) => ((err += s), true) },
        getOut: () => out,
        getErr: () => err,
      };
    };

    const failCap = capture();
    const failCode = await runPrint(
      dir,
      catalog,
      join(dir, "fail.json"),
      "hello",
      "test/m1",
      false,
      {
        quiet: true,
        postTurnCmd: 'echo "hook broken" >&2; exit 1',
        stdout: failCap.stdout,
        stderr: failCap.stderr,
      },
    );
    assert.equal(failCode, 0);
    assert.equal(failCap.getOut().trim(), "clean answer");
    assert.match(failCap.getErr(), /\[harness\] post-turn hook exited 1: hook broken/);

    const revertCap = capture();
    const revertCode = await runPrint(
      dir,
      catalog,
      join(dir, "revert.json"),
      "hello",
      "test/m1",
      false,
      {
        quiet: true,
        postTurnCmd: 'printf "corrupt" > "$AIP_SESSION_FILE"',
        stdout: revertCap.stdout,
        stderr: revertCap.stderr,
      },
    );
    assert.equal(revertCode, 0);
    assert.equal(revertCap.getOut().trim(), "clean answer");
    assert.match(revertCap.getErr(), /\[harness\] transcript edit reverted:/);

    const stopFile = join(dir, "stop.json");
    const stopCap = capture();
    const stopCode = await runPrint(
      dir,
      catalog,
      stopFile,
      "hello",
      "test/m1",
      false,
      {
        quiet: true,
        postTurnCmd: 'echo "ci gate failed" >&2; exit 2',
        stdout: stopCap.stdout,
        stderr: stopCap.stderr,
      },
    );
    assert.equal(stopCode, 1);
    assert.equal(stopCap.getOut().trim(), "clean answer");
    assert.match(stopCap.getErr(), /\[harness\] error: ci gate failed/);
    const saved = parseMessages(JSON.parse(readFileSync(stopFile, "utf8")));
    assert.equal(saved.length, 2, "committed final turn must be preserved after exit 2");

    // Issue #377: programmatic runPrint() with omitted options.tools advertises tools: []
    let seenTools: readonly unknown[] | undefined;
    let seenSystem: string | undefined;
    const noToolsFactory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* ({ tools, system }) {
        seenTools = tools;
        seenSystem = system?.map((p) => p.text).join("\n");
        yield textPart("no tools ok");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const noToolsCatalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: noToolsFactory },
      {},
    );
    const noToolsCap = capture();
    const noToolsCode = await runPrint(
      dir,
      noToolsCatalog,
      join(dir, "no-tools.json"),
      "just answer",
      "test/m1",
      true,
      {
        quiet: true,
        stdout: noToolsCap.stdout,
        stderr: noToolsCap.stderr,
      },
    );
    assert.equal(noToolsCode, 0);
    assert.deepEqual(seenTools, []);
    assert.equal(seenSystem, `Working directory: ${resolve(dir)}.`);
    assert.equal(noToolsCap.getOut().trim(), "no tools ok");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
