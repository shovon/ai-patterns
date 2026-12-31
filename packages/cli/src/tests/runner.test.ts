import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isNative,
  isReasoning,
  isText,
  parseMessages,
  pendingToolCalls,
  textPart,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent-loop";
import {
  buildCatalog,
  createMeter,
  ZERO_PRICE,
  type Price,
  type ProtocolFactory,
} from "@ai-patterns/catalog";
import {
  HookStopError,
  resilient,
  TurnLimitError,
  type HarnessNotice,
} from "../decorators.ts";
import {
  createRunner,
  turnsSinceLastUser,
  type RunnerEvent,
  type RunnerModel,
} from "../runner.ts";
import { diskSession } from "../session.ts";
import { defaultPresentation, type HarnessTool } from "../tools.ts";
import { assessTestShellCall, createTestShellTool } from "./test-tools.ts";

const stopEnd = (input = 100, output = 25): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const bashCall = (id: string, command: string): ToolCall => ({
  type: "tool_call",
  id,
  name: "bash",
  input: { command },
});

const bashTools = (cwd: string): readonly HarnessTool[] => [
  createTestShellTool({ cwd }),
];

const makeModel = (
  provider: Provider<AnyMessage, Part>,
  opts: { id?: string; price?: Price; contextWindow?: number } = {},
): RunnerModel => ({
  id: opts.id ?? "test/m1",
  model: provider,
  price: opts.price ?? ZERO_PRICE,
  ...(opts.contextWindow !== undefined && {
    meta: { contextWindow: opts.contextWindow },
  }),
});

const drain = async (
  stream: AsyncIterable<RunnerEvent>,
): Promise<RunnerEvent[]> => {
  const out: RunnerEvent[] = [];
  for await (const ev of stream) out.push(ev);
  return out;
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

test("defaultPresentation, tool assessment presentation, and turnsSinceLastUser handle generic tools and cross-pause counts", () => {
  assert.deepEqual(assessTestShellCall(bashCall("1", "git status")).presentation, {
    prefix: "$",
    detail: "git status",
    label: "$ git status",
  });
  assert.deepEqual(
    defaultPresentation({
      type: "tool_call",
      id: "2",
      name: "read",
      input: { path: "src/runner.ts" },
    }),
    { prefix: "read", detail: "src/runner.ts", label: "read src/runner.ts" },
  );
  assert.deepEqual(
    defaultPresentation({
      type: "tool_call",
      id: "3",
      name: "search",
      input: { query: "Runner" },
    }),
    {
      prefix: "search",
      detail: '{"query":"Runner"}',
      label: 'search {"query":"Runner"}',
    },
  );
  assert.deepEqual(
    defaultPresentation({ type: "tool_call", id: "4", name: "ping", input: {} }),
    { prefix: "ping", detail: "", label: "ping" },
  );

  assert.equal(
    turnsSinceLastUser([
      user(textPart("first")),
      { from: "model", content: [textPart("a")], end: "stop" },
      user(textPart("second")),
      { from: "model", content: [bashCall("c1", "pwd")], end: "stop" },
      { from: "tool", content: [] },
      { from: "model", content: [bashCall("c2", "touch x")], end: "stop" },
    ]),
    2,
  );
});

test("Runner stop-and-resume approval flow: safe auto-allow, deny with feedback, allow once, and allow_session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-approval-"));
  try {
    const file = join(dir, "transcript.json");
    let step = 0;
    const seenToolResults: string[] = [];

    const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
      const last = messages.at(-1);
      if (last?.from === "tool") {
        const txt = last.content
          .flatMap((r) => r.content)
          .filter(isText)
          .map((p) => p.text)
          .join("\n");
        seenToolResults.push(txt);
        yield textPart(`done-${step}`);
        yield stopEnd();
        return;
      }
      step++;
      if (step === 1) {
        yield bashCall("c_pwd", "pwd");
      } else if (step === 2) {
        yield bashCall("c_deny", "touch denied.txt");
      } else if (step === 3) {
        yield bashCall("c_once", "touch once.txt && printf 'ran-once'");
      } else {
        yield bashCall(`c_sess_${step}`, "printf 'sticky' >> log.txt");
      }
      yield stopEnd();
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: false,
    });

    // 1. Safe read-only command auto-runs without pausing
    const ev1 = await drain(runner.run("check pwd"));
    assert.ok(!ev1.some((e) => e.type === "approval_needed"));
    assert.ok(ev1.some((e) => e.type === "tool_start" && e.call.id === "c_pwd"));
    assert.ok(ev1.some((e) => e.type === "tool_done" && e.call.id === "c_pwd" && e.ok));

    // 2. Mutating command pauses cleanly; deny with feedback resumes and tells model
    const ev2a = await drain(runner.run("touch denied"));
    const pause2 = ev2a.find((e) => e.type === "approval_needed");
    assert.ok(pause2 && pause2.type === "approval_needed" && pause2.call.id === "c_deny");
    assert.equal(existsSync(join(dir, "denied.txt")), false);
    assert.equal((await runner.pendingApproval())?.id, "c_deny");

    // Cannot start a brand-new run while an approval is pending
    await assert.rejects(
      () => drain(runner.run("overlapping")),
      /awaiting approval/i,
    );

    const ev2b = await drain(
      runner.resume("c_deny", { kind: "deny", reason: "no temp files" }),
    );
    assert.ok(
      ev2b.some(
        (e) =>
          e.type === "tool_done" &&
          e.call.id === "c_deny" &&
          e.denied === true &&
          e.output.includes("no temp files"),
      ),
    );
    assert.equal(existsSync(join(dir, "denied.txt")), false);
    assert.match(seenToolResults.at(-1)!, /no temp files/);

    // 3. allow once executes and streams tool_output
    const ev3a = await drain(runner.run("touch once"));
    assert.ok(ev3a.some((e) => e.type === "approval_needed" && e.call.id === "c_once"));
    const ev3b = await drain(runner.resume("c_once", { kind: "allow" }));
    assert.equal(existsSync(join(dir, "once.txt")), true);
    assert.ok(
      ev3b.some(
        (e) =>
          e.type === "tool_output" &&
          e.callId === "c_once" &&
          e.stream === "stdout" &&
          e.text.includes("ran-once"),
      ),
    );

    // 4 & 5. allow_session prompts once, then auto-approves the exact command
    const ev4a = await drain(runner.run("append 1"));
    assert.ok(
      ev4a.some((e) => e.type === "approval_needed" && e.call.id === "c_sess_4"),
    );
    await drain(runner.resume("c_sess_4", { kind: "allow_session" }));

    const ev5 = await drain(runner.run("append 2"));
    assert.ok(!ev5.some((e) => e.type === "approval_needed"));
    assert.equal(readFileSync(join(dir, "log.txt"), "utf8"), "stickysticky");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FreehandRunner pauses sequentially across multi-tool turns without skipping order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-multi-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      turn++;
      if (turn === 1) {
        yield bashCall("c1", "pwd");
        yield bashCall("c2", "printf 'first' > order.txt");
        yield bashCall("c3", "printf 'second' >> order.txt");
        yield stopEnd();
        return;
      }
      yield textPart("all three finished");
      yield stopEnd();
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: false,
    });

    // c1 auto-runs, then pauses on c2 (not c3!)
    const ev1 = await drain(runner.run("run three"));
    assert.ok(ev1.some((e) => e.type === "tool_done" && e.call.id === "c1" && e.ok));
    assert.ok(ev1.some((e) => e.type === "approval_needed" && e.call.id === "c2"));
    assert.equal(existsSync(join(dir, "order.txt")), false);

    // Approve c2 -> executes c2, then pauses on c3
    const ev2 = await drain(runner.resume("c2", { kind: "allow" }));
    assert.ok(ev2.some((e) => e.type === "tool_done" && e.call.id === "c2" && e.ok));
    assert.ok(ev2.some((e) => e.type === "approval_needed" && e.call.id === "c3"));
    assert.equal(readFileSync(join(dir, "order.txt"), "utf8"), "first");

    // Approve c3 -> executes c3, calls model turn 2, completes
    const ev3 = await drain(runner.resume("c3", { kind: "allow" }));
    assert.ok(ev3.some((e) => e.type === "tool_done" && e.call.id === "c3" && e.ok));
    assert.ok(ev3.some((e) => e.type === "text_delta" && e.text === "all three finished"));
    assert.equal(readFileSync(join(dir, "order.txt"), "utf8"), "firstsecond");
    assert.equal(pendingToolCalls(await runner.messages()).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FreehandRunner cancelPending rolls back turn-1 pause cleanly and preserves turn-1 work on turn-2 pause", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-cancel-pending-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      turn++;
      if (turn === 1) {
        yield bashCall("c_t1", "touch never1.txt");
        yield stopEnd();
        return;
      }
      if (turn === 2) {
        yield bashCall("c_safe", "pwd");
        yield stopEnd();
        return;
      }
      if (turn === 3) {
        yield bashCall("c_t2", "touch never2.txt");
        yield stopEnd();
        return;
      }
      yield textPart("ok after cancel");
      yield stopEnd();
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: false,
    });

    // Turn-1 pause + cancelPending -> full rollback to []
    const ev1 = await drain(runner.run("prompt 1"));
    assert.ok(ev1.some((e) => e.type === "approval_needed" && e.call.id === "c_t1"));
    await runner.cancelPending();
    assert.deepEqual(await runner.messages(), []);
    assert.equal(pendingToolCalls(await runner.messages()).length, 0);

    // Turn-1 safe tool succeeds, turn-2 pauses -> cancelPending leaves zero orphaned tool_calls
    const ev2 = await drain(runner.run("prompt 2"));
    assert.ok(ev2.some((e) => e.type === "approval_needed" && e.call.id === "c_t2"));
    await runner.cancelPending();
    const afterCancel = await runner.messages();
    assert.equal(pendingToolCalls(afterCancel).length, 0);
    assert.ok(afterCancel.length > 0);

    // Next prompt still succeeds cleanly
    const ev3 = await drain(runner.run("prompt 3"));
    assert.ok(ev3.some((e) => e.type === "text_delta" && e.text === "ok after cancel"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FreehandRunner preserves maxTurns across run() + resume() pauses and enforces maxDollars", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-caps-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      turn++;
      yield bashCall(`c_${turn}`, `touch step_${turn}.txt`);
      yield stopEnd(100, 20);
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: false,
      maxTurns: 2,
    });

    // Turn 1 pauses (promptTurns = 1)
    const ev1 = await drain(runner.run("loop forever"));
    assert.ok(ev1.some((e) => e.type === "approval_needed" && e.call.id === "c_1"));

    // Resume on a brand-new Runner (simulating process restart!) still derives completedTurns = 1 from transcript,
    // runs turn 1's tool, calls model turn 2 (completedTurns = 2 >= maxTurns=2) -> throws TurnLimitError before step_2 runs!
    const restarted = createRunner({
      cwd: dir,
      session: diskSession(file),
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: false,
      maxTurns: 2,
    });
    await assert.rejects(
      () => drain(restarted.resume("c_1", { kind: "allow" })),
      (err: unknown) => err instanceof TurnLimitError,
    );
    assert.equal(existsSync(join(dir, "step_1.txt")), true);
    assert.equal(existsSync(join(dir, "step_2.txt")), false);
    assert.equal(pendingToolCalls(await restarted.messages()).length, 0);

    // Dollar cap
    const expensiveSession = diskSession(join(dir, "expensive.json"));
    const expensive = createRunner({
      cwd: dir,
      session: expensiveSession,
      tools: bashTools(dir),
      model: makeModel(model, {
        price: { input: 5000, cached: 0, caching: 0, output: 5000 },
      }),
      autoApprove: true,
      maxDollars: 0.01,
    });
    await assert.rejects(() => drain(expensive.run("spend")), /maxDollars/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FreehandRunner handles empty retries, HTTP 400 disk-edit rollback, unknown tools, and cross-vendor setModel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-resilience-"));
  try {
    const file = join(dir, "transcript.json");
    let calls = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      calls++;
      if (calls === 1) {
        // Empty reply -> retried without advancing logical turn counter
        yield { type: "reasoning", text: "empty-thought" };
        yield { type: "end", reason: "unknown", usage: { input: 40, output: 10 } };
        return;
      }
      if (calls === 2) {
        // Edit an earlier message on disk to trigger API 400 next turn (with pre-tool_1
        // WAL flush, the in-flight model([c_edit]) turn is already persisted at the tail).
        const cmd = `node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(${JSON.stringify(file)},"utf8"));m[0].content[0].text="edited-triggers-400";fs.writeFileSync(${JSON.stringify(file)}+".tmp",JSON.stringify(m));fs.renameSync(${JSON.stringify(file)}+".tmp",${JSON.stringify(file)});'`;
        yield bashCall("c_edit", cmd);
        yield stopEnd(100, 20);
        return;
      }
      if (calls === 3) {
        // Reject edited history with HTTP 400 -> triggers rollback
        throw Object.assign(new Error("invalid_request_error"), { status: 400 });
      }
      if (calls === 4) {
        // Unknown tool in YOLO mode -> returns toolFailure
        yield {
          type: "tool_call",
          id: "c_unknown",
          name: "nonexistent_tool",
          input: {},
        };
        yield stopEnd(100, 20);
        return;
      }
      yield textPart("recovered cleanly");
      yield stopEnd(100, 20);
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: true,
    });

    const events = await drain(runner.run("resilience test"));
    assert.ok(
      events.some(
        (e) => e.type === "notice" && e.notice.type === "retry_empty",
      ),
    );
    assert.ok(
      events.some(
        (e) => e.type === "notice" && e.notice.type === "transcript_edited",
      ),
    );
    assert.ok(
      events.some(
        (e) => e.type === "notice" && e.notice.type === "transcript_reverted",
      ),
    );
    assert.ok(
      events.some(
        (e) =>
          e.type === "tool_done" &&
          e.call.id === "c_unknown" &&
          !e.ok &&
          e.output.includes("unknown tool"),
      ),
    );
    assert.ok(
      events.some((e) => e.type === "text_delta" && e.text === "recovered cleanly"),
    );

    // Cross-vendor model switch strips foreign native blocks
    const seenNative: string[][] = [];
    const fakeFactory: ProtocolFactory = (providerId) => ({
      cleaned: (messages) =>
        messages.map((m) =>
          m.from !== "model"
            ? m
            : {
                ...m,
                content: m.content.filter(
                  (p) =>
                    p.type !== "native" ||
                    (p as NativePart).provider === providerId,
                ),
              },
        ),
      provider: async function* ({ messages }) {
        seenNative.push(
          messages.flatMap((m) =>
            m.from === "model"
              ? m.content
                  .filter((p): p is NativePart => p.type === "native")
                  .map((p) => p.provider)
              : [],
          ),
        );
        yield {
          type: "native",
          provider: providerId,
          value: { sig: providerId },
        } satisfies NativePart;
        yield textPart(`from-${providerId}`);
        yield stopEnd();
      },
    });

    const catalog = buildCatalog(
      {
        default: "anthropic/m1",
        providers: {
          anthropic: { api: "anthropic", models: [{ id: "m1" }] },
          openai: { api: "openai", models: [{ id: "m2" }] },
        },
      },
      { anthropic: fakeFactory, openai: fakeFactory },
      {},
    );
    const swapSession = diskSession(join(dir, "swap.json"));
    const swapRunner = createRunner({
      cwd: dir,
      session: swapSession,
      model: catalog.resolve("anthropic/m1"),
    });
    await drain(swapRunner.run("turn 1"));
    swapRunner.setModel(catalog.resolve("openai/m2"));
    await drain(swapRunner.run("turn 2"));
    assert.deepEqual(seenNative.at(-1), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #238: aborting mid-tool after turn-1 text + tool_call rolls back dangling user message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-dangling-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      turn++;
      if (turn === 1) {
        yield textPart("Let me check that for you…");
        yield bashCall("slow_1", "sleep 10");
        yield stopEnd();
        return;
      }
      yield textPart("Clean follow-up reply.");
      yield stopEnd();
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: true,
    });

    const ac = new AbortController();
    await assert.rejects(async () => {
      for await (const ev of runner.run("check system status", ac.signal)) {
        if (ev.type === "tool_start") {
          setTimeout(() => ac.abort(), 40);
        }
      }
    }, /AbortError|aborted/i);

    assert.deepEqual(await runner.messages(), []);
    const onDisk = parseMessages(JSON.parse(readFileSync(file, "utf8")));
    assert.deepEqual(onDisk, []);

    const followUp = await drain(runner.run("try again"));
    assert.ok(
      followUp.some(
        (e) => e.type === "text_delta" && e.text === "Clean follow-up reply.",
      ),
    );
    assert.deepEqual(
      (await runner.messages()).map((m) => m.from),
      ["user", "model"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #221: aborting a SIGTERM-trapping bash command awaits SIGKILL escalation and leaves clean transcript", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-sigkill-"));
  let bashPid: number | undefined;
  let sleepPid: number | undefined;
  try {
    const file = join(dir, "transcript.json");
    const cmd = `trap '' TERM; sleep 60 & echo "READY $$ $!"; wait`;
    const model: Provider<AnyMessage, Part> = async function* () {
      yield bashCall("stubborn_1", cmd);
      yield stopEnd();
    };

    const session = diskSession(file);
    const runner = createRunner({
      cwd: dir,
      session,
      tools: bashTools(dir),
      model: makeModel(model),
      autoApprove: true,
    });

    const ac = new AbortController();
    let abortedAt = 0;
    let outBuf = "";
    await assert.rejects(async () => {
      for await (const ev of runner.run("run stubborn bash", ac.signal)) {
        if (ev.type === "tool_output") {
          outBuf += ev.text;
          const match = /READY (\d+) (\d+)/.exec(outBuf);
          if (match && !ac.signal.aborted) {
            bashPid = Number(match[1]);
            sleepPid = Number(match[2]);
            assert.equal(isPidAlive(bashPid), true);
            assert.equal(isPidAlive(sleepPid), true);
            abortedAt = Date.now();
            ac.abort();
          }
        }
      }
    }, /AbortError|aborted/i);

    const elapsed = Date.now() - abortedAt;
    assert.ok(
      elapsed >= 850,
      `expected abort to await 1s SIGKILL escalation, elapsed=${elapsed}ms`,
    );
    assert.ok(bashPid && !isPidAlive(bashPid));
    assert.ok(sleepPid && (await waitForPidGone(sleepPid)));
    assert.deepEqual(await runner.messages(), []);
    const onDisk = parseMessages(JSON.parse(readFileSync(file, "utf8")));
    assert.equal(pendingToolCalls(onDisk).length, 0);
    assert.deepEqual(onDisk, []);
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
});

test("issue #238: retryEmpty streams reasoning live before text/tool_call while discarding native blocks on empty retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-retry-empty-"));
  try {
    let releaseThinking!: () => void;
    const thinkingGate = new Promise<void>((resolve) => {
      releaseThinking = resolve;
    });

    let attempt = 0;
    const thinkingModel: Provider<AnyMessage, Part> = async function* () {
      attempt++;
      if (attempt === 1) {
        yield { type: "reasoning", text: "pondering-1..." };
        await thinkingGate;
        yield {
          type: "native",
          provider: "anthropic",
          value: { type: "thinking", signature: "discard-me" },
        } satisfies NativePart;
        yield { type: "end", reason: "unknown", usage: { input: 40, output: 10 } };
        return;
      }
      yield { type: "reasoning", text: "pondering-2..." };
      yield {
        type: "native",
        provider: "anthropic",
        value: { type: "thinking", signature: "keep-me" },
      } satisfies NativePart;
      yield textPart("final answer");
      yield stopEnd(100, 25);
    };

    const session = diskSession(join(dir, "t.json"));
    const meter = createMeter();
    const noticeLog: HarnessNotice[] = [];
    const wrapped = resilient(thinkingModel, session, meter, (n) =>
      noticeLog.push(n),
    );

    const seenReasoning: string[] = [];
    const seenNative: NativePart[] = [];
    let seenText = "";
    let releasedBeforeFirstText = false;

    for await (const chunk of wrapped({
      messages: [user(textPart("think hard"))],
    })) {
      if (isReasoning(chunk)) {
        seenReasoning.push(chunk.text);
        if (chunk.text === "pondering-1...") {
          releasedBeforeFirstText = seenText === "";
          releaseThinking();
        }
      } else if (isNative(chunk)) {
        seenNative.push(chunk);
      } else if (isText(chunk)) {
        seenText += chunk.text;
      }
    }

    assert.equal(releasedBeforeFirstText, true);
    assert.deepEqual(seenReasoning, ["pondering-1...", "pondering-2..."]);
    assert.equal(seenText, "final answer");
    assert.equal(seenNative.length, 1);
    assert.deepEqual(seenNative[0]!.value, {
      type: "thinking",
      signature: "keep-me",
    });
    assert.equal(noticeLog.filter((n) => n.type === "retry_empty").length, 1);
    assert.equal(meter.stats().turn, 1);
    assert.equal(meter.stats().in, 140);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent FreehandRunners stay isolated: aborting Runner A mid-bash does not disturb Runner B", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-concurrent-"));
  try {
    const fileA = join(dir, "a.json");
    const fileB = join(dir, "b.json");
    let turnB = 0;

    const modelA: Provider<AnyMessage, Part> = async function* () {
      yield bashCall("slow_a", "sleep 10");
      yield stopEnd();
    };
    const modelB: Provider<AnyMessage, Part> = async function* () {
      turnB++;
      if (turnB === 1) {
        yield bashCall("fast_b", "printf 'runner-b-ok'");
        yield stopEnd();
        return;
      }
      yield textPart("B finished cleanly");
      yield stopEnd();
    };

    const runnerA = createRunner({
      cwd: dir,
      session: diskSession(fileA),
      tools: bashTools(dir),
      model: makeModel(modelA),
      autoApprove: true,
    });
    const runnerB = createRunner({
      cwd: dir,
      session: diskSession(fileB),
      tools: bashTools(dir),
      model: makeModel(modelB),
      autoApprove: true,
    });

    const acA = new AbortController();
    const pA = assert.rejects(async () => {
      for await (const ev of runnerA.run("slow", acA.signal)) {
        if (ev.type === "tool_start") {
          setTimeout(() => acA.abort(), 50);
        }
      }
    }, /AbortError|aborted/i);

    const evB = await drain(runnerB.run("fast"));
    await pA;

    assert.ok(
      evB.some((e) => e.type === "text_delta" && e.text === "B finished cleanly"),
    );
    assert.deepEqual(await runnerA.messages(), []);
    assert.equal(pendingToolCalls(await runnerB.messages()).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #358: runner defaults to clean tool results, exposes AIP_* env vars to bash, and supports opt-in meter modes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-runner-meter-"));
  try {
    const seenToolTexts: Record<string, string[]> = {};
    const seenSystems: Record<string, string[]> = {};

    const runCase = async (
      name: string,
      opts: Partial<Parameters<typeof createRunner>[0]>,
      cmd: string,
    ) => {
      const file = join(dir, `${name}.json`);
      let turn = 0;
      const toolTexts: string[] = [];
      const systems: string[] = [];
      const provider: Provider<AnyMessage, Part> = async function* ({
        messages,
        system,
      }) {
        turn++;
        systems.push((system ?? []).map((p) => p.text).join("\n"));
        if (turn === 1) {
          yield bashCall(`c_${name}`, cmd);
          yield {
            type: "end",
            reason: "stop",
            usage: { input: 2000, output: 100, cacheRead: 1000 },
          };
          return;
        }
        const last = messages.at(-1);
        if (last?.from === "tool") {
          toolTexts.push(
            last.content
              .flatMap((r) => r.content)
              .filter(isText)
              .map((p) => p.text)
              .join(""),
          );
        }
        yield textPart("done");
        yield stopEnd(2500, 50);
      };

      const runner = createRunner({
        cwd: dir,
        session: diskSession(file),
        tools: bashTools(dir),
        model: makeModel(provider, { id: "test/m1", contextWindow: 10_000 }),
        autoApprove: true,
        maxTurns: 10,
        maxDollars: 5,
        ...opts,
      });

      await drain(runner.run("go"));
      seenToolTexts[name] = toolTexts;
      seenSystems[name] = systems;
      return file;
    };

    // 1. Default mode: clean tool result (no `[harness]` footer), neutral system prompt, AIP_* env vars present in bash (without post-turn-only vars)
    const defaultFile = await runCase(
      "default",
      { appendSystem: "Custom out-of-band rule." },
      'printf "%s|%s|%s|%s|%s|%s" "$AIP_SESSION_FILE" "$AIP_TURN" "$AIP_MAX_TURNS" "$AIP_CONTEXT_WINDOW" "$AIP_MODEL" "${AIP_WILL_CONTINUE:-unset}"',
    );
    assert.equal(
      seenToolTexts.default![0],
      `${defaultFile}|1|10|10000|test/m1|unset`,
    );
    assert.ok(!seenToolTexts.default![0]!.includes("[harness]"));
    assert.ok(seenSystems.default![0]!.includes("Custom out-of-band rule."));
    assert.ok(!seenSystems.default![0]!.includes("transcript.json"));

    // 2. --post-turn: injects stdout footer on tool turns and fires on final non-tool turns without injecting a footer
    const logFile = join(dir, "turns.jsonl");
    await runCase(
      "post_turn",
      {
        postTurnCmd: `node -e '
          const fs = require("node:fs");
          const raw = fs.readFileSync(0, "utf8").trim();
          fs.appendFileSync(${JSON.stringify(logFile)}, raw + "\\n");
          const d = JSON.parse(raw);
          if (d.willContinue) console.log("[post] t=" + d.turn + "/" + d.maxTurns + " ctx=" + d.context + "/" + d.contextWindow + " tools=" + d.toolCount);
        '`,
      },
      "printf ok",
    );
    assert.equal(seenToolTexts.post_turn![0], "ok\n[post] t=1/10 ctx=2000/10000 tools=1");
    const logged = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(logged.length, 2, "must log both tool turn and final non-tool turn");
    assert.equal(logged[0]!.willContinue, true);
    assert.equal(logged[0]!.toolCount, 1);
    assert.equal(logged[0]!.endReason, "stop");
    assert.equal(logged[1]!.willContinue, false);
    assert.equal(logged[1]!.toolCount, 0);
    assert.equal(logged[1]!.endReason, "stop");

    // 3. Multi-prompt session resets per-prompt turn counter against maxTurns (never reports 3/2)
    const multiFile = join(dir, "multi.json");
    let multiCalls = 0;
    const multiToolTexts: string[] = [];
    const multiProvider: Provider<AnyMessage, Part> = async function* ({ messages }) {
      multiCalls++;
      if (multiCalls === 1 || multiCalls === 3) {
        yield bashCall(
          `c_multi_${multiCalls}`,
          'printf "%s:%s" "$AIP_TURN" "$AIP_SESSION_TURN"',
        );
        yield stopEnd(1000, 50);
        return;
      }
      const last = messages.at(-1);
      if (last?.from === "tool") {
        multiToolTexts.push(
          last.content
            .flatMap((r) => r.content)
            .filter(isText)
            .map((p) => p.text)
            .join(""),
        );
      }
      yield textPart("ok");
      yield stopEnd(1200, 50);
    };
    const multiRunner = createRunner({
      cwd: dir,
      session: diskSession(multiFile),
      tools: bashTools(dir),
      model: makeModel(multiProvider, { id: "test/m1", contextWindow: 10_000 }),
      postTurnCmd: 'printf "[harness] turn %s/%s (s=%s)" "$AIP_TURN" "$AIP_MAX_TURNS" "$AIP_SESSION_TURN"',
      autoApprove: true,
      maxTurns: 2,
      maxDollars: 5,
    });
    await drain(multiRunner.run("prompt 1"));
    await drain(multiRunner.run("prompt 2"));
    assert.equal(multiToolTexts.length, 2);
    assert.equal(multiToolTexts[0], "1:1\n[harness] turn 1/2 (s=1)");
    assert.equal(multiToolTexts[1], "1:3\n[harness] turn 1/2 (s=3)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #367: --post-turn skips partial approval pauses, handles pause turns, edits/reverts/rollbacks transcript, stops on exit 2, and surfaces errors/aborts cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-post-turn-lifecycle-"));
  try {
    // 1. Partial approval pause: tool 1 auto-runs, tool 2 pauses -> hook must NOT fire until tool 2 resumes, then sees toolCount=2 & endReason="stop"
    const pauseLog = join(dir, "partial-pause.jsonl");
    const partialFile = join(dir, "partial.json");
    let partialTurn = 0;
    const partialProvider: Provider<AnyMessage, Part> = async function* () {
      partialTurn++;
      if (partialTurn === 1) {
        yield bashCall("p_ro", "pwd");
        yield bashCall("p_mut", "touch created-by-resume.txt");
        yield { type: "end", reason: "stop", usage: { input: 500, output: 50 } };
        return;
      }
      yield textPart("resumed ok");
      yield stopEnd(600, 40);
    };
    const partialRunner = createRunner({
      cwd: dir,
      session: diskSession(partialFile),
      tools: bashTools(dir),
      model: makeModel(partialProvider),
      autoApprove: false,
      postTurnCmd: `cat >> ${JSON.stringify(pauseLog)}`,
    });
    const pauseEvs = await drain(partialRunner.run("run two tools"));
    assert.ok(pauseEvs.some((e) => e.type === "approval_needed" && e.call.id === "p_mut"));
    assert.equal(existsSync(pauseLog), false, "hook must not fire during partial approval pause");

    await drain(partialRunner.resume("p_mut", { kind: "allow" }));
    const partialRecords = readFileSync(pauseLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(partialRecords.length, 2);
    assert.equal(partialRecords[0]!.willContinue, true);
    assert.equal(partialRecords[0]!.toolCount, 2);
    assert.equal(partialRecords[0]!.endReason, "stop");
    assert.equal(partialRecords[1]!.willContinue, false);
    assert.equal(partialRecords[1]!.toolCount, 0);

    // 2. Server-side `endReason === "pause"` continuation fires hook with willContinue=true, toolCount=0, and injects no footer
    const contLog = join(dir, "pause-cont.jsonl");
    const contFile = join(dir, "pause-cont.json");
    let contTurn = 0;
    const contProvider: Provider<AnyMessage, Part> = async function* () {
      contTurn++;
      if (contTurn === 1) {
        yield textPart("part 1 ");
        yield { type: "end", reason: "pause", usage: { input: 200, output: 20 } };
        return;
      }
      yield textPart("part 2");
      yield stopEnd(250, 30);
    };
    const contRunner = createRunner({
      cwd: dir,
      session: diskSession(contFile),
      tools: [],
      model: makeModel(contProvider),
      postTurnCmd: `tee -a ${JSON.stringify(contLog)} >/dev/null; echo "[should-not-inject]"`,
    });
    await drain(contRunner.run("long decode"));
    const contRecords = readFileSync(contLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(contRecords.length, 2);
    assert.equal(contRecords[0]!.willContinue, true);
    assert.equal(contRecords[0]!.endReason, "pause");
    assert.equal(contRecords[0]!.toolCount, 0);
    assert.equal(contRecords[1]!.willContinue, false);
    assert.equal(contRecords[1]!.endReason, "stop");
    assert.ok(!readFileSync(contFile, "utf8").includes("[should-not-inject]"));

    // 3. Flush-before-hook Level B compaction + invalid hook edit revert (no model-facing revert blame) + HTTP 400 rollback on BOTH tool turn and final turn
    const compactFile = join(dir, "compact.json");
    let compactCalls = 0;
    let sawPrunedOnTurn2 = false;
    let rejectedFinalEditOnce = false;
    let sawRolledBackFinal = false;
    const compactProvider: Provider<AnyMessage, Part> = async function* ({ messages }) {
      compactCalls++;
      if (compactCalls === 1) {
        yield bashCall("c_big", 'printf "BULKY_TOOL_OUTPUT_MARKER"');
        yield stopEnd(1000, 50);
        return;
      }
      if (compactCalls === 2) {
        const last = messages.at(-1);
        const textOut = last?.from === "tool"
          ? last.content.flatMap((r) => r.content).filter(isText).map((p) => p.text).join("")
          : "";
        sawPrunedOnTurn2 = textOut.includes("[pruned-by-hook]") && !textOut.includes("BULKY_TOOL_OUTPUT_MARKER");
        yield textPart("ORIGINAL_FINAL_ANSWER");
        yield stopEnd(1200, 50);
        return;
      }
      // Second prompt: simulate provider HTTP 400 rejecting the final-turn hook edit once
      const joined = JSON.stringify(messages);
      if (joined.includes("EDITED_FINAL_ANSWER") && !rejectedFinalEditOnce) {
        rejectedFinalEditOnce = true;
        const err = Object.assign(new Error("invalid_request_error: bad history"), { status: 400 });
        throw err;
      }
      sawRolledBackFinal = joined.includes("ORIGINAL_FINAL_ANSWER") && !joined.includes("EDITED_FINAL_ANSWER");
      yield textPart("prompt 2 ok");
      yield stopEnd(1300, 50);
    };

    const compactRunner = createRunner({
      cwd: dir,
      session: diskSession(compactFile),
      tools: bashTools(dir),
      model: makeModel(compactProvider),
      autoApprove: true,
      postTurnCmd: `node -e '
        const fs = require("node:fs");
        const ctx = JSON.parse(fs.readFileSync(0, "utf8"));
        const msgs = JSON.parse(fs.readFileSync(ctx.sessionFile, "utf8"));
        if (ctx.willContinue) {
          const last = msgs[msgs.length - 1];
          last.content[0].content[0].text = "[pruned-by-hook]";
          fs.writeFileSync(ctx.sessionFile, JSON.stringify(msgs, null, 2));
        } else if (ctx.sessionTurn === 2) {
          const last = msgs[msgs.length - 1];
          last.content[0].text = "EDITED_FINAL_ANSWER";
          fs.writeFileSync(ctx.sessionFile, JSON.stringify(msgs, null, 2));
        }
      '`,
    });

    const evs1 = await drain(compactRunner.run("compact me"));
    assert.equal(sawPrunedOnTurn2, true, "hook must see freshly flushed tool output and compact before turn 2");
    assert.ok(evs1.some((e) => e.type === "notice" && e.notice.type === "transcript_edited"));

    const evs2 = await drain(compactRunner.run("follow up after final edit"));
    assert.equal(rejectedFinalEditOnce, true);
    assert.equal(sawRolledBackFinal, true, "final-turn hook edit must roll back on HTTP 400 on the next prompt");
    assert.ok(evs2.some((e) => e.type === "notice" && e.notice.type === "transcript_reverted"));

    // Invalid hook edit reverts disk and emits transcript_reverted WITHOUT injecting "your edit was reverted" into ToolResult
    const corruptFile = join(dir, "corrupt.json");
    let corruptTurn = 0;
    let sawBlameText = false;
    const corruptProvider: Provider<AnyMessage, Part> = async function* ({ messages }) {
      corruptTurn++;
      if (corruptTurn === 1) {
        yield bashCall("c_ok", "printf clean");
        yield stopEnd();
        return;
      }
      sawBlameText = JSON.stringify(messages).includes("your edit to");
      yield textPart("done");
      yield stopEnd();
    };
    const corruptRunner = createRunner({
      cwd: dir,
      session: diskSession(corruptFile),
      tools: bashTools(dir),
      model: makeModel(corruptProvider),
      autoApprove: true,
      postTurnCmd: 'printf "{not json" > "$AIP_SESSION_FILE"',
    });
    const corruptEvs = await drain(corruptRunner.run("corrupt test"));
    assert.ok(corruptEvs.some((e) => e.type === "notice" && e.notice.type === "transcript_reverted"));
    assert.equal(sawBlameText, false, "hook revert must not blame LLM in ToolResult");

    // 4. Exit 2 throws HookStopError on BOTH tool turns and final turns without rolling back the committed turn
    const stopToolFile = join(dir, "stop-tool.json");
    let stopToolCalls = 0;
    const stopToolProvider: Provider<AnyMessage, Part> = async function* () {
      stopToolCalls++;
      yield bashCall("c_stop", "printf ran");
      yield stopEnd();
    };
    const stopToolRunner = createRunner({
      cwd: dir,
      session: diskSession(stopToolFile),
      tools: bashTools(dir),
      model: makeModel(stopToolProvider),
      autoApprove: true,
      postTurnCmd: 'echo "stop after tool" >&2; exit 2',
    });
    await assert.rejects(
      () => drain(stopToolRunner.run("stop mid-loop")),
      (err: unknown) => err instanceof HookStopError && err.message === "stop after tool",
    );
    assert.equal(stopToolCalls, 1, "must not start turn 2 after exit 2");
    const persistedToolStop = parseMessages(JSON.parse(readFileSync(stopToolFile, "utf8")));
    assert.equal(persistedToolStop.length, 3, "committed user + model + tool turn must be preserved");
    assert.equal(pendingToolCalls(persistedToolStop).length, 0);

    const stopFinalFile = join(dir, "stop-final.json");
    const stopFinalProvider: Provider<AnyMessage, Part> = async function* () {
      yield textPart("final output");
      yield stopEnd();
    };
    const stopFinalRunner = createRunner({
      cwd: dir,
      session: diskSession(stopFinalFile),
      tools: [],
      model: makeModel(stopFinalProvider),
      postTurnCmd: 'echo "policy gate failed" >&2; exit 2',
    });
    await assert.rejects(
      () => drain(stopFinalRunner.run("check gate")),
      (err: unknown) => err instanceof HookStopError && err.message === "policy gate failed",
    );
    const persistedFinalStop = parseMessages(JSON.parse(readFileSync(stopFinalFile, "utf8")));
    assert.equal(persistedFinalStop.length, 2, "final turn must remain committed on disk after exit 2");

    // 5. Non-zero exit and timeout fail soft, emit post_turn_error with stderr, and restore disk if the failed hook corrupted transcript.json
    const failFile = join(dir, "fail-soft.json");
    const failRunner = createRunner({
      cwd: dir,
      session: diskSession(failFile),
      tools: [],
      model: makeModel(stopFinalProvider),
      postTurnCmd: 'printf "{broken" > "$AIP_SESSION_FILE"; echo "jq syntax oops" >&2; exit 1',
    });
    const failEvs = await drain(failRunner.run("fail soft"));
    assert.ok(
      failEvs.some(
        (e) =>
          e.type === "notice" &&
          e.notice.type === "post_turn_error" &&
          e.notice.message.includes("exited 1") &&
          e.notice.message.includes("jq syntax oops"),
      ),
    );
    assert.ok(
      failEvs.some(
        (e) => e.type === "notice" && e.notice.type === "transcript_reverted",
      ),
      "corrupted transcript from a failed hook must be reverted on disk",
    );
    const restoredAfterFail = parseMessages(JSON.parse(readFileSync(failFile, "utf8")));
    assert.equal(restoredAfterFail.length, 2, "transcript.json must remain readable after failed hook write");

    const timeoutFile = join(dir, "timeout.json");
    const timeoutRunner = createRunner({
      cwd: dir,
      session: diskSession(timeoutFile),
      tools: [],
      model: makeModel(stopFinalProvider),
      postTurnCmd: 'rm -f "$AIP_SESSION_FILE"; sleep 5',
      postTurnTimeoutMs: 80,
    });
    const timeoutEvs = await drain(timeoutRunner.run("timeout hook"));
    assert.ok(
      timeoutEvs.some(
        (e) =>
          e.type === "notice" &&
          e.notice.type === "post_turn_error" &&
          e.notice.message.includes("timed out after 80ms"),
      ),
    );
    assert.equal(
      parseMessages(JSON.parse(readFileSync(timeoutFile, "utf8"))).length,
      2,
      "deleted transcript from a timed-out hook must be restored on disk",
    );

    // 6. AbortSignal tears down a running --post-turn hook's PGID and emits no spurious post_turn_error
    const abortFile = join(dir, "abort-hook.json");
    const pidFile = join(dir, "hook.pid");
    const abortRunner = createRunner({
      cwd: dir,
      session: diskSession(abortFile),
      tools: [],
      model: makeModel(stopFinalProvider),
      postTurnCmd: `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; wait`,
      postTurnTimeoutMs: 5000,
    });
    const ac = new AbortController();
    const collectedAbortEvs: RunnerEvent[] = [];
    const runAbort = (async () => {
      try {
        for await (const ev of abortRunner.run("abort me", ac.signal)) {
          collectedAbortEvs.push(ev);
          if (ev.type === "turn_end") {
            // Wait briefly for the hook to spawn, then abort
            setTimeout(() => ac.abort(new DOMException("Aborted", "AbortError")), 80);
          }
        }
      } catch {
        // expected abort
      }
    })();
    await runAbort;
    await new Promise((r) => setTimeout(r, 80));
    if (existsSync(pidFile)) {
      const childPid = Number(readFileSync(pidFile, "utf8").trim());
      if (Number.isFinite(childPid) && childPid > 0) {
        assert.equal(isPidAlive(childPid), false, "aborted hook PGID child must be terminated");
      }
    }
    assert.equal(
      collectedAbortEvs.some((e) => e.type === "notice" && e.notice.type === "post_turn_error"),
      false,
      "user-initiated abort must not emit spurious post_turn_error",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #369: Runner is tool-agnostic across assessed, unassessed, and auto-approved danger tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-runner-agnostic-"));
  try {
    const executed: string[] = [];
    const seenSystems: string[] = [];

    // 1. Assessed non-bash tool (SQL) with none / confirm / danger + custom scope & streaming output
    const sqlTool: HarnessTool = {
      name: "sql",
      assess(call) {
        const query = String((call.input as { query?: string } | null)?.query ?? "").trim();
        const upper = query.toUpperCase();
        const presentation = {
          prefix: "sql>",
          detail: query,
          label: `sql> ${query}`,
        };
        if (upper.startsWith("SELECT")) {
          return { presentation, concern: { level: "none" } };
        }
        if (upper.startsWith("DROP")) {
          return {
            presentation,
            concern: { level: "danger", reason: "drops database table" },
            scope: { key: "sql:drop", label: "Allow DROP statements (this session)" },
          };
        }
        return {
          presentation,
          concern: { level: "confirm", reason: "modifies rows" },
          scope: { key: `sql:write:${upper.split(/\s+/)[0]}`, label: "Allow SQL writes" },
        };
      },
      build(runtime) {
        return tool(
          {
            name: "sql",
            description: "Run SQL query",
            schema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
          },
          async ({ query }, ctx) => {
            executed.push(`sql:${query}`);
            if (ctx?.call) {
              runtime.emitOutput(ctx.call.id, { stream: "stdout", text: `ran ${query}\n` });
            }
            return [textPart(`ok:${query}`)];
          },
        );
      },
    };

    // 2. Unassessed tool (no assess() hook -> must fail safe to "confirm" and use defaultPresentation)
    const pingTool: HarnessTool = {
      name: "ping",
      build() {
        return tool(
          {
            name: "ping",
            description: "Ping host",
            schema: {
              type: "object",
              properties: { host: { type: "string" } },
              required: ["host"],
            },
          },
          async ({ host }) => {
            executed.push(`ping:${host}`);
            return [textPart(`pong:${host}`)];
          },
        );
      },
    };

    let step = 0;
    const provider: Provider<AnyMessage, Part> = async function* ({ messages, system }) {
      seenSystems.push(system?.map((s) => s.text).join("\n") ?? "");
      if (messages.at(-1)?.from === "tool") {
        yield textPart(`finished-${step}`);
        yield stopEnd();
        return;
      }
      step++;
      if (step === 1) {
        yield { type: "tool_call", id: "s1", name: "sql", input: { query: "SELECT 1" } };
      } else if (step === 2) {
        yield { type: "tool_call", id: "s2", name: "sql", input: { query: "INSERT INTO t VALUES (1)" } };
      } else if (step === 3) {
        yield { type: "tool_call", id: "s3", name: "sql", input: { query: "INSERT INTO t VALUES (2)" } };
      } else if (step === 4) {
        yield { type: "tool_call", id: "p1", name: "ping", input: { host: "example.com" } };
      } else {
        yield { type: "tool_call", id: "s4", name: "sql", input: { query: "DROP TABLE t" } };
      }
      yield stopEnd();
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "transcript.json")),
      tools: [sqlTool, pingTool],
      model: makeModel(provider),
      autoApprove: false,
    });

    // Step 1: concern.level === "none" auto-runs and streams output
    const ev1 = await drain(runner.run("select"));
    assert.ok(!ev1.some((e) => e.type === "approval_needed"));
    assert.ok(ev1.some((e) => e.type === "tool_output" && e.callId === "s1" && e.text.includes("SELECT 1")));
    assert.match(seenSystems[0]!, /these tools: sql, ping/);
    assert.doesNotMatch(seenSystems[0]!, /bash/i);

    // Step 2: concern.level === "confirm" pauses with custom presentation, reason, and opaque scope
    const ev2a = await drain(runner.run("insert 1"));
    const pause2 = ev2a.find((e) => e.type === "approval_needed");
    assert.ok(pause2 && pause2.type === "approval_needed");
    assert.equal(pause2.assessment?.presentation?.label, "sql> INSERT INTO t VALUES (1)");
    assert.equal(pause2.assessment?.concern?.level, "confirm");
    assert.equal(pause2.assessment?.concern?.reason, "modifies rows");
    assert.equal(pause2.assessment?.scope?.key, "sql:write:INSERT");

    // allow_session remembers opaque scope key ("sql:write:INSERT")
    await drain(runner.resume("s2", { kind: "allow_session" }));

    // Step 3: different INSERT query sharing the same opaque scope key auto-runs without pausing
    const ev3 = await drain(runner.run("insert 2"));
    assert.ok(!ev3.some((e) => e.type === "approval_needed"));

    // Step 4: unassessed tool fails safe to pause with fallback presentation
    const ev4a = await drain(runner.run("ping"));
    const pause4 = ev4a.find((e) => e.type === "approval_needed");
    assert.ok(pause4 && pause4.type === "approval_needed" && pause4.call.id === "p1");
    assert.equal(pause4.assessment?.concern, undefined);
    assert.equal(pause4.assessment?.presentation?.prefix, "ping");
    await drain(runner.resume("p1", { kind: "allow" }));

    // Step 5: autoApprove ignores "danger" while still preserving danger assessment on events
    runner.setAutoApprove(true);
    const ev5 = await drain(runner.run("drop"));
    assert.ok(!ev5.some((e) => e.type === "approval_needed"));
    const start5 = ev5.find((e) => e.type === "tool_start");
    assert.ok(start5 && start5.type === "tool_start");
    assert.equal(start5.assessment?.concern?.level, "danger");
    assert.equal(start5.assessment?.concern?.reason, "drops database table");

    assert.deepEqual(executed, [
      "sql:SELECT 1",
      "sql:INSERT INTO t VALUES (1)",
      "sql:INSERT INTO t VALUES (2)",
      "ping:example.com",
      "sql:DROP TABLE t",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #393: diskSession.commit handles strict makeCheck on partial batches, preserves fallback across multi-tool commits, gates footer, and keeps --post-turn once per turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-durable-commit-"));
  try {
    // 1. Strict makeCheck (rejects unanswered tool_calls & forbidden text) does NOT falsely
    // revert unedited partial turns, but DOES catch provider-invalid edits by tool_1 immediately.
    const strictCheck = (msgs: readonly AnyMessage[]) => {
      if (pendingToolCalls(msgs).length > 0) {
        throw new Error("strict provider check: unanswered tool_call");
      }
      if (
        msgs.some(
          (m) =>
            m.from === "user" &&
            m.content.some(
              (p) => isText(p) && p.text.includes("FORBIDDEN_PROVIDER_EDIT"),
            ),
        )
      ) {
        throw new Error("strict provider check: forbidden edit");
      }
    };

    const file1 = join(dir, "strict-check.json");
    let turn1 = 0;
    let t1DiskHasPending = false;
    let t2DiskHasR1 = false;
    const model1: Provider<AnyMessage, Part> = async function* () {
      turn1++;
      if (turn1 === 1) {
        yield bashCall("c_s1", "echo first");
        yield bashCall("c_s2", "echo second");
        yield stopEnd();
        return;
      }
      yield textPart("strict ok");
      yield stopEnd();
    };
    const inspectTool = (name: string): HarnessTool => ({
      name,
      build: () =>
        tool(
          {
            name,
            description: "inspect",
            schema: { type: "object", properties: { command: { type: "string" } } },
          },
          async ({ command }) => {
            const onDisk = parseMessages(JSON.parse(readFileSync(file1, "utf8")));
            if (command === "echo first") {
              t1DiskHasPending = pendingToolCalls(onDisk).length === 2;
            } else {
              const last = onDisk.at(-1);
              t2DiskHasR1 =
                last?.from === "tool" &&
                last.content.length === 1 &&
                last.content[0]!.id === "c_s1";
            }
            return [textPart(`ran:${String(command)}`)];
          },
        ),
    });

    const postTurnLog = join(dir, "post-turn.log");
    const runner1 = createRunner({
      cwd: dir,
      session: diskSession(file1),
      tools: [inspectTool("bash")],
      model: {
        ...makeModel(model1),
        makeCheck: () => strictCheck,
      },
      postTurnCmd: `cat >> ${JSON.stringify(postTurnLog)}`,
      autoApprove: true,
    });
    const ev1 = await drain(runner1.run("check strict"));
    assert.equal(t1DiskHasPending, true, "model([c_s1, c_s2]) WAL-flushed before tool_1");
    assert.equal(t2DiskHasR1, true, "tool_1 flushed before tool_2 began");
    assert.equal(
      ev1.some((e) => e.type === "notice" && e.notice.type === "transcript_reverted"),
      false,
      "unedited partial batch must not falsely revert under strict makeCheck",
    );
    const postTurnLines = readFileSync(postTurnLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { toolCount: number; willContinue: boolean });
    assert.equal(postTurnLines.length, 2, "one --post-turn for completed tool batch + one for final turn");
    assert.equal(postTurnLines[0]!.toolCount, 2);
    assert.equal(postTurnLines[0]!.willContinue, true);
    assert.equal(postTurnLines[1]!.toolCount, 0);

    // 2. Provider-invalid edit on tool_1 is caught IMMEDIATELY on tool_1's commit via answerToolCalls view
    const file2 = join(dir, "invalid-edit-t1.json");
    let turn2 = 0;
    const model2: Provider<AnyMessage, Part> = async function* () {
      turn2++;
      if (turn2 === 1) {
        const badEdit = `node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(${JSON.stringify(file2)},"utf8"));m[0].content[0].text="FORBIDDEN_PROVIDER_EDIT";fs.writeFileSync(${JSON.stringify(file2)}+".tmp",JSON.stringify(m));fs.renameSync(${JSON.stringify(file2)}+".tmp",${JSON.stringify(file2)});'`;
        yield bashCall("c_bad1", badEdit);
        yield bashCall("c_ok2", "echo unchanged");
        yield stopEnd();
        return;
      }
      yield textPart("done");
      yield stopEnd();
    };
    const runner2 = createRunner({
      cwd: dir,
      session: diskSession(file2),
      tools: bashTools(dir),
      model: { ...makeModel(model2), makeCheck: () => strictCheck },
      autoApprove: true,
    });
    const ev2 = await drain(runner2.run("trigger immediate check"));
    assert.ok(
      ev2.some(
        (e) =>
          e.type === "notice" &&
          e.notice.type === "transcript_reverted" &&
          String(e.notice.error).includes("FORBIDDEN_PROVIDER_EDIT") === false &&
          String(e.notice.error).includes("forbidden edit"),
      ),
      "provider-invalid edit by tool_1 must revert immediately on tool_1 commit",
    );
    const saved2 = parseMessages(JSON.parse(readFileSync(file2, "utf8")));
    assert.equal(
      saved2[0]?.from === "user" &&
        saved2[0].content.some((p) => isText(p) && p.text === "trigger immediate check"),
      true,
      "user prompt must be restored after tool_1's provider-invalid edit reverted",
    );

    // 2b. Deleting an earlier turn's ToolMessage during tool_1 must NOT be masked when completing trailing pending calls
    const file2b = join(dir, "orphan-earlier-turn.json");
    let turn2b = 0;
    const model2b: Provider<AnyMessage, Part> = async function* () {
      turn2b++;
      if (turn2b === 1) {
        yield bashCall("c_prev", "echo prev");
        yield stopEnd();
        return;
      }
      if (turn2b === 2) {
        // Delete index 2 (the earlier turn's ToolMessage), leaving c_prev orphaned on turn 1
        const orphanEdit = `node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(${JSON.stringify(file2b)},"utf8"));m.splice(2,1);fs.writeFileSync(${JSON.stringify(file2b)}+".tmp",JSON.stringify(m));fs.renameSync(${JSON.stringify(file2b)}+".tmp",${JSON.stringify(file2b)});'`;
        yield bashCall("c_del1", orphanEdit);
        yield bashCall("c_ok2", "echo unchanged");
        yield stopEnd();
        return;
      }
      yield textPart("orphan reverted");
      yield stopEnd();
    };
    const runner2b = createRunner({
      cwd: dir,
      session: diskSession(file2b),
      tools: bashTools(dir),
      model: { ...makeModel(model2b), makeCheck: () => strictCheck },
      autoApprove: true,
    });
    const ev2b = await drain(runner2b.run("preserve earlier tool turn"));
    assert.ok(
      ev2b.some((e) => e.type === "notice" && e.notice.type === "transcript_reverted"),
      "deleting an earlier turn's ToolMessage during tool_1 must revert immediately",
    );
    const saved2b = parseMessages(JSON.parse(readFileSync(file2b, "utf8")));
    assert.equal(saved2b[2]?.from, "tool", "earlier turn's ToolMessage must be restored");

    // 3. Multi-tool fallback preservation:
    // Case A: tool_1 edits earlier message validly, tool_2 does NOT edit disk -> HTTP 400 still rolls back tool_1's edit
    // Case B: tool_1 edits earlier message validly, tool_2 writes corrupt JSON (local revert) -> HTTP 400 STILL rolls back tool_1's edit
    for (const tool2Corrupt of [false, true] as const) {
      const file3 = join(dir, `fallback-${tool2Corrupt ? "corrupt" : "clean"}.json`);
      let calls = 0;
      const seenBefore400: (readonly AnyMessage[])[] = [];
      const model3: Provider<AnyMessage, Part> = async function* ({ messages }) {
        calls++;
        if (calls === 1) {
          const editCmd = `node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(${JSON.stringify(file3)},"utf8"));m[0].content[0].text="edited-by-t1";fs.writeFileSync(${JSON.stringify(file3)}+".tmp",JSON.stringify(m));fs.renameSync(${JSON.stringify(file3)}+".tmp",${JSON.stringify(file3)});'`;
          const t2Cmd = tool2Corrupt
            ? `printf '{not-json' > ${JSON.stringify(file3)}`
            : "echo clean-t2";
          yield bashCall("fb_1", editCmd);
          yield bashCall("fb_2", t2Cmd);
          yield stopEnd();
          return;
        }
        seenBefore400.push(messages);
        if (calls === 2) {
          throw Object.assign(new Error("bad request after t1 edit"), { status: 400 });
        }
        yield textPart("rolled back");
        yield stopEnd();
      };
      const runner3 = createRunner({
        cwd: dir,
        session: diskSession(file3),
        tools: bashTools(dir),
        model: makeModel(model3),
        autoApprove: true,
      });
      const ev3 = await drain(runner3.run("original-prompt"));
      assert.ok(ev3.some((e) => e.type === "text_delta" && e.text === "rolled back"));
      const userText = (msgs: readonly AnyMessage[]) => {
        const first = msgs[0];
        if (first?.from !== "user") return "";
        const part = first.content[0];
        return part && isText(part) ? part.text : "";
      };
      assert.equal(userText(seenBefore400[0]!), "edited-by-t1");
      assert.equal(userText(seenBefore400[1]!), "original-prompt", "HTTP 400 rollback must undo tool_1 edit");
      const lastTool = seenBefore400[1]!.at(-1);
      assert.equal(lastTool?.from, "tool");
      if (lastTool?.from === "tool") {
        assert.deepEqual(
          lastTool.content.map((r) => r.id),
          ["fb_1", "fb_2"],
        );
      }
    }

    // 4. Direct diskSession(file, { footer }) evaluates and attaches footer ONLY once when pendingToolCalls === 0
    const file4 = join(dir, "direct-footer.json");
    let footerCalls = 0;
    const sess4 = diskSession(file4, {
      footer: () => {
        footerCalls++;
        return "[direct-footer]";
      },
    });
    sess4.set([
      { from: "user", content: [textPart("go")] },
      {
        from: "model",
        content: [
          bashCall("f1", "echo 1"),
          bashCall("f2", "echo 2"),
        ],
        end: "stop",
      },
    ]);
    sess4.commit!([], [{ type: "tool_result", id: "f1", content: [textPart("one")] }]);
    const mid4 = parseMessages(JSON.parse(readFileSync(file4, "utf8")));
    assert.equal(footerCalls, 0, "footer hook must not be evaluated on partial commits");
    assert.equal(JSON.stringify(mid4).includes("[direct-footer]"), false, "no footer on partial batch");
    sess4.commit!([], [{ type: "tool_result", id: "f2", content: [textPart("two")] }]);
    const done4 = parseMessages(JSON.parse(readFileSync(file4, "utf8")));
    assert.equal(footerCalls, 1, "footer hook must be evaluated once when batch completes");
    const footerMatches = JSON.stringify(done4).match(/\[direct-footer\]/g) ?? [];
    assert.equal(footerMatches.length, 1, "footer attached exactly once on final tool");

    // 5. --post-turn exit 2 (HookStopError) on final tool (committed before yield result) preserves committed turn
    const file5 = join(dir, "hook-stop-tool.json");
    const model5: Provider<AnyMessage, Part> = async function* () {
      yield bashCall("hs_1", "echo ok");
      yield stopEnd();
    };
    const runner5 = createRunner({
      cwd: dir,
      session: diskSession(file5),
      tools: bashTools(dir),
      model: makeModel(model5),
      postTurnCmd: 'echo "stop after tool" >&2; exit 2',
      autoApprove: true,
    });
    await assert.rejects(() => drain(runner5.run("stop me")), /stop after tool/);
    const saved5 = parseMessages(JSON.parse(readFileSync(file5, "utf8")));
    assert.deepEqual(
      saved5.map((m) => m.from),
      ["user", "model", "tool"],
      "committed tool turn must be preserved when --post-turn throws HookStopError",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
