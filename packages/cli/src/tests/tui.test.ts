import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  isText,
  parseMessages,
  pendingToolCalls,
  textPart,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  stripTerminalSequences,
  visibleWidth,
  type Terminal,
} from "@earendil-works/pi-tui";
import { BUILTIN_CATALOG, buildCatalog, type ProtocolFactory } from "@ai-patterns/catalog";
import { createTestShellTool } from "./test-tools.ts";
import { CLI_VERSION, parseCliArgs, runPrint, signalExitCode } from "../cli.ts";
import { diskSession, INJECTED_FOOTER_DETAILS } from "../session.ts";
import {
  createEphemeralSessionFile,
  loadAuthStore,
  loadSettings,
  newSessionFile,
  resolveXdgPaths,
  sessionsDirForCwd,
} from "../store.ts";
import { extractToolResultOutput, startTui } from "../tui.ts";
import {
  SearchablePicker,
  SecretInput,
  StatusBar,
  ThinkingBlock,
  ToolCard,
  createApiKeyWidget,
  createApprovalWidget,
  sanitizeBashText,
  type StatusSnapshot,
} from "../tui-components.ts";

test("sanitizeBashText strips ANSI escapes and collapses carriage-return progress bars", () => {
  const raw = "\u001B[31m10%\r50%\r\u001B[32m100% done\u001B[0m\r\nnext\u0007line";
  assert.equal(sanitizeBashText(raw), "100% done\nnextline");
});

test("ToolCard streams bounded tail, collapses on finish, expands on toggle, and badges danger concerns", () => {
  const card = new ToolCard("c1", "npm test");
  for (let i = 1; i <= 15; i++) {
    card.append(`test line ${i}\n`);
  }

  // While running: capped at 10 tail lines + header + hidden notice
  const runningLines = card.render(80).map(stripTerminalSequences);
  assert.ok(runningLines[0]!.includes("$ npm test"));
  assert.ok(runningLines.some((l) => l.includes("earlier lines")));
  assert.ok(runningLines.some((l) => l.includes("test line 15")));
  assert.ok(!runningLines.some((l) => l.includes("test line 1\b")));

  // After finish: collapsed to 4 tail lines
  card.finish(true, 1200);
  const collapsed = card.render(80).map(stripTerminalSequences);
  assert.ok(collapsed[0]!.includes("✓"));
  assert.ok(collapsed[0]!.includes("1.2s"));
  assert.ok(collapsed.some((l) => l.includes("test line 12")));
  assert.ok(!collapsed.some((l) => l.includes("test line 11")));

  // Expanded: shows all 15 lines
  assert.equal(card.toggleExpanded(), true);
  const expanded = card.render(80).map(stripTerminalSequences);
  assert.ok(expanded.some((l) => l.includes("test line 1")));
  assert.ok(expanded.some((l) => l.includes("test line 15")));

  // Resumed finish without elapsedMs omits duration suffix
  const resumedCard = new ToolCard("c2", "git status");
  resumedCard.append("On branch main\n");
  resumedCard.finish(true);
  const resumedLines = resumedCard.render(80).map(stripTerminalSequences);
  assert.equal(resumedLines[0], "✓ $ git status");
  assert.ok(resumedLines.some((l) => l.includes("On branch main")));

  // Danger concern shows warning badge even when executed (e.g. under auto-approve)
  const dangerCard = new ToolCard("c3", "cat .env", "$", {
    level: "danger",
    reason: "references sensitive path",
  });
  dangerCard.finish(true, 100);
  const dangerLines = dangerCard.render(80).map(stripTerminalSequences);
  assert.ok(dangerLines[0]!.includes("⚠"));
  assert.ok(dangerLines[0]!.includes("$ cat .env"));
});

test("issue #238: ToolCard.deny renders visible denied badge, command, and reason", () => {
  const card = new ToolCard("c_deny", "rm -rf /tmp/demo");
  card.deny("user denied command: no file deletes");
  const lines = card.render(80).map(stripTerminalSequences);
  assert.ok(lines[0]!.includes("⊘"));
  assert.ok(lines[0]!.includes("$ rm -rf /tmp/demo"));
  assert.ok(lines[0]!.includes("(denied)"));
  assert.ok(
    lines.some((l) => l.includes("user denied command: no file deletes")),
  );
  for (const rawLine of card.render(40)) {
    assert.ok(visibleWidth(rawLine) <= 40);
  }
});

test("issue #369: createApprovalWidget renders danger heading, reason, preview, and scope label", () => {
  const { root } = createApprovalWidget(
    "$ cat .env",
    () => {},
    () => {},
    {
      heading: "High-risk bash call — allow?",
      assessment: {
        presentation: {
          prefix: "$",
          detail: "cat .env",
          label: "$ cat .env",
          preview: "reads secret values",
        },
        concern: {
          level: "danger",
          reason: "references sensitive path",
        },
        scope: {
          key: "bash:cat .env",
          label: "Allow `cat .env` (this session)",
        },
      },
    },
  );
  const rendered = root.render(100).map(stripTerminalSequences).join("\n");
  assert.match(rendered, /⚠ High-risk bash call — allow\?/);
  assert.match(rendered, /Reason: references sensitive path/);
  assert.match(rendered, /reads secret values/);
  assert.match(rendered, /Allow `cat \.env` \(this session\)/);
});

test("ThinkingBlock renders collapsed preview and expands cleanly", () => {
  const tb = new ThinkingBlock();
  assert.deepEqual(tb.render(80), []);
  tb.append("Step 1: check files.\nStep 2: run tests.");
  const collapsed = tb.render(80).map(stripTerminalSequences);
  assert.equal(collapsed.length, 1);
  assert.match(collapsed[0]!, /▸ Thinking/);

  tb.toggleExpanded();
  const expanded = tb.render(80).map(stripTerminalSequences);
  assert.ok(expanded.length >= 3);
  assert.match(expanded[0]!, /▾ Thinking/);
});

test("StatusBar stays within viewport width and surfaces model, ctx %, cache %, spend, autoApprove, queue, and git branch", () => {
  const snap: StatusSnapshot = {
    modelId: "anthropic/claude-opus-5-5:high",
    contextWindow: 200_000,
    stats: {
      turn: 3,
      context: 42_000,
      in: 100_000,
      cached: 68_000,
      out: 2_500,
      dollars: 0.123,
      elapsedMs: 12_000,
    },
    autoApprove: true,
    queuedCount: 1,
    busy: false,
  };

  const bar = new StatusBar(snap, "ai-agent-library", "main");
  const lines = bar.render(120);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 120);
  }
  const plain = stripTerminalSequences(lines[0]!);
  assert.match(plain, /anthropic\/claude-opus-5-5:high/);
  assert.match(plain, /ctx 42\.0k\/200k \(21%\)/);
  assert.match(plain, /cache 68%/);
  assert.match(plain, /\$0\.123/);
  assert.match(plain, /AUTO/);
  assert.match(plain, /queued:1/);
  assert.match(plain, /ai-agent-library \(main\)/);

  // Narrow terminal still respects width cleanly
  for (const line of bar.render(50)) {
    assert.ok(visibleWidth(line) <= 50);
  }
});

test("parseCliArgs handles --mode, -p, -m, -C/--cwd, -c, --resume, --max-turns, --max-dollars, -q, --auto-approve/--yolo, --models-file, -V, --, and strict errors", () => {
  assert.deepEqual(
    parseCliArgs([
      "-p",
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
      print: true,
      model: "openai/gpt-6-astra:low",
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
    print: false,
    model: "openai",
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

  // --flag=value, new flags, combined shorts, and `--` separator
  assert.deepEqual(
    parseCliArgs([
      "-pq",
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
      print: true,
      model: "gemini/gemini-4-carbon",
      system: "Base prompt",
      appendSystem: "@freehand.md",
      postTurn: "cat >> turns.jsonl",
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

  // Removed legacy meter flags are rejected strictly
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

const createFakeTerminal = () => {
  let onInput: ((data: string) => void) | undefined;
  let stopCount = 0;
  let stoppedAt: number | undefined;
  let output = "";
  const terminal: Terminal = {
    start(inputHandler) {
      onInput = inputHandler;
    },
    stop() {
      stopCount++;
      stoppedAt ??= Date.now();
    },
    drainInput: async () => {},
    write: (data: string) => {
      output += data;
    },
    get columns() {
      return 100;
    },
    get rows() {
      return 30;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
  return {
    terminal,
    sendInput: (data: string) => {
      onInput?.(data);
    },
    getOutput: () => stripTerminalSequences(output),
    get stopCount() {
      return stopCount;
    },
    get stoppedAt() {
      return stoppedAt;
    },
  };
};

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

const makeStubbornCatalog = (pidsFile: string) => {
  const cmd = `trap '' TERM; sleep 60 & printf '%s %s\\n' "$$" "$!" > ${JSON.stringify(pidsFile)}.tmp && mv ${JSON.stringify(pidsFile)}.tmp ${JSON.stringify(pidsFile)}; wait`;
  const factory: ProtocolFactory = () => ({
    cleaned: (messages) => messages,
    provider: async function* () {
      const call: ToolCall = {
        type: "tool_call",
        id: "stubborn_tui",
        name: "bash",
        input: { command: cmd },
      };
      yield call;
      yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
    },
  });
  return buildCatalog(
    {
      default: "test/m1",
      providers: {
        test: { api: "anthropic", models: [{ id: "m1" }] },
      },
    },
    { anthropic: factory },
    {},
  );
};

test("issue #221: startTui awaits thread disposal on /quit and Ctrl+D with SIGTERM-trapping bash, and shutdown is idempotent", async () => {
  for (const mode of ["quit", "ctrl-d"] as const) {
    const dir = mkdtempSync(join(tmpdir(), `freehand-tui-shutdown-${mode}-`));
    let bashPid: number | undefined;
    let sleepPid: number | undefined;
    try {
      const xdgPaths = resolveXdgPaths(
        {
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
        },
        dir,
      );
      const sessionFile = newSessionFile(dir, xdgPaths);
      const pidsFile = join(dir, "pids.txt");
      const catalog = makeStubbornCatalog(pidsFile);
      const fake = createFakeTerminal();

      const tuiPromise = startTui(
        dir,
        catalog,
        xdgPaths,
        sessionFile,
        "test/m1",
        true,
        "run stubborn command",
        [],
        fake.terminal,
        { tools: [createTestShellTool({ cwd: dir })] },
      );

      ({ bashPid, sleepPid } = await waitForPidsFile(pidsFile));
      assert.equal(isPidAlive(bashPid), true);
      assert.equal(isPidAlive(sleepPid), true);

      const shutdownAt = Date.now();
      if (mode === "quit") {
        for (const ch of "/quit") fake.sendInput(ch);
        // Submit /quit (twice in case slash autocomplete consumes the first Enter)
        fake.sendInput("\r");
        fake.sendInput("\r");
        // Trigger a duplicate shutdown via Ctrl+D while disposal is in flight
        fake.sendInput("\x04");
      } else {
        // Queue a second prompt before Ctrl+D to verify disposal rejects queued sends without unhandledRejection
        for (const ch of "queued while busy") fake.sendInput(ch);
        fake.sendInput("\r");
        // Trigger Ctrl+D twice rapidly to verify shutdown idempotency
        fake.sendInput("\x04");
        fake.sendInput("\x04");
      }

      // Terminal restored immediately (once) before the 1s SIGKILL escalation completes
      assert.equal(fake.stopCount, 1);
      assert.ok(
        fake.stoppedAt !== undefined && fake.stoppedAt - shutdownAt < 500,
      );

      await tuiPromise;
      const elapsed = Date.now() - shutdownAt;

      assert.equal(fake.stopCount, 1, "shutdown() must be idempotent");
      assert.ok(
        elapsed >= 850,
        `startTui(${mode}) must await 1s SIGKILL escalation, elapsed=${elapsed}ms`,
      );
      assert.equal(isPidAlive(bashPid), false);
      assert.equal(await waitForPidGone(sleepPid), true);

      if (existsSync(sessionFile)) {
        const onDisk = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
        assert.equal(pendingToolCalls(onDisk).length, 0);
        assert.deepEqual(onDisk, []);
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
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("issue #221: startTui exits cleanly on double Ctrl+C and ignores extra shutdown triggers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-ctrlc-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart("ok");
        yield { type: "end", reason: "stop", usage: { input: 1, output: 1 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: {
          test: { api: "anthropic", models: [{ id: "m1" }] },
        },
      },
      { anthropic: factory },
      {},
    );
    const fake = createFakeTerminal();

    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      "test/m1",
      false,
      undefined,
      [],
      fake.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    // Let startTui finish initial async setup (`await thread.messages()` -> `tui.start()`)
    await new Promise((r) => setTimeout(r, 20));

    // Double Ctrl+C exits; a third Ctrl+C and Ctrl+D must be idempotent no-ops
    fake.sendInput("\x03");
    fake.sendInput("\x03");
    fake.sendInput("\x03");
    fake.sendInput("\x04");

    await tuiPromise;
    assert.equal(fake.stopCount, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #222: signalExitCode maps SIGHUP/SIGINT/SIGTERM and startTui cleans up signal listeners on normal exit", async () => {
  assert.equal(signalExitCode("SIGHUP"), 129);
  assert.equal(signalExitCode("SIGINT"), 130);
  assert.equal(signalExitCode("SIGTERM"), 143);

  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-sig-cleanup-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart("ok");
        yield { type: "end", reason: "stop", usage: { input: 1, output: 1 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: {
          test: { api: "anthropic", models: [{ id: "m1" }] },
        },
      },
      { anthropic: factory },
      {},
    );
    const fake = createFakeTerminal();
    const sigtermBefore = process.listenerCount("SIGTERM");
    const sighupBefore = process.listenerCount("SIGHUP");

    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      "test/m1",
      false,
      undefined,
      [],
      fake.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(process.listenerCount("SIGTERM"), sigtermBefore + 1);
    assert.equal(process.listenerCount("SIGHUP"), sighupBefore + 1);

    fake.sendInput("\x04");
    const exitSignal = await tuiPromise;

    assert.equal(exitSignal, undefined);
    assert.equal(fake.stopCount, 1);
    assert.equal(process.listenerCount("SIGTERM"), sigtermBefore);
    assert.equal(process.listenerCount("SIGHUP"), sighupBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SRC_DIR = resolve(import.meta.dirname, "..");

const runSignalSubprocessTest = async (
  mode: "tui" | "print",
  sig: "SIGTERM" | "SIGHUP" | "SIGINT",
) => {
  const dir = mkdtempSync(join(tmpdir(), `freehand-${mode}-${sig}-`));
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
    const storeUrl = pathToFileURL(join(SRC_DIR, "store.ts")).href;
    const tuiUrl = pathToFileURL(join(SRC_DIR, "tui.ts")).href;

    const script =
      mode === "tui"
        ? `
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { createTestShellTool } from ${JSON.stringify(testToolsUrl)};
import { signalExitCode } from ${JSON.stringify(cliUrl)};
import { resolveXdgPaths } from ${JSON.stringify(storeUrl)};
import { startTui } from ${JSON.stringify(tuiUrl)};

const dir = ${JSON.stringify(dir)};
const sessionFile = ${JSON.stringify(sessionFile)};
const cmd = ${JSON.stringify(cmd)};

const factory = () => ({
  cleaned: (messages) => messages,
  provider: async function* () {
    yield { type: "tool_call", id: "sig_tui", name: "bash", input: { command: cmd } };
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  },
});
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  { anthropic: factory },
  {},
);
const xdgPaths = resolveXdgPaths({ XDG_CONFIG_HOME: dir + "/config", XDG_DATA_HOME: dir + "/data" }, dir);
let stopCount = 0;
const terminal = {
  start() {},
  stop() { stopCount++; },
  drainInput: async () => {},
  write: () => {},
  get columns() { return 100; },
  get rows() { return 30; },
  get kittyProtocolActive() { return false; },
  moveBy: () => {},
  hideCursor: () => {},
  showCursor: () => {},
  clearLine: () => {},
  clearFromCursor: () => {},
  clearScreen: () => {},
  setTitle: () => {},
  setProgress: () => {},
  setProgramStatus: () => {},
};

const beforeTerm = process.listenerCount("SIGTERM");
const beforeHup = process.listenerCount("SIGHUP");
const exitSig = await startTui(dir, catalog, xdgPaths, sessionFile, "test/m1", true, "run stubborn", [], terminal, { tools: [createTestShellTool({ cwd: dir })] });
process.stdout.write(JSON.stringify({
  exitSig,
  stopCount,
  termCleaned: process.listenerCount("SIGTERM") === beforeTerm,
  hupCleaned: process.listenerCount("SIGHUP") === beforeHup,
}) + "\\n");
process.exit(exitSig ? signalExitCode(exitSig) : 0);
`
        : `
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
    assert.equal(isPidAlive(bashPid), true, `${mode}/${sig}: bash should be alive`);
    assert.equal(isPidAlive(sleepPid), true, `${mode}/${sig}: grandchild sleep should be alive`);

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

    assert.equal(signal, null, `${mode}/${sig}: expected clean handled exit, stderr=${stderr}`);
    assert.equal(
      code,
      signalExitCode(sig),
      `${mode}/${sig}: expected exit code ${signalExitCode(sig)}, got ${code}, stderr=${stderr}`,
    );
    assert.ok(
      elapsed >= 850,
      `${mode}/${sig}: expected teardown to await 1s SIGKILL escalation, elapsed=${elapsed}ms`,
    );

    const report = JSON.parse(stdout) as Record<string, unknown>;
    if (mode === "tui") {
      assert.equal(report.exitSig, sig);
      assert.equal(report.stopCount, 1);
      assert.equal(report.termCleaned, true);
      assert.equal(report.hupCleaned, true);
    } else {
      assert.equal(report.code, signalExitCode(sig));
      assert.equal(report.intCleaned, true);
      assert.equal(report.termCleaned, true);
      assert.equal(report.hupCleaned, true);
    }

    assert.equal(isPidAlive(bashPid), false, `${mode}/${sig}: bash child must be dead`);
    assert.equal(
      await waitForPidGone(sleepPid),
      true,
      `${mode}/${sig}: grandchild sleep must be dead with no orphan`,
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

test("issue #222: startTui handles SIGTERM and SIGHUP, stops terminal, tears down detached bash process group, and exits with signal status", async () => {
  await Promise.all([
    runSignalSubprocessTest("tui", "SIGTERM"),
    runSignalSubprocessTest("tui", "SIGHUP"),
  ]);
});

test("issue #222: headless -p / --print mode aborts on SIGTERM, SIGHUP, and SIGINT and tears down detached bash process group cleanly", async () => {
  await Promise.all([
    runSignalSubprocessTest("print", "SIGTERM"),
    runSignalSubprocessTest("print", "SIGHUP"),
    runSignalSubprocessTest("print", "SIGINT"),
  ]);
});

test("issue #331: StatusBar renders unconfigured empty-model state cleanly", () => {
  const bar = new StatusBar(
    {
      stats: {
        turn: 0,
        context: 0,
        in: 0,
        cached: 0,
        out: 0,
        dollars: 0,
        elapsedMs: 0,
      },
      autoApprove: false,
      queuedCount: 0,
      busy: false,
    },
    "my-repo",
    "main",
  );
  const lines = bar.render(100);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 100);
  }
  const plain0 = stripTerminalSequences(lines[0]!);
  const plain1 = stripTerminalSequences(lines[1]!);
  assert.match(plain0, /no model/);
  assert.match(plain0, /\/model/);
  assert.match(plain1, /\/model/);
  assert.match(plain1, /Ctrl\+L/);
});

test("issue #331: SearchablePicker fuzzy-filters items, navigates, selects, and cancels", () => {
  let selected: string | undefined;
  let cancelled = false;
  const picker = new SearchablePicker(
    "Pick a model",
    [
      { value: "anthropic/claude-opus-5-5", label: "anthropic/claude-opus-5-5", description: "Claude Opus" },
      { value: "openai/gpt-6-astra", label: "openai/gpt-6-astra", description: "GPT-6 Astra" },
      { value: "gemini/gemini-4-carbon", label: "gemini/gemini-4-carbon", description: "Gemini 4 Carbon" },
    ],
    (item) => {
      selected = item.value;
    },
    () => {
      cancelled = true;
    },
  );
  picker.focused = true;

  // Type "carb" -> narrows to Gemini 4 Carbon
  for (const ch of "carb") picker.handleInput(ch);
  assert.equal(picker.getFilteredItems().length, 1);
  assert.equal(picker.getFilteredItems()[0]!.value, "gemini/gemini-4-carbon");

  // Confirm with Enter
  picker.handleInput("\r");
  assert.equal(selected, "gemini/gemini-4-carbon");
  assert.equal(cancelled, false);

  // Non-matching query renders empty state, Esc cancels
  for (const ch of "zzzz") picker.handleInput(ch);
  assert.equal(picker.getFilteredItems().length, 0);
  const rendered = picker.render(80).map(stripTerminalSequences).join("\n");
  assert.match(rendered, /No matching items/);
  picker.handleInput("\x1b");
  assert.equal(cancelled, true);
});

test("issue #331: SecretInput masks API key output and createApiKeyWidget rejects empty keys", () => {
  let submitted: string | undefined;
  const { root, input } = createApiKeyWidget({
    title: "API key for OpenAI",
    onSubmit: (key) => {
      submitted = key;
    },
    onCancel: () => {},
  });
  input.focused = true;

  // Empty submit shows validation warning instead of submitting
  input.handleInput("\r");
  assert.equal(submitted, undefined);
  const warnText = root.render(80).map(stripTerminalSequences).join("\n");
  assert.match(warnText, /cannot be empty/i);

  // Typing secret key never renders plaintext characters
  const secret = "  sk-super-secret-12345  ";
  for (const ch of secret) input.handleInput(ch);
  const masked = input.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(!masked.includes("sk-super-secret"));
  assert.ok(masked.includes("•"));

  input.handleInput("\r");
  assert.equal(submitted, "sk-super-secret-12345");
});

test("issue #331: startTui boots cleanly with zero keys, onboards inline via Ctrl+L -> /model key prompt, persists auth.json + settings.json, and sends prompt without restarting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-onboard-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const calls: { providerId: string; apiKey: string; model: string }[] = [];
    const factory: ProtocolFactory = (providerId, client) => ({
      cleaned: (messages) => messages,
      provider: async function* ({ settings }) {
        calls.push({
          providerId,
          apiKey: String(client.apiKey ?? ""),
          model: String(settings.model ?? ""),
        });
        yield textPart("hello from onboarded model");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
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
    const fake = createFakeTerminal();

    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      undefined,
      false,
      undefined,
      [],
      fake.terminal,
    );

    await new Promise((r) => setTimeout(r, 30));

    // Boots cleanly into empty chat with /model banner (no crash, no auto-opened modal)
    const initialOut = fake.getOutput();
    assert.match(initialOut, /No model configured yet/i);
    assert.match(initialOut, /\/model/);

    // Trying to send a prompt before configuring blocks cleanly without calling any provider
    for (const ch of "hello before login") fake.sendInput(ch);
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.length, 0);

    // Open searchable /model picker via Ctrl+L, filter to "gpt-6", hit Enter -> inline API key prompt
    fake.sendInput("\x0c"); // Ctrl+L
    for (const ch of "gpt-6") fake.sendInput(ch);
    fake.sendInput("\r");

    // Enter API key and press Enter
    for (const ch of "sk-live-onboard-key") fake.sendInput(ch);
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 20));

    // Verify auth.json (0600) and settings.json persisted
    assert.equal(statSync(xdgPaths.authFile).mode & 0o777, 0o600);
    assert.deepEqual(loadAuthStore(xdgPaths.authFile).store, {
      openai: { type: "api_key", key: "sk-live-onboard-key" },
    });
    assert.deepEqual(loadSettings(xdgPaths.settingsFile).settings, {
      defaultModel: "openai/gpt-6-astra",
    });

    // Rendered terminal output must never leak the plaintext secret key
    assert.ok(!fake.getOutput().includes("sk-live-onboard-key"));

    // Send a real prompt right away without restarting
    for (const ch of "say hi") fake.sendInput(ch);
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      providerId: "openai",
      apiKey: "sk-live-onboard-key",
      model: "gpt-6-astra",
    });

    // /logout openai clears auth.json and drops back cleanly to unconfigured state
    for (const ch of "/logout openai") fake.sendInput(ch);
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(loadAuthStore(xdgPaths.authFile).store, {});
    assert.equal(catalog.pickAvailableDefault(), undefined);

    // Exit cleanly
    fake.sendInput("\x04");
    await tuiPromise;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #331: /login <provider> auto-activates default model when none active, and runPrint returns exit code 1 with actionable message when unconfigured", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-login-print-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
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

    // Headless print mode fails fast with exit code 1 (no uncaught exception)
    const failCode = await runPrint(dir, catalog, sessionFile, "ping");
    assert.equal(failCode, 1);

    // Run TUI and authenticate via `/login gemini`
    const fake = createFakeTerminal();
    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      undefined,
      false,
      undefined,
      [],
      fake.terminal,
    );
    await new Promise((r) => setTimeout(r, 20));

    for (const ch of "/login gemini") fake.sendInput(ch);
    fake.sendInput("\r");
    for (const ch of "gem-key-999") fake.sendInput(ch);
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(loadAuthStore(xdgPaths.authFile).store, {
      gemini: { type: "api_key", key: "gem-key-999" },
    });
    assert.deepEqual(loadSettings(xdgPaths.settingsFile).settings, {
      defaultModel: "gemini/gemini-4-carbon",
    });

    fake.sendInput("\x04");
    await tuiPromise;

    // Now runPrint picks up the authenticated catalog cleanly
    const okCode = await runPrint(
      dir,
      catalog,
      newSessionFile(dir, xdgPaths),
      "ping",
    );
    assert.equal(okCode, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startTui handles stop-and-resume approval modal and queued prompts cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-approval-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const marker = join(dir, "approved.txt");
    let calls = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* ({ messages }) {
        calls++;
        const last = messages.at(-1);
        if (calls === 1) {
          yield {
            type: "tool_call",
            id: "c_tui_approve",
            name: "bash",
            input: { command: `printf ok > ${JSON.stringify(marker)}` },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        if (last?.from === "tool") {
          yield textPart("created file");
          yield { type: "end", reason: "stop", usage: { input: 15, output: 5 } };
          return;
        }
        yield textPart("queued-done");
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
    const fake = createFakeTerminal();
    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      "test/m1",
      false,
      "create marker",
      [],
      fake.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    // Wait for turn 1 to pause on approval modal
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && calls < 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(existsSync(marker), false, "command must not run before approval");

    // Press Enter on first approval option ("Allow once")
    fake.sendInput("\r");

    // Wait for marker file + turn 2 completion
    const approveDeadline = Date.now() + 3000;
    while (Date.now() < approveDeadline && calls < 2) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(existsSync(marker), true, "approved command must execute");
    assert.equal(readFileSync(marker, "utf8"), "ok");

    // Exit cleanly via Ctrl+D
    fake.sendInput("\x04");
    await tuiPromise;

    const saved = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
    assert.equal(pendingToolCalls(saved).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("runPrint resolves persisted pending approval before running new prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-print-persisted-"));
  try {
    const { writeFileSync } = await import("node:fs");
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
      { tools: [createTestShellTool({ cwd: dir })] },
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
test("startTui queues initialPrompt behind a recovered persisted approval and runs it after resolution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-recovered-queue-"));
  try {
    const { writeFileSync } = await import("node:fs");
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const marker = join(dir, "recovered.txt");
    writeFileSync(
      sessionFile,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "prior prompt" }] },
        {
          from: "model",
          content: [
            {
              type: "tool_call",
              id: "c_recovered",
              name: "bash",
              input: { command: `printf recovered > ${JSON.stringify(marker)}` },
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
        yield textPart("done");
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
    const fake = createFakeTerminal();

    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      "test/m1",
      false,
      "queued initial prompt",
      [],
      fake.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(existsSync(marker), false, "recovered call must await approval");
    assert.deepEqual(seenUserPrompts, []);

    // Approve recovered call -> runs marker, completes recovered turn, then drains queued initialPrompt
    fake.sendInput("\r");

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && seenUserPrompts.length === 0) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(existsSync(marker), true);
    assert.equal(readFileSync(marker, "utf8"), "recovered");
    assert.deepEqual(seenUserPrompts, ["queued initial prompt"]);

    fake.sendInput("\x04");
    await tuiPromise;

    const saved = parseMessages(JSON.parse(readFileSync(sessionFile, "utf8")));
    assert.equal(pendingToolCalls(saved).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355: CLI handles --version, unknown flags, --resume missing file, -c/--resume conflict, and invalid --cwd", async () => {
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

  const unknown = await runCli(["--modle", "openai"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown option/i);

  const dir = mkdtempSync(join(tmpdir(), "freehand-cli-flags-"));
  try {
    const missingResume = join(dir, "does-not-exist.json");
    const badResume = await runCli(["-p", "--resume", missingResume, "hi"]);
    assert.equal(badResume.code, 1);
    assert.match(badResume.stderr, /session file not found/i);
    assert.equal(existsSync(missingResume), false);

    const conflict = await runCli(["-c", "--resume", missingResume]);
    assert.equal(conflict.code, 1);
    assert.match(conflict.stderr, /cannot be combined/i);

    const badCwd = await runCli(["--cwd", join(dir, "no-such-dir"), "-p", "hi"]);
    assert.equal(badCwd.code, 1);
    assert.match(badCwd.stderr, /not an existing directory/i);

    const emptyPostTurn = await runCli(["--post-turn", "   ", "-p", "hi"]);
    assert.equal(emptyPostTurn.code, 1);
    assert.match(emptyPostTurn.stderr, /non-empty/i);

    const legacyMeter = await runCli(["--meter", "-p", "hi"]);
    assert.equal(legacyMeter.code, 1);
    assert.match(legacyMeter.stderr, /Unknown option/i);

    const missingPromptFile = await runCli([
      "--append-system",
      `@${join(dir, "no-such-prompt.md")}`,
      "-p",
      "hi",
    ]);
    assert.equal(missingPromptFile.code, 1);
    assert.match(missingPromptFile.stderr, /prompt file not found/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355: runPrint supports --quiet and enforces --max-turns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-print-quiet-"));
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
        // Infinite tool call loop for maxTurns test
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

    // Enforce maxTurns = 1 (still reports fatal error to stderr even in quiet mode)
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

    // Quiet mode still surfaces failed and denied tool diagnostics on stderr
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

test("issue #355: startTui renderSavedTranscript restores tool outputs, error state, and denied state without fake 0.0s", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-resumed-tools-"));
  try {
    const { writeFileSync } = await import("node:fs");
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    writeFileSync(
      sessionFile,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "inspect repo" }] },
        {
          from: "model",
          content: [
            {
              type: "tool_call",
              id: "c_ok",
              name: "bash",
              input: { command: "pwd" },
            },
            {
              type: "tool_call",
              id: "c_err",
              name: "bash",
              input: { command: "false" },
            },
            {
              type: "tool_call",
              id: "c_deny",
              name: "bash",
              input: { command: "rm -rf /tmp/x" },
            },
          ],
          end: "stop",
        },
        {
          from: "tool",
          content: [
            {
              type: "tool_result",
              id: "c_ok",
              content: [{ type: "text", text: "/repo/path" }],
            },
            {
              type: "tool_result",
              id: "c_err",
              error: true,
              content: [{ type: "text", text: "boom\n(exit 1)" }],
            },
            {
              type: "tool_result",
              id: "c_deny",
              error: true,
              content: [
                { type: "text", text: "user denied command: keep files" },
                {
                  type: "text",
                  text: "\n[harness] turn 1 | context 10 tokens | total in 10 (cached 0) out 5 | $0.00 | 0.0 min elapsed",
                  details: INJECTED_FOOTER_DETAILS,
                },
              ],
            },
          ],
        },
        {
          from: "model",
          content: [{ type: "text", text: "All done." }],
          end: "stop",
        },
      ]),
    );

    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart("unused");
        yield { type: "end", reason: "stop", usage: { input: 5, output: 5 } };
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
    const fake = createFakeTerminal();
    const tuiPromise = startTui(
      dir,
      catalog,
      xdgPaths,
      sessionFile,
      "test/m1",
      false,
      undefined,
      [],
      fake.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );
    await new Promise((r) => setTimeout(r, 30));
    fake.sendInput("\x04");
    await tuiPromise;

    const rendered = fake.getOutput();
    assert.ok(rendered.includes("✓ $ pwd"), "ok command badge");
    assert.ok(rendered.includes("/repo/path"), "ok command output restored");
    assert.ok(rendered.includes("✗ $ false"), "error command badge");
    assert.ok(rendered.includes("boom"), "error command output restored");
    assert.ok(rendered.includes("⊘ $ rm -rf /tmp/x (denied)"), "denied badge");
    assert.ok(rendered.includes("user denied command: keep files"), "denied reason restored");
    assert.ok(!rendered.includes("(0.0s)"), "resumed cards omit fake 0.0s duration");
    assert.ok(!rendered.includes("[harness] turn 1 |"), "meter footer stripped from card body");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #367: extractToolResultOutput strips only tagged injected footers and runPrint surfaces post_turn_error/revert/exit 2 under --quiet", async () => {
  // 1. Only parts tagged with `details.aip.footer === true` are stripped; legitimate `\n`-prefixed tool parts stay intact
  assert.equal(
    extractToolResultOutput({
      type: "tool_result",
      id: "t1",
      content: [
        { type: "text", text: "(no output)" },
        {
          type: "text",
          text: "\nCUSTOM_HOOK_FOOTER 42% ctx",
          details: INJECTED_FOOTER_DETAILS,
        },
      ],
    }),
    "(no output)",
  );
  assert.equal(
    extractToolResultOutput({
      type: "tool_result",
      id: "t2",
      error: true,
      content: [
        { type: "text", text: "user denied command: keep files" },
        {
          type: "text",
          text: "\n[custom] nudge",
          details: INJECTED_FOOTER_DETAILS,
        },
        {
          type: "text",
          text: "\n[harness] second footer",
          details: INJECTED_FOOTER_DETAILS,
        },
      ],
    }),
    "user denied command: keep files",
  );
  assert.equal(
    extractToolResultOutput({
      type: "tool_result",
      id: "t3",
      content: [
        { type: "text", text: "part one" },
        { type: "text", text: "\nlegitimate trailing tool part" },
        {
          type: "text",
          text: "\n[custom] footer",
          details: INJECTED_FOOTER_DETAILS,
        },
      ],
    }),
    "part one\n\nlegitimate trailing tool part",
  );

  // Round-trip: diskSession.reconcile({ footer }) writes tagged footer that extractToolResultOutput strips cleanly
  const roundTripDir = mkdtempSync(join(tmpdir(), "aip-footer-roundtrip-"));
  try {
    const sess = diskSession(join(roundTripDir, "transcript.json"));
    sess.set([{ from: "user", content: [textPart("run")] }]);
    const rtCall: ToolCall = {
      type: "tool_call",
      id: "rt1",
      name: "bash",
      input: { command: "true" },
    };
    sess.commit!(
      [{ from: "model", content: [rtCall], end: "stop" }],
      [{ type: "tool_result", id: "rt1", content: [textPart("(no output)")] }],
    );
    sess.reconcile!({ footer: "CUSTOM_POST_TURN_LINE", source: "hook" });
    const savedMsgs = parseMessages(JSON.parse(readFileSync(sess.file, "utf8")));
    const toolMsg = savedMsgs.at(-1);
    assert.ok(toolMsg?.from === "tool");
    assert.equal(extractToolResultOutput(toolMsg.content[0]!), "(no output)");
  } finally {
    rmSync(roundTripDir, { recursive: true, force: true });
  }

  // 2. runPrint(..., { quiet: true }) still writes post_turn_error and transcript_reverted to stderr while keeping stdout pure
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

    // Failing hook under -q: exits 0 (fail-soft), pure stdout, diagnostic on stderr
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

    // Invalid transcript edit by hook under -q: exits 0, pure stdout, revert notice on stderr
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

    // Exit 2 on final turn under -q: exits 1, surfaces stop reason on stderr, preserves committed turn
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

    // Issue #377: programmatic runPrint() with omitted options.tools advertises tools: [] and omits tool instructions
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

test("issue #355 Tier 2: startTui persists Up-arrow prompt history across runs and supports Pi-style Ctrl+O (tools) and Ctrl+T (thinking) toggles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-tui-tier2-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const seenPrompts: string[] = [];
    let turn = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* ({ messages }) {
        turn++;
        const lastUser = [...messages].reverse().find((m) => m.from === "user");
        const promptText = lastUser
          ? lastUser.content
              .filter(isText)
              .map((p) => p.text)
              .join("")
          : "";
        if (turn === 1 || turn === 3) {
          seenPrompts.push(promptText);
        }
        if (turn === 1) {
          yield {
            type: "reasoning",
            text: "ALPHA_REASONING_LINE_1\nALPHA_REASONING_LINE_2\nALPHA_REASONING_LINE_3\nALPHA_REASONING_TAIL",
          };
          yield {
            type: "tool_call",
            id: "c_1",
            name: "bash",
            input: { command: "for i in $(seq 1 15); do echo CARD1_ROW_$i; done" },
          } satisfies ToolCall;
          yield {
            type: "tool_call",
            id: "c_2",
            name: "bash",
            input: { command: "for i in $(seq 1 15); do echo CARD2_ROW_$i; done" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
          return;
        }
        if (turn === 2) {
          yield {
            type: "reasoning",
            text: "BETA_REASONING_LINE_1\nBETA_REASONING_LINE_2\nBETA_REASONING_LINE_3\nBETA_REASONING_TAIL",
          };
          yield textPart("first run complete");
          yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
          return;
        }
        yield textPart(`echoed: ${promptText}`);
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

    // Run 1: submit prompt, wait for completion, verify Ctrl+O expands ALL tool cards (not just last)
    // without expanding thinking blocks, and Ctrl+T expands ALL thinking blocks independently.
    const fake1 = createFakeTerminal();
    const session1 = newSessionFile(dir, xdgPaths);
    const tui1 = startTui(
      dir,
      catalog,
      xdgPaths,
      session1,
      "test/m1",
      true,
      undefined,
      [],
      fake1.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    await new Promise((r) => setTimeout(r, 30));
    fake1.sendInput("remembered prompt");
    fake1.sendInput("\r");

    const waitForOutput = async (
      getOut: () => string,
      needle: string | RegExp,
      timeoutMs = 3000,
    ) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const clean = stripTerminalSequences(getOut());
        if (
          typeof needle === "string"
            ? clean.includes(needle)
            : needle.test(clean)
        ) {
          return;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timed out waiting for ${String(needle)}`);
    };

    await waitForOutput(fake1.getOutput, "first run complete");
    const beforeExpand = stripTerminalSequences(fake1.getOutput());
    assert.ok(!/\bCARD1_ROW_1\b/.test(beforeExpand), "first card starts collapsed");
    assert.ok(!beforeExpand.includes("ALPHA_REASONING_TAIL"), "first thinking starts collapsed");

    // Ctrl+O expands BOTH earlier and later tool cards, leaving thinking collapsed
    fake1.sendInput("\x0f");
    await waitForOutput(fake1.getOutput, /\bCARD1_ROW_1\b/);
    const afterCtrlO = stripTerminalSequences(fake1.getOutput());
    assert.match(afterCtrlO, /\bCARD1_ROW_1\b/, "earlier tool card expanded by Ctrl+O");
    assert.match(afterCtrlO, /\bCARD2_ROW_1\b/, "second tool card expanded by Ctrl+O");
    assert.ok(!afterCtrlO.includes("ALPHA_REASONING_TAIL"), "Ctrl+O does not expand thinking blocks");

    // Ctrl+T expands BOTH thinking blocks
    fake1.sendInput("\x14");
    await waitForOutput(fake1.getOutput, "ALPHA_REASONING_TAIL");
    const afterCtrlT = stripTerminalSequences(fake1.getOutput());
    assert.ok(afterCtrlT.includes("ALPHA_REASONING_TAIL"), "earlier thinking block expanded by Ctrl+T");
    assert.ok(afterCtrlT.includes("BETA_REASONING_TAIL"), "later thinking block expanded by Ctrl+T");

    fake1.sendInput("\x04");
    await tui1;

    // Run 2: brand-new TUI instance recalls "remembered prompt" via Up-arrow + Enter
    const fake2 = createFakeTerminal();
    const session2 = newSessionFile(dir, xdgPaths);
    const tui2 = startTui(
      dir,
      catalog,
      xdgPaths,
      session2,
      "test/m1",
      true,
      undefined,
      [],
      fake2.terminal,
      { tools: [createTestShellTool({ cwd: dir })] },
    );

    await new Promise((r) => setTimeout(r, 30));
    fake2.sendInput("\x1b[A"); // Up arrow
    fake2.sendInput("\r"); // Enter

    await waitForOutput(fake2.getOutput, "echoed: remembered prompt");
    assert.deepEqual(seenPrompts, ["remembered prompt", "remembered prompt"]);

    fake2.sendInput("\x04");
    await tui2;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #372 review fixes: /new in TUI stays ephemeral under createSessionFile (--no-session)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-tui-ephemeral-"));
  const eph = createEphemeralSessionFile();
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const dummyFactory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        yield textPart("ephemeral reply");
        yield { type: "end", reason: "stop", usage: { input: 5, output: 2 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: dummyFactory },
      {},
    );
    const fake = createFakeTerminal();
    const tui = startTui(
      dir,
      catalog,
      xdgPaths,
      eph.file,
      "test/m1",
      true,
      undefined,
      [],
      fake.terminal,
      {
        tools: [createTestShellTool({ cwd: dir })],
        createSessionFile: eph.nextFile,
      },
    );

    await new Promise((r) => setTimeout(r, 30));
    fake.sendInput("/new");
    fake.sendInput("\r");
    await new Promise((r) => setTimeout(r, 40));
    fake.sendInput("hello ephemeral");
    fake.sendInput("\r");

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (stripTerminalSequences(fake.getOutput()).includes("ephemeral reply")) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(stripTerminalSequences(fake.getOutput()).includes("ephemeral reply"));

    fake.sendInput("\x04");
    await tui;

    // XDG sessions dir was never created; session-2.json lived in ephemeral dir
    assert.equal(existsSync(sessionsDirForCwd(dir, xdgPaths)), false);
  } finally {
    eph.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
