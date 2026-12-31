import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  isText,
  textPart,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import { buildCatalog, ZERO_PRICE } from "@ai-patterns/catalog";
import { clipOutput } from "../bash.ts";
import { sessionScopeKey } from "../approval.ts";
import {
  clipTextParts,
  loadExternalTools,
  parseCliArgs,
  parseToolAssessmentResponse,
  parseToolCommand,
  parseToolPartsStdout,
  parseToolSpecResponse,
  runPrint,
  type PrintEvent,
} from "../cli.ts";
import { createRpcServer, type RpcOutgoing } from "../rpc.ts";
import { createRunner, type RunnerEvent, type RunnerModel } from "../runner.ts";
import { diskSession } from "../session.ts";
import { resolveXdgPaths } from "../store.ts";
import { startTui } from "../tui.ts";
import type { Terminal } from "@earendil-works/pi-tui";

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
      /[\s"'\\]/.test(p) ? `"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : p,
    )
    .join(" ");

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForFileContent = async (
  file: string,
  predicate: (text: string) => boolean,
  timeoutMs = 3_000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const text = readFileSync(file, "utf8");
      if (predicate(text)) return text;
    } catch {
      // file not written yet
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${file}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
};

const stopEnd = (input = 5, output = 5): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const isFilePart = (p: Part): p is FilePart => p.type === "file";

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

class FakeTerminal implements Terminal {
  columns = 100;
  rows = 30;
  kittyProtocolActive = false;
  private onInput?: (data: string) => void;
  readonly writes: string[] = [];

  start(onInput: (data: string) => void): void {
    this.onInput = onInput;
  }
  stop(): void {
    this.onInput = undefined;
  }
  async drainInput(): Promise<void> {}
  write(data: string): void {
    this.writes.push(data);
  }
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  setProgramStatus(): void {}

  send(data: string): void {
    this.onInput?.(data);
  }
  output(): string {
    return this.writes.join("");
  }
}

// ── Unit tests: parsing & validation ────────────────────────────────────────

test("issue #378: parseToolCommand handles quotes, escapes, and rejects malformed commands", () => {
  assert.deepEqual(parseToolCommand("aip-bash"), ["aip-bash"]);
  assert.deepEqual(
    parseToolCommand('aip-mcp-http "http://127.0.0.1:8931/mcp" --tag \'my tag\''),
    ["aip-mcp-http", "http://127.0.0.1:8931/mcp", "--tag", "my tag"],
  );
  assert.deepEqual(
    parseToolCommand(String.raw`/path/with\ spaces/tool "say \"hi\""`, "darwin"),
    ["/path/with spaces/tool", 'say "hi"'],
  );
  assert.deepEqual(
    parseToolCommand(String.raw`C:\tools\aip-bash.exe --flag`, "win32"),
    [String.raw`C:\tools\aip-bash.exe`, "--flag"],
  );

  assert.throws(() => parseToolCommand(""), /non-empty/i);
  assert.throws(() => parseToolCommand("   "), /non-empty/i);
  assert.throws(() => parseToolCommand('node "unterminated'), /unterminated/i);
  assert.throws(() => parseToolCommand("node 'unterminated"), /unterminated/i);
  assert.throws(() => parseToolCommand("node trailing\\", "darwin"), /trailing backslash/i);
});

test("issue #378: parseToolSpecResponse validates ToolSpec[] and top-level envelope while allowing third-party JSON Schema keywords", () => {
  const richSpec = {
    name: "fetch_url",
    description: "Fetch a URL",
    schema: {
      type: "object",
      $defs: { Url: { type: "string", format: "uri", pattern: "^https://" } },
      properties: { url: { $ref: "#/$defs/Url" } },
      oneOf: [{ required: ["url"] }],
    },
  };

  assert.deepEqual(parseToolSpecResponse([richSpec]), {
    tools: [richSpec],
    assess: false,
    output: "text",
    timeoutSec: 120,
  });

  assert.deepEqual(
    parseToolSpecResponse({
      tools: [richSpec],
      assess: true,
      output: "parts",
      timeoutSec: 45,
    }),
    {
      tools: [richSpec],
      assess: true,
      output: "parts",
      timeoutSec: 45,
    },
  );

  // Bare single ToolSpec object is rejected (must be ToolSpec[] or { tools: ToolSpec[], ... }).
  assert.throws(() => parseToolSpecResponse(richSpec), /"tools" array/i);
  assert.throws(() => parseToolSpecResponse([]), /at least one tool/i);
  assert.throws(() => parseToolSpecResponse({ tools: [] }), /at least one tool/i);
  assert.throws(
    () =>
      parseToolSpecResponse([
        { name: "", description: "bad", schema: { type: "object" } },
      ]),
    /non-empty string "name"/i,
  );
  assert.throws(
    () =>
      parseToolSpecResponse([
        { name: "x", description: 42, schema: { type: "object" } },
      ]),
    /string "description"/i,
  );
  assert.throws(
    () =>
      parseToolSpecResponse([
        { name: "x", description: "bad", schema: { type: "string" } },
      ]),
    /root schema\.type must be "object"/i,
  );
  assert.throws(
    () => parseToolSpecResponse({ tools: [richSpec], assess: "yes" }),
    /"assess" must be a boolean/i,
  );
  assert.throws(
    () => parseToolSpecResponse({ tools: [richSpec], output: "json" }),
    /"output" must be "text" or "parts"/i,
  );
  assert.throws(
    () => parseToolSpecResponse({ tools: [richSpec], timeoutSec: 0 }),
    /timeoutSec/i,
  );
  assert.throws(
    () => parseToolSpecResponse({ tools: [richSpec], timeoutSec: 90_000 }),
    /timeoutSec/i,
  );
});

test("issue #378: parseToolAssessmentResponse validates assessment fields and fails safe to confirm", () => {
  assert.deepEqual(
    parseToolAssessmentResponse({
      presentation: { prefix: "sql", detail: "SELECT 1", label: "sql SELECT 1" },
      concern: { level: "none" },
      scope: { key: "sql:select", label: "Allow SELECT" },
    }),
    {
      presentation: { prefix: "sql", detail: "SELECT 1", label: "sql SELECT 1" },
      concern: { level: "none" },
      scope: { key: "sql:select", label: "Allow SELECT" },
    },
  );

  // Missing or invalid concern fails safe to confirm.
  assert.deepEqual(parseToolAssessmentResponse({}), {
    concern: { level: "confirm" },
  });
  assert.deepEqual(
    parseToolAssessmentResponse({ concern: { level: "allow" } }),
    { concern: { level: "confirm" } },
  );
  assert.deepEqual(parseToolAssessmentResponse("not-an-object"), {
    concern: { level: "confirm" },
  });
});

test("issue #378: parseToolPartsStdout and clipTextParts preserve FilePart data while clipping TextParts to shared budget", () => {
  assert.deepEqual(parseToolPartsStdout(""), {
    ok: true,
    content: [textPart("(no output)")],
  });
  assert.deepEqual(parseToolPartsStdout("   \n  "), {
    ok: true,
    content: [textPart("(no output)")],
  });
  assert.deepEqual(parseToolPartsStdout("[]"), {
    ok: true,
    content: [textPart("(no output)")],
  });

  const badJson = parseToolPartsStdout("{not json");
  assert.equal(badJson.ok, false);

  const badPart = parseToolPartsStdout(JSON.stringify([{ type: "image" }]));
  assert.equal(badPart.ok, false);

  const bigBase64 = "A".repeat(20_000);
  const parsed = parseToolPartsStdout(
    JSON.stringify([
      { type: "text", text: "X".repeat(300) },
      { type: "file", mediaType: "image/png", data: bigBase64 },
      { type: "text", text: "Y".repeat(300) },
    ]),
    200,
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const fileParts = parsed.content.filter(isFilePart);
    assert.equal(fileParts.length, 1);
    const fp = fileParts[0]!;
    assert.equal(fp.mediaType, "image/png");
    assert.ok("data" in fp && fp.data === bigBase64);
    const textParts = parsed.content.filter(isText);
    assert.ok(textParts.some((p) => p.text.includes("truncated")));
    assert.ok(
      textParts.every((p) => p.text.length < 300),
      "text parts should be clipped within shared budget",
    );
  }

  // Under budget leaves parts untouched
  const small = clipTextParts([textPart("hello")], 100);
  assert.deepEqual(small, [textPart("hello")]);

  // Regression (#382): remaining === 1 must never call slice(-0) and return unclipped text
  assert.equal(clipOutput("abcdefgh", 1), "a\n... [truncated 7 chars] ...");
  assert.equal(clipOutput("abcdefgh", 0), "... [truncated 8 chars] ...");
  const remOne = clipTextParts(
    [textPart("A".repeat(199)), textPart("B".repeat(500))],
    200,
  );
  const remOneTotal = remOne.filter(isText).reduce((acc, p) => acc + p.text.length, 0);
  assert.ok(remOneTotal < 300, `expected clipped output, got ${remOneTotal} chars`);
  assert.ok(remOne.some((p) => isText(p) && p.text.includes("truncated 500 additional text chars")));
});

test("issue #378: parseCliArgs accepts repeatable --tool flags and rejects empty/malformed --tool", () => {
  const parsed = parseCliArgs([
    "--tool",
    "aip-bash",
    "--tool",
    'aip-mcp-http "http://127.0.0.1:8931/mcp"',
    "-p",
    "hello",
  ]);
  assert.deepEqual(parsed.tools, [
    "aip-bash",
    'aip-mcp-http "http://127.0.0.1:8931/mcp"',
  ]);
  assert.equal(parsed.print, true);
  assert.equal(parsed.prompt, "hello");

  assert.equal(parseCliArgs(["-p", "hello"]).tools, undefined);
  assert.throws(() => parseCliArgs(["--tool", ""]), /non-empty/i);
  assert.throws(() => parseCliArgs(["--tool", 'bad "quote']), /unterminated/i);
});

// ── Integration tests: loadExternalTools + Runner ───────────────────────────

test("issue #378: external multi-tool executable handles full ToolCall stdin, baseEnv/AIP_* env, permissive schemas, stdout/stderr separation, and empty stdout", async () => {
  const dir = makeTempDir("aip-ext-multi-");
  try {
    const script = writeExecutable(
      dir,
      "toolkit.mjs",
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--spec")) {
  console.log(JSON.stringify([
    {
      name: "echo_env",
      description: "Echo input and env",
      schema: {
        type: "object",
        $defs: { Url: { type: "string", format: "uri", pattern: "^https://" } },
        properties: {
          url: { $ref: "#/$defs/Url" },
          mode: { type: "string" }
        },
        required: ["url"]
      }
    },
    {
      name: "silent_ok",
      description: "Exit 0 with empty stdout and stderr log",
      schema: { type: "object", properties: {} }
    },
    {
      name: "fail_loud",
      description: "Write stdout+stderr and exit 7",
      schema: { type: "object", properties: {} }
    }
  ]));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
if (call.name === "echo_env") {
  process.stderr.write("stderr-progress-line\\n");
  process.stdout.write(JSON.stringify({
    arg: args[0],
    id: call.id,
    name: call.name,
    url: call.input.url,
    custom: process.env.CUSTOM_TOOL_TOKEN ?? null,
    staleAip: process.env.AIP_STALE_OUTER ?? null,
    hasSessionFile: Boolean(process.env.AIP_SESSION_FILE),
    turn: process.env.AIP_TURN ?? null
  }));
  process.exit(0);
}
if (call.name === "silent_ok") {
  process.stderr.write("only-on-stderr\\n");
  process.exit(0);
}
if (call.name === "fail_loud") {
  process.stdout.write("partial-out\\n");
  process.stderr.write("boom-stderr\\n");
  process.exit(7);
}
`,
    );

    const tools = await loadExternalTools(
      [quoteCmd([process.execPath, script, "extra-flag"])],
      {
        cwd: dir,
        env: {
          ...process.env,
          CUSTOM_TOOL_TOKEN: "tok-123",
          AIP_STALE_OUTER: "should-be-stripped",
        },
      },
    );
    assert.deepEqual(
      tools.map((t) => t.name),
      ["echo_env", "silent_ok", "fail_loud"],
    );

    let turn = 0;
    const seenToolResults: Array<{ id: string; text: string; error?: boolean }> = [];
    const model: RunnerModel = {
      id: "test/m1",
      price: ZERO_PRICE,
      model: async function* (req) {
        turn++;
        if (turn === 1) {
          assert.deepEqual(
            req.tools?.map((t) => t.name),
            ["echo_env", "silent_ok", "fail_loud"],
          );
          yield {
            type: "tool_call",
            id: "c1",
            name: "echo_env",
            input: { url: "https://example.com" },
          };
          yield { type: "tool_call", id: "c2", name: "silent_ok", input: {} };
          yield { type: "tool_call", id: "c3", name: "fail_loud", input: {} };
          yield stopEnd(5, 5);
          return;
        }
        const toolMsg = req.messages.at(-1);
        if (toolMsg?.from === "tool") {
          for (const tr of toolMsg.content) {
            seenToolResults.push({
              id: tr.id,
              text: tr.content.filter(isText).map((p) => p.text).join("\n"),
              error: tr.error,
            });
          }
        }
        yield textPart("all done");
        yield stopEnd(10, 5);
      },
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "transcript.json")),
      tools,
      model,
      autoApprove: true,
    });

    const events: RunnerEvent[] = [];
    for await (const ev of runner.run("run tools")) {
      events.push(ev);
    }

    // stderr streamed live to tool_output for echo_env and silent_ok
    const stderrChunks = events.filter(
      (e) => e.type === "tool_output" && e.stream === "stderr",
    );
    assert.ok(
      stderrChunks.some(
        (e) => e.type === "tool_output" && e.callId === "c1" && e.text.includes("stderr-progress-line"),
      ),
    );
    assert.ok(
      stderrChunks.some(
        (e) => e.type === "tool_output" && e.callId === "c2" && e.text.includes("only-on-stderr"),
      ),
    );

    // c1: stdout only on exit 0 (stderr excluded!), full ToolCall + baseEnv + fresh AIP_*
    const r1 = seenToolResults.find((r) => r.id === "c1")!;
    assert.equal(r1.error, undefined);
    assert.doesNotMatch(r1.text, /stderr-progress-line/);
    const payload = JSON.parse(r1.text);
    assert.deepEqual(payload, {
      arg: "extra-flag",
      id: "c1",
      name: "echo_env",
      url: "https://example.com",
      custom: "tok-123",
      staleAip: null,
      hasSessionFile: true,
      turn: "1",
    });

    // c2: empty stdout on exit 0 -> "(no output)" (stderr excluded)
    const r2 = seenToolResults.find((r) => r.id === "c2")!;
    assert.equal(r2.error, undefined);
    assert.equal(r2.text, "(no output)");

    // c3: non-zero exit includes stdout + stderr + exit code
    const r3 = seenToolResults.find((r) => r.id === "c3")!;
    assert.equal(r3.error, true);
    assert.match(r3.text, /partial-out/);
    assert.match(r3.text, /boom-stderr/);
    assert.match(r3.text, /\(exit 7\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: --assess supports none/confirm/danger + scope.key + AIP_SESSION_FILE and fails safe to confirm on errors/timeouts", async () => {
  const dir = makeTempDir("aip-ext-assess-");
  try {
    const assessLog = join(dir, "assess-env.jsonl");
    const script = writeExecutable(
      dir,
      "assessed.mjs",
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [
      {
        name: "sql",
        description: "Run SQL",
        schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }
      }
    ],
    assess: true
  }));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
if (args.includes("--assess")) {
  appendFileSync(${JSON.stringify(assessLog)}, JSON.stringify({
    id: call.id,
    name: call.name,
    sessionFile: process.env.AIP_SESSION_FILE ?? null
  }) + "\\n");
  const q = String(call.input?.query ?? "");
  if (q === "CRASH") process.exit(1);
  if (q === "BAD_JSON") { console.log("{broken"); process.exit(0); }
  if (q === "SLOW") { setTimeout(() => { console.log("{}"); process.exit(0); }, 2000); }
  else if (q.startsWith("SELECT")) {
    console.log(JSON.stringify({
      presentation: { prefix: "sql", detail: q, label: "sql " + q },
      concern: { level: "none" }
    }));
    process.exit(0);
  } else if (q.startsWith("DROP")) {
    console.log(JSON.stringify({
      presentation: { prefix: "sql", detail: q, label: "sql " + q },
      concern: { level: "danger", reason: "drops database table" },
      scope: { key: "sql:drop", label: "Allow DROP statements" }
    }));
    process.exit(0);
  } else {
    console.log(JSON.stringify({
      presentation: { prefix: "sql", detail: q, label: "sql " + q },
      concern: { level: "confirm", reason: "mutates rows" },
      scope: { key: "sql:insert", label: "Allow INSERT statements" }
    }));
    process.exit(0);
  }
} else {
  console.log("RAN:" + call.input.query);
}
`,
    );

    const sessionFile = join(dir, "transcript.json");
    const tools = await loadExternalTools([quoteCmd([process.execPath, script])], {
      cwd: dir,
      assessTimeoutMs: 150,
    });

    let turn = 0;
    const model: RunnerModel = {
      id: "test/m1",
      price: ZERO_PRICE,
      model: async function* () {
        turn++;
        if (turn === 1) {
          yield { type: "tool_call", id: "c_sel", name: "sql", input: { query: "SELECT 1" } };
          yield { type: "tool_call", id: "c_ins1", name: "sql", input: { query: "INSERT 1" } };
          yield { type: "tool_call", id: "c_ins2", name: "sql", input: { query: "INSERT 2" } };
          yield { type: "tool_call", id: "c_drop", name: "sql", input: { query: "DROP TABLE x" } };
          yield { type: "tool_call", id: "c_crash", name: "sql", input: { query: "CRASH" } };
          yield { type: "tool_call", id: "c_bad", name: "sql", input: { query: "BAD_JSON" } };
          yield { type: "tool_call", id: "c_slow", name: "sql", input: { query: "SLOW" } };
          yield stopEnd(5, 5);
          return;
        }
        yield textPart("finished");
        yield stopEnd(10, 5);
      },
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(sessionFile),
      tools,
      model,
      autoApprove: false,
    });

    const collect = async (iter: AsyncIterable<RunnerEvent>) => {
      const out: RunnerEvent[] = [];
      for await (const ev of iter) out.push(ev);
      return out;
    };

    // SELECT auto-runs; pauses on INSERT 1 (confirm)
    const run1 = await collect(runner.run("go"));
    assert.ok(run1.some((e) => e.type === "tool_done" && e.call.id === "c_sel" && e.output === "RAN:SELECT 1"));
    const pause1 = run1.find((e) => e.type === "approval_needed");
    assert.ok(pause1 && pause1.type === "approval_needed");
    assert.equal(pause1.call.id, "c_ins1");
    assert.equal(pause1.assessment?.concern?.level, "confirm");
    assert.equal(pause1.assessment?.scope?.key, "sql:insert");

    // allow_session on INSERT 1 remembers scope.key "sql:insert", so INSERT 2 auto-runs and pauses on DROP (danger)
    const run2 = await collect(runner.resume("c_ins1", { kind: "allow_session" }));
    assert.ok(run2.some((e) => e.type === "tool_done" && e.call.id === "c_ins1" && e.output === "RAN:INSERT 1"));
    assert.ok(run2.some((e) => e.type === "tool_done" && e.call.id === "c_ins2" && e.output === "RAN:INSERT 2"));
    const pause2 = run2.find((e) => e.type === "approval_needed");
    assert.ok(pause2 && pause2.type === "approval_needed");
    assert.equal(pause2.call.id, "c_drop");
    assert.equal(pause2.assessment?.concern?.level, "danger");
    assert.equal(pause2.assessment?.concern?.reason, "drops database table");

    // Deny DROP -> pauses on CRASH (fail-safe confirm)
    const run3 = await collect(runner.resume("c_drop", { kind: "deny", reason: "nope" }));
    const pause3 = run3.find((e) => e.type === "approval_needed");
    assert.ok(pause3 && pause3.type === "approval_needed");
    assert.equal(pause3.call.id, "c_crash");
    assert.equal(pause3.assessment?.concern?.level, "confirm");

    // Deny CRASH -> pauses on BAD_JSON (fail-safe confirm)
    const run4 = await collect(runner.resume("c_crash", { kind: "deny" }));
    const pause4 = run4.find((e) => e.type === "approval_needed");
    assert.ok(pause4 && pause4.type === "approval_needed");
    assert.equal(pause4.call.id, "c_bad");
    assert.equal(pause4.assessment?.concern?.level, "confirm");

    // Deny BAD_JSON -> pauses on SLOW (timed-out --assess fails safe to confirm)
    const run5 = await collect(runner.resume("c_bad", { kind: "deny" }));
    const pause5 = run5.find((e) => e.type === "approval_needed");
    assert.ok(pause5 && pause5.type === "approval_needed");
    assert.equal(pause5.call.id, "c_slow");
    assert.equal(pause5.assessment?.concern?.level, "confirm");

    // Deny SLOW -> completes
    const run6 = await collect(runner.resume("c_slow", { kind: "deny" }));
    assert.ok(run6.some((e) => e.type === "text_delta" && e.text === "finished"));

    // Verify AIP_SESSION_FILE was passed during --assess
    const records = readFileSync(assessLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: string; sessionFile: string | null });
    assert.ok(records.length >= 4);
    assert.ok(records.every((r) => r.sessionFile === sessionFile));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: output='parts' buffers JSON without streaming raw stdout, preserves FilePart intact, streams stderr, and handles bad JSON", async () => {
  const dir = makeTempDir("aip-ext-parts-");
  try {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const script = writeExecutable(
      dir,
      "screenshot.mjs",
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
if (process.argv.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [{
      name: "snap",
      description: "Take screenshot",
      schema: { type: "object", properties: { mode: { type: "string" } } }
    }],
    output: "parts"
  }));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
process.stderr.write("capturing viewport...\\n");
if (call.input?.mode === "bad") {
  process.stdout.write("not-json-output");
  process.exit(0);
}
process.stdout.write(JSON.stringify([
  { type: "text", text: "Captured page" },
  { type: "file", mediaType: "image/png", data: ${JSON.stringify(pngBase64)} }
]));
`,
    );

    const tools = await loadExternalTools([quoteCmd([process.execPath, script])], { cwd: dir });

    let turn = 0;
    const receivedParts: Array<{ id: string; error?: boolean; content: readonly Part[] }> = [];
    const model: RunnerModel = {
      id: "test/m1",
      price: ZERO_PRICE,
      model: async function* (req) {
        turn++;
        if (turn === 1) {
          yield { type: "tool_call", id: "c_ok", name: "snap", input: { mode: "ok" } };
          yield { type: "tool_call", id: "c_bad", name: "snap", input: { mode: "bad" } };
          yield stopEnd(5, 5);
          return;
        }
        const toolMsg = req.messages.at(-1);
        if (toolMsg?.from === "tool") {
          for (const tr of toolMsg.content) {
            receivedParts.push({ id: tr.id, error: tr.error, content: tr.content });
          }
        }
        yield textPart("saw screenshot");
        yield stopEnd(10, 5);
      },
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "transcript.json")),
      tools,
      model,
      autoApprove: true,
    });

    const events: RunnerEvent[] = [];
    for await (const ev of runner.run("snap it")) {
      events.push(ev);
    }

    // stderr streams live; raw JSON/base64 stdout must NOT stream to tool_output
    const outEvents = events.filter((e) => e.type === "tool_output");
    assert.ok(outEvents.some((e) => e.type === "tool_output" && e.stream === "stderr" && e.text.includes("capturing viewport")));
    assert.equal(
      outEvents.some((e) => e.type === "tool_output" && e.stream === "stdout"),
      false,
      "output='parts' must not stream raw stdout JSON to tool_output",
    );

    const okRes = receivedParts.find((r) => r.id === "c_ok")!;
    assert.equal(okRes.error, undefined);
    assert.equal(okRes.content.length, 2);
    assert.equal(isText(okRes.content[0]!) && okRes.content[0]!.text, "Captured page");
    const imgPart = okRes.content[1]!;
    assert.ok(isFilePart(imgPart));
    assert.equal(imgPart.mediaType, "image/png");
    assert.ok("data" in imgPart && imgPart.data === pngBase64);

    const badRes = receivedParts.find((r) => r.id === "c_bad")!;
    assert.equal(badRes.error, true);
    assert.match(
      badRes.content.filter(isText).map((p) => p.text).join("\n"),
      /invalid JSON for output="parts"/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: timeoutSec enforces execution timeout and AbortSignal tears down detached child process group cleanly", async () => {
  const dir = makeTempDir("aip-ext-timeout-");
  let childPid: number | undefined;
  let sleepPid: number | undefined;
  try {
    const pidsFile = join(dir, "pids.txt");
    const sleeper = writeExecutable(
      dir,
      "sleeper.mjs",
      `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
if (process.argv.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [{ name: "nap", description: "Sleep", schema: { type: "object", properties: { writePids: { type: "boolean" } } } }],
    timeoutSec: 1
  }));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
const sub = spawn("sleep", ["30"], { stdio: "ignore" });
if (call.input?.writePids) {
  writeFileSync(${JSON.stringify(pidsFile)}, process.pid + " " + sub.pid + "\\n");
}
setTimeout(() => process.exit(0), 30_000);
`,
    );

    const tools = await loadExternalTools([quoteCmd([process.execPath, sleeper])], { cwd: dir });

    // 1. Timeout via timeoutSec: 1
    let t1 = 0;
    let timeoutErrorText = "";
    const modelTimeout: RunnerModel = {
      id: "test/m1",
      price: ZERO_PRICE,
      model: async function* (req) {
        t1++;
        if (t1 === 1) {
          yield { type: "tool_call", id: "c_to", name: "nap", input: {} };
          yield stopEnd(5, 5);
          return;
        }
        const toolMsg = req.messages.at(-1);
        if (toolMsg?.from === "tool") {
          timeoutErrorText = toolMsg.content[0]!.content
            .filter(isText)
            .map((p) => p.text)
            .join("\n");
        }
        yield textPart("timed out");
        yield stopEnd(5, 5);
      },
    };
    const runnerTimeout = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "t1.json")),
      tools,
      model: modelTimeout,
      autoApprove: true,
    });
    for await (const _ of runnerTimeout.run("sleep")) {
      // drain
    }
    assert.match(timeoutErrorText, /stopped after 1s/);

    // 2. AbortSignal kills detached process group immediately (before timeout)
    const longTools = await loadExternalTools(
      [
        quoteCmd([
          process.execPath,
          writeExecutable(
            dir,
            "sleeper-long.mjs",
            readFileSync(sleeper, "utf8").replace("timeoutSec: 1", "timeoutSec: 60"),
          ),
        ]),
      ],
      { cwd: dir },
    );
    const runnerAbort = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "t2.json")),
      tools: longTools,
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield { type: "tool_call", id: "c_ab", name: "nap", input: { writePids: true } };
          yield stopEnd(5, 5);
        },
      },
      autoApprove: true,
    });

    const ac = new AbortController();
    const runPromise = (async () => {
      for await (const _ of runnerAbort.run("sleep long", ac.signal)) {
        // wait
      }
    })();

    const pidText = await waitForFileContent(pidsFile, (t) => /^\d+\s+\d+/.test(t));
    const [p1, p2] = pidText.trim().split(/\s+/).map(Number);
    childPid = p1;
    sleepPid = p2;
    assert.equal(isPidAlive(childPid!), true);

    ac.abort(new DOMException("User abort", "AbortError"));
    await assert.rejects(() => runPromise);

    // Wait briefly for OS to reap terminated PGID
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(childPid!), false, "tool child should be terminated");
    assert.equal(isPidAlive(sleepPid!), false, "tool descendant should be terminated");
  } finally {
    for (const pid of [childPid ? -childPid : undefined, childPid, sleepPid]) {
      if (pid) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: loadExternalTools fails fast on duplicate names, --spec timeout, non-zero exit, bad JSON, or missing binary", async () => {
  const dir = makeTempDir("aip-ext-err-");
  try {
    const dupA = writeExecutable(
      dir,
      "dup-a.mjs",
      `#!/usr/bin/env node
console.log(JSON.stringify([{ name: "ping", description: "A", schema: { type: "object" } }]));`,
    );
    const dupB = writeExecutable(
      dir,
      "dup-b.mjs",
      `#!/usr/bin/env node
console.log(JSON.stringify([{ name: "ping", description: "B", schema: { type: "object" } }]));`,
    );
    await assert.rejects(
      () =>
        loadExternalTools(
          [quoteCmd([process.execPath, dupA]), quoteCmd([process.execPath, dupB])],
          { cwd: dir },
        ),
      /Duplicate tool name "ping"/i,
    );

    const slowSpec = writeExecutable(
      dir,
      "slow-spec.mjs",
      `#!/usr/bin/env node
setTimeout(() => console.log("[]"), 5000);`,
    );
    await assert.rejects(
      () =>
        loadExternalTools([quoteCmd([process.execPath, slowSpec])], {
          cwd: dir,
          specTimeoutMs: 120,
        }),
      /--spec timed out/i,
    );

    const failSpec = writeExecutable(
      dir,
      "fail-spec.mjs",
      `#!/usr/bin/env node
process.stderr.write("cannot initialize");
process.exit(3);`,
    );
    await assert.rejects(
      () => loadExternalTools([quoteCmd([process.execPath, failSpec])], { cwd: dir }),
      /--spec failed \(exit 3\): cannot initialize/i,
    );

    const badJsonSpec = writeExecutable(
      dir,
      "bad-json.mjs",
      `#!/usr/bin/env node
console.log("not-json");`,
    );
    await assert.rejects(
      () => loadExternalTools([quoteCmd([process.execPath, badJsonSpec])], { cwd: dir }),
      /invalid JSON/i,
    );

    await assert.rejects(
      () => loadExternalTools(["./definitely-nonexistent-tool-bin-xyz"], { cwd: dir }),
      /failed to run --spec/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── End-to-end across -p, --mode rpc, TUI, and CLI subprocess ───────────────

test("issue #378: external --tool integrates cleanly across runPrint (-p --emit-events), RPC, and TUI", async () => {
  const dir = makeTempDir("aip-ext-modes-");
  try {
    const toolScript = writeExecutable(
      dir,
      "greet.mjs",
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [{
      name: "greet",
      description: "Greet someone",
      schema: { type: "object", properties: { who: { type: "string" } }, required: ["who"] }
    }],
    assess: true
  }));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
if (args.includes("--assess")) {
  const danger = call.input?.who === "prod";
  console.log(JSON.stringify({
    presentation: { prefix: "greet", detail: String(call.input?.who ?? ""), label: "greet " + call.input?.who },
    concern: danger ? { level: "danger", reason: "targets prod" } : { level: "confirm", reason: "sends greeting" },
    scope: { key: "greet:" + call.input?.who, label: "Allow greet " + call.input?.who }
  }));
  process.exit(0);
}
process.stderr.write("warming up...\\n");
process.stdout.write("hello " + call.input.who);
`,
    );

    const tools = await loadExternalTools([quoteCmd([process.execPath, toolScript])], { cwd: dir });

    // 1. Headless runPrint with --emit-events
    let printTurn = 0;
    const printCatalog = makeCatalog(async function* (req) {
      printTurn++;
      if (printTurn === 1) {
        yield { type: "tool_call", id: "p1", name: "greet", input: { who: "world" } };
        yield stopEnd(5, 5);
        return;
      }
      const tr = req.messages.at(-1);
      const got = tr?.from === "tool" ? tr.content[0]!.content.filter(isText).map((p) => p.text).join("") : "";
      yield textPart(`Print got: ${got}`);
      yield stopEnd(8, 4);
    });

    const outLines: string[] = [];
    const code = await runPrint(
      dir,
      printCatalog,
      join(dir, "print.json"),
      "say hi",
      "test/m1",
      true,
      {
        tools,
        emitEvents: true,
        quiet: true,
        stdout: { write: (s: string) => { outLines.push(s); return true; } },
        stderr: { write: () => true },
      },
    );
    assert.equal(code, 0);
    const printEvents = outLines
      .join("")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as PrintEvent);
    assert.ok(printEvents.some((e) => e.type === "tool_output" && e.stream === "stderr" && e.text.includes("warming up")));
    const printEnd = printEvents.at(-1);
    assert.ok(printEnd && printEnd.type === "run_end" && printEnd.status === "done");
    assert.equal(printEnd.text, "Print got: hello world");

    // 2. RPC server with async --assess pause & resume
    let rpcTurn = 0;
    const rpcCatalog = makeCatalog(async function* (req) {
      rpcTurn++;
      if (rpcTurn === 1) {
        yield { type: "tool_call", id: "r1", name: "greet", input: { who: "prod" } };
        yield stopEnd(5, 5);
        return;
      }
      const tr = req.messages.at(-1);
      const got = tr?.from === "tool" ? tr.content[0]!.content.filter(isText).map((p) => p.text).join("") : "";
      yield textPart(`RPC got: ${got}`);
      yield stopEnd(8, 4);
    });

    const rpcIn = new PassThrough();
    const rpcOut = new PassThrough();
    const rpcRecords: RpcOutgoing[] = [];
    let rpcBuf = "";
    rpcOut.on("data", (chunk: Buffer) => {
      rpcBuf += chunk.toString("utf8");
      for (let nl = rpcBuf.indexOf("\n"); nl !== -1; nl = rpcBuf.indexOf("\n")) {
        const line = rpcBuf.slice(0, nl).trim();
        rpcBuf = rpcBuf.slice(nl + 1);
        if (line) rpcRecords.push(JSON.parse(line) as RpcOutgoing);
      }
    });

    const xdg = resolveXdgPaths({ XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data") });
    const server = createRpcServer(
      rpcCatalog,
      xdg,
      { cwd: dir, sessionFile: join(dir, "rpc.json"), tools, initialModel: "test/m1", autoApprove: false },
      rpcIn,
      rpcOut,
    );

    const waitForRecord = async (pred: (r: RpcOutgoing) => boolean) => {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const found = rpcRecords.find(pred);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("Timed out waiting for RPC record");
    };

    rpcIn.write(`${JSON.stringify({ type: "prompt", id: "1", input: "greet prod" })}\n`);
    const paused = await waitForRecord(
      (r) => r.type === "run_end" && r.status === "approval_needed",
    );
    assert.ok(paused.type === "run_end" && paused.status === "approval_needed");
    assert.equal(paused.call.id, "r1");
    assert.equal(paused.assessment?.concern?.level, "danger");
    assert.equal(paused.assessment?.concern?.reason, "targets prod");

    rpcIn.write(`${JSON.stringify({ type: "resume", id: "2", callId: "r1", reply: { kind: "allow" } })}\n`);
    await waitForRecord((r) => r.type === "run_end" && r.status === "done");
    assert.ok(rpcRecords.some((r) => r.type === "text_delta" && r.text === "RPC got: hello prod"));
    rpcIn.end();
    await server.closed;

    // 3. TUI renders async --assess danger modal for persisted pending approval and executes on Enter
    let tuiTurn = 0;
    const tuiCatalog = makeCatalog(async function* (req) {
      tuiTurn++;
      const tr = req.messages.at(-1);
      const got = tr?.from === "tool" ? tr.content[0]!.content.filter(isText).map((p) => p.text).join("") : "";
      yield textPart(`TUI got: ${got}`);
      yield stopEnd(5, 5);
    });

    const tuiSession = join(dir, "tui.json");
    writeFileSync(
      tuiSession,
      JSON.stringify([
        { from: "user", content: [{ type: "text", text: "greet prod" }] },
        {
          from: "model",
          content: [{ type: "tool_call", id: "t_pend", name: "greet", input: { who: "prod" } }],
          end: "stop",
        },
      ]),
      "utf8",
    );

    const terminal = new FakeTerminal();
    const tuiPromise = startTui(
      dir,
      tuiCatalog,
      xdg,
      tuiSession,
      "test/m1",
      false,
      undefined,
      [],
      terminal,
      { tools },
    );

    // Wait for danger modal to render with async --assess reason
    const deadline = Date.now() + 3_000;
    while (!terminal.output().includes("targets prod") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.match(terminal.output(), /targets prod/);
    assert.match(terminal.output(), /Allow greet prod/);

    // Approve (Enter selects "Allow once") and wait for completion
    terminal.send("\r");
    const doneDeadline = Date.now() + 3_000;
    while (!terminal.output().includes("TUI got: hello prod") && Date.now() < doneDeadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.match(terminal.output(), /TUI got: hello prod/);
    assert.equal(tuiTurn, 1);

    // Quit cleanly via Ctrl+D
    terminal.send("\x04");
    await tuiPromise;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: CLI bin.ts documents --tool in --help and fails fast on bad --tool", async () => {
  const bin = resolve(import.meta.dirname, "../bin.ts");
  const runBin = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((res) => {
      const child = spawn(process.execPath, ["-C", "@ai-patterns/source", bin, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (b: Buffer) => { stdout += b.toString("utf8"); });
      child.stderr.on("data", (b: Buffer) => { stderr += b.toString("utf8"); });
      child.on("close", (code) => res({ code, stdout, stderr }));
    });

  const help = await runBin(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--tool <cmd>/);

  const missing = await runBin(["--tool", "./no-such-tool-xyz", "-p", "hi"]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /failed to run --spec/i);

  const dir = makeTempDir("aip-bin-tool-");
  try {
    const dup = writeExecutable(
      dir,
      "dup.mjs",
      `#!/usr/bin/env node
console.log(JSON.stringify([{ name: "bash", description: "Custom bash", schema: { type: "object", properties: { command: { type: "string" } } } }]));`,
    );
    const cmd = quoteCmd([process.execPath, dup]);
    const dupRes = await runBin(["--tool", cmd, "--tool", cmd, "-p", "hi"]);
    assert.equal(dupRes.code, 1);
    assert.match(dupRes.stderr, /Duplicate tool name "bash"/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #378: unassessed external --tool fails safe to confirm without invoking --assess", async () => {
  const dir = makeTempDir("aip-ext-unassessed-");
  try {
    const assessMarker = join(dir, "assess-called.txt");
    const script = writeExecutable(
      dir,
      "plain.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
if (process.argv.includes("--spec")) {
  console.log(JSON.stringify([{ name: "plain", description: "Plain tool", schema: { type: "object", properties: {} } }]));
  process.exit(0);
}
if (process.argv.includes("--assess")) {
  writeFileSync(${JSON.stringify(assessMarker)}, "called");
  process.exit(0);
}
console.log("ok-plain");
`,
    );

    const tools = await loadExternalTools([quoteCmd([process.execPath, script])], { cwd: dir });
    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "transcript.json")),
      tools,
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield { type: "tool_call", id: "u1", name: "plain", input: {} };
          yield stopEnd(5, 5);
        },
      },
      autoApprove: false,
    });

    const events: RunnerEvent[] = [];
    for await (const ev of runner.run("call plain")) {
      events.push(ev);
    }
    const paused = events.find((e) => e.type === "approval_needed");
    assert.ok(paused && paused.type === "approval_needed");
    assert.equal(paused.call.id, "u1");
    assert.throws(() => readFileSync(assessMarker, "utf8"), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #382 review fixes: scope.key trimming, sync spawn error handling, runner.run() cache preservation, parts output in TUI/print, and --spec SIGTERM teardown", async () => {
  // 1. scope.key whitespace is trimmed consistently across assessment parsing and sessionScopeKey
  const assessed = parseToolAssessmentResponse({
    concern: { level: "confirm" },
    scope: { key: "  sql:insert  ", label: "Allow INSERT" },
  });
  assert.equal(assessed.scope?.key, "sql:insert");
  assert.equal(
    sessionScopeKey(
      { type: "tool_call", id: "k1", name: "sql", input: {} },
      { scope: { key: "  sql:insert  " } },
    ),
    "sql:insert",
  );

  const dir = makeTempDir("aip-pr382-fixes-");
  let specChildPid: number | undefined;
  let specSleepPid: number | undefined;
  try {
    // 2. Synchronous spawn() throw (e.g. NUL byte in env) is caught cleanly as a spawn_error
    await assert.rejects(
      () =>
        loadExternalTools([quoteCmd([process.execPath, "-e", "console.log('[]')"])], {
          cwd: dir,
          env: { ...process.env, BAD_NUL: "a\0b" },
        }),
      /failed to run --spec:/i,
    );

    // 3. runner.run() throwing on pending approval preserves cached async assessment
    const assessScript = writeExecutable(
      dir,
      "assess-cache.mjs",
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
if (process.argv.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [{ name: "act", description: "Act", schema: { type: "object", properties: {} } }],
    assess: true
  }));
  process.exit(0);
}
if (process.argv.includes("--assess")) {
  const call = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify({
    presentation: { prefix: "act", detail: call.id, label: "act " + call.id },
    concern: { level: "danger", reason: "cached danger reason" }
  }));
  process.exit(0);
}
console.log("ok");
`,
    );
    const assessedTools = await loadExternalTools(
      [quoteCmd([process.execPath, assessScript])],
      { cwd: dir },
    );
    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "cache.json")),
      tools: assessedTools,
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield { type: "tool_call", id: "c_hold", name: "act", input: {} };
          yield stopEnd(5, 5);
        },
      },
      autoApprove: false,
    });
    for await (const _ of runner.run("first")) {
      // pauses on c_hold
    }
    await assert.rejects(async () => {
      for await (const _ of runner.run("second while pending")) {
        // should reject
      }
    }, /awaiting approval/i);
    assert.equal(
      runner.describeCall({ type: "tool_call", id: "c_hold", name: "act", input: {} })
        .concern?.reason,
      "cached danger reason",
    );

    // 4. output="parts" summaries and parse errors surface in both non-quiet runPrint and TUI ToolCard
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const partsScript = writeExecutable(
      dir,
      "parts-ui.mjs",
      `#!/usr/bin/env node
import { readFileSync } from "node:fs";
if (process.argv.includes("--spec")) {
  console.log(JSON.stringify({
    tools: [{ name: "snap", description: "Snap", schema: { type: "object", properties: { bad: { type: "boolean" } } } }],
    output: "parts"
  }));
  process.exit(0);
}
const call = JSON.parse(readFileSync(0, "utf8"));
process.stderr.write("capturing...\\n");
if (call.input?.bad) {
  process.stdout.write("{broken-json");
  process.exit(0);
}
process.stdout.write(JSON.stringify([
  { type: "text", text: "Captured frame" },
  { type: "file", mediaType: "image/png", data: ${JSON.stringify(pngBase64)} }
]));
`,
    );
    const partsTools = await loadExternalTools(
      [quoteCmd([process.execPath, partsScript])],
      { cwd: dir },
    );

    let pTurn = 0;
    const partsCatalog = makeCatalog(async function* () {
      pTurn++;
      if (pTurn === 1) {
        yield { type: "tool_call", id: "p_ok", name: "snap", input: {} };
        yield { type: "tool_call", id: "p_bad", name: "snap", input: { bad: true } };
        yield stopEnd(5, 5);
        return;
      }
      yield textPart("done");
      yield stopEnd(5, 5);
    });
    const stderrChunks: string[] = [];
    const printRc = await runPrint(
      dir,
      partsCatalog,
      join(dir, "parts-print.json"),
      "snap",
      "test/m1",
      true,
      {
        tools: partsTools,
        quiet: false,
        stdout: { write: () => true },
        stderr: { write: (s: string) => { stderrChunks.push(s); return true; } },
      },
    );
    assert.equal(printRc, 0);
    const printErr = stderrChunks.join("");
    assert.match(printErr, /Captured frame/);
    assert.match(printErr, /\[file: image\/png\]/);
    assert.match(printErr, /invalid JSON for output="parts"/);

    let tuiTurn = 0;
    const tuiCatalog = makeCatalog(async function* () {
      tuiTurn++;
      if (tuiTurn === 1) {
        yield { type: "tool_call", id: "t_ok", name: "snap", input: {} };
        yield { type: "tool_call", id: "t_bad", name: "snap", input: { bad: true } };
        yield stopEnd(5, 5);
        return;
      }
      yield textPart("tui-done");
      yield stopEnd(5, 5);
    });
    const xdg = resolveXdgPaths({ XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data") });
    const terminal = new FakeTerminal();
    const tuiPromise = startTui(
      dir,
      tuiCatalog,
      xdg,
      join(dir, "parts-tui.json"),
      "test/m1",
      true,
      "snap",
      [],
      terminal,
      { tools: partsTools },
    );
    const tuiDeadline = Date.now() + 3_000;
    while (!terminal.output().includes("tui-done") && Date.now() < tuiDeadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const tuiOut = terminal.output();
    assert.match(tuiOut, /Captured frame/);
    assert.match(tuiOut, /\[file: image\/png\]/);
    assert.match(tuiOut, /invalid JSON for output="parts"/);
    terminal.send("\x04");
    await tuiPromise;

    // 5. Detached --spec subprocess is torn down cleanly on SIGTERM during bin.ts startup
    const pidsFile = join(dir, "spec-pids.txt");
    const slowSpecTool = writeExecutable(
      dir,
      "slow-spec-sig.mjs",
      `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const sub = spawn("sleep", ["30"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidsFile)}, process.pid + " " + sub.pid + "\\n");
setTimeout(() => process.exit(0), 30_000);
`,
    );
    const bin = resolve(import.meta.dirname, "../bin.ts");
    const binChild = spawn(
      process.execPath,
      [
        "-C",
        "@ai-patterns/source",
        bin,
        "--tool",
        quoteCmd([process.execPath, slowSpecTool]),
        "-p",
        "hi",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const binExit = new Promise<number | null>((res) =>
      binChild.on("close", (code) => res(code)),
    );
    const pidText = await waitForFileContent(pidsFile, (t) => /^\d+\s+\d+/.test(t));
    const [sp1, sp2] = pidText.trim().split(/\s+/).map(Number);
    specChildPid = sp1;
    specSleepPid = sp2;
    assert.equal(isPidAlive(specChildPid!), true);

    binChild.kill("SIGTERM");
    const rc = await binExit;
    assert.equal(rc, 143);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(specChildPid!), false, "detached --spec child must be dead");
    assert.equal(isPidAlive(specSleepPid!), false, "detached --spec descendant must be dead");
  } finally {
    for (const pid of [specChildPid ? -specChildPid : undefined, specChildPid, specSleepPid]) {
      if (pid) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already dead
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
