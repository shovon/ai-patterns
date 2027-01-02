import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  isText,
  parseMessages,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type End,
  type FilePart,
  type Part,
  type TextPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import { attachTurn, tool } from "@ai-patterns/agent-loop";
import {
  BUILTIN_CATALOG,
  ZERO_PRICE,
  buildCatalog,
  type ProtocolFactory,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import {
  createRpcServer,
  type RpcCommand,
  type RpcEvent,
  type RpcOptions,
  type RpcOutgoing,
  type RpcResponse,
  type RpcRunEndEvent,
  type RpcStateData,
} from "../rpc.ts";
import {
  createRunner,
  type Runner,
  type RunnerEvent,
  type RunnerModel,
} from "../runner.ts";
import { diskSession, readTranscript, type DiskSession } from "../session.ts";
import { newSessionFile, resolveXdgPaths, type XdgPaths } from "../store.ts";
import type { HarnessTool } from "../tools.ts";
import { createRunTrace } from "../trace.ts";

const STOP: End = { type: "end", reason: "stop" };
const PAUSE: End = { type: "end", reason: "pause" };

const textOf = (message: AnyMessage): string =>
  (message.content as readonly Part[])
    .filter(isText)
    .map((p) => p.text)
    .join("");

const okData = (res: RpcResponse): unknown => {
  assert.equal(res.ok, true);
  return res.data;
};

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

function makeCustomTool(
  name: string,
  run: (
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<string>,
  options: {
    readonly concern?: "none" | "confirm" | "danger";
    readonly parallel?: boolean;
  } = {},
): HarnessTool {
  const level = options.concern ?? "none";
  const spec = {
    name,
    description: `Test tool ${name}`,
    schema: {
      type: "object" as const,
      properties: { value: { type: "string" as const } },
    },
  };
  return {
    name,
    spec,
    assess: () => ({
      concern: {
        level,
        ...(level !== "none" && { reason: `${name} requires ${level}` }),
      },
      parallel: options.parallel ?? false,
    }),
    build: () =>
      tool(spec, async (input, ctx) => {
        const out = await run(input as Record<string, unknown>, ctx.signal);
        return [textPart(out)];
      }),
  };
}

function makeFakeCatalog(
  handler: (
    messages: readonly AnyMessage[],
    signal?: AbortSignal,
  ) => AsyncIterable<Part | End>,
): ResolvedCatalog {
  const factory: ProtocolFactory = () => ({
    cleaned: (messages) => messages,
    provider: async function* ({ messages, signal }) {
      yield* handler(messages, signal);
    },
  });
  return buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: factory,
      openai: factory,
      "chat-completions": factory,
    },
    { ANTHROPIC_API_KEY: "sk-ant-test" },
  );
}

function createRpcHarness(
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  options: RpcOptions,
) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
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
      records.push(JSON.parse(line) as RpcOutgoing);
      while (waiters.length > 0) waiters.shift()!();
    }
  });

  const server = createRpcServer(catalog, xdgPaths, options, stdin, stdout);

  const waitFor = async <T extends RpcOutgoing>(
    predicate: (r: RpcOutgoing, idx: number) => r is T,
    startIndex = 0,
    timeoutMs = 5000,
  ): Promise<{ record: T; index: number }> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = startIndex; i < records.length; i++) {
        const r = records[i]!;
        if (predicate(r, i)) return { record: r, index: i };
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for RPC record (seen ${records.length}: ${JSON.stringify(records.slice(startIndex))})`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 25);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  let seq = 0;
  const send = (cmd: Record<string, unknown>): string => {
    const id = (cmd.id as string | undefined) ?? `req_${++seq}`;
    stdin.write(`${JSON.stringify({ ...cmd, id })}\n`);
    return id;
  };

  const sendAndAck = async (cmd: Record<string, unknown>): Promise<RpcResponse> => {
    const from = records.length;
    const id = send(cmd);
    const { record } = await waitFor(
      (r): r is RpcResponse => r.type === "response" && r.id === id,
      from,
    );
    return record;
  };

  const close = async () => {
    stdin.end();
    await server.closed;
  };

  return { server, records, send, sendAndAck, waitFor, close };
}

test("issue #398: single-tool steer drains after tool completion with run-level spanId and valid transcript", async () => {
  const env = makeTempEnv("aip-steer-single-");
  try {
    const toolStarted = deferred();
    const releaseTool = deferred();
    const seenMessages: AnyMessage[][] = [];

    const waitTool = makeCustomTool("wait_tool", async () => {
      toolStarted.resolve();
      await releaseTool.promise;
      return "tool-done";
    });

    const model: RunnerModel = {
      id: "test/m1",
      price: ZERO_PRICE,
      model: async function* ({ messages }) {
        seenMessages.push([...messages]);
        if (seenMessages.length === 1) {
          yield {
            type: "tool_call",
            id: "c1",
            name: "wait_tool",
            input: {},
          } satisfies ToolCall;
          yield STOP;
          return;
        }
        const last = messages.at(-1)!;
        yield textPart(`ack:${textOf(last)}`);
        yield STOP;
      },
    };

    const runner = createRunner({
      cwd: env.cwd,
      session: diskSession(env.sessionFile),
      tools: [waitTool],
      model,
      autoApprove: true,
    });

    const trace = createRunTrace();
    const events: RunnerEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run("start", undefined, { trace })) {
        events.push(ev);
      }
    })();

    await toolStarted.promise;
    assert.equal(runner.snapshot().queuedSteers, 0);
    const queued = runner.steer("Switch to plan B");
    assert.equal(queued, 1);
    assert.equal(runner.snapshot().queuedSteers, 1);
    releaseTool.resolve();
    await runPromise;

    assert.equal(runner.snapshot().queuedSteers, 0);
    assert.equal(runner.consumeDroppedSteers(), 0);
    assert.equal(seenMessages.length, 2);
    assert.deepEqual(
      seenMessages[1]!.map((m) => m.from),
      ["user", "model", "tool", "user"],
    );

    const steerEv = events.find((e) => e.type === "steer_applied");
    assert.ok(steerEv && steerEv.type === "steer_applied");
    assert.equal(steerEv.input, "Switch to plan B");
    assert.equal(steerEv.count, 1);
    assert.equal(steerEv.traceId, trace.traceId);
    assert.equal(steerEv.spanId, trace.runSpanId);

    const text = events
      .filter((e): e is Extract<RunnerEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.text)
      .join("");
    assert.equal(text, "ack:Switch to plan B");

    const persisted = readTranscript(env.sessionFile);
    assert.deepEqual(
      persisted.map((m) => m.from),
      ["user", "model", "tool", "user", "model"],
    );
    parseMessages(persisted);
  } finally {
    env.cleanup();
  }
});

test("issue #398: multi-tool batch waits for all tools to finish before draining steer (including DiskSession without optional commit)", async () => {
  const env = makeTempEnv("aip-steer-batch-");
  try {
    for (const useLightweightSession of [false, true]) {
      const order: string[] = [];
      const t1Started = deferred();
      const releaseT1 = deferred();
      const seenTurns: AnyMessage[][] = [];

      const t1 = makeCustomTool("t1", async () => {
        order.push("t1:start");
        t1Started.resolve();
        await releaseT1.promise;
        order.push("t1:end");
        return "r1";
      });
      const t2 = makeCustomTool("t2", async () => {
        order.push("t2:run");
        return "r2";
      });

      let mem: readonly AnyMessage[] = [];
      const lightSession: DiskSession = {
        file: join(env.dir, "light.json"),
        messages: () => mem,
        set: (next) => {
          mem = [...next];
        },
        commitTurn: (reply, results) => {
          mem = attachTurn(mem, reply, results);
        },
        accept: () => {},
        rollback: () => undefined,
      };

      const session = useLightweightSession
        ? lightSession
        : diskSession(join(env.dir, "full.json"));

      const model: RunnerModel = {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* ({ messages }) {
          seenTurns.push([...messages]);
          if (seenTurns.length === 1) {
            yield { type: "tool_call", id: "c1", name: "t1", input: {} };
            yield { type: "tool_call", id: "c2", name: "t2", input: {} };
            yield STOP;
            return;
          }
          yield textPart("done");
          yield STOP;
        },
      };

      const runner = createRunner({
        cwd: env.cwd,
        session,
        tools: [t1, t2],
        model,
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("run both")) {
          events.push(ev);
        }
      })();

      await t1Started.promise;
      assert.equal(runner.steer("after batch"), 1);
      releaseT1.resolve();
      await p;

      assert.deepEqual(order, ["t1:start", "t1:end", "t2:run"]);
      assert.equal(seenTurns.length, 2);
      assert.deepEqual(
        seenTurns[1]!.map((m) => m.from),
        ["user", "model", "tool", "user"],
      );
      const toolMsg = seenTurns[1]![2]!;
      assert.equal(toolMsg.from, "tool");
      assert.deepEqual(
        toolMsg.content.map((r) => r.id),
        ["c1", "c2"],
      );
      parseMessages(await runner.messages());
      const t2DoneIdx = events.findIndex(
        (e) => e.type === "tool_done" && e.call.id === "c2",
      );
      const steerIdx = events.findIndex((e) => e.type === "steer_applied");
      assert.ok(t2DoneIdx >= 0 && steerIdx > t2DoneIdx);
    }
  } finally {
    env.cleanup();
  }
});

test("issue #398: coalesces plain text steers, preserves TextPart settings/details, and sanitizes FilePart payloads", async () => {
  const env = makeTempEnv("aip-steer-coalesce-");
  try {
    // 1. Multiple plain text steers -> joined with "\n\n" and plain string steer_applied.input
    {
      const started = deferred();
      const release = deferred();
      const seen: AnyMessage[][] = [];
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(join(env.dir, "plain.json")),
        tools: [
          makeCustomTool("hold", async () => {
            started.resolve();
            await release.promise;
            return "ok";
          }),
        ],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* ({ messages }) {
            seen.push([...messages]);
            if (seen.length === 1) {
              yield { type: "tool_call", id: "c1", name: "hold", input: {} };
              yield STOP;
              return;
            }
            yield textPart("ok");
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("go")) events.push(ev);
      })();
      await started.promise;
      assert.equal(runner.steer("First nudge"), 1);
      assert.equal(runner.steer("Second nudge"), 2);
      release.resolve();
      await p;

      const steerEv = events.find((e) => e.type === "steer_applied");
      assert.ok(steerEv && steerEv.type === "steer_applied");
      assert.equal(steerEv.input, "First nudge\n\nSecond nudge");
      assert.equal(steerEv.count, 2);

      const userTurn = seen[1]!.at(-1)!;
      assert.equal(userTurn.from, "user");
      assert.equal(userTurn.content.length, 1);
      assert.deepEqual(userTurn.content[0], textPart("First nudge\n\nSecond nudge"));
    }

    // 2. TextPart with settings/details is NOT merged with adjacent plain text; FilePart is sanitized
    {
      const started = deferred();
      const release = deferred();
      const seen: AnyMessage[][] = [];
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(join(env.dir, "mixed.json")),
        tools: [
          makeCustomTool("hold", async () => {
            started.resolve();
            await release.promise;
            return "ok";
          }),
        ],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* ({ messages }) {
            seen.push([...messages]);
            if (seen.length === 1) {
              yield { type: "tool_call", id: "c1", name: "hold", input: {} };
              yield STOP;
              return;
            }
            yield textPart("ok");
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("go")) events.push(ev);
      })();
      await started.promise;
      const taggedText: TextPart = {
        type: "text",
        text: "Tagged",
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      };
      const filePart: FilePart = {
        type: "file",
        mediaType: "image/png",
        data: Buffer.from("hello").toString("base64"),
      };
      assert.equal(runner.steer([taggedText]), 1);
      assert.equal(runner.steer("Plain A"), 2);
      assert.equal(runner.steer("Plain B"), 3);
      assert.equal(runner.steer([filePart]), 4);
      release.resolve();
      await p;

      const steerEv = events.find((e) => e.type === "steer_applied");
      assert.ok(steerEv && steerEv.type === "steer_applied");
      assert.equal(steerEv.count, 4);
      assert.deepEqual(steerEv.input, [
        { type: "text", text: "Tagged" },
        { type: "text", text: "Plain A\n\nPlain B" },
        { type: "file", mediaType: "image/png", bytes: 5 },
      ]);

      const userTurn = seen[1]!.at(-1)!;
      assert.equal(userTurn.from, "user");
      assert.equal(userTurn.content.length, 3);
      assert.deepEqual(userTurn.content[0], taggedText);
      assert.deepEqual(userTurn.content[1], textPart("Plain A\n\nPlain B"));
      assert.deepEqual(userTurn.content[2], filePart);
    }
  } finally {
    env.cleanup();
  }
});

test("issue #398: final non-tool turn steer sets AIP_WILL_CONTINUE=1, auto-continues, respects budgets without persisting, and preserves steer on follow-up failure", async () => {
  const env = makeTempEnv("aip-steer-final-");
  try {
    // 1. Happy path with --post-turn observing AIP_WILL_CONTINUE=1
    {
      const streaming = deferred();
      const release = deferred();
      const hookLog = join(env.dir, "will-continue.log");
      let turn = 0;

      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(join(env.dir, "final-ok.json")),
        env: { ...process.env, HOOK_LOG: hookLog },
        postTurnCmd: `node -e 'require("node:fs").appendFileSync(process.env.HOOK_LOG, process.env.AIP_WILL_CONTINUE + ",")'`,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* ({ messages }) {
            turn++;
            if (turn === 1) {
              yield textPart("initial ");
              streaming.resolve();
              await release.promise;
              yield textPart("answer");
              yield STOP;
              return;
            }
            const last = messages.at(-1)!;
            yield textPart(`steered:${textOf(last)}`);
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("hello")) events.push(ev);
      })();
      await streaming.promise;
      assert.equal(runner.steer("actually do X"), 1);
      release.resolve();
      await p;

      assert.equal(turn, 2);
      assert.equal(readFileSync(hookLog, "utf8"), "1,0,");
      const steerEv = events.find((e) => e.type === "steer_applied");
      assert.ok(steerEv && steerEv.type === "steer_applied");
      assert.equal(steerEv.input, "actually do X");
      assert.equal(steerEv.count, 1);
      const finalMsgs = await runner.messages();
      assert.deepEqual(
        finalMsgs.map((m) => m.from),
        ["user", "model", "user", "model"],
      );
    }

    // 2. Budget exhaustion (maxTurns=1): throws without persisting steer or emitting steer_applied
    {
      const streaming = deferred();
      const release = deferred();
      const sessionFile = join(env.dir, "final-budget.json");
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        maxTurns: 1,
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            yield textPart("turn1");
            streaming.resolve();
            await release.promise;
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("hello")) events.push(ev);
      })();
      await streaming.promise;
      assert.equal(runner.steer("over budget"), 1);
      release.resolve();
      await assert.rejects(p, /maxTurns|turn limit/i);

      assert.ok(!events.some((e) => e.type === "steer_applied"));
      assert.equal(runner.consumeDroppedSteers(), 1);
      const persisted = readTranscript(sessionFile);
      assert.deepEqual(
        persisted.map((m) => m.from),
        ["user", "model"],
      );
    }

    // 2b. Budget exhaustion (maxDollars): throws without persisting steer or emitting steer_applied
    {
      const streaming = deferred();
      const release = deferred();
      const sessionFile = join(env.dir, "final-dollars.json");
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        maxDollars: 0.001,
        model: {
          id: "test/m1",
          price: { input: 1000, cached: 0, caching: 0, output: 1000 }, // $1000/1M -> 10,000 tokens = $10 > $0.001
          model: async function* () {
            yield textPart("turn1");
            streaming.resolve();
            await release.promise;
            yield {
              type: "end",
              reason: "stop",
              usage: { input: 10_000, output: 10_000 },
            } satisfies End;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("hello")) events.push(ev);
      })();
      await streaming.promise;
      assert.equal(runner.steer("over dollars"), 1);
      release.resolve();
      await assert.rejects(p, /maxDollars/);

      assert.ok(!events.some((e) => e.type === "steer_applied"));
      assert.equal(runner.consumeDroppedSteers(), 1);
      const persisted = readTranscript(sessionFile);
      assert.deepEqual(
        persisted.map((m) => m.from),
        ["user", "model"],
      );
    }

    // 3. Symmetric persistence: if auto-continued turn fails before any text, user(steer) stays persisted (resumable via continue)
    {
      const streaming = deferred();
      const release = deferred();
      const sessionFile = join(env.dir, "final-fail.json");
      let turn = 0;
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            turn++;
            if (turn === 1) {
              yield textPart("t1");
              streaming.resolve();
              await release.promise;
              yield STOP;
              return;
            }
            if (turn === 2) {
              throw new Error("boom on steered turn");
            }
            yield textPart("recovered");
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("hello")) events.push(ev);
      })();
      await streaming.promise;
      assert.equal(runner.steer("keep me"), 1);
      release.resolve();
      await assert.rejects(p, /boom on steered turn/);

      assert.ok(events.some((e) => e.type === "steer_applied"));
      const persisted = readTranscript(sessionFile);
      assert.deepEqual(
        persisted.map((m) => m.from),
        ["user", "model", "user"],
      );

      // Resumable cleanly via runner.continue()
      const contEvs: RunnerEvent[] = [];
      for await (const ev of runner.continue()) contEvs.push(ev);
      assert.equal(
        contEvs
          .filter((e): e is Extract<RunnerEvent, { type: "text_delta" }> => e.type === "text_delta")
          .map((e) => e.text)
          .join(""),
        "recovered",
      );
    }

    // 4. Auto-continued turn clears approvedCallId from an initial resume()
    {
      const streaming = deferred();
      const release = deferred();
      let turn = 0;
      const dangerTool = makeCustomTool("danger", async () => "ran", {
        concern: "danger",
      });
      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(join(env.dir, "resume-clear-id.json")),
        tools: [dangerTool],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            turn++;
            if (turn === 1) {
              yield { type: "tool_call", id: "same_id", name: "danger", input: {} };
              yield STOP;
              return;
            }
            if (turn === 2) {
              yield textPart("after allow");
              streaming.resolve();
              await release.promise;
              yield STOP;
              return;
            }
            // Reuses "same_id" on the auto-continued turn: MUST prompt for approval again!
            yield { type: "tool_call", id: "same_id", name: "danger", input: {} };
            yield STOP;
          },
        },
        autoApprove: false,
      });

      const firstEvs: RunnerEvent[] = [];
      for await (const ev of runner.run("start")) firstEvs.push(ev);
      assert.ok(firstEvs.some((e) => e.type === "approval_needed"));

      const resumedEvs: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.resume("same_id", { kind: "allow" })) {
          resumedEvs.push(ev);
        }
      })();
      await streaming.promise;
      assert.equal(runner.steer("try again"), 1);
      release.resolve();
      await p;

      const secondCallEv = resumedEvs.find(
        (e) => e.type === "tool_call" && e.call.id === "same_id",
      );
      assert.ok(secondCallEv && secondCallEv.type === "tool_call");
      assert.equal(secondCallEv.needsApproval, true);
      assert.ok(resumedEvs.some((e) => e.type === "approval_needed"));
    }
  } finally {
    env.cleanup();
  }
});

test("issue #398: steer preserves diskSession HTTP 400 rollback (with appendRevertNotice behind trailing user) and respects --post-turn footers and exit-2 stop", async () => {
  const env = makeTempEnv("aip-steer-session-");
  try {
    // 1. In-tool transcript edit + steer + HTTP 400 rollback -> revert notice attached to preceding tool turn, user(steer) preserved
    {
      const sessionFile = join(env.dir, "rollback.json");
      const started = deferred();
      const release = deferred();
      let modelCalls = 0;
      const seenAfterRollback: AnyMessage[][] = [];

      const editTool = makeCustomTool("edit_transcript", async () => {
        started.resolve();
        await release.promise;
        // Corrupt/edit transcript.json on disk (valid JSON/parseMessages, rejected by upstream 400)
        const current = JSON.parse(readFileSync(sessionFile, "utf8")) as AnyMessage[];
        current[0] = user(textPart("EDITED PROMPT"));
        writeFileSync(sessionFile, JSON.stringify(current, null, 2), "utf8");
        return "edited";
      });

      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        tools: [editTool],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* ({ messages }) {
            modelCalls++;
            if (modelCalls === 1) {
              yield { type: "tool_call", id: "c1", name: "edit_transcript", input: {} };
              yield STOP;
              return;
            }
            if (modelCalls === 2) {
              const err = Object.assign(new Error("invalid_request_error: bad edit"), {
                status: 400,
              });
              throw err;
            }
            seenAfterRollback.push([...messages]);
            yield textPart("recovered-with-steer");
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("ORIGINAL PROMPT")) events.push(ev);
      })();
      await started.promise;
      assert.equal(runner.steer("stay on target"), 1);
      release.resolve();
      await p;

      assert.equal(modelCalls, 3);
      assert.equal(seenAfterRollback.length, 1);
      const msgs = seenAfterRollback[0]!;
      assert.deepEqual(
        msgs.map((m) => m.from),
        ["user", "model", "tool", "user"],
      );
      assert.equal(textOf(msgs[0]!), "ORIGINAL PROMPT");
      // Revert notice attached to preceding "tool" message
      const toolMsg = msgs[2]!;
      assert.equal(toolMsg.from, "tool");
      const toolText = toolMsg.content[0]!.content
        .filter(isText)
        .map((p) => p.text)
        .join("");
      assert.match(toolText, /your edit to .* was reverted/);
      // Trailing user(steer) preserved
      assert.equal(textOf(msgs[3]!), "stay on target");
    }

    // 2. --post-turn footer attaches to tool turn BEFORE user(steer) is appended
    {
      const sessionFile = join(env.dir, "footer.json");
      const started = deferred();
      const release = deferred();
      const seen: AnyMessage[][] = [];

      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        postTurnCmd: `node -e "process.stdout.write('[hook-footer]')"`,
        tools: [
          makeCustomTool("work", async () => {
            started.resolve();
            await release.promise;
            return "tool-out";
          }),
        ],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* ({ messages }) {
            seen.push([...messages]);
            if (seen.length === 1) {
              yield { type: "tool_call", id: "c1", name: "work", input: {} };
              yield STOP;
              return;
            }
            yield textPart("done");
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const p = (async () => {
        for await (const _ev of runner.run("go")) {
          // drain
        }
      })();
      await started.promise;
      assert.equal(runner.steer("steer-after-footer"), 1);
      release.resolve();
      await p;

      const msgs = seen[1]!;
      assert.deepEqual(
        msgs.map((m) => m.from),
        ["user", "model", "tool", "user"],
      );
      const toolMsg = msgs[2]!;
      assert.equal(toolMsg.from, "tool");
      const toolText = toolMsg.content[0]!.content
        .filter(isText)
        .map((p) => p.text)
        .join("");
      assert.match(toolText, /\[hook-footer\]/);
      assert.equal(textOf(msgs[3]!), "steer-after-footer");
    }

    // 3. --post-turn exit 2 (stop) prevents steer commit and increments droppedSteers
    {
      const sessionFile = join(env.dir, "stop.json");
      const started = deferred();
      const release = deferred();

      const runner = createRunner({
        cwd: env.cwd,
        session: diskSession(sessionFile),
        postTurnCmd: `node -e "process.stderr.write('stop now'); process.exit(2)"`,
        tools: [
          makeCustomTool("work", async () => {
            started.resolve();
            await release.promise;
            return "tool-out";
          }),
        ],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            yield { type: "tool_call", id: "c1", name: "work", input: {} };
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("go")) events.push(ev);
      })();
      await started.promise;
      assert.equal(runner.steer("should not commit"), 1);
      release.resolve();
      await assert.rejects(p, /stop now/);

      assert.ok(!events.some((e) => e.type === "steer_applied"));
      assert.equal(runner.consumeDroppedSteers(), 1);
      const persisted = readTranscript(sessionFile);
      assert.deepEqual(
        persisted.map((m) => m.from),
        ["user", "model", "tool"],
      );
    }
  } finally {
    env.cleanup();
  }
});

test("issue #398: steer queued during end==='pause' waits for pause continuation sequence to finish", async () => {
  const env = makeTempEnv("aip-steer-pause-");
  try {
    const paused = deferred();
    const releasePause = deferred();
    let callNum = 0;
    const seen: AnyMessage[][] = [];

    const runner = createRunner({
      cwd: env.cwd,
      session: diskSession(env.sessionFile),
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* ({ messages }) {
          callNum++;
          seen.push([...messages]);
          if (callNum === 1) {
            yield textPart("part1 ");
            paused.resolve();
            await releasePause.promise;
            yield PAUSE;
            return;
          }
          if (callNum === 2) {
            yield textPart("part2");
            yield STOP;
            return;
          }
          yield textPart("after-steer");
          yield STOP;
        },
      },
      autoApprove: true,
    });

    const events: RunnerEvent[] = [];
    const p = (async () => {
      for await (const ev of runner.run("long decode")) events.push(ev);
    })();

    await paused.promise;
    assert.equal(runner.steer("after pause"), 1);
    releasePause.resolve();
    await p;

    // Call 2 is the pause continuation (no user steer injected mid-pause!)
    assert.equal(callNum, 3);
    assert.deepEqual(
      seen[1]!.map((m) => m.from),
      ["user", "model"],
    );
    // Call 3 receives the steer after the paused sequence finished
    assert.deepEqual(
      seen[2]!.map((m) => m.from),
      ["user", "model", "model", "user"],
    );
    assert.ok(events.some((e) => e.type === "steer_applied"));
  } finally {
    env.cleanup();
  }
});

test("issue #398: programmatic Runner.steer() validates input and rejects when idle or after pump closes", async () => {
  const env = makeTempEnv("aip-steer-guard-");
  try {
    const started = deferred();
    const release = deferred();

    const runner = createRunner({
      cwd: env.cwd,
      session: diskSession(env.sessionFile),
      model: {
        id: "test/m1",
        price: ZERO_PRICE,
        model: async function* () {
          yield textPart("hi");
          started.resolve();
          await release.promise;
          yield STOP;
        },
      },
      autoApprove: true,
    });

    // Rejects when idle
    assert.throws(() => runner.steer("idle steer"), /No active run accepting steer/);
    assert.equal(runner.clearSteers(), 0);

    // Manually iterate so we can test the race window after pump closes ch while iterator still has buffered events
    const iter = runner.run("go")[Symbol.asyncIterator]();
    const first = await iter.next();
    assert.equal(first.done, false);
    await started.promise;

    // Rejects empty/invalid inputs while active
    assert.throws(() => runner.steer(""), /steer requires non-empty/);
    assert.throws(() => runner.steer("   "), /steer requires non-empty/);
    assert.throws(() => runner.steer([]), /steer requires non-empty/);

    // Release model so pump finishes and calls ch.close() BEFORE we finish draining `iter`
    release.resolve();
    await new Promise((r) => setTimeout(r, 25));

    // Pump has already closed ch -> acceptingSteers is false even though consumer hasn't finished draining `iter`
    assert.throws(() => runner.steer("too late"), /No active run accepting steer/);

    while (!(await iter.next()).done) {
      // finish draining
    }
    assert.equal(runner.snapshot().queuedSteers, 0);
    assert.equal(runner.consumeDroppedSteers(), 0);
  } finally {
    env.cleanup();
  }
});

test("issue #398: --mode rpc steer, clear_steer, get_state.queuedSteers, droppedSteers on approval_needed & abort, validation, and --observer forwarding", async () => {
  const env = makeTempEnv("aip-steer-rpc-");
  try {
    const t1Started = deferred();
    const releaseT1 = deferred();
    const observed: RpcEvent[] = [];
    let turn = 0;

    const safeTool = makeCustomTool("safe_wait", async () => {
      t1Started.resolve();
      await releaseT1.promise;
      return "safe-ok";
    });
    const dangerTool = makeCustomTool("danger_op", async () => "danger-ok", {
      concern: "danger",
    });

    const catalog = makeFakeCatalog(async function* (messages) {
      turn++;
      if (turn === 1) {
        yield { type: "tool_call", id: "c_s1", name: "safe_wait", input: {} };
        yield STOP;
        return;
      }
      const last = messages.at(-1)!;
      yield textPart(`steered:${textOf(last)}`);
      yield STOP;
    });

    const rpc = createRpcHarness(catalog, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: env.sessionFile,
      initialModel: "anthropic",
      tools: [safeTool, dangerTool],
      autoApprove: false,
      observer: {
        emit: (ev) => observed.push(ev as RpcEvent),
        dispose: async () => {},
      },
    });

    // 1. Idle checks: steer rejected, clear_steer idempotent { cleared: 0 }, get_state has queuedSteers: 0
    const idleSteer = await rpc.sendAndAck({ type: "steer", input: "too early" });
    assert.equal(idleSteer.ok, false);
    assert.match(idleSteer.error, /prompt/);

    const idleClear = await rpc.sendAndAck({ type: "clear_steer" });
    assert.equal(idleClear.ok, true);
    assert.deepEqual(idleClear.data, { cleared: 0 });

    const initState = await rpc.sendAndAck({ type: "get_state" });
    assert.equal(initState.ok, true);
    assert.equal((initState.data as RpcStateData).queuedSteers, 0);

    // 2. Active run: invalid steer rejected, valid steer ACKed, get_state shows queuedSteers, steer_applied streamed + observed
    const promptStartIdx = rpc.records.length;
    const p1Ack = await rpc.sendAndAck({ type: "prompt", input: "begin" });
    assert.equal(p1Ack.ok, true);
    await t1Started.promise;

    const badSteer = await rpc.sendAndAck({ type: "steer", input: "   " });
    assert.equal(badSteer.ok, false);

    const s1Ack = await rpc.sendAndAck({ type: "steer", input: "pivot now" });
    assert.equal(s1Ack.ok, true);
    assert.deepEqual(s1Ack.data, { queued: 1 });

    const midState = await rpc.sendAndAck({ type: "get_state" });
    assert.equal(midState.ok, true);
    assert.equal((midState.data as RpcStateData).queuedSteers, 1);

    releaseT1.resolve();
    const { record: r1End } = await rpc.waitFor(
      (r): r is RpcRunEndEvent => r.type === "run_end",
      promptStartIdx,
    );
    assert.equal(r1End.status, "done");
    assert.equal(r1End.droppedSteers, undefined);

    const appliedRpc = rpc.records
      .slice(promptStartIdx)
      .find((r) => r.type === "steer_applied");
    assert.ok(appliedRpc && appliedRpc.type === "steer_applied");
    assert.equal(appliedRpc.input, "pivot now");
    assert.equal(appliedRpc.count, 1);
    assert.equal(appliedRpc.spanId, r1End.spanId);

    const appliedObs = observed.find((e) => e.type === "steer_applied");
    assert.ok(appliedObs && appliedObs.type === "steer_applied");
    assert.equal(appliedObs.input, "pivot now");

    // 3. Dedicated RPC server for clear_steer, partial_approval droppedSteers, and abort droppedSteers
    await rpc.close();

    // Server 2: clear_steer, partial_approval droppedSteers, and abort droppedSteers
    let s2Mode: "clear" | "partial" | "abort" = "clear";
    let s2Turn = 0;
    let s2Started = deferred();
    let s2Release = deferred();

    const s2Safe = makeCustomTool("safe_wait", async (_input, signal) => {
      s2Started.resolve();
      if (s2Mode === "abort") {
        await new Promise<void>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
          void s2Release.promise.then(resolve);
        });
        return "never";
      }
      await s2Release.promise;
      return "safe-ok";
    });
    const s2Cat = makeFakeCatalog(async function* (messages) {
      s2Turn++;
      if (s2Mode === "clear") {
        if (s2Turn === 1) {
          yield { type: "tool_call", id: "c1", name: "safe_wait", input: {} };
          yield STOP;
          return;
        }
        assert.equal(messages.at(-1)!.from, "tool");
        yield textPart("cleared-ok");
        yield STOP;
        return;
      }
      if (s2Mode === "partial") {
        if (s2Turn === 1) {
          yield { type: "tool_call", id: "p1", name: "safe_wait", input: {} };
          yield { type: "tool_call", id: "p2", name: "danger_op", input: {} };
          yield STOP;
          return;
        }
        assert.equal(messages.at(-1)!.from, "tool");
        yield textPart("resumed-clean");
        yield STOP;
        return;
      }
      yield { type: "tool_call", id: "a1", name: "safe_wait", input: {} };
      yield STOP;
    });

    const rpc2 = createRpcHarness(s2Cat, env.xdgPaths, {
      cwd: env.cwd,
      sessionFile: newSessionFile(env.cwd, env.xdgPaths),
      initialModel: "anthropic",
      tools: [s2Safe, dangerTool],
      autoApprove: false,
    });

    // 3a. clear_steer
    const cStart = rpc2.records.length;
    assert.equal((await rpc2.sendAndAck({ type: "prompt", input: "go" })).ok, true);
    await s2Started.promise;
    assert.deepEqual(okData(await rpc2.sendAndAck({ type: "steer", input: "n1" })), { queued: 1 });
    assert.deepEqual(okData(await rpc2.sendAndAck({ type: "steer", input: "n2" })), { queued: 2 });
    const clrAck = await rpc2.sendAndAck({ type: "clear_steer" });
    assert.equal(clrAck.ok, true);
    assert.deepEqual(clrAck.data, { cleared: 2 });
    assert.equal(
      (okData(await rpc2.sendAndAck({ type: "get_state" })) as RpcStateData).queuedSteers,
      0,
    );
    s2Release.resolve();
    const { record: clrEnd } = await rpc2.waitFor(
      (r): r is RpcRunEndEvent => r.type === "run_end",
      cStart,
    );
    assert.equal(clrEnd.status, "done");
    assert.equal(clrEnd.droppedSteers, undefined);
    assert.ok(!rpc2.records.slice(cStart).some((r) => r.type === "steer_applied"));

    // 3b. Partial-batch approval_needed drops steer and reports droppedSteers: 1
    await rpc2.sendAndAck({ type: "new_session" });
    s2Mode = "partial";
    s2Turn = 0;
    s2Started = deferred();
    s2Release = deferred();
    const pStart = rpc2.records.length;
    assert.equal((await rpc2.sendAndAck({ type: "prompt", input: "batch" })).ok, true);
    await s2Started.promise;
    assert.deepEqual(okData(await rpc2.sendAndAck({ type: "steer", input: "mid-batch" })), {
      queued: 1,
    });
    s2Release.resolve();
    const { record: pEnd } = await rpc2.waitFor(
      (r): r is RpcRunEndEvent => r.type === "run_end",
      pStart,
    );
    assert.equal(pEnd.status, "approval_needed");
    assert.equal(pEnd.droppedSteers, 1);

    // While paused on approval_needed: steer is rejected, clear_steer returns { cleared: 0 }
    const pausedSteer = await rpc2.sendAndAck({ type: "steer", input: "paused" });
    assert.equal(pausedSteer.ok, false);
    assert.match(pausedSteer.error, /awaiting approval/);
    const pausedClear = await rpc2.sendAndAck({ type: "clear_steer" });
    assert.equal(pausedClear.ok, true);
    assert.deepEqual(pausedClear.data, { cleared: 0 });

    // Resuming p2 finishes cleanly without leaking the dropped steer
    const resStart = rpc2.records.length;
    const resAck = await rpc2.sendAndAck({
      type: "resume",
      callId: "p2",
      reply: { kind: "allow" },
    });
    assert.equal(resAck.ok, true);
    const { record: resEnd } = await rpc2.waitFor(
      (r): r is RpcRunEndEvent => r.type === "run_end",
      resStart,
    );
    assert.equal(resEnd.status, "done");
    assert.equal(resEnd.droppedSteers, undefined);
    assert.ok(!rpc2.records.slice(resStart).some((r) => r.type === "steer_applied"));

    // 3c. Abort while 2 steers are queued: get_state immediately reports queuedSteers: 0 AND run_end reports droppedSteers: 2
    await rpc2.sendAndAck({ type: "new_session" });
    s2Mode = "abort";
    s2Turn = 0;
    s2Started = deferred();
    s2Release = deferred();
    const abStart = rpc2.records.length;
    assert.equal((await rpc2.sendAndAck({ type: "prompt", input: "hang" })).ok, true);
    await s2Started.promise;
    assert.deepEqual(okData(await rpc2.sendAndAck({ type: "steer", input: "a" })), { queued: 1 });
    assert.deepEqual(okData(await rpc2.sendAndAck({ type: "steer", input: "b" })), { queued: 2 });
    const abAck = await rpc2.sendAndAck({ type: "abort" });
    assert.equal(abAck.ok, true);
    assert.equal(
      (okData(await rpc2.sendAndAck({ type: "get_state" })) as RpcStateData).queuedSteers,
      0,
    );
    const { record: abEnd } = await rpc2.waitFor(
      (r): r is RpcRunEndEvent => r.type === "run_end",
      abStart,
    );
    assert.equal(abEnd.status, "aborted");
    assert.equal(abEnd.droppedSteers, 2);

    await rpc2.close();
  } finally {
    env.cleanup();
  }
});

test("issue #398 PR #418 review fixes: pipelined prompt+steer, abort teardown rejection, post-close RPC teardown rejection, and applyQueuedSteers failure accounting", async () => {
  const env = makeTempEnv("aip-steer-races-");
  try {
    // 1. Pipelined prompt + steer back-to-back on stdin (before waiting for run_start)
    {
      let turn = 0;
      const catalog = makeFakeCatalog(async function* (messages) {
        turn++;
        if (turn === 1) {
          yield textPart("turn1");
          yield STOP;
          return;
        }
        yield textPart(`got:${textOf(messages.at(-1)!)}`);
        yield STOP;
      });
      const rpc = createRpcHarness(catalog, env.xdgPaths, {
        cwd: env.cwd,
        sessionFile: newSessionFile(env.cwd, env.xdgPaths),
        initialModel: "anthropic",
      });

      // Write prompt and steer back-to-back without waiting for prompt ACK / run_start
      const pId = rpc.send({ type: "prompt", input: "initial" });
      const sId = rpc.send({ type: "steer", input: "pipelined nudge" });

      const { record: pAck } = await rpc.waitFor(
        (r): r is RpcResponse => r.type === "response" && r.id === pId,
      );
      const { record: sAck } = await rpc.waitFor(
        (r): r is RpcResponse => r.type === "response" && r.id === sId,
      );
      assert.equal(pAck.ok, true);
      assert.equal(sAck.ok, true);
      assert.deepEqual(sAck.data, { queued: 1 });

      const { record: end } = await rpc.waitFor(
        (r): r is RpcRunEndEvent => r.type === "run_end",
      );
      assert.equal(end.status, "done");
      assert.equal(end.droppedSteers, undefined);
      const applied = rpc.records.find((r) => r.type === "steer_applied");
      assert.ok(applied && applied.type === "steer_applied");
      assert.equal(applied.input, "pipelined nudge");
      assert.equal(applied.count, 1);
      await rpc.close();
    }

    // 2. Steer arriving during abort teardown (while aborted tool is still unwinding) is rejected
    {
      const toolStarted = deferred();
      const abortObserved = deferred();
      const finishUnwind = deferred();

      const slowUnwindTool = makeCustomTool("slow_unwind", async (_input, signal) => {
        toolStarted.resolve();
        await new Promise<void>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => {
              abortObserved.resolve();
              void finishUnwind.promise.then(resolve);
            },
            { once: true },
          );
        });
        throw new Error("unwound after abort");
      });

      const catalog = makeFakeCatalog(async function* () {
        yield { type: "tool_call", id: "c_slow", name: "slow_unwind", input: {} };
        yield STOP;
      });
      const rpc = createRpcHarness(catalog, env.xdgPaths, {
        cwd: env.cwd,
        sessionFile: newSessionFile(env.cwd, env.xdgPaths),
        initialModel: "anthropic",
        tools: [slowUnwindTool],
      });

      const startIdx = rpc.records.length;
      assert.equal((await rpc.sendAndAck({ type: "prompt", input: "run" })).ok, true);
      await toolStarted.promise;
      assert.deepEqual(okData(await rpc.sendAndAck({ type: "steer", input: "before-abort" })), {
        queued: 1,
      });

      // Trigger abort; tool catches signal but stays unwinding until finishUnwind resolves
      assert.equal((await rpc.sendAndAck({ type: "abort" })).ok, true);
      await abortObserved.promise;

      // Steer sent during abort teardown MUST be rejected and NOT increment queuedSteers or droppedSteers
      const lateSteer = await rpc.sendAndAck({ type: "steer", input: "during-teardown" });
      assert.equal(lateSteer.ok, false);
      assert.equal(
        (okData(await rpc.sendAndAck({ type: "get_state" })) as RpcStateData).queuedSteers,
        0,
      );

      finishUnwind.resolve();
      const { record: abEnd } = await rpc.waitFor(
        (r): r is RpcRunEndEvent => r.type === "run_end",
        startIdx,
      );
      assert.equal(abEnd.status, "aborted");
      assert.equal(abEnd.droppedSteers, 1);
      await rpc.close();
    }

    // 3. Post-ch.close() teardown rejection over --mode rpc (while stdout is backpressured)
    {
      const stdin = new PassThrough();
      // Tiny highWaterMark + paused reader forces `output.write()` backpressure while `pump` finishes & closes `ch`
      const stdout = new PassThrough({ highWaterMark: 16 });
      const rawChunks: string[] = [];

      let turn = 0;
      const catalog = makeFakeCatalog(async function* (messages) {
        turn++;
        // Emit enough text chunks to trigger stdout backpressure so `pump` closes `ch` before `rpc.ts` drains `stdout`
        for (let i = 0; i < 40; i++) {
          yield textPart(`chunk-${i}-${"x".repeat(64)} `);
        }
        yield STOP;
        void messages;
      });

      const server = createRpcServer(
        catalog,
        env.xdgPaths,
        {
          cwd: env.cwd,
          sessionFile: newSessionFile(env.cwd, env.xdgPaths),
          initialModel: "anthropic",
        },
        stdin,
        stdout,
      );

      // Start prompt with stdout unconsumed (backpressured), wait long enough for `pump` to finish & close `ch`
      stdin.write(`${JSON.stringify({ type: "prompt", id: "p1", input: "flood" })}\n`);
      await new Promise((r) => setTimeout(r, 40));

      // Now send steer while `activeRun` is still set (blocked on `waitForDrain`), but `pump` already closed `ch`
      stdin.write(`${JSON.stringify({ type: "steer", id: "s_late", input: "after close" })}\n`);
      await new Promise((r) => setTimeout(r, 20));

      // Drain stdout and wait for run_end BEFORE closing stdin (EOF aborts active runs)
      const sawRunEnd = deferred();
      stdout.setEncoding("utf8");
      stdout.on("data", (chunk: string) => {
        rawChunks.push(chunk);
        if (rawChunks.join("").includes('"type":"run_end"')) {
          sawRunEnd.resolve();
        }
      });
      await sawRunEnd.promise;
      stdin.end();
      await server.closed;

      const records = rawChunks
        .join("")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as RpcOutgoing);
      const lateAck = records.find(
        (r): r is RpcResponse => r.type === "response" && r.id === "s_late",
      );
      assert.ok(lateAck);
      assert.equal(lateAck.ok, false);
      assert.match(lateAck.error, /No active run accepting steer/);
      const end = records.find((r): r is RpcRunEndEvent => r.type === "run_end");
      assert.ok(end);
      assert.equal(end.status, "done");
      assert.equal(end.droppedSteers, undefined);
      assert.equal(turn, 1);
    }

    // 4. applyQueuedSteers() failure in session.set() still accounts for droppedSteers
    {
      const started = deferred();
      const release = deferred();
      let mem: readonly AnyMessage[] = [];
      let failNextUserSet = false;

      const flakySession: DiskSession = {
        file: join(env.dir, "flaky.json"),
        messages: () => mem,
        set: (next) => {
          if (failNextUserSet && next.at(-1)?.from === "user") {
            throw new Error("disk full on steer write");
          }
          mem = [...next];
        },
        commitTurn: (reply, results) => {
          mem = attachTurn(mem, reply, results);
        },
        accept: () => {},
        rollback: () => undefined,
      };

      const runner = createRunner({
        cwd: env.cwd,
        session: flakySession,
        tools: [
          makeCustomTool("work", async () => {
            started.resolve();
            await release.promise;
            return "ok";
          }),
        ],
        model: {
          id: "test/m1",
          price: ZERO_PRICE,
          model: async function* () {
            yield { type: "tool_call", id: "c1", name: "work", input: {} };
            yield STOP;
          },
        },
        autoApprove: true,
      });

      const events: RunnerEvent[] = [];
      const p = (async () => {
        for await (const ev of runner.run("start")) events.push(ev);
      })();
      await started.promise;
      assert.equal(runner.steer("s1"), 1);
      assert.equal(runner.steer("s2"), 2);
      failNextUserSet = true;
      release.resolve();

      await assert.rejects(p, /disk full on steer write/);
      assert.ok(!events.some((e) => e.type === "steer_applied"));
      assert.equal(runner.consumeDroppedSteers(), 2);
    }
  } finally {
    env.cleanup();
  }
});
