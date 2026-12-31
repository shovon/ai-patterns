import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import {
  isText,
  parseMessages,
  textPart,
  type AnyMessage,
  type FilePart,
  type ToolCall,
} from "@ai-patterns/conversation";
import { buildCatalog, type ProtocolFactory } from "@ai-patterns/catalog";
import {
  CLI_VERSION,
  formatDoctorReport,
  formatModelsList,
  formatSessionsList,
  loadDotEnvIfPresent,
  parseCliArgs,
  parseMessagesStdin,
  parsePartsStdin,
  runPrint,
  signalExitCode,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
} from "../cli.ts";
import { createRpcServer } from "../rpc.ts";
import { createTestShellTool } from "./test-tools.ts";
import {
  appendPromptHistory,
  createEphemeralSessionFile,
  listSessions,
  loadPromptHistory,
  newSessionFile,
  resolveXdgPaths,
  sessionsDirForCwd,
  setAuthApiKey,
} from "../store.ts";

const capture = () => {
  let out = "";
  let err = "";
  return {
    stdout: {
      write: (s: string | Uint8Array) => {
        out += String(s);
        return true;
      },
    },
    stderr: {
      write: (s: string | Uint8Array) => {
        err += String(s);
        return true;
      },
    },
    getOut: () => out,
    getErr: () => err,
  };
};

const runCli = (
  args: readonly string[],
  options: {
    stdin?: string;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
  } = {},
) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (res) => {
      const binPath = resolve(import.meta.dirname, "..", "bin.ts");
      const child = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", binPath, ...args],
        {
          stdio: [
            options.stdin !== undefined ? "pipe" : "ignore",
            "pipe",
            "pipe",
          ],
          env: options.env ?? process.env,
          ...(options.cwd !== undefined && { cwd: options.cwd }),
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (c: Buffer) => {
        stdout += c.toString("utf8");
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
      });
      child.on("close", (code) => res({ code, stdout, stderr }));
      if (options.stdin !== undefined && child.stdin) {
        child.stdin.write(options.stdin);
        child.stdin.end();
      }
    },
  );

test("issue #355 Tier 2: parsePartsStdin validates (TextPart | FilePart)[] and appends trailing positional text", () => {
  const parts = parsePartsStdin(
    JSON.stringify([
      {
        type: "file",
        mediaType: "image/png",
        data: "aGVsbG8=",
        settings: { anthropic: { cache: true } },
      },
      {
        type: "file",
        mediaType: "application/pdf",
        url: "https://example.com/spec.pdf",
      },
    ]),
    "Compare these",
  );
  assert.equal(parts.length, 3);
  assert.equal(parts[0]!.type, "file");
  assert.equal((parts[0] as FilePart).mediaType, "image/png");
  assert.equal(parts[1]!.type, "file");
  assert.equal(parts[2]!.type, "text");
  assert.equal(isText(parts[2]!) ? parts[2]!.text : "", "Compare these");

  // Empty array with non-empty trailing prompt succeeds
  const onlyTrailing = parsePartsStdin("[]", "just text");
  assert.deepEqual(onlyTrailing, [{ type: "text", text: "just text" }]);

  // Validation failures
  assert.throws(() => parsePartsStdin(""), /requires JSON input/i);
  assert.throws(() => parsePartsStdin("{bad"), /Invalid JSON/i);
  assert.throws(() => parsePartsStdin("{}"), /JSON array/i);
  assert.throws(
    () => parsePartsStdin(JSON.stringify([{ type: "file", mediaType: "", data: "a" }])),
    /JSON array/i,
  );
  assert.throws(
    () => parsePartsStdin(JSON.stringify([{ type: "text", text: "hi", settings: "bad" }])),
    /JSON array/i,
  );
  assert.throws(
    () =>
      parsePartsStdin(
        JSON.stringify([
          { type: "file", mediaType: "image/png", data: "aGVsbG8=", url: 123 },
        ]),
      ),
    /JSON array/i,
  );
  assert.throws(
    () => parsePartsStdin(JSON.stringify([{ type: "text", text: "   " }])),
    /at least one file part or non-empty text part/i,
  );
});

test("issue #355 Tier 2: parseMessagesStdin splits seed history + prompt across user, model, and empty arrays", () => {
  // Trailing user message (no positional prompt needed)
  const fromUser = parseMessagesStdin(
    JSON.stringify([
      { from: "user", content: [{ type: "text", text: "turn 1" }] },
      { from: "model", content: [{ type: "text", text: "reply 1" }], end: "stop" },
      {
        from: "user",
        content: [{ type: "file", mediaType: "image/png", data: "aGVsbG8=" }],
      },
    ]),
  );
  assert.equal(fromUser.seedMessages.length, 2);
  assert.ok(Array.isArray(fromUser.prompt));
  assert.equal(fromUser.prompt.length, 1);
  assert.equal(fromUser.prompt[0]!.type, "file");

  // Trailing user message + trailing positional prompt appends TextPart
  const fromUserPlus = parseMessagesStdin(
    JSON.stringify([
      {
        from: "user",
        content: [{ type: "file", mediaType: "image/png", data: "aGVsbG8=" }],
      },
    ]),
    "describe it",
  );
  assert.equal(fromUserPlus.seedMessages.length, 0);
  assert.ok(Array.isArray(fromUserPlus.prompt));
  assert.equal(fromUserPlus.prompt.length, 2);
  assert.equal(isText(fromUserPlus.prompt[1]!) ? fromUserPlus.prompt[1]!.text : "", "describe it");

  // Trailing model message + positional prompt
  const fromModel = parseMessagesStdin(
    JSON.stringify([
      { from: "user", content: [{ type: "text", text: "turn 1" }] },
      { from: "model", content: [{ type: "text", text: "reply 1" }], end: "stop" },
    ]),
    "turn 2",
  );
  assert.equal(fromModel.seedMessages.length, 2);
  assert.equal(fromModel.prompt, "turn 2");

  // Empty array + positional prompt
  const fromEmpty = parseMessagesStdin("[]", "first turn");
  assert.equal(fromEmpty.seedMessages.length, 0);
  assert.equal(fromEmpty.prompt, "first turn");

  // Validation failures
  assert.throws(() => parseMessagesStdin("[]"), /empty array requires a positional prompt/i);
  assert.throws(
    () =>
      parseMessagesStdin(
        JSON.stringify([
          { from: "user", content: [{ type: "text", text: "t1" }] },
          { from: "model", content: [{ type: "text", text: "r1" }], end: "stop" },
        ]),
      ),
    /ending in a model message requires a positional prompt/i,
  );
  assert.throws(() => parseMessagesStdin("{bad"), /Invalid JSON/i);
  assert.throws(
    () => parseMessagesStdin(JSON.stringify([{ from: "bogus", content: [] }])),
    /Invalid message history/i,
  );
});

test("issue #355 Tier 2: formatModelsList, formatSessionsList, and formatDoctorReport surface catalog, sessions, and credential sources", () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-inspect-"));
  try {
    const xdgPaths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const auth = setAuthApiKey(xdgPaths.authFile, "openai", "sk-stored");
    const dummyFactory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        yield { type: "end", reason: "stop" };
      },
    });
    const baseEnv: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "ant-host" };
    const mergedEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      GEMINI_API_KEY: "gem-dotenv",
    };
    const catalog = buildCatalog(
      {
        default: "anthropic/m1",
        providers: {
          anthropic: {
            api: "anthropic",
            client: { apiKey: "$ANTHROPIC_API_KEY" },
            models: [
              {
                id: "m1",
                meta: { contextWindow: 200_000 },
                variants: { low: {}, high: {} },
              },
            ],
          },
          openai: {
            api: "openai",
            client: { apiKey: "$OPENAI_API_KEY" },
            models: [{ id: "m2" }],
          },
          gemini: {
            api: "chat-completions",
            client: { apiKey: "$GEMINI_API_KEY" },
            models: [{ id: "m3" }],
          },
        },
      },
      {
        anthropic: dummyFactory,
        openai: dummyFactory,
        "chat-completions": dummyFactory,
      },
      mergedEnv,
      { auth },
    );

    const modelsOut = formatModelsList(catalog);
    assert.match(modelsOut, /✓ anthropic\/m1 \(default\).*variants: low,high.*200k ctx.*env \(\$ANTHROPIC_API_KEY\)/);
    assert.match(modelsOut, /✓ openai\/m2.*auth\.json/);
    assert.match(modelsOut, /✓ gemini\/m3.*env \(\$GEMINI_API_KEY\)/);

    const emptySess = formatSessionsList(dir, []);
    assert.match(emptySess, /No saved sessions/);

    const sessionFile = newSessionFile(dir, xdgPaths);
    writeFileSync(
      sessionFile,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "inspect build" }] },
        { from: "model", content: [{ type: "text", text: "done" }], end: "stop" },
      ]),
    );
    const sessions = listSessions(dir, xdgPaths);
    const sessOut = formatSessionsList(dir, sessions);
    assert.match(sessOut, /2 msgs\s+inspect build/);
    assert.ok(sessOut.includes(sessionFile));

    const doctorOut = formatDoctorReport({
      version: CLI_VERSION,
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog,
      baseEnv,
      mergedEnv,
      dotEnvLoaded: true,
      sessionCount: sessions.length,
      configWarnings: ["sample warning"],
    });
    assert.match(doctorOut, /env \(\$ANTHROPIC_API_KEY\)/);
    assert.match(doctorOut, /\.env \(\$GEMINI_API_KEY\)/);
    assert.match(doctorOut, /auth\.json/);
    assert.match(doctorOut, /Warnings:\n  ! sample warning/);
    assert.match(doctorOut, /1 session\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355 Tier 2: runPrint supports --emit-messages, --emit-result, both combined, multimodal parts, ephemeral mode, and error semantics", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-print-structured-"));
  try {
    let seenParts: unknown[] = [];
    let callCount = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* ({ messages }) {
        callCount++;
        const lastUser = [...messages].reverse().find((m) => m.from === "user");
        if (lastUser) seenParts = [...lastUser.content];
        if (callCount === 1) {
          yield {
            type: "tool_call",
            id: "c1",
            name: "bash",
            input: { command: "echo tool-ok" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
          return;
        }
        yield textPart("final structured reply");
        yield { type: "end", reason: "stop", usage: { input: 30, output: 15 } };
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

    // 1. --emit-messages with multimodal parts input
    const cap1 = capture();
    const file1 = join(dir, "s1.json");
    const code1 = await runPrint(
      dir,
      catalog,
      file1,
      [
        { type: "file", mediaType: "image/png", data: "aGVsbG8=" },
        textPart("describe"),
      ],
      "test/m1",
      true,
      {
        emitMessages: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: cap1.stdout,
        stderr: cap1.stderr,
      },
    );
    assert.equal(code1, 0);
    assert.ok(seenParts.some((p) => (p as FilePart).type === "file"));
    const emitted1 = parseMessages(JSON.parse(cap1.getOut()));
    assert.equal(emitted1.length, 4); // user, model(tool_call), tool, model(text)
    assert.equal(emitted1[0]!.from, "user");
    assert.ok(emitted1[0]!.content.some((p) => p.type === "file"));
    assert.equal(emitted1[3]!.from, "model");
    assert.match(cap1.getErr(), /\[harness\] transcript:/);

    // 2. --emit-result alone (compact, omits messages; ephemeral omits sessionFile & stderr transcript line)
    callCount = 1; // jump straight to text reply
    const cap2 = capture();
    const file2 = join(dir, "s2.json");
    const code2 = await runPrint(dir, catalog, file2, "hello", "test/m1", true, {
      emitResult: true,
      ephemeral: true,
      stdout: cap2.stdout,
      stderr: cap2.stderr,
    });
    assert.equal(code2, 0);
    const res2 = JSON.parse(cap2.getOut()) as PrintResult;
    assert.equal(res2.status, "done");
    assert.equal(res2.text, "final structured reply");
    assert.equal(res2.model, "test/m1");
    assert.equal("sessionFile" in res2, false);
    assert.equal("messages" in res2, false);
    assert.equal("error" in res2, false);
    assert.equal(res2.stats.turn, 1);
    assert.ok(!cap2.getErr().includes("[harness] transcript:"));

    // 3. --emit-result + --emit-messages embeds messages AND includes sessionFile when persisted
    callCount = 1;
    const cap3 = capture();
    const file3 = join(dir, "s3.json");
    const code3 = await runPrint(dir, catalog, file3, "hello", "test/m1", true, {
      emitResult: true,
      emitMessages: true,
      stdout: cap3.stdout,
      stderr: cap3.stderr,
    });
    assert.equal(code3, 0);
    const res3 = JSON.parse(cap3.getOut()) as PrintResult;
    assert.equal(res3.status, "done");
    assert.equal(res3.sessionFile, file3);
    assert.ok(Array.isArray(res3.messages));
    assert.equal(res3.messages!.length, 2);

    // 4. Runtime error under --emit-messages alone writes NOTHING to stdout (fail-safe pipeline)
    const loopFactory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        yield {
          type: "tool_call",
          id: `c_${Math.random()}`,
          name: "bash",
          input: { command: "pwd" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const loopCatalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: loopFactory },
      {},
    );
    const capErrMsgs = capture();
    const errCodeMsgs = await runPrint(
      dir,
      loopCatalog,
      join(dir, "err1.json"),
      "loop",
      "test/m1",
      true,
      {
        maxTurns: 1,
        emitMessages: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: capErrMsgs.stdout,
        stderr: capErrMsgs.stderr,
      },
    );
    assert.equal(errCodeMsgs, 1);
    assert.equal(capErrMsgs.getOut(), "");
    assert.match(capErrMsgs.getErr(), /maxTurns \(1\) reached/i);

    // 5. Runtime error under --emit-result + --emit-messages STILL emits structured error JSON
    const capErrRes = capture();
    const errFile = join(dir, "err2.json");
    const errCodeRes = await runPrint(
      dir,
      loopCatalog,
      errFile,
      "loop",
      "test/m1",
      true,
      {
        maxTurns: 1,
        emitResult: true,
        emitMessages: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: capErrRes.stdout,
        stderr: capErrRes.stderr,
      },
    );
    assert.equal(errCodeRes, 1);
    const errPayload = JSON.parse(capErrRes.getOut()) as PrintResult;
    assert.equal(errPayload.status, "error");
    assert.match(errPayload.error ?? "", /maxTurns \(1\) reached/i);
    assert.equal(errPayload.model, "test/m1");
    assert.equal(errPayload.sessionFile, errFile);
    assert.ok(Array.isArray(errPayload.messages));

    // 6. Missing credentials / resolve error under --emit-result emits error JSON + exit 1
    const unauthCatalog = buildCatalog(
      {
        default: "anthropic/m1",
        providers: {
          anthropic: {
            api: "anthropic",
            client: { apiKey: "$MISSING_TEST_KEY" },
            models: [{ id: "m1" }],
          },
        },
      },
      { anthropic: factory },
      {},
    );
    const capUnauth = capture();
    const unauthCode = await runPrint(
      dir,
      unauthCatalog,
      join(dir, "err3.json"),
      "hi",
      undefined,
      false,
      {
        ephemeral: true,
        emitResult: true,
        stdout: capUnauth.stdout,
        stderr: capUnauth.stderr,
      },
    );
    assert.equal(unauthCode, 1);
    const unauthPayload = JSON.parse(capUnauth.getOut()) as PrintResult;
    assert.equal(unauthPayload.status, "error");
    assert.match(unauthPayload.error ?? "", /MISSING_TEST_KEY/);
    assert.equal("sessionFile" in unauthPayload, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355 Tier 2: SIGTERM abort emits status=aborted under --emit-result and nothing under --emit-messages alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-abort-structured-"));
  const cliUrl = new URL("../cli.ts", import.meta.url).href;
  const testToolsUrl = new URL("./test-tools.ts", import.meta.url).href;
  const runAbortCase = (opts: string) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((res) => {
      const script = `
import { buildCatalog } from "@ai-patterns/catalog";
import { runPrint } from ${JSON.stringify(cliUrl)};
import { createTestShellTool } from ${JSON.stringify(testToolsUrl)};

const factory = () => ({
  cleaned: (m) => m,
  provider: async function* () {
    yield { type: "tool_call", id: "c_sleep", name: "bash", input: { command: "echo READY && sleep 30" } };
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  },
});
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  { anthropic: factory },
  {},
);
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(join(dir, "t.json"))}, "sleep", "test/m1", true, { ...${opts}, tools: [createTestShellTool({ cwd: ${JSON.stringify(dir)} })] });
process.exit(code);
`;
      const child = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let killed = false;
      child.stdout.on("data", (c: Buffer) => {
        stdout += c.toString("utf8");
      });
      child.stderr.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
        if (!killed && stderr.includes("READY")) {
          killed = true;
          child.kill("SIGTERM");
        }
      });
      child.on("close", (code) => res({ code, stdout, stderr }));
    });

  try {
    const resBoth = await runAbortCase("{ emitResult: true, emitMessages: true, ephemeral: true }");
    assert.equal(resBoth.code, signalExitCode("SIGTERM"));
    const parsed = JSON.parse(resBoth.stdout) as PrintResult;
    assert.equal(parsed.status, "aborted");
    assert.equal("sessionFile" in parsed, false);
    assert.ok(Array.isArray(parsed.messages));

    const resMsgsOnly = await runAbortCase("{ emitMessages: true, ephemeral: true }");
    assert.equal(resMsgsOnly.code, signalExitCode("SIGTERM"));
    assert.equal(resMsgsOnly.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355 Tier 2: CLI subprocess handles --list-models, --list-sessions, --doctor, and flag conflict/stdin validation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-cli-tier2-"));
  try {
    const configHome = join(dir, "config");
    const dataHome = join(dir, "data");
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: dataHome,
      ANTHROPIC_API_KEY: "ant-test-key",
    };
    const xdgPaths = resolveXdgPaths(env, dir);
    const sessionFile = newSessionFile(repoDir, xdgPaths);
    writeFileSync(
      sessionFile,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "saved session hello" }] },
        { from: "model", content: [{ type: "text", text: "hi" }], end: "stop" },
      ]),
    );

    const models = await runCli(["--list-models"], { env, cwd: repoDir });
    assert.equal(models.code, 0, models.stderr);
    assert.match(models.stdout, /anthropic\//);

    const sessions = await runCli(["--cwd", repoDir, "--list-sessions"], { env });
    assert.equal(sessions.code, 0, sessions.stderr);
    assert.match(sessions.stdout, /saved session hello/);
    assert.ok(sessions.stdout.includes(sessionFile));

    const doctor = await runCli(["--cwd", repoDir, "--doctor"], { env });
    assert.equal(doctor.code, 0, doctor.stderr);
    assert.match(doctor.stdout, new RegExp(`aip ${CLI_VERSION.replaceAll(".", "\\.")}`));
    assert.match(doctor.stdout, /Providers:/);
    assert.match(doctor.stdout, /1 session\)/);

    // Flag conflicts fail fast with nothing on stdout
    const conflicts: readonly (readonly string[])[] = [
      ["--list-models", "--doctor"],
      ["--list-models", "-p", "hi"],
      ["--list-models", "--emit-events"],
      ["--list-sessions", "hi"],
      ["--parts", "--messages"],
      ["--messages", "-c"],
      ["--messages", "--resume", sessionFile],
      ["--no-session", "-c"],
      ["--no-session", "--resume", sessionFile],
      ["--mode", "rpc", "--parts"],
      ["--mode", "rpc", "--emit-result"],
      ["--mode", "rpc", "--emit-events"],
      ["--emit-events", "--emit-result", "-p", "hi"],
    ];
    for (const argv of conflicts) {
      const r = await runCli(argv, { env, cwd: repoDir });
      assert.equal(r.code, 1, `expected exit 1 for ${argv.join(" ")}`);
      assert.equal(r.stdout, "", `expected empty stdout for ${argv.join(" ")}`);
      assert.match(r.stderr, /cannot be combined/i);
    }

    // Invalid JSON on stdin for --parts and --messages fails fast (stderr only, empty stdout)
    const badParts = await runCli(["--parts"], { env, cwd: repoDir, stdin: "not json" });
    assert.equal(badParts.code, 1);
    assert.equal(badParts.stdout, "");
    assert.match(badParts.stderr, /Invalid JSON/i);

    const badMsgs = await runCli(["--messages"], { env, cwd: repoDir, stdin: "[]" });
    assert.equal(badMsgs.code, 1);
    assert.equal(badMsgs.stdout, "");
    assert.match(badMsgs.stderr, /empty array requires a positional prompt/i);

    // --no-session leaves no new files in XDG sessions dir even when model fails
    const sessionsDir = sessionsDirForCwd(repoDir, xdgPaths);
    const beforeFiles = readdirSync(sessionsDir);
    const noSessEnv: NodeJS.ProcessEnv = {
      ...env,
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
    };
    const noSess = await runCli(["-p", "--no-session", "--emit-result", "hi"], {
      env: noSessEnv,
      cwd: repoDir,
    });
    assert.equal(noSess.code, 1);
    const noSessOut = JSON.parse(noSess.stdout) as PrintResult;
    assert.equal(noSessOut.status, "error");
    assert.equal("sessionFile" in noSessOut, false);
    assert.deepEqual(readdirSync(sessionsDir), beforeFiles);

    // parseCliArgs parses all new flags cleanly
    const parsed = parseCliArgs([
      "--no-session",
      "--parts",
      "--emit-messages",
      "--emit-result",
      "describe",
    ]);
    assert.equal(parsed.noSession, true);
    assert.equal(parsed.parts, true);
    assert.equal(parsed.messages, false);
    assert.equal(parsed.emitMessages, true);
    assert.equal(parsed.emitResult, true);
    assert.equal(parsed.prompt, "describe");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355 Tier 2: prompt history store persists chronologically with deduplication, limit, 0600 mode, and ephemeral cleanup", () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-history-store-"));
  try {
    const historyFile = join(dir, "data", "history.json");
    assert.deepEqual(loadPromptHistory(historyFile), []);

    appendPromptHistory(historyFile, "first prompt", 3);
    appendPromptHistory(historyFile, "second prompt", 3);
    appendPromptHistory(historyFile, "third prompt", 3);
    assert.deepEqual(loadPromptHistory(historyFile), [
      "first prompt",
      "second prompt",
      "third prompt",
    ]);

    // Deduplication moves repeated entry to newest end
    appendPromptHistory(historyFile, "first prompt", 3);
    assert.deepEqual(loadPromptHistory(historyFile), [
      "second prompt",
      "third prompt",
      "first prompt",
    ]);

    // Cap trims oldest entries
    appendPromptHistory(historyFile, "fourth prompt", 3);
    assert.deepEqual(loadPromptHistory(historyFile), [
      "third prompt",
      "first prompt",
      "fourth prompt",
    ]);

    // 0600 permissions
    assert.equal(statSync(historyFile).mode & 0o777, 0o600);

    // Corrupt file recovers gracefully
    writeFileSync(historyFile, "{not valid json");
    assert.deepEqual(loadPromptHistory(historyFile), []);

    // Ephemeral session creates 0700 private dir and removes it on cleanup
    const eph = createEphemeralSessionFile();
    const ephDir = dirname(eph.file);
    assert.equal(existsSync(ephDir), true);
    assert.equal(statSync(ephDir).mode & 0o777, 0o700);
    writeFileSync(eph.file, "[]\n");
    eph.cleanup();
    assert.equal(existsSync(ephDir), false);
    eph.cleanup(); // idempotent
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355 Tier 2: --messages -> --emit-messages round-trip preserves seed history and reflects mid-run --post-turn edits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-messages-loop-"));
  try {
    let seenHistoryLengths: number[] = [];
    const factory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* ({ messages }) {
        seenHistoryLengths.push(messages.length);
        const turn = seenHistoryLengths.length;
        yield textPart(`reply-${turn}`);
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

    // Turn 1: seed with empty [] via parseMessagesStdin + positional prompt, emit AnyMessage[]
    const eph1 = createEphemeralSessionFile();
    let historyJson: string;
    try {
      const parsed1 = parseMessagesStdin("[]", "first question");
      writeFileSync(eph1.file, JSON.stringify(parsed1.seedMessages, null, 2));
      const cap1 = capture();
      const code1 = await runPrint(
        dir,
        catalog,
        eph1.file,
        parsed1.prompt,
        "test/m1",
        true,
        {
          ephemeral: true,
          emitMessages: true,
          stdout: cap1.stdout,
          stderr: cap1.stderr,
        },
      );
      assert.equal(code1, 0);
      historyJson = cap1.getOut();
    } finally {
      eph1.cleanup();
    }

    // Turn 2: feed turn 1's stdout back into parseMessagesStdin + --post-turn hook rewriting $AIP_SESSION_FILE
    const eph2 = createEphemeralSessionFile();
    try {
      const parsed2 = parseMessagesStdin(historyJson, "second question");
      writeFileSync(eph2.file, JSON.stringify(parsed2.seedMessages, null, 2));
      const cap2 = capture();
      // Hook replaces the first user message text with "[compacted]" on disk
      const hookCmd = `node -e '
        const fs = require("node:fs");
        const f = process.env.AIP_SESSION_FILE;
        const m = JSON.parse(fs.readFileSync(f, "utf8"));
        m[0].content = [{ type: "text", text: "[compacted]" }];
        fs.writeFileSync(f + ".tmp", JSON.stringify(m, null, 2));
        fs.renameSync(f + ".tmp", f);
      '`;
      const code2 = await runPrint(
        dir,
        catalog,
        eph2.file,
        parsed2.prompt,
        "test/m1",
        true,
        {
          ephemeral: true,
          emitMessages: true,
          postTurnCmd: hookCmd,
          stdout: cap2.stdout,
          stderr: cap2.stderr,
        },
      );
      assert.equal(code2, 0);
      assert.deepEqual(seenHistoryLengths, [1, 3]);
      const finalMsgs = parseMessages(JSON.parse(cap2.getOut()));
      assert.equal(finalMsgs.length, 4);
      assert.equal(
        isText(finalMsgs[0]!.content[0]!) ? finalMsgs[0]!.content[0]!.text : "",
        "[compacted]",
        "emitted AnyMessage[] must reflect mid-run --post-turn edits",
      );
      assert.equal(
        isText(finalMsgs[3]!.content[0]!) ? finalMsgs[3]!.content[0]!.text : "",
        "reply-2",
      );
    } finally {
      eph2.cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #372 review fixes: doctor model sources, provider-shorthand --list-models, non-apiKey missingEnv, and .env errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-review-372-"));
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
        yield { type: "end", reason: "stop" };
      },
    });

    // 1. No catalog default + only anthropic key -> "first available" (not "none"), empty envModel ignored
    const noDefCatalog = buildCatalog(
      {
        providers: {
          anthropic: {
            api: "anthropic",
            client: { apiKey: "$ANTHROPIC_API_KEY" },
            models: [{ id: "m1" }],
          },
          openai: {
            api: "openai",
            client: { apiKey: "$OPENAI_API_KEY" },
            models: [{ id: "m2" }],
          },
          gateway: {
            api: "chat-completions",
            client: { apiKey: "literal-key", baseURL: "$GATEWAY_URL" },
            models: [{ id: "gw1" }],
          },
        },
      },
      {
        anthropic: dummyFactory,
        openai: dummyFactory,
        "chat-completions": dummyFactory,
      },
      { ANTHROPIC_API_KEY: "ant-key" },
    );

    const docFirstAvail = formatDoctorReport({
      version: CLI_VERSION,
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog: noDefCatalog,
      envModel: "   ",
      baseEnv: { ANTHROPIC_API_KEY: "ant-key" },
      mergedEnv: { ANTHROPIC_API_KEY: "ant-key" },
      dotEnvLoaded: false,
      sessionCount: 0,
      configWarnings: [],
    });
    assert.match(docFirstAvail, /Model:\s+anthropic\/m1 \(first available\)/);
    // Non-apiKey missingEnv surfaced alongside models.json auth source
    assert.match(docFirstAvail, /✗ gateway.*models\.json, missing \$GATEWAY_URL/);

    // 2. Fallback from unavailable settings.json default -> "first available", NOT stale "settings.json"
    const docFallback = formatDoctorReport({
      version: CLI_VERSION,
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog: noDefCatalog,
      settingsDefaultModel: "openai/m2",
      baseEnv: { ANTHROPIC_API_KEY: "ant-key" },
      mergedEnv: { ANTHROPIC_API_KEY: "ant-key" },
      dotEnvLoaded: false,
      sessionCount: 0,
      configWarnings: [],
    });
    assert.match(docFallback, /Model:\s+anthropic\/m1 \(first available\)/);

    // 3. Unavailable settings.json default with no keys -> "settings.json, unavailable"
    const unavailCatalog = buildCatalog(
      {
        providers: {
          openai: {
            api: "openai",
            client: { apiKey: "$OPENAI_API_KEY" },
            models: [{ id: "m2" }],
          },
        },
      },
      { openai: dummyFactory },
      {},
      { defaultModel: "openai/m2" },
    );
    const docUnavail = formatDoctorReport({
      version: CLI_VERSION,
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog: unavailCatalog,
      settingsDefaultModel: "openai/m2",
      baseEnv: {},
      mergedEnv: {},
      dotEnvLoaded: false,
      sessionCount: 0,
      configWarnings: [],
    });
    assert.match(docUnavail, /Model:\s+openai\/m2 \(settings\.json, unavailable\)/);

    // 4. --list-models resolves provider shorthand ("openai") and surfaces non-apiKey missingEnv
    const modelsList = formatModelsList(noDefCatalog, "openai");
    assert.match(modelsList, /✗ openai\/m2 \(default\)/);
    assert.match(modelsList, /✗ gateway\/gw1\s+\[models\.json, missing \$GATEWAY_URL\]/);

    // 5. loadDotEnvIfPresent reports load error when .env is a directory, and --doctor surfaces it
    const badEnvDir = join(dir, "bad-env-repo");
    mkdirSync(join(badEnvDir, ".env"), { recursive: true });
    const dotRes = loadDotEnvIfPresent(badEnvDir);
    assert.equal(dotRes.loaded, false);
    assert.ok(dotRes.error && dotRes.error.length > 0);

    const docBadEnv = formatDoctorReport({
      version: CLI_VERSION,
      cwd: badEnvDir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog: noDefCatalog,
      baseEnv: { ANTHROPIC_API_KEY: "ant-key" },
      mergedEnv: { ANTHROPIC_API_KEY: "ant-key" },
      dotEnvLoaded: dotRes.loaded,
      ...(dotRes.error !== undefined && { dotEnvError: dotRes.error }),
      sessionCount: 0,
      configWarnings: [`failed loading ${join(badEnvDir, ".env")}: ${dotRes.error}`],
    });
    assert.match(docBadEnv, /\.env failed to load/);
    assert.match(docBadEnv, /Warnings:\n  ! failed loading/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #372 review fixes: --emit-result preserves text across end.reason === 'pause' continuations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-pause-text-"));
  try {
    let call = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        call++;
        if (call === 1) {
          yield textPart("part 1 ");
          yield { type: "end", reason: "pause", usage: { input: 10, output: 5 } };
          return;
        }
        yield textPart("part 2");
        yield { type: "end", reason: "stop", usage: { input: 15, output: 5 } };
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

    const cap = capture();
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "s.json"),
      "continue across pause",
      "test/m1",
      true,
      {
        emitResult: true,
        ephemeral: true,
        stdout: cap.stdout,
        stderr: cap.stderr,
      },
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(cap.getOut()) as PrintResult;
    assert.equal(parsed.status, "done");
    assert.equal(parsed.text, "part 1 part 2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #372 review fixes: --no-session keeps RPC new_session inside ephemeral dir with zero XDG persistence", async () => {
  const { PassThrough } = await import("node:stream");
  const dir = mkdtempSync(join(tmpdir(), "aip-rpc-ephemeral-"));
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
        yield textPart("hi");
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
    const eph = createEphemeralSessionFile();
    const ephDir = dirname(eph.file);
    const input = new PassThrough();
    const output = new PassThrough();
    let outBuf = "";
    output.on("data", (c: Buffer) => {
      outBuf += c.toString("utf8");
    });

    const server = createRpcServer(
      catalog,
      xdgPaths,
      {
        cwd: dir,
        sessionFile: eph.file,
        createSessionFile: eph.nextFile,
        initialModel: "test/m1",
      },
      input,
      output,
    );

    input.write(`${JSON.stringify({ id: "1", type: "new_session" })}\n`);
    await new Promise((r) => setTimeout(r, 30));
    input.end();
    await server.closed;

    const line = outBuf.trim().split("\n")[0]!;
    const res = JSON.parse(line) as { ok: boolean; data: { sessionFile: string } };
    assert.equal(res.ok, true);
    assert.equal(dirname(res.data.sessionFile), ephDir);
    assert.notEqual(res.data.sessionFile, eph.file);
    assert.equal(existsSync(sessionsDirForCwd(dir, xdgPaths)), false);

    eph.cleanup();
    assert.equal(existsSync(ephDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #373: --emit-events streams NDJSON run_start, RunnerEvents (suppressing approval_needed), and run_end with optional messages and error/abort handling", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-emit-events-"));
  try {
    assert.equal(parseCliArgs(["--emit-events", "hi"]).emitEvents, true);

    let turn = 0;
    const factory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        turn++;
        if (turn === 1) {
          yield { type: "reasoning", text: "checking tools" };
          yield {
            type: "tool_call",
            id: "c_ok",
            name: "bash",
            input: { command: "pwd" },
          } satisfies ToolCall;
          yield {
            type: "tool_call",
            id: "c_deny",
            name: "bash",
            input: { command: "touch should-not-exist.txt" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 20, output: 10 } };
          return;
        }
        if (turn === 2) {
          yield textPart("part A ");
          yield { type: "end", reason: "pause", usage: { input: 25, output: 5 } };
          return;
        }
        yield textPart("part B");
        yield { type: "end", reason: "stop", usage: { input: 30, output: 8 } };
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

    // 1. Live NDJSON stream + --emit-messages + suppressed approval_needed + pause continuation + ephemeral
    const cap1 = capture();
    const code1 = await runPrint(
      dir,
      catalog,
      join(dir, "s1.json"),
      [
        { type: "file", mediaType: "image/png", data: "aGVsbG8=" },
        textPart("inspect"),
      ],
      "test/m1",
      false, // autoApprove = false so mutating tool is auto-denied without emitting approval_needed
      {
        ephemeral: true,
        emitEvents: true,
        emitMessages: true,
        quiet: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: cap1.stdout,
        stderr: cap1.stderr,
      },
    );
    assert.equal(code1, 0);
    const events1 = cap1
      .getOut()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(events1[0]!.type, "run_start");
    if (events1[0]!.type === "run_start") {
      assert.equal(events1[0]!.model, "test/m1");
      assert.equal("sessionFile" in events1[0]!, false);
    }
    assert.ok(events1.some((e) => e.type === "turn_start"));
    assert.ok(events1.some((e) => e.type === "reasoning_delta"));
    assert.ok(events1.some((e) => e.type === "tool_start"));
    assert.ok(events1.some((e) => e.type === "tool_output"));
    assert.ok(
      events1.some((e) => e.type === "tool_done" && e.call.id === "c_ok" && e.ok),
    );
    assert.ok(
      events1.some(
        (e) => e.type === "tool_done" && e.call.id === "c_deny" && e.denied,
      ),
    );
    assert.ok(
      !events1.some((e) => (e as { type: string }).type === "approval_needed"),
      "approval_needed must be suppressed in -p --emit-events",
    );
    // Relative event ordering: run_start -> turn_start -> reasoning_delta -> tool_call -> turn_end -> tool_start -> tool_output -> tool_done -> text_delta -> run_end
    const idx = (pred: (e: PrintEvent) => boolean) => events1.findIndex(pred);
    const iRunStart = idx((e) => e.type === "run_start");
    const iTurnStart = idx((e) => e.type === "turn_start");
    const iReason = idx((e) => e.type === "reasoning_delta");
    const iToolCall = idx((e) => e.type === "tool_call" && e.call.id === "c_ok");
    const iTurn1End = idx((e) => e.type === "turn_end");
    const iToolStart = idx((e) => e.type === "tool_start" && e.call.id === "c_ok");
    const iToolOut = idx((e) => e.type === "tool_output" && e.callId === "c_ok");
    const iToolDone = idx((e) => e.type === "tool_done" && e.call.id === "c_ok");
    const iText = idx((e) => e.type === "text_delta");
    const iRunEnd = idx((e) => e.type === "run_end");
    assert.ok(
      iRunStart === 0 &&
        iRunStart < iTurnStart &&
        iTurnStart < iReason &&
        iReason < iToolCall &&
        iToolCall < iTurn1End &&
        iTurn1End < iToolStart &&
        iToolStart < iToolOut &&
        iToolOut < iToolDone &&
        iToolDone < iText &&
        iText < iRunEnd &&
        iRunEnd === events1.length - 1,
      `unexpected event order: ${events1.map((e) => e.type).join(" -> ")}`,
    );
    const end1 = events1.at(-1)! as PrintRunEndEvent;
    assert.equal(end1.type, "run_end");
    assert.equal(end1.status, "done");
    assert.equal(end1.text, "part A part B");
    assert.equal(end1.model, "test/m1");
    assert.equal("sessionFile" in end1, false);
    assert.ok(Array.isArray(end1.messages));
    assert.ok(end1.messages!.length >= 4);

    // 2. Persisted run includes sessionFile on both run_start and run_end, omits messages without --emit-messages
    turn = 2;
    const file2 = join(dir, "s2.json");
    const cap2 = capture();
    const code2 = await runPrint(dir, catalog, file2, "hello", "test/m1", true, {
      emitEvents: true,
      quiet: true,
      stdout: cap2.stdout,
      stderr: cap2.stderr,
    });
    assert.equal(code2, 0);
    const events2 = cap2
      .getOut()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(events2[0]!.type, "run_start");
    if (events2[0]!.type === "run_start") {
      assert.equal(events2[0]!.sessionFile, file2);
    }
    const end2 = events2.at(-1)! as PrintRunEndEvent;
    assert.equal(end2.type, "run_end");
    assert.equal(end2.sessionFile, file2);
    assert.equal("messages" in end2, false);

    // 3. Runtime error (--max-turns) + fail-soft post_turn_error & retry_transient notice serialization
    let loopCalls = 0;
    const loopFactory: ProtocolFactory = () => ({
      cleaned: (m) => m,
      provider: async function* () {
        loopCalls++;
        if (loopCalls === 1) {
          const transient = Object.assign(new Error("temporary 503"), {
            status: 503,
          });
          throw transient;
        }
        if (loopCalls === 2) {
          yield {
            type: "tool_call",
            id: "c_loop_1",
            name: "bash",
            input: { command: "pwd" },
          } satisfies ToolCall;
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        yield {
          type: "tool_call",
          id: "c_loop_2",
          name: "bash",
          input: { command: "pwd" },
        } satisfies ToolCall;
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const loopCatalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: loopFactory },
      {},
    );
    const capErr = capture();
    const errCode = await runPrint(
      dir,
      loopCatalog,
      join(dir, "err.json"),
      "loop",
      "test/m1",
      true,
      {
        maxTurns: 2,
        postTurnCmd: 'echo "hook boom" >&2; exit 1',
        ephemeral: true,
        emitEvents: true,
        emitMessages: true,
        tools: [createTestShellTool({ cwd: dir })],
        stdout: capErr.stdout,
        stderr: capErr.stderr,
      },
    );
    assert.equal(errCode, 1);
    const errEvents = capErr
      .getOut()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(errEvents[0]!.type, "run_start");
    const retryNotice = errEvents.find(
      (e) => e.type === "notice" && e.notice.type === "retry_transient",
    );
    assert.ok(retryNotice && retryNotice.type === "notice" && retryNotice.notice.type === "retry_transient");
    assert.match(retryNotice.notice.error, /temporary 503/);
    const hookNotice = errEvents.find(
      (e) => e.type === "notice" && e.notice.type === "post_turn_error",
    );
    assert.ok(hookNotice && hookNotice.type === "notice" && hookNotice.notice.type === "post_turn_error");
    assert.match(hookNotice.notice.message, /hook boom/);
    const errEnd = errEvents.at(-1)! as PrintRunEndEvent;
    assert.equal(errEnd.type, "run_end");
    assert.equal(errEnd.status, "error");
    assert.match(errEnd.error ?? "", /maxTurns \(2\) reached/i);
    assert.ok(Array.isArray(errEnd.messages));

    // Programmatic guard: runPrint rejects emitEvents + emitResult
    await assert.rejects(
      () =>
        runPrint(dir, catalog, join(dir, "conflict.json"), "hi", "test/m1", true, {
          emitEvents: true,
          emitResult: true,
        }),
      /emitEvents and emitResult cannot be combined/i,
    );

    // onStdoutError listener is cleaned up even if diskSession throws on corrupt transcript
    const { PassThrough } = await import("node:stream");
    const corruptFile = join(dir, "corrupt.json");
    writeFileSync(corruptFile, "{not valid json");
    const pt = new PassThrough();
    await assert.rejects(() =>
      runPrint(dir, catalog, corruptFile, "hi", "test/m1", true, {
        emitEvents: true,
        stdout: pt,
        stderr: capture().stderr,
      }),
    );
    assert.equal(pt.listenerCount("error"), 0);

    // 4. Missing credentials / catalog.resolve failure emits only run_end(status=error), no run_start
    const unauthCatalog = buildCatalog(
      {
        default: "anthropic/m1",
        providers: {
          anthropic: {
            api: "anthropic",
            client: { apiKey: "$MISSING_EVENTS_KEY" },
            models: [{ id: "m1" }],
          },
        },
      },
      { anthropic: factory },
      {},
    );
    const capUnauth = capture();
    const unauthCode = await runPrint(
      dir,
      unauthCatalog,
      join(dir, "unauth.json"),
      "hi",
      undefined,
      false,
      {
        ephemeral: true,
        emitEvents: true,
        emitMessages: true,
        stdout: capUnauth.stdout,
        stderr: capUnauth.stderr,
      },
    );
    assert.equal(unauthCode, 1);
    const unauthEvents = capUnauth
      .getOut()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(unauthEvents.length, 1);
    const unauthEnd = unauthEvents[0]! as PrintRunEndEvent;
    assert.equal(unauthEnd.type, "run_end");
    assert.equal(unauthEnd.status, "error");
    assert.match(unauthEnd.error ?? "", /MISSING_EVENTS_KEY/);
    assert.deepEqual(unauthEnd.messages, []);

    // 5. SIGTERM abort emits run_start + events + run_end(status=aborted, messages) and POSIX exit code
    const cliUrl = new URL("../cli.ts", import.meta.url).href;
    const testToolsUrl = new URL("./test-tools.ts", import.meta.url).href;
    const abortRes = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((res) => {
      const script = `
import { buildCatalog } from "@ai-patterns/catalog";
import { runPrint } from ${JSON.stringify(cliUrl)};
import { createTestShellTool } from ${JSON.stringify(testToolsUrl)};
const factory = () => ({
  cleaned: (m) => m,
  provider: async function* () {
    yield { type: "tool_call", id: "c_sleep", name: "bash", input: { command: "echo READY && sleep 30" } };
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  },
});
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  { anthropic: factory },
  {},
);
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(join(dir, "ab.json"))}, "sleep", "test/m1", true, { emitEvents: true, emitMessages: true, ephemeral: true, tools: [createTestShellTool({ cwd: ${JSON.stringify(dir)} })] });
process.exit(code);
`;
      const child = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let killed = false;
      child.stdout?.on("data", (c: Buffer) => {
        stdout += c.toString("utf8");
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
        if (!killed && stderr.includes("READY")) {
          killed = true;
          child.kill("SIGTERM");
        }
      });
      child.on("close", (code) => res({ code, stdout, stderr }));
    });
    assert.equal(abortRes.code, signalExitCode("SIGTERM"));
    const abortEvents = abortRes.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.equal(abortEvents[0]!.type, "run_start");
    const abortEnd = abortEvents.at(-1)! as PrintRunEndEvent;
    assert.equal(abortEnd.type, "run_end");
    assert.equal(abortEnd.status, "aborted");
    assert.ok(Array.isArray(abortEnd.messages));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #374 review fixes: bin.ts --emit-events flushes >64 KiB piped stdout cleanly, composes with --parts/--messages, and handles EPIPE with PGID teardown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-emit-events-pipe-"));
  try {
    const configHome = join(dir, "config");
    const dataHome = join(dir, "data");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: dataHome,
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
    };

    // 1. bin.ts subprocess: --emit-events auto-enables headless mode without -p,
    // invalid --parts JSON produces empty stdout + exit 1
    const badParts = await runCli(["--parts", "--emit-events"], {
      env,
      cwd: dir,
      stdin: "{bad json",
    });
    assert.equal(badParts.code, 1);
    assert.equal(badParts.stdout, "");
    assert.match(badParts.stderr, /Invalid JSON/i);

    // 2. bin.ts subprocess: >64 KiB piped --messages with --emit-events --emit-messages
    // flushes completely before process.exit() even under a slow reader!
    const largeText = "X".repeat(120_000);
    const seedHistory = [
      { from: "user", content: [{ type: "text", text: largeText }] },
      { from: "model", content: [{ type: "text", text: "ack" }], end: "stop" },
    ];
    const binPath = resolve(import.meta.dirname, "..", "bin.ts");
    const largeRes = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((res) => {
      const child = spawn(
        process.execPath,
        [
          "-C",
          "@ai-patterns/source",
          binPath,
          "--messages",
          "--emit-events",
          "--emit-messages",
          "follow up",
        ],
        { stdio: ["pipe", "pipe", "pipe"], env, cwd: dir },
      );
      let stdout = "";
      let stderr = "";
      // Slow consumer: pause stdout briefly so kernel pipe backpressure triggers before reading
      child.stdout?.pause();
      setTimeout(() => {
        child.stdout?.on("data", (c: Buffer) => {
          stdout += c.toString("utf8");
        });
        child.stdout?.resume();
      }, 60);
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
      });
      child.on("close", (code) => res({ code, stdout, stderr }));
      child.stdin?.write(JSON.stringify(seedHistory));
      child.stdin?.end();
    });
    assert.equal(largeRes.code, 1);
    assert.ok(largeRes.stdout.length > 120_000, `expected >120 KiB flushed, got ${largeRes.stdout.length}`);
    const parsedEnd = JSON.parse(largeRes.stdout.trim()) as PrintRunEndEvent;
    assert.equal(parsedEnd.type, "run_end");
    assert.equal(parsedEnd.status, "error");
    assert.equal("sessionFile" in parsedEnd, false);
    assert.equal(parsedEnd.messages?.length, 2);
    assert.equal(
      isText(parsedEnd.messages![0]!.content[0]!)
        ? parsedEnd.messages![0]!.content[0]!.text.length
        : 0,
      120_000,
    );

    // 3. EPIPE early consumer disconnect aborts run cleanly and tears down detached bash PGID
    const pidsFile = join(dir, "epipe-pids.txt");
    const cliUrl = new URL("../cli.ts", import.meta.url).href;
    const testToolsUrl = new URL("./test-tools.ts", import.meta.url).href;
    const epipeRes = await new Promise<{
      code: number | null;
      stderr: string;
    }>((res) => {
      const script = `
import { buildCatalog } from "@ai-patterns/catalog";
import { runPrint } from ${JSON.stringify(cliUrl)};
import { createTestShellTool } from ${JSON.stringify(testToolsUrl)};
const factory = () => ({
  cleaned: (m) => m,
  provider: async function* () {
    yield {
      type: "tool_call",
      id: "c_epipe",
      name: "bash",
      input: {
        command: 'sleep 30 & SPID=$!; printf "%s %s\\n" "$$" "$SPID" > ${pidsFile}; for i in $(seq 1 200); do echo "CHUNK_$i"; sleep 0.05; done; wait'
      },
    };
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  },
});
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  { anthropic: factory },
  {},
);
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(join(dir, "epipe.json"))}, "stream", "test/m1", true, { emitEvents: true, ephemeral: true, quiet: true, tools: [createTestShellTool({ cwd: ${JSON.stringify(dir)} })] });
process.exit(code);
`;
      const child = spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let out = "";
      let stderr = "";
      let closedPipe = false;
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString("utf8");
        if (!closedPipe && out.includes("CHUNK_1")) {
          closedPipe = true;
          child.stdout?.destroy();
        }
      });
      child.stderr?.on("data", (c: Buffer) => {
        stderr += c.toString("utf8");
      });
      child.on("close", (code) => res({ code, stderr }));
    });
    assert.equal(epipeRes.code, signalExitCode("SIGPIPE"), `stderr=${epipeRes.stderr}`);
    assert.doesNotMatch(epipeRes.stderr, /Unhandled 'error' event|ERR_UNHANDLED_ERROR/i);

    // Verify detached bash + sleep processes were torn down
    assert.equal(existsSync(pidsFile), true);
    const [bashPid, sleepPid] = readFileSync(pidsFile, "utf8")
      .trim()
      .split(/\s+/)
      .map(Number);
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(isAlive(bashPid!), false, `bash pid ${bashPid} should be terminated`);
    assert.equal(isAlive(sleepPid!), false, `sleep pid ${sleepPid} should be terminated`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
