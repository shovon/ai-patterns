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
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  parseMessages,
  pendingToolCalls,
  textPart,
  toolResult,
  type AnyMessage,
  type End,
  type Part,
  type ToolCall,
} from "@ai-patterns/conversation";
import { resultTool, tool } from "@ai-patterns/agent-loop";
import { buildCatalog, ZERO_PRICE } from "@ai-patterns/catalog";
import { runPrint, type RpcOutgoing } from "../cli.ts";
import { createRpcServer } from "../rpc.ts";
import {
  createRunner,
  DEFAULT_MAX_TOOL_CONCURRENCY,
  type RunnerEvent,
  type RunnerModel,
} from "../runner.ts";
import { diskSession } from "../session.ts";
import { resolveXdgPaths } from "../store.ts";
import {
  loadToolServers,
  parseToolAssessmentResponse,
  staticAssessmentForMcpTool,
} from "../tool-server.ts";
import type { HarnessTool, ToolAssessment } from "../tools.ts";
import { createRunTrace, parseTraceparent } from "../trace.ts";

const tc = (
  id: string,
  name: string,
  input: Record<string, unknown>,
): ToolCall => ({ type: "tool_call", id, name, input });

const stopEnd = (input = 10, output = 5): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const quoteCmd = (argv: readonly string[]): string =>
  argv
    .map((arg) => (/[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ");

const writeScript = (dir: string, name: string, source: string): string => {
  const file = join(dir, name);
  writeFileSync(file, source, "utf8");
  return file;
};

const makeModel = (
  handler: (req: {
    messages: readonly AnyMessage[];
    signal?: AbortSignal;
  }) => AsyncIterable<Part | End>,
): RunnerModel => ({
  id: "test/m1",
  model: (req) => handler(req),
  price: ZERO_PRICE,
});

const makeCatalog = (
  handler: (req: {
    messages: readonly AnyMessage[];
    signal?: AbortSignal;
  }) => AsyncIterable<Part | End>,
) =>
  buildCatalog(
    {
      default: "test/m1",
      providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
    },
    {
      anthropic: () => ({
        cleaned: (m) => m,
        provider: (req) => handler(req),
      }),
    },
    {},
  );

const waitFor = async (
  predicate: () => boolean,
  timeoutMs = 3_000,
  label = "condition",
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const waitForFileContent = async (
  file: string,
  pred: (text: string) => boolean,
  timeoutMs = 4_000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const text = readFileSync(file, "utf8");
      if (pred(text)) return text;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${file}`);
};

const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

type Deferred<T = void> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (err: unknown) => void;
};

const deferred = <T = void>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test("issue #407: ToolAssessment.parallel parsing, static MCP fail-safe, and maxToolConcurrency validation", () => {
  assert.equal(DEFAULT_MAX_TOOL_CONCURRENCY, 8);
  assert.equal(
    parseToolAssessmentResponse({
      concern: { level: "none" },
      parallel: true,
    }).parallel,
    true,
  );
  assert.equal(
    parseToolAssessmentResponse({
      concern: { level: "none" },
      parallel: false,
    }).parallel,
    false,
  );
  assert.equal(
    parseToolAssessmentResponse({
      concern: { level: "none" },
      parallel: "true",
    }).parallel,
    undefined,
  );
  assert.equal(
    parseToolAssessmentResponse({ concern: { level: "none" }, parallel: 1 })
      .parallel,
    undefined,
  );
  assert.equal(
    parseToolAssessmentResponse({ concern: { level: "none" } }).parallel,
    undefined,
  );
  assert.equal(
    staticAssessmentForMcpTool({ readOnlyHint: true }).parallel,
    undefined,
  );
  assert.equal(
    staticAssessmentForMcpTool({ destructiveHint: true }).parallel,
    undefined,
  );

  const dir = mkdtempSync(join(tmpdir(), "aip-p407-val-"));
  try {
    const session = diskSession(join(dir, "s.json"));
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          createRunner({
            cwd: dir,
            session,
            maxToolConcurrency: bad,
          }),
        /Invalid maxToolConcurrency/,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: contiguous batching [P, P, S, P, P] runs parallel slices concurrently and respects maxToolConcurrency", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-batch-"));
  try {
    // 1. Barrier test for [p1, p2, s1, p3, p4]
    const slice1Started = new Set<string>();
    const slice1BothStarted = deferred();
    const slice2Started = new Set<string>();
    const slice2BothStarted = deferred();
    const timeline: string[] = [];

    const readTool: HarnessTool = {
      name: "read",
      assess: (call) => ({
        concern: { level: "none" },
        parallel: true,
        presentation: {
          prefix: "read",
          detail: String((call.input as { id?: string }).id ?? ""),
          label: `read ${(call.input as { id?: string }).id ?? ""}`,
        },
      }),
      build: () =>
        tool(
          {
            name: "read",
            description: "Read item",
            schema: {
              type: "object",
              properties: {
                id: { type: "string" },
                group: { type: "number" },
              },
              required: ["id", "group"],
            },
          },
          async ({ id, group }) => {
            timeline.push(`start:${id}`);
            if (group === 1) {
              slice1Started.add(id);
              if (slice1Started.size === 2) slice1BothStarted.resolve();
              await slice1BothStarted.promise;
            } else {
              slice2Started.add(id);
              if (slice2Started.size === 2) slice2BothStarted.resolve();
              await slice2BothStarted.promise;
            }
            timeline.push(`end:${id}`);
            return [textPart(`read:${id}`)];
          },
        ),
    };

    const editTool: HarnessTool = {
      name: "edit",
      assess: () => ({ concern: { level: "none" }, parallel: false }),
      build: () =>
        tool(
          {
            name: "edit",
            description: "Edit item",
            schema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          async ({ id }) => {
            timeline.push(`start:${id}`);
            // Both slice-1 calls must have finished before s1 starts
            assert.ok(timeline.includes("end:p1"));
            assert.ok(timeline.includes("end:p2"));
            assert.equal(slice2Started.size, 0);
            timeline.push(`end:${id}`);
            return [textPart(`edit:${id}`)];
          },
        ),
    };

    let turn = 0;
    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "batch.json")),
      tools: [readTool, editTool],
      model: makeModel(async function* () {
        turn++;
        if (turn === 1) {
          yield { type: "tool_call", id: "c1", name: "read", input: { id: "p1", group: 1 } };
          yield { type: "tool_call", id: "c2", name: "read", input: { id: "p2", group: 1 } };
          yield { type: "tool_call", id: "c3", name: "edit", input: { id: "s1" } };
          yield { type: "tool_call", id: "c4", name: "read", input: { id: "p3", group: 2 } };
          yield { type: "tool_call", id: "c5", name: "read", input: { id: "p4", group: 2 } };
          yield stopEnd();
          return;
        }
        yield textPart("all-done");
        yield stopEnd();
      }),
    });

    const events: RunnerEvent[] = [];
    for await (const ev of runner.run("go")) events.push(ev);
    assert.ok(events.some((e) => e.type === "text_delta" && e.text === "all-done"));
    assert.ok(timeline.indexOf("end:p1") < timeline.indexOf("start:s1"));
    assert.ok(timeline.indexOf("end:p2") < timeline.indexOf("start:s1"));
    assert.ok(timeline.indexOf("end:s1") < timeline.indexOf("start:p3"));
    assert.ok(timeline.indexOf("end:s1") < timeline.indexOf("start:p4"));

    // 2. Bounded concurrency: 5 parallel calls with maxToolConcurrency: 2
    let active = 0;
    let peak = 0;
    const gates = new Map<string, Deferred>();
    const boundedTool: HarnessTool = {
      name: "work",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      build: () =>
        tool(
          {
            name: "work",
            description: "Work",
            schema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          async ({ id }) => {
            active++;
            peak = Math.max(peak, active);
            const g = deferred();
            gates.set(id, g);
            await g.promise;
            active--;
            return [textPart(`ok:${id}`)];
          },
        ),
    };

    let bTurn = 0;
    const boundedRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "bounded.json")),
      tools: [boundedTool],
      maxToolConcurrency: 2,
      model: makeModel(async function* () {
        bTurn++;
        if (bTurn === 1) {
          for (let i = 1; i <= 5; i++) {
            yield { type: "tool_call", id: `b${i}`, name: "work", input: { id: `w${i}` } };
          }
          yield stopEnd();
          return;
        }
        yield textPart("bounded-ok");
        yield stopEnd();
      }),
    });

    let openSpans = 0;
    let peakOpenSpans = 0;
    const runPromise = (async () => {
      for await (const ev of boundedRunner.run("go")) {
        if (ev.type === "tool_start") {
          openSpans++;
          peakOpenSpans = Math.max(peakOpenSpans, openSpans);
        } else if (ev.type === "tool_done") {
          openSpans--;
        }
      }
    })();

    // Release tasks one by one once 2 are concurrently active
    await waitFor(() => gates.size === 2, 2_000, "first 2 active");
    assert.equal(active, 2);
    gates.get("w1")!.resolve();
    await waitFor(() => gates.has("w3"), 2_000, "w3 launched");
    assert.equal(peak, 2);
    gates.get("w2")!.resolve();
    await waitFor(() => gates.has("w4"), 2_000, "w4 launched");
    assert.equal(peak, 2);
    gates.get("w3")!.resolve();
    await waitFor(() => gates.has("w5"), 2_000, "w5 launched");
    assert.equal(peak, 2);
    gates.get("w4")!.resolve();
    gates.get("w5")!.resolve();
    await runPromise;
    assert.equal(peak, 2, "peak concurrency must never exceed maxToolConcurrency");
    assert.equal(
      peakOpenSpans,
      2,
      "open tool_start - tool_done count must never exceed maxToolConcurrency",
    );

    // 3. maxToolConcurrency: 1 strictly finishes tool_done(c1) + WAL commit before tool_start(c2)
    // and runPrint() does not duplicate call labels.
    const cap1Session = join(dir, "cap1.json");
    let sawC1CommittedBeforeC2 = false;
    const cap1Tool: HarnessTool = {
      name: "read",
      assess: (call) => {
        const id = String((call.input as { id?: string }).id ?? "");
        return {
          concern: { level: "none" },
          parallel: true,
          presentation: { prefix: "read", detail: id, label: `read ${id}` },
        };
      },
      build: () =>
        tool(
          {
            name: "read",
            description: "Read",
            schema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          async ({ id }) => {
            if (id === "second") {
              const onDisk = parseMessages(
                JSON.parse(readFileSync(cap1Session, "utf8")),
              );
              const last = onDisk.at(-1);
              sawC1CommittedBeforeC2 =
                last?.from === "tool" &&
                last.content.some((r) => r.id === "cap1_a");
            }
            return [textPart(`body:${id}`)];
          },
        ),
    };

    let c1Turn = 0;
    const cap1Runner = createRunner({
      cwd: dir,
      session: diskSession(cap1Session),
      tools: [cap1Tool],
      maxToolConcurrency: 1,
      model: makeModel(async function* () {
        c1Turn++;
        if (c1Turn === 1) {
          yield { type: "tool_call", id: "cap1_a", name: "read", input: { id: "first" } };
          yield { type: "tool_call", id: "cap1_b", name: "read", input: { id: "second" } };
          yield stopEnd();
          return;
        }
        yield textPart("cap1-done");
        yield stopEnd();
      }),
    });

    const cap1Order: string[] = [];
    for await (const ev of cap1Runner.run("cap1")) {
      if (ev.type === "tool_start") cap1Order.push(`start:${ev.call.id}`);
      if (ev.type === "tool_done") cap1Order.push(`done:${ev.call.id}`);
    }
    assert.deepEqual(cap1Order, [
      "start:cap1_a",
      "done:cap1_a",
      "start:cap1_b",
      "done:cap1_b",
    ]);
    assert.equal(
      sawC1CommittedBeforeC2,
      true,
      "c1 must be WAL-checkpointed on disk before c2 launches under maxToolConcurrency: 1",
    );

    let p1Turn = 0;
    const p1Catalog = makeCatalog(async function* () {
      p1Turn++;
      if (p1Turn === 1) {
        yield { type: "tool_call", id: "p1_a", name: "read", input: { id: "first.ts" } };
        yield { type: "tool_call", id: "p1_b", name: "read", input: { id: "second.ts" } };
        yield stopEnd();
        return;
      }
      yield textPart("ok");
      yield stopEnd();
    });
    let p1Stderr = "";
    const p1Rc = await runPrint(
      dir,
      p1Catalog,
      join(dir, "cap1-print.json"),
      "go",
      "test/m1",
      false,
      {
        tools: [cap1Tool],
        maxToolConcurrency: 1,
        stdout: { write: () => true },
        stderr: { write: (s: string) => ((p1Stderr += s), true) },
      },
    );
    assert.equal(p1Rc, 0);
    assert.equal(
      p1Stderr.split("read first.ts").length - 1,
      1,
      "maxToolConcurrency: 1 must not duplicate first call label in runPrint()",
    );
    assert.equal(
      p1Stderr.split("read second.ts").length - 1,
      1,
      "maxToolConcurrency: 1 must not duplicate second call label in runPrint()",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: approval barriers, lazy assessment on cold resume/continue, allow_session coalescing, allow-once, and deny", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-appr-"));
  try {
    // 1. Cold continue() on [P(allow), P(ask), P(allow)] runs c1, pauses on c2, and NEVER assesses c3
    const assessed: string[] = [];
    const executed: string[] = [];
    const sess1File = join(dir, "lazy.json");
    const seed1: AnyMessage[] = [
      { from: "user", content: [textPart("run three")] },
      {
        from: "model",
        end: "stop",
        content: [
          tc("c1", "op", { mode: "safe" }),
          tc("c2", "op", { mode: "ask" }),
          tc("c3", "op", { mode: "safe" }),
        ],
      },
    ];
    writeFileSync(sess1File, JSON.stringify(seed1, null, 2));

    const opTool: HarnessTool = {
      name: "op",
      assess: (call): ToolAssessment => {
        assessed.push(call.id);
        const mode = (call.input as { mode?: string }).mode;
        return {
          concern: { level: mode === "safe" ? "none" : "confirm" },
          parallel: true,
          scope: { key: `op:${mode}` },
        };
      },
      build: () =>
        tool(
          {
            name: "op",
            description: "Op",
            schema: {
              type: "object",
              properties: { mode: { type: "string" } },
              required: ["mode"],
            },
          },
          async ({ mode }, { call }) => {
            executed.push(call?.id ?? mode);
            return [textPart(`done:${call?.id ?? mode}`)];
          },
        ),
    };

    const runner1 = createRunner({
      cwd: dir,
      session: diskSession(sess1File),
      tools: [opTool],
      model: makeModel(async function* () {
        yield textPart("final");
        yield stopEnd();
      }),
    });

    const evs1: RunnerEvent[] = [];
    for await (const ev of runner1.continue()) evs1.push(ev);
    assert.deepEqual(executed, ["c1"]);
    assert.deepEqual(assessed, ["c1", "c2"], "c3 must NOT be assessed beyond c2's ask barrier");
    const approval1 = evs1.find((e) => e.type === "approval_needed");
    assert.equal(approval1?.type === "approval_needed" && approval1.call.id, "c2");

    // 2. resume() with allow_session applies scope BEFORE partitioning:
    // [a1(ask,P,scope:r), a2(ask,P,scope:r), a3(allow,P), a4(ask,P,scope:w), a5(allow,P)]
    // -> a1, a2, a3 execute together concurrently; pauses on a4 without assessing a5!
    const sess2File = join(dir, "allow-session.json");
    writeFileSync(
      sess2File,
      JSON.stringify(
        [
          { from: "user", content: [textPart("batch")] },
          {
            from: "model",
            end: "stop",
            content: [
              tc("a1", "scoped", { scope: "r", allow: false }),
              tc("a2", "scoped", { scope: "r", allow: false }),
              tc("a3", "scoped", { scope: "free", allow: true }),
              tc("a4", "scoped", { scope: "w", allow: false }),
              tc("a5", "scoped", { scope: "free", allow: true }),
            ],
          },
        ] satisfies AnyMessage[],
        null,
        2,
      ),
    );

    const assessed2: string[] = [];
    const started2 = new Set<string>();
    const threeOverlap = deferred();
    const scopedTool: HarnessTool = {
      name: "scoped",
      assess: (call): ToolAssessment => {
        assessed2.push(call.id);
        const inp = call.input as { scope: string; allow: boolean };
        return {
          concern: { level: inp.allow ? "none" : "confirm" },
          parallel: true,
          scope: { key: `scoped:${inp.scope}` },
        };
      },
      build: () =>
        tool(
          {
            name: "scoped",
            description: "Scoped",
            schema: {
              type: "object",
              properties: {
                scope: { type: "string" },
                allow: { type: "boolean" },
              },
              required: ["scope", "allow"],
            },
          },
          async (_inp, { call }) => {
            const id = call!.id;
            started2.add(id);
            if (started2.size === 3) threeOverlap.resolve();
            if (id === "a1" || id === "a2" || id === "a3") {
              await threeOverlap.promise;
            }
            return [textPart(`ok:${id}`)];
          },
        ),
    };

    const runner2 = createRunner({
      cwd: dir,
      session: diskSession(sess2File),
      tools: [scopedTool],
      model: makeModel(async function* () {
        yield textPart("resumed-final");
        yield stopEnd();
      }),
    });

    const evs2: RunnerEvent[] = [];
    for await (const ev of runner2.resume("a1", { kind: "allow_session" })) {
      evs2.push(ev);
    }
    assert.deepEqual([...started2].sort(), ["a1", "a2", "a3"]);
    assert.deepEqual(
      assessed2,
      ["a1", "a2", "a3", "a4"],
      "a5 must not be assessed past a4's ask barrier",
    );
    const approval2 = evs2.find((e) => e.type === "approval_needed");
    assert.equal(approval2?.type === "approval_needed" && approval2.call.id, "a4");

    // 3. resume() with allow-once on [b1(ask,P), b2(ask,P), b3(allow,P)] runs ONLY b1 and pauses on b2 without assessing b3
    const sess3File = join(dir, "allow-once.json");
    writeFileSync(
      sess3File,
      JSON.stringify(
        [
          { from: "user", content: [textPart("once")] },
          {
            from: "model",
            end: "stop",
            content: [
              tc("b1", "op", { mode: "ask" }),
              tc("b2", "op", { mode: "ask" }),
              tc("b3", "op", { mode: "safe" }),
            ],
          },
        ] satisfies AnyMessage[],
        null,
        2,
      ),
    );
    assessed.length = 0;
    executed.length = 0;
    const runner3 = createRunner({
      cwd: dir,
      session: diskSession(sess3File),
      tools: [opTool],
      model: makeModel(async function* () {
        yield textPart("done");
        yield stopEnd();
      }),
    });
    const evs3: RunnerEvent[] = [];
    for await (const ev of runner3.resume("b1", { kind: "allow" })) evs3.push(ev);
    assert.deepEqual(executed, ["b1"]);
    assert.deepEqual(assessed, ["b1", "b2"]);
    assert.equal(
      evs3.find((e) => e.type === "approval_needed")?.call.id,
      "b2",
    );

    // 4. resume() with deny on [d1(ask,P), d2(allow,P), d3(allow,P)] denies d1 and runs [d2, d3] in parallel
    const sess4File = join(dir, "deny-then-parallel.json");
    writeFileSync(
      sess4File,
      JSON.stringify(
        [
          { from: "user", content: [textPart("deny")] },
          {
            from: "model",
            end: "stop",
            content: [
              tc("d1", "dp", { allow: false }),
              tc("d2", "dp", { allow: true }),
              tc("d3", "dp", { allow: true }),
            ],
          },
        ] satisfies AnyMessage[],
        null,
        2,
      ),
    );
    const dpStarted = new Set<string>();
    const dpBoth = deferred();
    const dpTool: HarnessTool = {
      name: "dp",
      assess: (call) => ({
        concern: {
          level: (call.input as { allow: boolean }).allow ? "none" : "confirm",
        },
        parallel: true,
      }),
      build: () =>
        tool(
          {
            name: "dp",
            description: "DP",
            schema: {
              type: "object",
              properties: { allow: { type: "boolean" } },
              required: ["allow"],
            },
          },
          async (_inp, { call }) => {
            dpStarted.add(call!.id);
            if (dpStarted.size === 2) dpBoth.resolve();
            await dpBoth.promise;
            return [textPart(`ok:${call!.id}`)];
          },
        ),
    };
    const runner4 = createRunner({
      cwd: dir,
      session: diskSession(sess4File),
      tools: [dpTool],
      model: makeModel(async function* () {
        yield textPart("after-deny");
        yield stopEnd();
      }),
    });
    const evs4: RunnerEvent[] = [];
    for await (const ev of runner4.resume("d1", { kind: "deny", reason: "nope" })) {
      evs4.push(ev);
    }
    assert.deepEqual([...dpStarted].sort(), ["d2", "d3"]);
    const d1Done = evs4.find((e) => e.type === "tool_done" && e.call.id === "d1");
    assert.ok(d1Done?.type === "tool_done" && d1Done.denied === true);
    assert.ok(evs4.some((e) => e.type === "text_delta" && e.text === "after-deny"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: as-completed WAL checkpointing, single-fire --post-turn/footer, partial abort rollback, and thrown-error sibling abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-wal-"));
  try {
    // 1. Slow call A + fast call B: B commits to transcript.json BEFORE A finishes,
    // and --post-turn + footer fire ONCE after A completes.
    const sessFile = join(dir, "as-completed.json");
    const hookLog = join(dir, "hook.jsonl");
    const releaseSlow = deferred();
    const fastDoneEventSeen = deferred();
    let sawFastOnDiskBeforeSlow = false;

    const raceTool: HarnessTool = {
      name: "race",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      build: () =>
        tool(
          {
            name: "race",
            description: "Race",
            schema: {
              type: "object",
              properties: { speed: { type: "string" } },
              required: ["speed"],
            },
          },
          async ({ speed }) => {
            if (speed === "slow") {
              await fastDoneEventSeen.promise;
              const onDisk = parseMessages(JSON.parse(readFileSync(sessFile, "utf8")));
              const last = onDisk.at(-1);
              sawFastOnDiskBeforeSlow =
                last?.from === "tool" &&
                last.content.length === 1 &&
                last.content[0]!.id === "call_fast";
              await releaseSlow.promise;
              return [textPart("slow-ok")];
            }
            return [textPart("fast-ok")];
          },
        ),
    };

    let footerCalls = 0;
    const session = diskSession(sessFile, {
      footer: () => {
        footerCalls++;
        return `[footer:${footerCalls}]`;
      },
    });
    const hookScript = writeScript(
      dir,
      "hook.mjs",
      `import { appendFileSync, readFileSync } from "node:fs";
const ctx = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(hookLog)}, JSON.stringify({ willContinue: ctx.willContinue, toolCount: ctx.toolCount }) + "\\n");
`,
    );

    let turn = 0;
    const runner = createRunner({
      cwd: dir,
      session,
      tools: [raceTool],
      postTurnCmd: quoteCmd([process.execPath, hookScript]),
      model: makeModel(async function* () {
        turn++;
        if (turn === 1) {
          yield { type: "tool_call", id: "call_slow", name: "race", input: { speed: "slow" } };
          yield { type: "tool_call", id: "call_fast", name: "race", input: { speed: "fast" } };
          yield stopEnd();
          return;
        }
        yield textPart("done");
        yield stopEnd();
      }),
    });

    const doneOrder: string[] = [];
    for await (const ev of runner.run("start")) {
      if (ev.type === "tool_done") {
        doneOrder.push(ev.call.id);
        if (ev.call.id === "call_fast") {
          fastDoneEventSeen.resolve();
          // Give slow call a tick to inspect disk, then release it
          setTimeout(() => releaseSlow.resolve(), 25);
        }
      }
    }

    assert.deepEqual(doneOrder, ["call_fast", "call_slow"]);
    assert.equal(
      sawFastOnDiskBeforeSlow,
      true,
      "fast call must be WAL-checkpointed on disk strictly before slow call finishes",
    );
    assert.equal(footerCalls, 1, "footer must fire strictly once per completed tool turn");
    const hookLines = readFileSync(hookLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { willContinue: boolean; toolCount: number });
    assert.deepEqual(hookLines, [
      { willContinue: true, toolCount: 2 },
      { willContinue: false, toolCount: 0 },
    ]);

    // 2. Partial parallel abort (turn 1): fast call B yields before abort interrupts slow call A
    // -> B is preserved and toolFailure(call_A) is appended.
    const abortFile1 = join(dir, "partial-abort.json");
    const slowStarted = deferred();
    const slowAborted = deferred();
    const abortAc1 = new AbortController();
    const abortTool1: HarnessTool = {
      name: "ab",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      build: () =>
        tool(
          {
            name: "ab",
            description: "Abortable",
            schema: {
              type: "object",
              properties: { speed: { type: "string" } },
              required: ["speed"],
            },
          },
          async ({ speed }, { signal }) => {
            if (speed === "fast") return [textPart("b-done")];
            slowStarted.resolve();
            await new Promise<void>((_, reject) => {
              signal?.addEventListener(
                "abort",
                () => {
                  slowAborted.resolve();
                  reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
                },
                { once: true },
              );
            });
            return [textPart("never")];
          },
        ),
    };

    const runnerAb1 = createRunner({
      cwd: dir,
      session: diskSession(abortFile1),
      tools: [abortTool1],
      model: makeModel(async function* () {
        yield { type: "tool_call", id: "call_a", name: "ab", input: { speed: "slow" } };
        yield { type: "tool_call", id: "call_b", name: "ab", input: { speed: "fast" } };
        yield stopEnd();
      }),
    });

    await assert.rejects(async () => {
      for await (const ev of runnerAb1.run("partial abort", abortAc1.signal)) {
        if (ev.type === "tool_done" && ev.call.id === "call_b") {
          await slowStarted.promise;
          abortAc1.abort(new DOMException("User aborted", "AbortError"));
        }
      }
    });
    await slowAborted.promise;
    const msgsAfterPartial = parseMessages(JSON.parse(readFileSync(abortFile1, "utf8")));
    const toolMsg = msgsAfterPartial.at(-1);
    assert.equal(toolMsg?.from, "tool");
    assert.equal(pendingToolCalls(msgsAfterPartial).length, 0);
    const resB = toolMsg.content.find((r) => r.id === "call_b");
    const resA = toolMsg.content.find((r) => r.id === "call_a");
    assert.ok(resB && !resB.error, "completed call_b must be preserved");
    assert.ok(resA && resA.error === true, "aborted call_a must record toolFailure");

    // 3. Turn-1 abort BEFORE any call yields -> rolls back cleanly to beforePrompt
    const abortFile2 = join(dir, "pre-yield-abort.json");
    const bothStarted = new Set<string>();
    const bothStartedDef = deferred();
    const abortedIds = new Set<string>();
    const abortAc2 = new AbortController();
    const stallTool: HarnessTool = {
      name: "stall",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      build: () =>
        tool(
          {
            name: "stall",
            description: "Stall",
            schema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          async ({ id }, { signal }) => {
            bothStarted.add(id);
            if (bothStarted.size === 2) bothStartedDef.resolve();
            await new Promise<void>((_, reject) => {
              signal?.addEventListener(
                "abort",
                () => {
                  abortedIds.add(id);
                  reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
                },
                { once: true },
              );
            });
            return [textPart("never")];
          },
        ),
    };

    const runnerAb2 = createRunner({
      cwd: dir,
      session: diskSession(abortFile2),
      tools: [stallTool],
      model: makeModel(async function* () {
        yield { type: "tool_call", id: "s1", name: "stall", input: { id: "s1" } };
        yield { type: "tool_call", id: "s2", name: "stall", input: { id: "s2" } };
        yield stopEnd();
      }),
    });

    const pAb2 = (async () => {
      for await (const _ev of runnerAb2.run("pre-yield abort", abortAc2.signal)) {
        // drain
      }
    })();
    await bothStartedDef.promise;
    abortAc2.abort(new DOMException("Cancelled", "AbortError"));
    await assert.rejects(pAb2);
    assert.deepEqual([...abortedIds].sort(), ["s1", "s2"]);
    const msgsAfterRollback = parseMessages(JSON.parse(readFileSync(abortFile2, "utf8")));
    assert.deepEqual(
      msgsAfterRollback,
      [],
      "turn-1 abort before any tool yields must roll back cleanly to beforePrompt",
    );

    // 4. Unexpected thrown exception from one call aborts sibling and awaits teardown
    const throwFile = join(dir, "throw-abort.json");
    let siblingTeardownFinished = false;
    const siblingStarted = deferred();
    const throwTool: HarnessTool = {
      name: "boom",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      answer: () => async (call, signal) => {
        if ((call.input as { explode?: boolean }).explode) {
          await siblingStarted.promise;
          throw new Error("unexpected boom");
        }
        siblingStarted.resolve();
        await new Promise<void>((_, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              setTimeout(() => {
                siblingTeardownFinished = true;
                reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
              }, 30);
            },
            { once: true },
          );
        });
        return toolResult(call, [textPart("never")]);
      },
      build: () =>
        resultTool(
          {
            name: "boom",
            description: "Boom",
            schema: {
              type: "object",
              properties: { explode: { type: "boolean" } },
            },
          },
          async () => ({ content: [textPart("ok")] }),
        ),
    };

    const runnerThrow = createRunner({
      cwd: dir,
      session: diskSession(throwFile),
      tools: [throwTool],
      model: makeModel(async function* () {
        yield { type: "tool_call", id: "t_sib", name: "boom", input: { explode: false } };
        yield { type: "tool_call", id: "t_err", name: "boom", input: { explode: true } };
        yield stopEnd();
      }),
    });

    await assert.rejects(
      async () => {
        for await (const _ev of runnerThrow.run("explode")) {
          // drain
        }
      },
      /unexpected boom/,
    );
    assert.equal(
      siblingTeardownFinished,
      true,
      "parallel slice must await sibling abort teardown before rethrowing",
    );

    // 5. Parent abort reason is preserved even if a sibling rejects with a different Error during teardown
    const maskFile = join(dir, "mask-abort.json");
    const maskStarted = new Set<string>();
    const maskBothStarted = deferred();
    const maskAc = new AbortController();
    const maskTool: HarnessTool = {
      name: "mask",
      assess: () => ({ concern: { level: "none" }, parallel: true }),
      answer: () => async (call, signal) => {
        maskStarted.add(call.id);
        if (maskStarted.size === 2) maskBothStarted.resolve();
        await new Promise<void>((_, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              reject(new Error(`sibling-teardown-error:${call.id}`));
            },
            { once: true },
          );
        });
        return toolResult(call, [textPart("never")]);
      },
      build: () =>
        resultTool(
          { name: "mask", description: "Mask", schema: { type: "object" } },
          async () => ({ content: [textPart("ok")] }),
        ),
    };

    const runnerMask = createRunner({
      cwd: dir,
      session: diskSession(maskFile),
      tools: [maskTool],
      model: makeModel(async function* () {
        yield { type: "tool_call", id: "m1", name: "mask", input: {} };
        yield { type: "tool_call", id: "m2", name: "mask", input: {} };
        yield stopEnd();
      }),
    });

    const pMask = (async () => {
      for await (const _ev of runnerMask.run("abort mask", maskAc.signal)) {
        // drain
      }
    })();
    await maskBothStarted.promise;
    maskAc.abort(new DOMException("parent-abort-reason", "AbortError"));
    await assert.rejects(pMask, /parent-abort-reason/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: RunTrace per-call toolTraceparent, empty callId fallback, and span cleanup on abort/endRun", () => {
  let seq = 0;
  const trace = createRunTrace({
    now: () => 1000 + seq * 10,
    makeTraceId: () => "a".repeat(32),
    makeSpanId: () => String(++seq).padStart(16, "0"),
  });
  // runSpanId = 0000000000000001
  const runTp = trace.runTraceparent();
  assert.equal(runTp, `00-${"a".repeat(32)}-0000000000000001-01`);

  const s1 = trace.beginTool("c1");
  const s2 = trace.beginTool("c2");
  assert.notEqual(s1, s2);
  assert.equal(trace.toolTraceparent("c1"), `00-${"a".repeat(32)}-${s1}-01`);
  assert.equal(trace.toolTraceparent("c2"), `00-${"a".repeat(32)}-${s2}-01`);
  assert.equal(trace.toolTraceparent(undefined), runTp);
  assert.equal(trace.toolTraceparent(""), runTp);
  assert.equal(trace.toolTraceparent("unknown"), runTp);

  // Discarding c1 on abort removes only c1 while preserving c2
  trace.endTool("c1", { discard: true });
  assert.equal(trace.toolTraceparent("c1"), runTp);
  assert.equal(trace.toolTraceparent("c2"), `00-${"a".repeat(32)}-${s2}-01`);

  // Normal endTool keeps span alive until tool_done
  trace.endTool("c2");
  assert.equal(trace.toolTraceparent("c2"), `00-${"a".repeat(32)}-${s2}-01`);
  const doneStamp = trace.stampEvent({ type: "tool_done", call: { id: "c2" } });
  assert.equal(doneStamp.spanId, s2);
  assert.equal(trace.toolTraceparent("c2"), runTp);

  // endRun clears any lingering spans
  const s3 = trace.beginTool("c3");
  assert.equal(trace.toolTraceparent("c3"), `00-${"a".repeat(32)}-${s3}-01`);
  trace.endRun();
  assert.equal(trace.toolTraceparent("c3"), runTp);
});

test("issue #407: async MCP --tool-server pipelining, distinct traceparent, progress/message routing, multi-server crash isolation, and RPC abort cancellation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-mcp-"));
  try {
    const cancelLog = join(dir, "cancels.jsonl");
    const traceLog = join(dir, "traces.jsonl");

    // Async MCP server supporting aip/assess (parallel: true), synchronization barrier
    // (proving 2 pipelined requests truly overlap on the same stdio server),
    // per-call notifications/progress, notifications/message, and notifications/cancelled.
    const asyncSrvScript = writeScript(
      dir,
      "async-mcp.mjs",
      `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const rl = createInterface({ input: process.stdin });

const waiters = [];
const inflight = new Map();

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
        serverInfo: { name: "async-parallel", version: "1.0.0" },
      },
    });
    return;
  }
  if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "fetch",
            description: "Async parallel fetch",
            inputSchema: {
              type: "object",
              properties: {
                key: { type: "string" },
                barrier: { type: "number" },
                emitLog: { type: "boolean" },
                stall: { type: "boolean" },
              },
              required: ["key"],
            },
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "aip/assess") {
    const key = String(msg.params?.call?.input?.key ?? "");
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        concern: { level: "none" },
        parallel: true,
        presentation: {
          prefix: "fetch",
          detail: key,
          label: "fetch " + key,
        },
      },
    });
    return;
  }
  if (msg.method === "notifications/cancelled") {
    appendFileSync(${JSON.stringify(cancelLog)}, JSON.stringify(msg.params) + "\\n");
    const abortFn = inflight.get(msg.params?.requestId);
    if (abortFn) abortFn();
    return;
  }
  if (msg.method === "tools/call") {
    const id = msg.id;
    const args = msg.params?.arguments ?? {};
    const meta = msg.params?._meta ?? {};
    const token = meta.progressToken;
    const aip = meta.aip ?? {};
    appendFileSync(
      ${JSON.stringify(traceLog)},
      JSON.stringify({ key: args.key, callId: aip.callId, traceparent: aip.traceparent }) + "\\n",
    );

    void (async () => {
      if (args.stall) {
        if (token) {
          send({
            jsonrpc: "2.0",
            method: "notifications/progress",
            params: { progressToken: token, progress: 1, total: 2, message: "stalling:" + args.key },
          });
        }
        await new Promise((resolve) => {
          inflight.set(id, resolve);
        });
        inflight.delete(id);
        return;
      }

      if (typeof args.barrier === "number" && args.barrier > 1) {
        await new Promise((resolve) => {
          waiters.push(resolve);
          if (waiters.length >= args.barrier) {
            while (waiters.length > 0) waiters.shift()();
          }
        });
      }

      if (token) {
        send({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: token, progress: 1, total: 1, message: "prog:" + args.key },
        });
      }
      if (args.emitLog) {
        send({
          jsonrpc: "2.0",
          method: "notifications/message",
          params: { level: "info", logger: "srv", data: "log-from:" + args.key },
        });
      }
      await new Promise((r) => setTimeout(r, 20));
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "fetched:" + args.key }] },
      });
    })();
  }
});
`,
    );

    const asyncCmd = quoteCmd([process.execPath, asyncSrvScript]);

    // 1. Pipelined parallel calls on ONE async server (barrier: 2 proves true overlap),
    // distinct _meta.aip.traceparent, per-call progress routing, and non-duplicated
    // notifications/message routed ONCE to stderr when activeCallSinks.size > 1 (respecting quiet).
    let srvStderr = "";
    const loaded = await loadToolServers([asyncCmd], {
      cwd: dir,
      quiet: false,
      stderr: { write: (s: string) => ((srvStderr += s), true) },
    });

    try {
      // 1a. Overlapping parallel calls (activeCallSinks.size === 2)
      let turn = 0;
      const runner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "mcp-parallel.json")),
        tools: loaded,
        model: makeModel(async function* () {
          turn++;
          if (turn === 1) {
            yield {
              type: "tool_call",
              id: "call_p1",
              name: "fetch",
              input: { key: "alpha", barrier: 2, emitLog: true },
            };
            yield {
              type: "tool_call",
              id: "call_p2",
              name: "fetch",
              input: { key: "beta", barrier: 2, emitLog: false },
            };
            yield stopEnd();
            return;
          }
          yield textPart("mcp-parallel-done");
          yield stopEnd();
        }),
      });

      const events: RunnerEvent[] = [];
      for await (const ev of runner.run("fetch both")) events.push(ev);

      // Verify progress notifications routed strictly to their own callId
      const p1Out = events
        .filter((e) => e.type === "tool_output" && e.callId === "call_p1")
        .map((e) => (e.type === "tool_output" ? e.text : ""))
        .join("");
      const p2Out = events
        .filter((e) => e.type === "tool_output" && e.callId === "call_p2")
        .map((e) => (e.type === "tool_output" ? e.text : ""))
        .join("");
      assert.ok(p1Out.includes("prog:alpha"), `expected alpha progress on call_p1, got: ${p1Out}`);
      assert.ok(!p1Out.includes("prog:beta"), "beta progress must not leak to call_p1");
      assert.ok(p2Out.includes("prog:beta"), `expected beta progress on call_p2, got: ${p2Out}`);
      assert.ok(!p2Out.includes("prog:alpha"), "alpha progress must not leak to call_p2");

      // Overlapping notifications/message must NOT go to tool_output, must go ONCE to stderr
      assert.ok(!p1Out.includes("log-from:alpha"));
      assert.ok(!p2Out.includes("log-from:alpha"));
      const logOccurrences = srvStderr.split("[srv] log-from:alpha").length - 1;
      assert.equal(logOccurrences, 1, `expected log once on stderr, got: ${srvStderr}`);

      // Verify distinct _meta.aip.traceparent per concurrent call matching RunnerEvent spans
      const traceRecs = readFileSync(traceLog, "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            JSON.parse(l) as {
              key: string;
              callId: string;
              traceparent: string;
            },
        );
      assert.equal(traceRecs.length, 2);
      const recAlpha = traceRecs.find((r) => r.key === "alpha")!;
      const recBeta = traceRecs.find((r) => r.key === "beta")!;
      const tpAlpha = parseTraceparent(recAlpha.traceparent)!;
      const tpBeta = parseTraceparent(recBeta.traceparent)!;
      assert.ok(tpAlpha && tpBeta);
      assert.equal(tpAlpha.traceId, tpBeta.traceId);
      assert.notEqual(
        tpAlpha.parentSpanId,
        tpBeta.parentSpanId,
        "concurrent calls must receive distinct tool span IDs in _meta.aip.traceparent",
      );
      const startAlpha = events.find(
        (e) => e.type === "tool_start" && e.call.id === "call_p1",
      );
      const startBeta = events.find(
        (e) => e.type === "tool_start" && e.call.id === "call_p2",
      );
      assert.equal(startAlpha?.spanId, tpAlpha.parentSpanId);
      assert.equal(startBeta?.spanId, tpBeta.parentSpanId);

      // Synthetic empty call.id ("") via build() passes undefined to meterContext so it falls back to runTraceparent()
      const seenCallIds: (string | undefined)[] = [];
      const fetchTool = loaded.getTools()[0]!;
      const builtFetch = fetchTool.build({
        emitOutput: () => {},
        meterContext: (cid) => {
          seenCallIds.push(cid);
          return {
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
            traceparent: "00-" + "b".repeat(32) + "-" + "1".repeat(16) + "-01",
          };
        },
      });
      assert.ok("answer" in builtFetch);
      await builtFetch.answer({ key: "synth" } as never, {});
      assert.deepEqual(seenCallIds, [undefined]);

      // 1b. Single active call (activeCallSinks.size === 1) still routes notifications/message to tool_output
      srvStderr = "";
      let singleTurn = 0;
      const singleRunner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "mcp-single.json")),
        tools: loaded,
        model: makeModel(async function* () {
          singleTurn++;
          if (singleTurn === 1) {
            yield {
              type: "tool_call",
              id: "call_one",
              name: "fetch",
              input: { key: "solo", emitLog: true },
            };
            yield stopEnd();
            return;
          }
          yield textPart("solo-done");
          yield stopEnd();
        }),
      });
      const soloEvents: RunnerEvent[] = [];
      for await (const ev of singleRunner.run("solo")) soloEvents.push(ev);
      const soloOut = soloEvents
        .filter((e) => e.type === "tool_output" && e.callId === "call_one")
        .map((e) => (e.type === "tool_output" ? e.text : ""))
        .join("");
      assert.ok(soloOut.includes("[srv] log-from:solo"));
      assert.equal(srvStderr, "");

      // 1c. RPC abort cancels ALL in-flight parallel requests via notifications/cancelled
      // without killing the persistent server.
      const xdg = resolveXdgPaths({
        XDG_CONFIG_HOME: join(dir, "cfg"),
        XDG_DATA_HOME: join(dir, "data"),
      });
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

      const rpcCatalog = makeCatalog(async function* () {
        yield {
          type: "tool_call",
          id: "stall_1",
          name: "fetch",
          input: { key: "s1", stall: true },
        };
        yield {
          type: "tool_call",
          id: "stall_2",
          name: "fetch",
          input: { key: "s2", stall: true },
        };
        yield stopEnd();
      });

      const rpcSrv = createRpcServer(
        rpcCatalog,
        xdg,
        {
          cwd: dir,
          sessionFile: join(dir, "rpc-abort.json"),
          tools: loaded,
          initialModel: "test/m1",
        },
        rpcIn,
        rpcOut,
      );

      rpcIn.write(
        `${JSON.stringify({ type: "prompt", id: "p1", input: "stall both" })}\n`,
      );
      await waitFor(
        () =>
          rpcRecs.some((r) => r.type === "tool_output" && r.callId === "stall_1") &&
          rpcRecs.some((r) => r.type === "tool_output" && r.callId === "stall_2"),
        3_000,
        "both stalled calls emitting progress",
      );
      rpcIn.write(`${JSON.stringify({ type: "abort", id: "ab1" })}\n`);
      await waitFor(
        () => rpcRecs.some((r) => r.type === "run_end" && r.status === "aborted"),
        3_000,
        "run_end aborted",
      );
      const cancels = (
        await waitForFileContent(
          cancelLog,
          (t) => t.trim().split("\n").length >= 2,
          2_000,
        )
      )
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { requestId: number; reason: string });
      assert.equal(cancels.length, 2, "must cancel both in-flight requests");
      assert.notEqual(cancels[0]!.requestId, cancels[1]!.requestId);

      rpcIn.end();
      await rpcSrv.closed;
    } finally {
      await loaded.dispose();
    }

    // 1d. quiet: true suppresses stderr writes for overlapping notifications/message
    let quietStderr = "";
    const loadedQuiet = await loadToolServers([asyncCmd], {
      cwd: dir,
      quiet: true,
      stderr: { write: (s: string) => ((quietStderr += s), true) },
    });
    try {
      let qTurn = 0;
      const qRunner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "mcp-quiet.json")),
        tools: loadedQuiet,
        model: makeModel(async function* () {
          qTurn++;
          if (qTurn === 1) {
            yield {
              type: "tool_call",
              id: "q1",
              name: "fetch",
              input: { key: "qa", barrier: 2, emitLog: true },
            };
            yield {
              type: "tool_call",
              id: "q2",
              name: "fetch",
              input: { key: "qb", barrier: 2, emitLog: false },
            };
            yield stopEnd();
            return;
          }
          yield textPart("quiet-ok");
          yield stopEnd();
        }),
      });
      for await (const _ev of qRunner.run("quiet")) {
        // drain
      }
      assert.equal(quietStderr, "", "quiet: true must suppress overlapping notifications/message on stderr");
    } finally {
      await loadedQuiet.dispose();
    }

    // 2. Multi-server parallel slice crash isolation:
    // serverA crashes mid-call while serverB runs concurrently -> serverA call returns
    // error ToolResult, serverB call succeeds cleanly!
    const crashSrvScript = writeScript(
      dir,
      "crash-mcp.mjs",
      `import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {}, experimental: { aipAssess: true } }, serverInfo: { name: "crash", version: "1.0.0" } } });
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "crasher", description: "Crashes", inputSchema: { type: "object" } }] } });
  } else if (msg.method === "aip/assess") {
    send({ jsonrpc: "2.0", id: msg.id, result: { concern: { level: "none" }, parallel: true } });
  } else if (msg.method === "tools/call") {
    process.stderr.write("fatal crasher boom\\n");
    process.exit(1);
  }
});
`,
    );
    const crashCmd = quoteCmd([process.execPath, crashSrvScript]);
    const loadedMulti = await loadToolServers([crashCmd, asyncCmd], {
      cwd: dir,
      quiet: true,
      stderr: { write: () => true },
    });
    try {
      let mTurn = 0;
      const multiRunner = createRunner({
        cwd: dir,
        session: diskSession(join(dir, "multi-crash.json")),
        tools: loadedMulti,
        model: makeModel(async function* ({ messages }) {
          mTurn++;
          if (mTurn === 1) {
            yield { type: "tool_call", id: "mc_crash", name: "crasher", input: {} };
            yield { type: "tool_call", id: "mc_ok", name: "fetch", input: { key: "survivor" } };
            yield stopEnd();
            return;
          }
          const last = messages.at(-1);
          assert.equal(last?.from, "tool");
          const cRes = last.content.find((r) => r.id === "mc_crash");
          const okRes = last.content.find((r) => r.id === "mc_ok");
          assert.ok(cRes?.error === true);
          assert.ok(okRes && !okRes.error);
          yield textPart("isolated-ok");
          yield stopEnd();
        }),
      });
      const mEvents: RunnerEvent[] = [];
      for await (const ev of multiRunner.run("crash one")) mEvents.push(ev);
      assert.ok(mEvents.some((e) => e.type === "text_delta" && e.text === "isolated-ok"));
      const crashDone = mEvents.find((e) => e.type === "tool_done" && e.call.id === "mc_crash");
      const okDone = mEvents.find((e) => e.type === "tool_done" && e.call.id === "mc_ok");
      assert.ok(crashDone?.type === "tool_done" && !crashDone.ok && crashDone.output.includes("fatal crasher boom"));
      assert.ok(okDone?.type === "tool_done" && okDone.ok && okDone.output.includes("fetched:survivor"));
    } finally {
      await loadedMulti.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: SIGKILL mid-parallel-slice preserves completed fast call and skips it on --resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-sigkill-"));
  try {
    const callsLog = join(dir, "calls.jsonl");
    const slowSentinel = join(dir, "slow-started");
    const serverPidFile = join(dir, "mcp.pid");
    const sessFile = join(dir, "sigkill-parallel.json");

    const srvScript = writeScript(
      dir,
      "parallel-sigkill-mcp.mjs",
      `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
process.stdin.on("end", () => process.exit(0));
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
        serverInfo: { name: "p-sigkill", version: "1.0.0" },
      },
    });
  } else if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "step",
            description: "Step",
            inputSchema: {
              type: "object",
              properties: {
                kind: { type: "string" },
                stallSentinel: { type: "string" },
              },
              required: ["kind"],
            },
          },
        ],
      },
    });
  } else if (msg.method === "aip/assess") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { concern: { level: "none" }, parallel: true },
    });
  } else if (msg.method === "tools/call") {
    const id = msg.id;
    const args = msg.params?.arguments ?? {};
    const aip = msg.params?._meta?.aip ?? {};
    appendFileSync(
      ${JSON.stringify(callsLog)},
      JSON.stringify({ kind: args.kind, callId: aip.callId }) + "\\n",
    );
    void (async () => {
      if (args.kind === "slow" && args.stallSentinel && !existsSync(args.stallSentinel)) {
        writeFileSync(${JSON.stringify(serverPidFile)}, String(process.pid) + "\\n");
        // Wait briefly so fast call finishes & WAL-checkpoints before we signal ready to SIGKILL
        await new Promise((r) => setTimeout(r, 80));
        writeFileSync(args.stallSentinel, "stalled\\n");
        await new Promise(() => {});
      }
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "done:" + args.kind }] },
      });
    })();
  }
});
`,
    );

    const serverCmd = quoteCmd([process.execPath, srvScript]);
    const cliUrl = new URL("../cli.ts", import.meta.url).href;
    const catalogUrl = import.meta.resolve("@ai-patterns/catalog");
    const convUrl = import.meta.resolve("@ai-patterns/conversation");

    const crashScript = `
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
          yield { type: "tool_call", id: "call_slow", name: "step", input: { kind: "slow", stallSentinel: ${JSON.stringify(slowSentinel)} } };
          yield { type: "tool_call", id: "call_fast", name: "step", input: { kind: "fast" } };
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
const code = await runPrint(${JSON.stringify(dir)}, catalog, ${JSON.stringify(sessFile)}, "run parallel", "test/m1", false, { tools: loaded.getTools, quiet: true });
await loaded.dispose();
process.exit(code);
`;

    const child = spawn(
      process.execPath,
      ["-C", "@ai-patterns/source", "--input-type=module", "-e", crashScript],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );

    await waitForFileContent(slowSentinel, (t) => t.includes("stalled"));
    // Wait until fast call's ToolResult is on disk before sending SIGKILL
    await waitForFileContent(sessFile, (t) => t.includes("done:fast"));
    const mcpPid = Number(readFileSync(serverPidFile, "utf8").trim());

    child.kill("SIGKILL");
    await new Promise<void>((r) => child.once("close", () => r()));
    await waitFor(() => !isPidAlive(mcpPid), 2_000, "detached MCP server EOF exit");

    const mid = parseMessages(JSON.parse(readFileSync(sessFile, "utf8")));
    assert.deepEqual(
      pendingToolCalls(mid).map((c) => c.id),
      ["call_slow"],
      "fast call must already be persisted, leaving only call_slow pending",
    );

    writeFileSync(callsLog, "");
    const loadedResume = await loadToolServers([serverCmd], { cwd: dir });
    try {
      const resumeCatalog = makeCatalog(async function* ({ messages }) {
        const last = messages.at(-1);
        assert.equal(last?.from, "tool");
        assert.deepEqual(
          last.content.map((r) => r.id).sort(),
          ["call_fast", "call_slow"],
        );
        yield textPart("resumed-parallel-ok");
        yield stopEnd();
      });
      let out = "";
      const rc = await runPrint(dir, resumeCatalog, sessFile, undefined, "test/m1", false, {
        tools: loadedResume.getTools,
        quiet: true,
        stdout: { write: (s: string) => ((out += s), true) },
        stderr: { write: () => true },
      });
      assert.equal(rc, 0);
      assert.equal(out.trim(), "resumed-parallel-ok");
    } finally {
      await loadedResume.dispose();
    }

    const resumedCalls = readFileSync(callsLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { kind: string; callId: string });
    assert.deepEqual(resumedCalls, [{ kind: "slow", callId: "call_slow" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #407: runPrint tracks per-callId buffers and re-prints labels via lastPrintedCallId only on interleaved parallel output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-p407-print-"));
  try {
    // 1. Parallel interleaved output + tool_done re-prints call headers clearly
    const bStarted = deferred();
    const aOutputEmitted = deferred();
    const printTool: HarnessTool = {
      name: "read",
      assess: (call) => {
        const f = String((call.input as { file?: string }).file ?? "");
        return {
          concern: { level: "none" },
          parallel: true,
          presentation: { prefix: "read", detail: f, label: `read ${f}` },
        };
      },
      build: (runtime) =>
        tool(
          {
            name: "read",
            description: "Read file",
            schema: {
              type: "object",
              properties: { file: { type: "string" } },
              required: ["file"],
            },
          },
          async ({ file }, { call }) => {
            if (file === "a.ts") {
              await bStarted.promise;
              runtime.emitOutput(call!.id, { stream: "stdout", text: "chunk-a\n" });
              aOutputEmitted.resolve();
              return [textPart("chunk-a")];
            }
            bStarted.resolve();
            await aOutputEmitted.promise;
            return [textPart("unstreamed-b")];
          },
        ),
    };

    let pTurn = 0;
    const pCatalog = makeCatalog(async function* () {
      pTurn++;
      if (pTurn === 1) {
        yield { type: "tool_call", id: "ca", name: "read", input: { file: "a.ts" } };
        yield { type: "tool_call", id: "cb", name: "read", input: { file: "b.ts" } };
        yield stopEnd();
        return;
      }
      yield textPart("done");
      yield stopEnd();
    });

    let pStderr = "";
    const rc1 = await runPrint(dir, pCatalog, join(dir, "p.json"), "go", "test/m1", false, {
      tools: [printTool],
      stdout: { write: () => true },
      stderr: { write: (s: string) => ((pStderr += s), true) },
    });
    assert.equal(rc1, 0);
    // Initial starts print read a.ts then read b.ts; when a.ts streams after b.ts started,
    // read a.ts is re-printed before chunk-a; when b.ts finishes after a.ts, read b.ts is re-printed before unstreamed-b.
    assert.ok(pStderr.includes("read a.ts\nchunk-a\n[read ok"));
    assert.ok(pStderr.includes("read b.ts\nunstreamed-b\n[read ok"));

    // 1b. Parallel interleaved tool error re-prints label when another call printed in between
    const errAStarted = deferred();
    const errBStarted = deferred();
    const errTool: HarnessTool = {
      name: "check",
      assess: (call) => {
        const f = String((call.input as { file?: string }).file ?? "");
        return {
          concern: { level: "none" },
          parallel: true,
          presentation: { prefix: "check", detail: f, label: `check ${f}` },
        };
      },
      build: () =>
        resultTool(
          {
            name: "check",
            description: "Check",
            schema: {
              type: "object",
              properties: { file: { type: "string" } },
              required: ["file"],
            },
          },
          async ({ file }) => {
            if (file === "bad.ts") {
              errAStarted.resolve();
              await errBStarted.promise;
              return { content: [textPart("lint failed")], error: true };
            }
            await errAStarted.promise;
            errBStarted.resolve();
            await new Promise((r) => setTimeout(r, 25));
            return { content: [textPart("clean")] };
          },
        ),
    };
    let eTurn = 0;
    const eCatalog = makeCatalog(async function* () {
      eTurn++;
      if (eTurn === 1) {
        yield { type: "tool_call", id: "ea", name: "check", input: { file: "bad.ts" } };
        yield { type: "tool_call", id: "eb", name: "check", input: { file: "good.ts" } };
        yield stopEnd();
        return;
      }
      yield textPart("checked");
      yield stopEnd();
    });
    let eStderr = "";
    const rcErr = await runPrint(dir, eCatalog, join(dir, "e.json"), "go", "test/m1", false, {
      tools: [errTool],
      stdout: { write: () => true },
      stderr: { write: (s: string) => ((eStderr += s), true) },
    });
    assert.equal(rcErr, 0);
    assert.ok(
      eStderr.includes("\ncheck bad.ts\nlint failed\n[check error"),
      `expected re-printed label before interleaved error, got:\n${eStderr}`,
    );

    // 2. Sequential run does NOT duplicate label before tool_done
    const seqTool: HarnessTool = {
      name: "read",
      assess: (call) => {
        const f = String((call.input as { file?: string }).file ?? "");
        return {
          concern: { level: "none" },
          parallel: false,
          presentation: { prefix: "read", detail: f, label: `read ${f}` },
        };
      },
      build: () =>
        tool(
          {
            name: "read",
            description: "Read",
            schema: {
              type: "object",
              properties: { file: { type: "string" } },
              required: ["file"],
            },
          },
          async ({ file }) => [textPart(`body:${file}`)],
        ),
    };

    let sTurn = 0;
    const sCatalog = makeCatalog(async function* () {
      sTurn++;
      if (sTurn === 1) {
        yield { type: "tool_call", id: "cs1", name: "read", input: { file: "only.ts" } };
        yield stopEnd();
        return;
      }
      yield textPart("seq-done");
      yield stopEnd();
    });

    let sStderr = "";
    const rc2 = await runPrint(dir, sCatalog, join(dir, "s.json"), "go", "test/m1", false, {
      tools: [seqTool],
      stdout: { write: () => true },
      stderr: { write: (s: string) => ((sStderr += s), true) },
    });
    assert.equal(rc2, 0);
    assert.equal(
      sStderr.split("read only.ts").length - 1,
      1,
      "sequential tool must print its label exactly once",
    );
    assert.ok(sStderr.includes("read only.ts\nbody:only.ts\n[read ok"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
