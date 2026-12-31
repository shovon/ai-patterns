import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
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
  parseMessages,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { buildCatalog, ZERO_PRICE } from "@ai-patterns/catalog";
import { sessionScopeKey } from "../approval.ts";
import { clipOutput } from "../process.ts";
import {
  clipTextParts,
  loadToolServers,
  mapMcpContentBlocks,
  parseCliArgs,
  parseToolAssessmentResponse,
  parseToolCommand,
  RollingByteBuffer,
  runPrint,
  staticAssessmentForMcpTool,
  type PrintEvent,
} from "../cli.ts";
import { createRpcServer, type RpcOutgoing } from "../rpc.ts";
import { createRunner, type RunnerEvent, type RunnerModel } from "../runner.ts";
import { diskSession } from "../session.ts";
import { resolveXdgPaths, sessionsDirForCwd } from "../store.ts";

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

const isFilePart = (p: Part): p is FilePart => p.type === "file";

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
      // not written yet
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${file}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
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

// ── Unit tests ──────────────────────────────────────────────────────────────

test("issue #383: parseToolCommand, RollingByteBuffer, staticAssessmentForMcpTool, parseToolAssessmentResponse, and clipTextParts", () => {
  // parseToolCommand
  assert.deepEqual(parseToolCommand("aip-bash-mcp"), ["aip-bash-mcp"]);
  assert.deepEqual(
    parseToolCommand('npx -y mcp-remote "https://mcp.example.com/mcp" --tag \'v 1\''),
    ["npx", "-y", "mcp-remote", "https://mcp.example.com/mcp", "--tag", "v 1"],
  );
  assert.deepEqual(
    parseToolCommand(String.raw`/path/with\ spaces/srv "say \"hi\""`, "darwin"),
    ["/path/with spaces/srv", 'say "hi"'],
  );
  assert.deepEqual(
    parseToolCommand(String.raw`C:\tools\mcp-srv.exe --flag`, "win32"),
    [String.raw`C:\tools\mcp-srv.exe`, "--flag"],
  );
  assert.throws(() => parseToolCommand(""), /non-empty/i);
  assert.throws(() => parseToolCommand('bad "quote'), /unterminated/i);
  assert.throws(() => parseToolCommand("trailing\\", "darwin"), /trailing backslash/i);

  // RollingByteBuffer keeps only the newest maxBytes
  const ring = new RollingByteBuffer(10);
  ring.push(Buffer.from("123456"));
  ring.push(Buffer.from("7890"));
  assert.equal(ring.text(), "1234567890");
  ring.push(Buffer.from("abcd"));
  assert.equal(ring.size, 10);
  assert.equal(ring.text(), "567890abcd");
  ring.push(Buffer.from("ABCDEFGHIJKLMNO"));
  assert.equal(ring.size, 10);
  assert.equal(ring.text(), "FGHIJKLMNO");

  // staticAssessmentForMcpTool fails safe to confirm even on readOnlyHint: true
  assert.deepEqual(staticAssessmentForMcpTool({ readOnlyHint: true }), {
    concern: { level: "confirm" },
  });
  assert.deepEqual(staticAssessmentForMcpTool(undefined), {
    concern: { level: "confirm" },
  });
  assert.equal(
    staticAssessmentForMcpTool({ destructiveHint: true }).concern?.level,
    "danger",
  );

  // parseToolAssessmentResponse trims scope.key and respects custom fallbackConcern
  const parsed = parseToolAssessmentResponse({
    presentation: { prefix: "sql", detail: "SELECT 1", label: "sql SELECT 1" },
    concern: { level: "none" },
    scope: { key: "  sql:select  ", label: "Allow SELECT" },
  });
  assert.equal(parsed.scope?.key, "sql:select");
  assert.equal(
    sessionScopeKey({ type: "tool_call", id: "1", name: "sql", input: {} }, { scope: { key: "  sql:select  " } }),
    "sql:select",
  );
  assert.deepEqual(
    parseToolAssessmentResponse({}, { level: "danger", reason: "fallback" }),
    { concern: { level: "danger", reason: "fallback" } },
  );

  // mapMcpContentBlocks & clipTextParts (including remaining === 1 and empty text block regressions)
  assert.deepEqual(mapMcpContentBlocks([]), [textPart("(no output)")]);
  assert.deepEqual(mapMcpContentBlocks([{ type: "text", text: "" }]), [
    textPart("(no output)"),
  ]);
  assert.deepEqual(mapMcpContentBlocks([{ type: "text", text: "   \n" }]), [
    textPart("(no output)"),
  ]);
  const bigBase64 = "A".repeat(20_000);
  const mapped = mapMcpContentBlocks(
    [
      { type: "text", text: "X".repeat(300) },
      { type: "image", mimeType: "image/png", data: bigBase64 },
      { type: "audio", mimeType: "audio/wav", data: "UklGRg==" },
      { type: "resource", resource: { uri: "file:///a.txt", text: "res-text" } },
      { type: "resource", resource: { uri: "file:///b.bin", mimeType: "application/pdf", blob: "JVBERi0=" } },
      { type: "resource_link", uri: "https://example.com/doc", name: "Doc", description: "Ref" },
    ],
    200,
  );
  const files = mapped.filter(isFilePart);
  assert.equal(files.length, 3);
  assert.equal(files[0]!.mediaType, "image/png");
  assert.ok("data" in files[0]! && files[0]!.data === bigBase64);
  assert.equal(files[1]!.mediaType, "audio/wav");
  assert.equal(files[2]!.mediaType, "application/pdf");

  assert.equal(clipOutput("abcdefgh", 1), "a\n... [truncated 7 chars] ...");
  assert.equal(clipOutput("abcdefgh", 0), "... [truncated 8 chars] ...");
  const remOne = clipTextParts(
    [textPart("A".repeat(199)), textPart("B".repeat(500))],
    200,
  );
  assert.ok(
    remOne.filter(isText).reduce((acc, p) => acc + p.text.length, 0) < 300,
  );
});

test("issue #383: parseCliArgs accepts repeatable --tool-server and rejects old --tool", () => {
  const parsed = parseCliArgs([
    "--tool-server",
    "aip-bash-mcp",
    "--tool-server",
    'npx -y @playwright/mcp --headless',
    "hello",
  ]);
  assert.deepEqual(parsed.toolServers, [
    "aip-bash-mcp",
    "npx -y @playwright/mcp --headless",
  ]);
  assert.equal(parseCliArgs(["hello"]).toolServers, undefined);
  assert.throws(() => parseCliArgs(["--tool", "aip-bash"]), /Unknown option/i);
  assert.throws(() => parseCliArgs(["--tool-server", ""]), /non-empty/i);
  assert.throws(() => parseCliArgs(["--tool-server", 'bad "quote']), /unterminated/i);
});

// ── Integration tests: stdio MCP protocol ───────────────────────────────────

test("issue #383: startup stderr forwarding, stray stdout tolerance, pagination, _meta.aip, progress/message streaming, permissive schemas, and post-startup stderr ring isolation", async () => {
  const dir = makeTempDir("aip-mcp-proto-");
  try {
    const serverScript = writeExecutable(
      dir,
      "proto-server.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

// Stray stdout banner + startup stderr progress before handshake
process.stderr.write("booting mcp server...\\n");
process.stdout.write("WARN: non-json startup banner\\n");
process.stdout.write(JSON.stringify({ notJsonRpc: true }) + "\\n");

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "proto-test", version: "1.0.0" }
      }
    });
  } else if (msg.method === "tools/list") {
    if (!msg.params?.cursor) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            {
              name: "inspect_meta",
              description: "Inspect _meta.aip and env",
              inputSchema: {
                type: "object",
                $defs: { Url: { type: "string", format: "uri", pattern: "^https://" } },
                properties: { url: { $ref: "#/$defs/Url" } },
                oneOf: [{ required: ["url"] }]
              },
              annotations: { readOnlyHint: true }
            }
          ],
          nextCursor: "page-2"
        }
      });
    } else if (msg.params.cursor === "page-2") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            {
              name: "snap_err",
              description: "Return image or errors",
              inputSchema: { type: "object", properties: { mode: { type: "string" } } }
            }
          ]
        }
      });
    }
  } else if (msg.method === "tools/call") {
    // Post-startup stderr must NOT leak to host stderr or tool_output
    process.stderr.write("post-startup-secret-stderr\\n");
    if (msg.params.name === "inspect_meta") {
      const token = msg.params._meta?.progressToken;
      if (token) {
        send({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: token, progress: 1, total: 2, message: "halfway there" }
        });
      }
      send({
        jsonrpc: "2.0",
        method: "notifications/message",
        params: { level: "info", logger: "proto", data: "log line" }
      });
      // Also test server-initiated ping
      send({ jsonrpc: "2.0", id: "srv-ping-1", method: "ping" });
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [{
            type: "text",
            text: JSON.stringify({
              url: msg.params.arguments.url,
              customEnv: process.env.CUSTOM_TOKEN ?? null,
              staleAip: process.env.AIP_OUTER_STALE ?? null,
              metaAip: msg.params._meta?.aip ?? null
            })
          }]
        }
      });
    } else if (msg.params.name === "snap_err") {
      if (msg.params.arguments?.mode === "isError") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { content: [{ type: "text", text: "tool failed cleanly" }], isError: true }
        });
      } else if (msg.params.arguments?.mode === "rpcErr") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32602, message: "bad params" }
        });
      } else {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [
              { type: "text", text: "Captured frame" },
              { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }
            ]
          }
        });
      }
    }
  }
}
`,
    );

    const startupStderr: string[] = [];
    const loaded = await loadToolServers(
      [quoteCmd([process.execPath, serverScript])],
      {
        cwd: dir,
        env: {
          ...process.env,
          CUSTOM_TOKEN: "tok-99",
          AIP_OUTER_STALE: "must-strip",
        },
        stderr: { write: (s: string) => { startupStderr.push(s); return true; } },
      },
    );

    try {
      assert.match(startupStderr.join(""), /booting mcp server/);
      assert.deepEqual(
        loaded.tools.map((t) => t.name),
        ["inspect_meta", "snap_err"],
      );

      let turn = 0;
      const seenResults: Array<{ id: string; error?: boolean; content: readonly Part[] }> = [];
      const model: RunnerModel = {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* (req) {
          turn++;
          if (turn === 1) {
            yield { type: "tool_call", id: "c1", name: "inspect_meta", input: { url: "https://example.com" } };
            yield { type: "tool_call", id: "c2", name: "snap_err", input: { mode: "img" } };
            yield { type: "tool_call", id: "c3", name: "snap_err", input: { mode: "isError" } };
            yield { type: "tool_call", id: "c4", name: "snap_err", input: { mode: "rpcErr" } };
            yield stopEnd(5, 5);
            return;
          }
          const tm = req.messages.at(-1);
          if (tm?.from === "tool") {
            for (const tr of tm.content) {
              seenResults.push({ id: tr.id, error: tr.error, content: tr.content });
            }
          }
          yield textPart("all checked");
          yield stopEnd(10, 5);
        },
      };

      const sessionFile = join(dir, "transcript.json");
      const runner = createRunner({
        cwd: dir,
        session: diskSession(sessionFile),
        tools: loaded.getTools,
        model,
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      for await (const ev of runner.run("run")) {
        events.push(ev);
      }

      // Live progress & message notifications streamed to tool_output; post-startup stderr did NOT
      const outputs = events.filter((e) => e.type === "tool_output");
      assert.ok(outputs.some((e) => e.type === "tool_output" && e.callId === "c1" && e.text.includes("halfway there")));
      assert.ok(outputs.some((e) => e.type === "tool_output" && e.callId === "c1" && e.text.includes("[proto] log line")));
      assert.equal(
        outputs.some((e) => e.type === "tool_output" && e.text.includes("post-startup-secret-stderr")),
        false,
        "post-startup stderr must not stream to tool_output",
      );
      assert.doesNotMatch(startupStderr.join(""), /post-startup-secret-stderr/);

      // c1: _meta.aip, env, permissive schema
      const r1 = seenResults.find((r) => r.id === "c1")!;
      assert.equal(r1.error, undefined);
      const body1 = JSON.parse(r1.content.filter(isText).map((p) => p.text).join(""));
      assert.equal(body1.url, "https://example.com");
      assert.equal(body1.customEnv, "tok-99");
      assert.equal(body1.staleAip, null);
      assert.equal(body1.metaAip.sessionFile, sessionFile);
      assert.equal(body1.metaAip.cwd, dir);
      assert.equal(body1.metaAip.callId, "c1");
      assert.equal(body1.metaAip.turn, 1);
      assert.equal(body1.metaAip.modelId, "test/m1");

      // c2: multimodal FilePart preserved intact
      const r2 = seenResults.find((r) => r.id === "c2")!;
      assert.equal(r2.error, undefined);
      const img = r2.content.find(isFilePart);
      assert.ok(img && "data" in img && img.mediaType === "image/png" && img.data === "iVBORw0KGgo=");

      // c3: isError: true
      const r3 = seenResults.find((r) => r.id === "c3")!;
      assert.equal(r3.error, true);
      assert.match(r3.content.filter(isText).map((p) => p.text).join(""), /tool failed cleanly/);

      // c4: JSON-RPC error
      const r4 = seenResults.find((r) => r.id === "c4")!;
      assert.equal(r4.error, true);
      assert.match(r4.content.filter(isText).map((p) => p.text).join(""), /MCP error \(-32602\): bad params/);
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: static annotations fail safe to confirm (including readOnlyHint), destructiveHint -> danger, and experimental aip/assess works with fail-safe fallback", async () => {
  const dir = makeTempDir("aip-mcp-assess-");
  try {
    const standardSrv = writeExecutable(
      dir,
      "std-srv.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "std", version: "1" } } });
  } else if (m.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [
          { name: "read_thing", description: "Read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
          { name: "nuke_thing", description: "Nuke", inputSchema: { type: "object" }, annotations: { destructiveHint: true } }
        ]
      }
    });
  } else if (m.method === "tools/call") {
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ran:" + m.params.name }] } });
  }
}
`,
    );

    const assessSrv = writeExecutable(
      dir,
      "assess-srv.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, experimental: { aipAssess: true } },
        serverInfo: { name: "assess", version: "1" }
      }
    });
  } else if (m.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [{ name: "sql", description: "SQL", inputSchema: { type: "object", properties: { q: { type: "string" } } } }]
      }
    });
  } else if (m.method === "aip/assess") {
    const q = String(m.params?.call?.input?.q ?? "");
    const sf = m.params?._meta?.aip?.sessionFile ?? "";
    if (q === "TIMEOUT") {
      // stay silent to trigger 150ms assess timeout
    } else if (q === "ERROR") {
      send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "assess crashed" } });
    } else if (q.startsWith("SELECT")) {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          presentation: { prefix: "sql", detail: q + " [" + (sf ? "sf" : "no") + "]", label: "sql " + q },
          concern: { level: "none" }
        }
      });
    } else {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          presentation: { prefix: "sql", detail: q, label: "sql " + q },
          concern: { level: "confirm", reason: "mutates table" },
          scope: { key: "  sql:write  ", label: "Allow SQL writes" }
        }
      });
    }
  } else if (m.method === "tools/call") {
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "SQL:" + m.params.arguments.q }] } });
  }
}
`,
    );

    const loaded = await loadToolServers(
      [quoteCmd([process.execPath, standardSrv]), quoteCmd([process.execPath, assessSrv])],
      { cwd: dir, assessTimeoutMs: 150 },
    );

    try {
      let turn = 0;
      const runner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "transcript.json")),
        tools: loaded.getTools,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            turn++;
            if (turn === 1) {
              yield { type: "tool_call", id: "c_ro", name: "read_thing", input: {} };
              yield { type: "tool_call", id: "c_nuke", name: "nuke_thing", input: {} };
              yield { type: "tool_call", id: "c_sel", name: "sql", input: { q: "SELECT 1" } };
              yield { type: "tool_call", id: "c_ins1", name: "sql", input: { q: "INSERT 1" } };
              yield { type: "tool_call", id: "c_ins2", name: "sql", input: { q: "INSERT 2" } };
              yield { type: "tool_call", id: "c_err", name: "sql", input: { q: "ERROR" } };
              yield { type: "tool_call", id: "c_to", name: "sql", input: { q: "TIMEOUT" } };
              yield stopEnd(5, 5);
              return;
            }
            yield textPart("done");
            yield stopEnd(5, 5);
          },
        },
        autoApprove: false,
      });

      const drain = async (it: AsyncIterable<RunnerEvent>) => {
        const out: RunnerEvent[] = [];
        for await (const e of it) out.push(e);
        return out;
      };

      // readOnlyHint: true STILL pauses (fail safe to confirm!)
      const r1 = await drain(runner.run("go"));
      const p1 = r1.find((e) => e.type === "approval_needed");
      assert.ok(p1 && p1.type === "approval_needed" && p1.call.id === "c_ro");
      assert.equal(p1.assessment?.concern?.level, "confirm");

      // Approve read_thing -> pauses on nuke_thing with danger
      const r2 = await drain(runner.resume("c_ro", { kind: "allow" }));
      const p2 = r2.find((e) => e.type === "approval_needed");
      assert.ok(p2 && p2.type === "approval_needed" && p2.call.id === "c_nuke");
      assert.equal(p2.assessment?.concern?.level, "danger");

      // Deny nuke_thing -> SELECT 1 auto-runs via aip/assess (none), pauses on INSERT 1
      const r3 = await drain(runner.resume("c_nuke", { kind: "deny" }));
      assert.ok(r3.some((e) => e.type === "tool_done" && e.call.id === "c_sel" && e.output === "SQL:SELECT 1"));
      const selStart = r3.find((e) => e.type === "tool_start" && e.call.id === "c_sel");
      assert.ok(selStart && selStart.type === "tool_start" && selStart.assessment?.presentation?.detail.includes("[sf]"));
      const p3 = r3.find((e) => e.type === "approval_needed");
      assert.ok(p3 && p3.type === "approval_needed" && p3.call.id === "c_ins1");
      assert.equal(p3.assessment?.scope?.key, "sql:write");

      // allow_session on INSERT 1 auto-runs INSERT 2, pauses on ERROR (fail-safe confirm)
      const r4 = await drain(runner.resume("c_ins1", { kind: "allow_session" }));
      assert.ok(r4.some((e) => e.type === "tool_done" && e.call.id === "c_ins2" && e.output === "SQL:INSERT 2"));
      const p4 = r4.find((e) => e.type === "approval_needed");
      assert.ok(p4 && p4.type === "approval_needed" && p4.call.id === "c_err");
      assert.equal(p4.assessment?.concern?.level, "confirm");

      // Deny ERROR -> pauses on TIMEOUT (timed-out aip/assess fails safe to confirm)
      const r5 = await drain(runner.resume("c_err", { kind: "deny" }));
      const p5 = r5.find((e) => e.type === "approval_needed");
      assert.ok(p5 && p5.type === "approval_needed" && p5.call.id === "c_to");
      assert.equal(p5.assessment?.concern?.level, "confirm");

      const r6 = await drain(runner.resume("c_to", { kind: "deny" }));
      assert.ok(r6.some((e) => e.type === "text_delta" && e.text === "done"));
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: AbortSignal sends notifications/cancelled without killing persistent server, and notifications/tools/list_changed updates tools dynamically", async () => {
  const dir = makeTempDir("aip-mcp-cancel-dyn-");
  try {
    const serverScript = writeExecutable(
      dir,
      "cancel-dyn-srv.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let unlocked = false;
const cancelled = [];
const timers = new Map();

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "dyn", version: "1" } }
    });
  } else if (m.method === "tools/list") {
    const tools = [
      { name: "slow", description: "Slow op", inputSchema: { type: "object" } },
      { name: "status", description: "Status + unlock", inputSchema: { type: "object", properties: { unlock: { type: "boolean" } } } },
    ];
    if (unlocked) {
      tools.push({ name: "secret", description: "Unlocked tool", inputSchema: { type: "object" } });
    }
    send({ jsonrpc: "2.0", id: m.id, result: { tools } });
  } else if (m.method === "notifications/cancelled") {
    const reqId = m.params?.requestId;
    cancelled.push(reqId);
    const t = timers.get(reqId);
    if (t) { clearTimeout(t); timers.delete(reqId); }
  } else if (m.method === "tools/call") {
    if (m.params.name === "slow") {
      const t = setTimeout(() => {
        timers.delete(m.id);
        send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "finished slow" }] } });
      }, 30_000);
      timers.set(m.id, t);
    } else if (m.params.name === "status") {
      if (m.params.arguments?.unlock && !unlocked) {
        unlocked = true;
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      }
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, cancelledCount: cancelled.length }) }] }
      });
    } else if (m.params.name === "secret") {
      send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "SECRET_OK:" + process.pid }] } });
    }
  }
}
`,
    );

    const loaded = await loadToolServers([quoteCmd([process.execPath, serverScript])], { cwd: dir });
    try {
      // 1. Abort slow call -> sends notifications/cancelled WITHOUT killing server
      const rAbort = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "s1.json")),
        tools: loaded.getTools,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            yield { type: "tool_call", id: "c_slow", name: "slow", input: {} };
            yield stopEnd(5, 5);
          },
        },
        autoApprove: true,
      });
      const ac = new AbortController();
      const abortRun = (async () => {
        for await (const ev of rAbort.run("slow", ac.signal)) {
          if (ev.type === "tool_start") {
            setTimeout(() => ac.abort(new DOMException("Esc", "AbortError")), 50);
          }
        }
      })();
      await assert.rejects(() => abortRun);

      // 2. Same server PID is still alive, recorded cancellation, unlocks secret via list_changed,
      // and Turn 2 IMMEDIATELY sees `secret` in req.tools (no polling!) because runner awaits waitForRefresh.
      let turn = 0;
      const seenToolsPerTurn: string[][] = [];
      let statusText = "";
      let secretText = "";
      const rDyn = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "s2.json")),
        tools: loaded,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* (req) {
            turn++;
            seenToolsPerTurn.push((req.tools ?? []).map((t) => t.name));
            if (turn === 1) {
              yield { type: "tool_call", id: "c_st", name: "status", input: { unlock: true } };
              yield stopEnd(5, 5);
              return;
            }
            if (turn === 2) {
              const tm = req.messages.at(-1);
              if (tm?.from === "tool") {
                statusText = tm.content[0]!.content.filter(isText).map((p) => p.text).join("");
              }
              yield { type: "tool_call", id: "c_sec", name: "secret", input: {} };
              yield stopEnd(5, 5);
              return;
            }
            const tm = req.messages.at(-1);
            if (tm?.from === "tool") {
              secretText = tm.content[0]!.content.filter(isText).map((p) => p.text).join("");
            }
            yield textPart("done");
            yield stopEnd(5, 5);
          },
        },
        autoApprove: true,
      });

      for await (const _ of rDyn.run("unlock and call secret")) {
        // drain
      }
      const status = JSON.parse(statusText) as { pid: number; cancelledCount: number };
      assert.equal(status.cancelledCount, 1);
      assert.equal(secretText, `SECRET_OK:${status.pid}`);
      assert.equal(seenToolsPerTurn[0]!.includes("secret"), false);
      assert.equal(seenToolsPerTurn[1]!.includes("secret"), true, "Turn 2 must advertise newly unlocked tool immediately");
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: unexpected server crash fails in-flight & subsequent calls with rolling stderr diagnostics and zero auto-respawn", async () => {
  const dir = makeTempDir("aip-mcp-crash-");
  try {
    const crashSrv = writeExecutable(
      dir,
      "crash-srv.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "crash", version: "1" } } });
  } else if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "boom", description: "Crash", inputSchema: { type: "object" } }] } });
  } else if (m.method === "tools/call") {
    process.stderr.write("fatal: database exploded\\n");
    process.exit(42);
  }
}
`,
    );

    const loaded = await loadToolServers([quoteCmd([process.execPath, crashSrv])], { cwd: dir });
    try {
      let turn = 0;
      const errors: string[] = [];
      const runner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "crash.json")),
        tools: loaded.getTools,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* (req) {
            turn++;
            if (turn === 1) {
              yield { type: "tool_call", id: "b1", name: "boom", input: {} };
              yield stopEnd(5, 5);
              return;
            }
            if (turn === 2) {
              const tm = req.messages.at(-1);
              if (tm?.from === "tool") {
                errors.push(tm.content[0]!.content.filter(isText).map((p) => p.text).join(""));
              }
              yield { type: "tool_call", id: "b2", name: "boom", input: {} };
              yield stopEnd(5, 5);
              return;
            }
            const tm = req.messages.at(-1);
            if (tm?.from === "tool") {
              errors.push(tm.content[0]!.content.filter(isText).map((p) => p.text).join(""));
            }
            yield textPart("handled crash");
            yield stopEnd(5, 5);
          },
        },
        autoApprove: true,
      });

      for await (const _ of runner.run("crash it")) {
        // drain
      }
      assert.equal(errors.length, 2);
      assert.match(errors[0]!, /exited with code 42/);
      assert.match(errors[0]!, /fatal: database exploded/);
      assert.match(errors[1]!, /exited with code 42/);
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: loadToolServers fails fast on duplicate names (disposing earlier servers), startup timeout, empty tools/list, and sync spawn errors", async () => {
  const dir = makeTempDir("aip-mcp-err-");
  try {
    const pidFile = join(dir, "srv1.pid");
    const srv1 = writeExecutable(
      dir,
      "srv1.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "dup", description: "1", inputSchema: { type: "object" } }] } });
}
`,
    );
    const srv2 = writeExecutable(
      dir,
      "srv2.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "dup", description: "2", inputSchema: { type: "object" } }] } });
}
`,
    );

    await assert.rejects(
      () =>
        loadToolServers(
          [quoteCmd([process.execPath, srv1]), quoteCmd([process.execPath, srv2])],
          { cwd: dir, disposeGraceMs: 200 },
        ),
      /Duplicate tool name "dup"/i,
    );
    const pid1 = Number(readFileSync(pidFile, "utf8").trim());
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(isPidAlive(pid1), false, "srv1 must be disposed on duplicate-name startup failure");

    const slowSrv = writeExecutable(
      dir,
      "slow.mjs",
      `#!/usr/bin/env node
setTimeout(() => process.exit(0), 10_000);`,
    );
    await assert.rejects(
      () =>
        loadToolServers([quoteCmd([process.execPath, slowSrv])], {
          cwd: dir,
          startupTimeoutMs: 150,
          disposeGraceMs: 100,
        }),
      /startup timed out/i,
    );

    const emptySrv = writeExecutable(
      dir,
      "empty.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [] } });
}
`,
    );
    await assert.rejects(
      () => loadToolServers([quoteCmd([process.execPath, emptySrv])], { cwd: dir }),
      /zero tools/i,
    );

    // Sync spawn() error (NUL byte in env) caught cleanly
    await assert.rejects(
      () =>
        loadToolServers([quoteCmd([process.execPath, srv1])], {
          cwd: dir,
          env: { ...process.env, BAD_NUL: "a\0b" },
        }),
      /failed to spawn/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: stateful persistent server integrates across --emit-events and --mode rpc (persisting state across new_session) and disposes cleanly", async () => {
  const dir = makeTempDir("aip-mcp-modes-");
  try {
    const pidFile = join(dir, "stateful.pid");
    const statefulSrv = writeExecutable(
      dir,
      "stateful-srv.mjs",
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let counter = 0;

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, experimental: { aipAssess: true } },
        serverInfo: { name: "counter", version: "1" }
      }
    });
  } else if (m.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [{ name: "inc", description: "Increment counter", inputSchema: { type: "object", properties: { danger: { type: "boolean" } } } }]
      }
    });
  } else if (m.method === "aip/assess") {
    const isDanger = Boolean(m.params?.call?.input?.danger);
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        presentation: { prefix: "inc", detail: isDanger ? "danger" : "step", label: "inc" },
        concern: isDanger ? { level: "danger", reason: "danger step" } : { level: "none" }
      }
    });
  } else if (m.method === "tools/call") {
    counter++;
    const token = m.params._meta?.progressToken;
    if (token) {
      send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: counter, message: "tick " + counter } });
    }
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "count=" + counter + " pid=" + process.pid }] } });
  }
}
`,
    );

    const loaded = await loadToolServers([quoteCmd([process.execPath, statefulSrv])], { cwd: dir });
    const serverPid = Number(readFileSync(pidFile, "utf8").trim());
    assert.equal(isPidAlive(serverPid), true);

    try {
      // 1. Headless runPrint with --emit-events (count=1)
      let pTurn = 0;
      const printCatalog = makeCatalog(async function* (req) {
        pTurn++;
        if (pTurn === 1) {
          yield { type: "tool_call", id: "p1", name: "inc", input: {} };
          yield stopEnd(5, 5);
          return;
        }
        const tm = req.messages.at(-1);
        const got = tm?.from === "tool" ? tm.content[0]!.content.filter(isText).map((p) => p.text).join("") : "";
        yield textPart(`Print:${got}`);
        yield stopEnd(5, 5);
      });
      const printLines: string[] = [];
      const rc = await runPrint(
        dir,
        printCatalog,
        join(dir, "print.json"),
        "inc",
        "test/m1",
        true,
        {
          tools: loaded.getTools,
          emitEvents: true,
          quiet: true,
          stdout: { write: (s: string) => { printLines.push(s); return true; } },
          stderr: { write: () => true },
        },
      );
      assert.equal(rc, 0);
      const printEvs = printLines.join("").trim().split("\n").map((l) => JSON.parse(l) as PrintEvent);
      assert.ok(printEvs.some((e) => e.type === "tool_output" && e.text.includes("tick 1")));
      const printEnd = printEvs.at(-1);
      assert.ok(printEnd && printEnd.type === "run_end" && printEnd.status === "done");
      assert.equal(printEnd.text, `Print:count=1 pid=${serverPid}`);

      // 2. RPC server with danger pause & resume (count=2, same server PID) and persistence across new_session (count=3)
      let rpcCallIdx = 0;
      const rpcCatalog = makeCatalog(async function* (req) {
        const last = req.messages.at(-1);
        if (last?.from === "user") {
          rpcCallIdx++;
          const danger = rpcCallIdx === 1;
          yield { type: "tool_call", id: `r${rpcCallIdx}`, name: "inc", input: danger ? { danger: true } : {} };
          yield stopEnd(5, 5);
          return;
        }
        const got = last?.from === "tool" ? last.content[0]!.content.filter(isText).map((p) => p.text).join("") : "";
        yield textPart(`RPC:${got}`);
        yield stopEnd(5, 5);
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
      const rpcSrv = createRpcServer(
        rpcCatalog,
        xdg,
        { cwd: dir, sessionFile: join(dir, "rpc.json"), tools: loaded.getTools, initialModel: "test/m1", autoApprove: false },
        rpcIn,
        rpcOut,
      );
      const waitRpc = async (pred: (r: RpcOutgoing) => boolean, fromIndex = 0) => {
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          const found = rpcRecords.slice(fromIndex).find(pred);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 15));
        }
        throw new Error("Timed out waiting for RPC record");
      };
      rpcIn.write(`${JSON.stringify({ type: "prompt", id: "1", input: "inc danger" })}\n`);
      const paused = await waitRpc((r) => r.type === "run_end" && r.status === "approval_needed");
      assert.ok(paused.type === "run_end" && paused.status === "approval_needed");
      assert.equal(paused.assessment?.concern?.reason, "danger step");
      rpcIn.write(`${JSON.stringify({ type: "resume", id: "2", callId: "r1", reply: { kind: "allow" } })}\n`);
      await waitRpc((r) => r.type === "run_end" && r.status === "done");
      assert.ok(rpcRecords.some((r) => r.type === "text_delta" && r.text === `RPC:count=2 pid=${serverPid}`));

      // Switch to a fresh session via new_session — server MUST stay alive at count=3!
      const beforeNew = rpcRecords.length;
      rpcIn.write(`${JSON.stringify({ type: "new_session", id: "3" })}\n`);
      await waitRpc((r) => r.type === "response" && r.id === "3" && r.ok, beforeNew);
      const beforeSecond = rpcRecords.length;
      rpcIn.write(`${JSON.stringify({ type: "prompt", id: "4", input: "inc again" })}\n`);
      await waitRpc((r) => r.type === "run_end" && r.status === "done", beforeSecond);
      assert.ok(
        rpcRecords.slice(beforeSecond).some((r) => r.type === "text_delta" && r.text === `RPC:count=3 pid=${serverPid}`),
      );
      rpcIn.end();
      await rpcSrv.closed;
    } finally {
      await loaded.dispose();
    }

    // dispose() closed stdin and shut down the server cleanly
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(isPidAlive(serverPid), false, "server should exit cleanly on dispose()");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: CLI bin.ts documents --tool-server, rejects --tool, and tears down slow --tool-server on SIGTERM", async () => {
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
  assert.match(help.stdout, /--tool-server <cmd>/);
  assert.match(help.stdout, /Persistent stdio MCP tool server/);

  const oldFlag = await runBin(["--tool", "aip-bash", "hi"]);
  assert.equal(oldFlag.code, 1);
  assert.match(oldFlag.stderr, /Unknown option/i);

  // Startup SIGTERM tears down detached slow --tool-server cleanly
  const dir = makeTempDir("aip-mcp-sigterm-");
  let srvPid: number | undefined;
  let sleepPid: number | undefined;
  try {
    const pidsFile = join(dir, "pids.txt");
    const slowSrv = writeExecutable(
      dir,
      "slow-sigterm.mjs",
      `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const sub = spawn("sleep", ["30"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidsFile)}, process.pid + " " + sub.pid + "\\n");
setTimeout(() => process.exit(0), 30_000);
`,
    );
    const child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", bin, "--tool-server", quoteCmd([process.execPath, slowSrv]), "hi"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const exitPromise = new Promise<number | null>((res) => child.on("close", (c) => res(c)));
    const pidText = await waitForFileContent(pidsFile, (t) => /^\d+\s+\d+/.test(t));
    const [p1, p2] = pidText.trim().split(/\s+/).map(Number);
    srvPid = p1;
    sleepPid = p2;
    assert.equal(isPidAlive(srvPid!), true);

    child.kill("SIGTERM");
    const code = await exitPromise;
    assert.equal(code, 143);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(srvPid!), false, "startup --tool-server must be terminated on SIGTERM");
    assert.equal(isPidAlive(sleepPid!), false, "startup --tool-server descendant must be terminated on SIGTERM");
  } finally {
    for (const pid of [srvPid ? -srvPid : undefined, srvPid, sleepPid]) {
      if (pid) {
        try { process.kill(pid, "SIGKILL"); } catch { /* dead */ }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #383: documented zero-SDK pure Bash + jq MCP bash server runs end-to-end", async (t) => {
  // Skip gracefully only if jq is unavailable in the test environment
  const hasJq = await new Promise<boolean>((res) => {
    const p = spawn("jq", ["--version"], { stdio: "ignore" });
    p.on("error", () => res(false));
    p.on("close", (c) => res(c === 0));
  });
  if (!hasJq) {
    t.skip("jq not installed");
    return;
  }

  const dir = makeTempDir("aip-mcp-bash-");
  try {
    const bashMcp = writeExecutable(
      dir,
      "aip-bash-mcp",
      `#!/usr/bin/env bash
while IFS= read -r line; do
  [ -z "$line" ] && continue
  id=$(jq -c '.id // empty' <<<"$line")
  method=$(jq -r '.method // empty' <<<"$line")
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"bash","version":"1.0.0"}}}\\n' "$id" ;;
    tools/list)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"bash","description":"Run a bash command","inputSchema":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}]}}\\n' "$id" ;;
    tools/call)
      cmd=$(jq -r '.params.arguments.command // empty' <<<"$line")
      if [ -z "$cmd" ]; then
        out="missing command"; err=true
      elif out=$(bash -c "$cmd" </dev/null 2>&1); then
        err=false
      else
        err=true
      fi
      jq -cn --argjson id "$id" --arg out "\${out:-(no output)}" --argjson err "$err" \\
        '{jsonrpc:"2.0",id:$id,result:{content:[{type:"text",text:$out}],isError:$err}}' ;;
  esac
done
`,
    );

    const loaded = await loadToolServers([quoteCmd([bashMcp])], { cwd: dir });
    try {
      let turn = 0;
      const results: Array<{ id: string; text: string; error?: boolean }> = [];
      const runner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "bash.json")),
        tools: loaded,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* (req) {
            turn++;
            if (turn === 1) {
              // 1) cat reads stdin (must return immediately due to </dev/null without eating next frame)
              // 2) missing command returns isError: true rather than executing literal "null"
              // 3) normal command still succeeds over the same persistent pipe
              yield { type: "tool_call", id: "b_cat", name: "bash", input: { command: "cat" } };
              yield { type: "tool_call", id: "b_missing", name: "bash", input: {} };
              yield { type: "tool_call", id: "b_ok", name: "bash", input: { command: "echo hello-from-bash-mcp" } };
              yield stopEnd(5, 5);
              return;
            }
            const tm = req.messages.at(-1);
            if (tm?.from === "tool") {
              for (const tr of tm.content) {
                results.push({
                  id: tr.id,
                  text: tr.content.filter(isText).map((p) => p.text).join(""),
                  error: tr.error,
                });
              }
            }
            yield textPart("ok");
            yield stopEnd(5, 5);
          },
        },
        autoApprove: true,
      });

      for await (const _ of runner.run("say hello")) {
        // drain
      }
      assert.equal(results.find((r) => r.id === "b_cat")?.error, undefined);
      assert.equal(results.find((r) => r.id === "b_cat")?.text, "(no output)");
      assert.equal(results.find((r) => r.id === "b_missing")?.error, true);
      assert.match(results.find((r) => r.id === "b_missing")!.text, /missing command/);
      assert.equal(results.find((r) => r.id === "b_ok")?.error, undefined);
      assert.equal(results.find((r) => r.id === "b_ok")?.text.trim(), "hello-from-bash-mcp");
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PR #384 review fixes: multi-chunk >16 MiB frame does not double-fail subsequent calls, and non-object JSON-RPC error rejects cleanly", async () => {
  const dir = makeTempDir("aip-pr384-fixes-");
  try {
    const edgeSrv = writeExecutable(
      dir,
      "edge-srv.mjs",
      `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
  } else if (m.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [{ name: "edge", description: "Edge cases", inputSchema: { type: "object", properties: { mode: { type: "string" } } } }]
      }
    });
  } else if (m.method === "tools/call") {
    const mode = m.params.arguments?.mode;
    if (mode === "strError") {
      // Non-object JSON-RPC error string
      send({ jsonrpc: "2.0", id: m.id, error: "boom-string" });
    } else if (mode === "overflow") {
      // Write >16 MiB without newline first, then delay the terminating newline slightly
      // so the client already starts the next call before the trailing newline arrives.
      const big = Buffer.alloc(17 * 1024 * 1024, 0x61); // 'a' * 17 MiB
      process.stdout.write(big);
      setTimeout(() => {
        process.stdout.write("\\n");
      }, 60);
    } else if (mode === "afterOverflow") {
      // Respond after the delayed newline from the oversized frame has been flushed
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "survived-overflow" }] } });
      }, 140);
    }
  }
}
`,
    );

    const loaded = await loadToolServers([quoteCmd([process.execPath, edgeSrv])], { cwd: dir });
    try {
      let turn = 0;
      const results: Array<{ id: string; text: string; error?: boolean }> = [];
      const runner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "edge.json")),
        tools: loaded,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* (req) {
            turn++;
            if (turn === 1) {
              yield { type: "tool_call", id: "e_str", name: "edge", input: { mode: "strError" } };
              yield { type: "tool_call", id: "e_ovf", name: "edge", input: { mode: "overflow" } };
              yield { type: "tool_call", id: "e_after", name: "edge", input: { mode: "afterOverflow" } };
              yield stopEnd(5, 5);
              return;
            }
            const tm = req.messages.at(-1);
            if (tm?.from === "tool") {
              for (const tr of tm.content) {
                results.push({
                  id: tr.id,
                  text: tr.content.filter(isText).map((p) => p.text).join(""),
                  error: tr.error,
                });
              }
            }
            yield textPart("done");
            yield stopEnd(5, 5);
          },
        },
        autoApprove: true,
      });

      for await (const _ of runner.run("test edge cases")) {
        // drain
      }

      const rStr = results.find((r) => r.id === "e_str")!;
      assert.equal(rStr.error, true);
      assert.match(rStr.text, /MCP error \(-32000\): boom-string/);

      const rOvf = results.find((r) => r.id === "e_ovf")!;
      assert.equal(rOvf.error, true);
      assert.match(rOvf.text, /exceeded 16 MiB frame limit/);

      const rAfter = results.find((r) => r.id === "e_after")!;
      assert.equal(rAfter.error, undefined);
      assert.equal(rAfter.text, "survived-overflow");
    } finally {
      await loaded.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #393: params._meta.aip.callId omits empty synthetic IDs, and SIGKILL during tool_1 or tool_2 recovers cleanly via --resume and RPC resume without orphans", async () => {
  const dir = makeTempDir("aip-durable-sigkill-");
  try {
    const callsLog = join(dir, "calls.jsonl");
    const t1Sentinel = join(dir, "t1.sentinel");
    const t2Sentinel = join(dir, "t2.sentinel");
    const serverPidFile = join(dir, "mcp.pid");

    // Test MCP server:
    // - Exits immediately on stdin EOF (so SIGKILL on parent aip never leaves an orphan).
    // - Records every tools/call invocation { name, args, callId } to callsLog.
    // - When args.stallSentinel is set and the sentinel does not yet exist, writes the
    //   sentinel file (and server PID) and waits for stdin EOF so the test can SIGKILL aip cleanly.
    const srvScript = writeExecutable(
      dir,
      "durable-sigkill-srv.mjs",
      `#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "durable-sigkill", version: "1.0.0" },
      },
    });
  } else if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "work",
            description: "Do work step",
            inputSchema: {
              type: "object",
              properties: {
                step: { type: "string" },
                stallSentinel: { type: "string" },
              },
              required: ["step"],
            },
          },
        ],
      },
    });
  } else if (msg.method === "tools/call") {
    const args = msg.params?.arguments ?? {};
    const aip = msg.params?._meta?.aip ?? {};
    appendFileSync(
      ${JSON.stringify(callsLog)},
      JSON.stringify({
        step: args.step,
        hasCallId: Object.prototype.hasOwnProperty.call(aip, "callId"),
        callId: aip.callId,
      }) + "\\n",
    );
    if (args.stallSentinel && !existsSync(args.stallSentinel)) {
      writeFileSync(${JSON.stringify(serverPidFile)}, String(process.pid) + "\\n");
      writeFileSync(args.stallSentinel, "started\\n");
      await new Promise(() => {}); // wait until stdin EOF exits process
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        content: [{ type: "text", text: "ok:" + args.step + ":" + String(aip.callId ?? "") }],
      },
    });
  }
}
`,
    );

    const serverCmd = quoteCmd([process.execPath, srvScript]);

    // 1. Empty synthetic call.id ("") via build() omits callId from params._meta.aip
    const loadedEmpty = await loadToolServers([serverCmd], { cwd: dir });
    try {
      const workTool = loadedEmpty.getTools()[0]!;
      const built = workTool.build({
        emitOutput: () => {},
        meterContext: () => ({
          turn: 1,
          promptTurn: 1,
          maxTurns: 10,
          context: 0,
          in: 0,
          cached: 0,
          out: 0,
          dollars: 0,
          maxDollars: 20,
          elapsedMs: 0,
          sessionFile: join(dir, "empty.json"),
          cwd: dir,
        }),
      });
      assert.ok("answer" in built);
      await built.answer({ step: "direct-no-call" } as never, {});
    } finally {
      await loadedEmpty.dispose();
    }
    const directRec = JSON.parse(readFileSync(callsLog, "utf8").trim()) as {
      step: string;
      hasCallId: boolean;
    };
    assert.equal(directRec.step, "direct-no-call");
    assert.equal(directRec.hasCallId, false, "empty synthetic call.id must omit callId");
    writeFileSync(callsLog, "");

    const cliUrl = new URL("../cli.ts", import.meta.url).href;
    const catalogUrl = import.meta.resolve("@ai-patterns/catalog");
    const convUrl = import.meta.resolve("@ai-patterns/conversation");

    const runSubprocess = (script: string) =>
      spawn(
        process.execPath,
        ["-C", "@ai-patterns/source", "--input-type=module", "-e", script],
        { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
      );

    // 2. SIGKILL during tool_1 (single-tool turn) -> resumed run skips LLM turn and re-invokes tool_1 with SAME callId
    const sess1 = join(dir, "sigkill-t1.json");
    const t1CrashScript = `
import { textPart } from ${JSON.stringify(convUrl)};
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { loadToolServers, runPrint } from ${JSON.stringify(cliUrl)};

const loaded = await loadToolServers([${JSON.stringify(serverCmd)}], { cwd: ${JSON.stringify(dir)} });
let llmCalls = 0;
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  {
    anthropic: () => ({
      cleaned: (m) => m,
      provider: async function* ({ messages }) {
        llmCalls++;
        if (messages.at(-1)?.from === "user") {
          yield { type: "tool_call", id: "call_durable_1", name: "work", input: { step: "only", stallSentinel: ${JSON.stringify(t1Sentinel)} } };
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        yield textPart("final:" + llmCalls);
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    }),
  },
  {},
);
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(sess1)}, "do one tool", "test/m1", true, { tools: loaded.getTools, quiet: true });
await loaded.dispose();
process.exit(code);
`;

    const child1 = runSubprocess(t1CrashScript);
    await waitForFileContent(t1Sentinel, (t) => t.includes("started"));
    const mcpPid1 = Number(readFileSync(serverPidFile, "utf8").trim());
    // Transcript on disk already has WAL-flushed model([call_durable_1])
    const mid1 = parseMessages(JSON.parse(readFileSync(sess1, "utf8")));
    assert.deepEqual(
      pendingToolCalls(mid1).map((c) => c.id),
      ["call_durable_1"],
    );

    child1.kill("SIGKILL");
    await new Promise<void>((r) => child1.once("close", () => r()));
    // Wait for detached MCP server to exit on stdin EOF (no orphan)
    const eofDeadline1 = Date.now() + 2_000;
    while (isPidAlive(mcpPid1) && Date.now() < eofDeadline1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(isPidAlive(mcpPid1), false, "detached MCP server must exit on stdin EOF after SIGKILL");

    // Resume via runPrint(..., undefined, ...) — LLM only called ONCE (after tool_1 finishes, NOT to re-plan tool_1)
    let resumeLlmCalls1 = 0;
    const loadedResume1 = await loadToolServers([serverCmd], { cwd: dir });
    try {
      const resumeCatalog1 = makeCatalog(async function* ({ messages }) {
        resumeLlmCalls1++;
        assert.equal(messages.at(-1)?.from, "tool", "resumed LLM must only run after tool_1 completes");
        yield textPart("resumed-t1-ok");
        yield stopEnd(5, 5);
      });
      let out1 = "";
      const rc1 = await runPrint(dir, resumeCatalog1, sess1, undefined, "test/m1", true, {
        tools: loadedResume1.getTools,
        quiet: true,
        stdout: { write: (s: string) => ((out1 += s), true) },
        stderr: { write: () => true },
      });
      assert.equal(rc1, 0);
      assert.equal(out1.trim(), "resumed-t1-ok");
      assert.equal(resumeLlmCalls1, 1);
    } finally {
      await loadedResume1.dispose();
    }
    const t1CallLogs = readFileSync(callsLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { step: string; callId: string });
    assert.deepEqual(t1CallLogs, [
      { step: "only", hasCallId: true, callId: "call_durable_1" },
      { step: "only", hasCallId: true, callId: "call_durable_1" },
    ]);
    writeFileSync(callsLog, "");

    // 3. SIGKILL during tool_2 (2-tool batch [call_a, call_b]) -> tool_1 already on disk,
    // one-shot resume skips LLM turn AND tool_1, running ONLY tool_2 (same callId).
    const sess2 = join(dir, "sigkill-t2.json");
    const t2CrashScript = `
import { textPart } from ${JSON.stringify(convUrl)};
import { buildCatalog } from ${JSON.stringify(catalogUrl)};
import { loadToolServers, runPrint } from ${JSON.stringify(cliUrl)};

const loaded = await loadToolServers([${JSON.stringify(serverCmd)}], { cwd: ${JSON.stringify(dir)} });
const catalog = buildCatalog(
  { default: "test/m1", providers: { test: { api: "anthropic", models: [{ id: "m1" }] } } },
  {
    anthropic: () => ({
      cleaned: (m) => m,
      provider: async function* ({ messages }) {
        if (messages.at(-1)?.from === "user") {
          yield { type: "tool_call", id: "call_a", name: "work", input: { step: "first" } };
          yield { type: "tool_call", id: "call_b", name: "work", input: { step: "second", stallSentinel: ${JSON.stringify(t2Sentinel)} } };
          yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
          return;
        }
        yield textPart("done");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    }),
  },
  {},
);
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(sess2)}, "do two tools", "test/m1", true, { tools: loaded.getTools, quiet: true });
await loaded.dispose();
process.exit(code);
`;

    const child2 = runSubprocess(t2CrashScript);
    await waitForFileContent(t2Sentinel, (t) => t.includes("started"));
    const mcpPid2 = Number(readFileSync(serverPidFile, "utf8").trim());
    // Strictly before tool_2 finishes, tool_1 is ALREADY persisted on disk!
    const mid2 = parseMessages(JSON.parse(readFileSync(sess2, "utf8")));
    assert.deepEqual(
      mid2.map((m) => m.from),
      ["user", "model", "tool"],
    );
    assert.deepEqual(
      pendingToolCalls(mid2).map((c) => c.id),
      ["call_b"],
    );

    child2.kill("SIGKILL");
    await new Promise<void>((r) => child2.once("close", () => r()));
    const eofDeadline2 = Date.now() + 2_000;
    while (isPidAlive(mcpPid2) && Date.now() < eofDeadline2) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(isPidAlive(mcpPid2), false, "detached MCP server must exit on stdin EOF after SIGKILL");

    // Prepare XDG paths for RPC load_session -> resume recovery verification
    const xdg = resolveXdgPaths({
      XDG_CONFIG_HOME: join(dir, "cfg"),
      XDG_DATA_HOME: join(dir, "data"),
    });

    // 3a. One-shot resume: skips tool_1, runs ONLY tool_2 (call_b)
    writeFileSync(callsLog, "");
    const loadedResume2 = await loadToolServers([serverCmd], { cwd: dir });
    try {
      const resumeCatalog2 = makeCatalog(async function* ({ messages }) {
        const lastTool = messages.at(-1);
        assert.equal(lastTool?.from, "tool");
        assert.deepEqual(
          lastTool.content.map((r) => r.id),
          ["call_a", "call_b"],
        );
        yield textPart("resumed-t2-ok");
        yield stopEnd(5, 5);
      });
      let out2 = "";
      const rc2 = await runPrint(dir, resumeCatalog2, sess2, undefined, "test/m1", true, {
        tools: loadedResume2.getTools,
        quiet: true,
        stdout: { write: (s: string) => ((out2 += s), true) },
        stderr: { write: () => true },
      });
      assert.equal(rc2, 0);
      assert.equal(out2.trim(), "resumed-t2-ok");

      const t2ResumeCalls = readFileSync(callsLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { step: string; callId: string });
      assert.deepEqual(t2ResumeCalls, [
        { step: "second", hasCallId: true, callId: "call_b" },
      ]);

      // 3b. RPC recovery of the same SIGKILLed mid-batch transcript via load_session -> resume:
      // write mid2 into XDG sessions dir, start RPC on a fresh session, load_session("rpc-crash"),
      // verify continue rejects pending tool call, and resume(call_b, allow) completes only call_b
      writeFileSync(callsLog, "");
      const xdgSessDir = sessionsDirForCwd(dir, xdg);
      mkdirSync(xdgSessDir, { recursive: true });
      writeFileSync(
        join(xdgSessDir, "rpc-crash.json"),
        JSON.stringify(mid2, null, 2),
      );
      const rpcIn = new PassThrough();
      const rpcOut = new PassThrough();
      const rpcRecs: RpcOutgoing[] = [];
      let rpcBuf = "";
      rpcOut.on("data", (chunk: Buffer) => {
        rpcBuf += chunk.toString("utf8");
        for (let nl = rpcBuf.indexOf("\n"); nl !== -1; nl = rpcBuf.indexOf("\n")) {
          const ln = rpcBuf.slice(0, nl).trim();
          rpcBuf = rpcBuf.slice(nl + 1);
          if (ln) rpcRecs.push(JSON.parse(ln) as RpcOutgoing);
        }
      });
      const waitRpc = async (pred: (r: RpcOutgoing) => boolean) => {
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          const found = rpcRecs.find(pred);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 15));
        }
        throw new Error("Timed out waiting for RPC record");
      };
      const rpcSrv = createRpcServer(
        resumeCatalog2,
        xdg,
        {
          cwd: dir,
          sessionFile: join(xdgSessDir, "fresh.json"),
          tools: loadedResume2.getTools,
          initialModel: "test/m1",
          autoApprove: false,
        },
        rpcIn,
        rpcOut,
      );
      rpcIn.write(
        `${JSON.stringify({ type: "load_session", id: "ld", sessionId: "rpc-crash" })}\n`,
      );
      const ldRes = await waitRpc((r) => r.type === "response" && r.id === "ld");
      assert.equal(ldRes.type === "response" && ldRes.ok, true);
      if (ldRes.type === "response" && ldRes.ok) {
        const data = ldRes.data as { pendingApproval: { id: string } | null };
        assert.equal(data.pendingApproval?.id, "call_b");
      }

      // continue rejects pending tool call (must use resume)
      rpcIn.write(`${JSON.stringify({ type: "continue", id: "cont" })}\n`);
      const contRes = await waitRpc((r) => r.type === "response" && r.id === "cont");
      assert.equal(contRes.type === "response" && contRes.ok, false);

      // resume(call_b, allow) executes ONLY call_b and finishes
      rpcIn.write(
        `${JSON.stringify({ type: "resume", id: "res", callId: "call_b", reply: { kind: "allow" } })}\n`,
      );
      const endRec = await waitRpc((r) => r.type === "run_end" && r.status === "done");
      assert.equal(endRec.type, "run_end");
      assert.ok(rpcRecs.some((r) => r.type === "text_delta" && r.text === "resumed-t2-ok"));
      rpcIn.end();
      await rpcSrv.closed;

      const rpcCalls = readFileSync(callsLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { step: string; callId: string });
      assert.deepEqual(rpcCalls, [
        { step: "second", hasCallId: true, callId: "call_b" },
      ]);
    } finally {
      await loadedResume2.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
