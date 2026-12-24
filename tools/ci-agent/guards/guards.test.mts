import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isEnd,
  isNative,
  isText,
  parseMessages,
  pendingToolCalls,
  text,
  textPart,
  toolFailure,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type TextPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  agentWith,
  attachTurn,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import {
  DeadlineExceededError,
  DoomLoopError,
  canonicalJson,
  compactingSession,
  createDeadline,
  createLoopTracker,
  estimateTokens,
  pruneToolOutputs,
  redactMessages,
  redactText,
  withDeadline,
  withDoomLoop,
  withEgressGuard,
  withTurnBudget,
} from "./index.ts";

// ── Shared test helpers ──────────────────────────────────────────────────────

const stop: End = { type: "end", reason: "stop" };

const makeCall = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const textOf = (result: ToolResult): string =>
  result.content
    .filter(isText)
    .map((p) => p.text)
    .join("");

const collectExecute = async (
  exec: Execute,
  calls: readonly ToolCall[],
): Promise<ToolResult[]> => {
  const out: ToolResult[] = [];
  for await (const r of exec(calls)) out.push(r);
  return out;
};

const memorySession = (initial: readonly AnyMessage[] = []): Session => {
  let live: readonly AnyMessage[] = initial;
  return {
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
  };
};

const pipe = <T,>(initial: T, ...fns: ReadonlyArray<(v: T) => T>): T =>
  fns.reduce((acc, fn) => fn(acc), initial);

// ── Doom-loop breaker ────────────────────────────────────────────────────────

test("doom-loop: canonicalJson ignores object key order", () => {
  assert.equal(
    canonicalJson({ b: 2, a: { y: 1, x: [3, 4] } }),
    canonicalJson({ a: { x: [3, 4], y: 1 }, b: 2 }),
  );
});

test("doom-loop: exact repeat escalates ok -> warn -> block -> abort", async () => {
  const verdicts: string[] = [];
  const tracker = createLoopTracker({
    repeatWarnAt: 3,
    repeatBlockAt: 4,
    onVerdict: (v) => verdicts.push(`${v.kind}:${v.loopKind}`),
  });

  let execCount = 0;
  const inner: Execute = async function* (calls) {
    execCount++;
    for (const c of calls) yield toolResult(c, [textPart("ok")]);
  };
  const guarded = withDoomLoop(tracker)(inner);

  // Turns 1 & 2: clean pass-through (different key order still hashes equal)
  const r1 = await collectExecute(guarded, [makeCall("c1", "bash", { cmd: "ls", a: 1 })]);
  const r2 = await collectExecute(guarded, [makeCall("c2", "bash", { a: 1, cmd: "ls" })]);
  assert.equal(textOf(r1[0]), "ok");
  assert.equal(textOf(r2[0]), "ok");
  assert.equal(execCount, 2);

  // Turn 3: executes, attaches soft warning footer to final result
  const r3 = await collectExecute(guarded, [makeCall("c3", "bash", { cmd: "ls", a: 1 })]);
  assert.equal(execCount, 3);
  assert.match(textOf(r3[0]), /\[harness\] loop warning/);
  assert.equal(r3[0].error, undefined);

  // Turn 4: blocked BEFORE executing `inner`; yields toolFailure for wrap-up turn
  const r4 = await collectExecute(guarded, [makeCall("c4", "bash", { cmd: "ls", a: 1 })]);
  assert.equal(execCount, 3, "inner must not execute once blocked");
  assert.equal(r4[0].error, true);
  assert.match(textOf(r4[0]), /execution blocked/);

  // Turn 5: calling ANY tool after block throws DoomLoopError(post_block)
  await assert.rejects(
    () => collectExecute(guarded, [makeCall("c5", "read", { path: "README.md" })]),
    (err: unknown) => err instanceof DoomLoopError && err.kind === "post_block",
  );
  assert.equal(execCount, 3);
  assert.deepEqual(verdicts, [
    "warn:repeat",
    "block:repeat",
    "abort:post_block",
  ]);
  assert.equal(tracker.stats().aborted, true);

  // Reset restores clean state
  tracker.reset();
  assert.equal(tracker.stats().batches, 0);
  assert.equal(tracker.stats().blocked, false);
});

test("doom-loop: detects 2-turn oscillation cycle (A, B, A, B -> warn; A, B -> block)", async () => {
  const tracker = createLoopTracker({ cycleWarnAt: 2, cycleBlockAt: 3 });
  let ran = 0;
  const guarded = withDoomLoop(tracker)(async function* (calls) {
    ran++;
    for (const c of calls) yield toolResult(c, [textPart("ran")]);
  });

  const a = (id: string) => [makeCall(id, "edit", { file: "a.ts" })];
  const b = (id: string) => [makeCall(id, "bash", { cmd: "npm test" })];

  await collectExecute(guarded, a("1"));
  await collectExecute(guarded, b("2"));
  await collectExecute(guarded, a("3"));
  // 4th turn completes A, B, A, B -> warn
  const r4 = await collectExecute(guarded, b("4"));
  assert.match(textOf(r4[0]), /oscillating 2-turn tool cycle/);
  assert.equal(ran, 4);

  await collectExecute(guarded, a("5"));
  // 6th turn would complete 3rd cycle -> blocked pre-execution
  const r6 = await collectExecute(guarded, b("6"));
  assert.equal(ran, 5);
  assert.equal(r6[0].error, true);
  assert.match(textOf(r6[0]), /execution blocked/);
});

test("doom-loop: identical normalized error streak across varied commands escalates and resets on success", async () => {
  const tracker = createLoopTracker({
    errorStreakWarnAt: 3,
    errorStreakBlockAt: 4,
  });
  let fail = true;
  let seq = 0;
  const guarded = withDoomLoop(tracker)(async function* (calls) {
    seq++;
    for (const c of calls) {
      yield fail
        ? toolFailure(
            c,
            new Error(`2026-12-24T01:02:0${seq}Z AssertionError at line ${100 + seq}`),
          )
        : toolResult(c, [textPart("passed")]);
    }
  });

  // Two failures then a success resets the streak
  await collectExecute(guarded, [makeCall("1", "bash", { cmd: "t1" })]);
  await collectExecute(guarded, [makeCall("2", "bash", { cmd: "t2" })]);
  fail = false;
  await collectExecute(guarded, [makeCall("3", "bash", { cmd: "t3" })]);
  fail = true;

  // Fresh streak of 3 -> warn on 3rd
  const f1 = await collectExecute(guarded, [makeCall("4", "bash", { cmd: "t4" })]);
  const f2 = await collectExecute(guarded, [makeCall("5", "bash", { cmd: "t5" })]);
  const f3 = await collectExecute(guarded, [makeCall("6", "bash", { cmd: "t6" })]);
  assert.doesNotMatch(textOf(f1[0]), /loop warning/);
  assert.doesNotMatch(textOf(f2[0]), /loop warning/);
  assert.match(textOf(f3[0]), /loop warning/);

  // 4th identical error -> post-exec block footer (grants 1 wrap-up turn)
  const f4 = await collectExecute(guarded, [makeCall("7", "bash", { cmd: "t7" })]);
  assert.match(textOf(f4[0]), /doom loop detected/);

  // Any next tool call throws DoomLoopError(post_block)
  await assert.rejects(
    () => collectExecute(guarded, [makeCall("8", "bash", { cmd: "t8" })]),
    (err: unknown) => err instanceof DoomLoopError && err.kind === "post_block",
  );
});

test("doom-loop: mid-batch error from inner does not corrupt history", async () => {
  const tracker = createLoopTracker({ repeatWarnAt: 2, repeatBlockAt: 3 });
  let shouldThrow = true;
  const guarded = withDoomLoop(tracker)(async function* (calls) {
    if (shouldThrow) throw new Error("transient exec crash");
    for (const c of calls) yield toolResult(c, [textPart("ok")]);
  });

  await assert.rejects(
    () => collectExecute(guarded, [makeCall("1", "bash", { cmd: "ls" })]),
    /transient exec crash/,
  );
  assert.equal(tracker.stats().batches, 0);

  shouldThrow = false;
  const r = await collectExecute(guarded, [makeCall("2", "bash", { cmd: "ls" })]);
  assert.doesNotMatch(textOf(r[0]), /loop warning/);
  assert.equal(tracker.stats().batches, 1);
});

// ── Deadline wind-down ───────────────────────────────────────────────────────

test("deadline: validates bounds", () => {
  assert.throws(() => createDeadline({ budgetMs: 0 }), RangeError);
  assert.throws(() => createDeadline({ budgetMs: 1000, windDownMs: 1000 }), RangeError);
});

test("deadline: active -> wind-down block -> post-block abort", async () => {
  let clock = 1_000;
  const phases: string[] = [];
  const deadline = createDeadline({
    budgetMs: 10_000,
    windDownMs: 2_000,
    now: () => clock,
    onPhase: (p) => phases.push(p),
  });

  let runs = 0;
  const guarded = withDeadline(deadline)(async function* (calls) {
    runs++;
    for (const c of calls) yield toolResult(c, [textPart("done")]);
  });

  // Active (elapsed 3s, remaining 7s)
  clock = 4_000;
  const r1 = await collectExecute(guarded, [makeCall("1", "bash")]);
  assert.equal(runs, 1);
  assert.equal(textOf(r1[0]), "done");

  // Enters wind-down (elapsed 8.5s, remaining 1.5s <= 2s): blocks tools once
  clock = 9_500;
  const r2 = await collectExecute(guarded, [makeCall("2", "bash")]);
  assert.equal(runs, 1, "tool must not run once in wind-down");
  assert.equal(r2[0].error, true);
  assert.match(textOf(r2[0]), /time budget nearly exhausted/);

  // Defying wind-down block throws DeadlineExceededError even before clock hits 10s
  clock = 9_800;
  await assert.rejects(
    () => collectExecute(guarded, [makeCall("3", "bash")]),
    DeadlineExceededError,
  );
  assert.deepEqual(phases, ["wind_down"]);
});

test("deadline: tool crossing into wind-down attaches footer without discarding result", async () => {
  let clock = 0;
  const deadline = createDeadline({
    budgetMs: 10_000,
    windDownMs: 2_000,
    now: () => clock,
  });

  const guarded = withDeadline(deadline)(async function* (calls) {
    // Tool runs from t=5s to t=8.5s (crosses into wind-down window)
    clock = 8_500;
    for (const c of calls) yield toolResult(c, [textPart("tests passed")]);
  });

  clock = 5_000;
  const r = await collectExecute(guarded, [makeCall("1", "bash")]);
  assert.match(textOf(r[0]), /tests passed/);
  assert.match(textOf(r[0]), /time budget nearly exhausted/);
  assert.equal(deadline.stats().windDownNotified, true);
});

test("deadline: expired throws immediately", async () => {
  let clock = 0;
  const deadline = createDeadline({ budgetMs: 5_000, windDownMs: 1_000, now: () => clock });
  const guarded = withDeadline(deadline)(async function* () {
    assert.fail("must not execute after expiry");
  });

  clock = 5_000;
  await assert.rejects(
    () => collectExecute(guarded, [makeCall("1", "bash")]),
    DeadlineExceededError,
  );
});

// ── Context compaction ───────────────────────────────────────────────────────

const makeTurn = (
  idx: number,
  bodySize: number,
  withNative = false,
): readonly AnyMessage[] => {
  const id = `call_${idx}`;
  const modelContent: Part[] = [];
  if (withNative) {
    const native: NativePart = {
      type: "native",
      provider: "gemini",
      value: { sig: `sig_${idx}` },
    };
    modelContent.push(native);
  }
  modelContent.push(makeCall(id, "bash", { cmd: `step ${idx}` }));
  return [
    { from: "model", content: modelContent, end: "stop" },
    {
      from: "tool",
      content: [toolResult(makeCall(id, "bash"), [textPart("x".repeat(bodySize))])],
    },
  ];
};

test("compaction: pruneToolOutputs preserves parseMessages, recent turns, small results, and native parts", () => {
  const history: AnyMessage[] = [
    user(textPart("fix issue")),
    ...makeTurn(1, 8_000, true), // old + large -> prune
    ...makeTurn(2, 200, true), // old + small -> keep
    ...makeTurn(3, 8_000, true), // old + large -> prune
    ...makeTurn(4, 8_000, true), // recent (protected)
    ...makeTurn(5, 8_000, true), // recent (protected)
  ];

  const out = pruneToolOutputs(history, {
    targetTokens: 4_500,
    keepRecentTurns: 2,
    minResultChars: 1_000,
  });

  assert.equal(out.prunedResults, 2);
  assert.ok(out.savedChars > 15_000);
  assert.doesNotThrow(() => parseMessages(out.messages));
  assert.equal(pendingToolCalls(out.messages).length, 0);

  // Every native block on model turns remains intact
  const nativeCount = out.messages
    .filter((m) => m.from === "model")
    .flatMap((m) => m.content)
    .filter(isNative).length;
  assert.equal(nativeCount, 5);

  // Check exact tool messages: #1 and #3 pruned; #2 (small), #4 and #5 (recent) untouched
  const toolMsgs = out.messages.filter((m) => m.from === "tool");
  assert.match(textOf(toolMsgs[0].content[0]), /^\[pruned 8,000 chars from bash result; id=call_1\]$/);
  assert.equal(textOf(toolMsgs[1].content[0]).length, 200);
  assert.match(textOf(toolMsgs[2].content[0]), /^\[pruned 8,000 chars from bash result; id=call_3\]$/);
  assert.equal(textOf(toolMsgs[3].content[0]).length, 8_000);
  assert.equal(textOf(toolMsgs[4].content[0]).length, 8_000);
});

test("compaction: watermark hysteresis stays inert below highWatermark and avoids stale-usage double-compaction", async () => {
  let reportedContext = 0;
  const snapshots: number[] = [];
  const inner = memorySession([user(textPart("start"))]);
  const session = compactingSession(inner, {
    highWatermark: 5_000,
    lowWatermark: 2_000,
    contextTokens: () => reportedContext,
    keepRecentTurns: 1,
    minResultChars: 500,
    onBeforeCompact: (snap) => snapshots.push(snap.length),
  });

  // Commit 3 turns while reportedContext < highWatermark: zero compaction, reference untouched
  reportedContext = 3_000;
  for (let i = 1; i <= 3; i++) {
    const [m, t] = makeTurn(i, 4_000);
    await session.commitTurn([m], (t as Extract<AnyMessage, { from: "tool" }>).content);
  }
  assert.equal(session.stats().compactions, 0);

  // Cross highWatermark on turn 4 -> compacts once
  reportedContext = 6_000;
  {
    const [m, t] = makeTurn(4, 4_000);
    await session.commitTurn([m], (t as Extract<AnyMessage, { from: "tool" }>).content);
  }
  assert.equal(session.stats().compactions, 1);
  assert.equal(snapshots.length, 1);
  assert.ok(estimateTokens(await session.messages()) <= 5_000);

  // Another commitTurn before provider updates usage (still stale 6_000) must NOT double-compact
  {
    const [m, t] = makeTurn(5, 100);
    await session.commitTurn([m], (t as Extract<AnyMessage, { from: "tool" }>).content);
  }
  assert.equal(session.stats().compactions, 1);
});

test("compaction: invokes fallbackCompact when structural pruning alone cannot hit lowWatermark", async () => {
  let fallbackCalls = 0;
  const inner = memorySession([
    user(textPart("big prompt " + "z".repeat(4_000))),
  ]);
  const session = compactingSession(inner, {
    highWatermark: 500,
    lowWatermark: 200,
    keepRecentTurns: 2,
    fallbackCompact: async () => {
      fallbackCalls++;
      return [user(textPart("compacted summary"))];
    },
  });

  const [m, t] = makeTurn(1, 200);
  await session.commitTurn([m], (t as Extract<AnyMessage, { from: "tool" }>).content);
  assert.equal(fallbackCalls, 1);
  assert.equal(session.stats().compactions, 1);
  const finalMsgs = await session.messages();
  assert.equal(finalMsgs.length, 1);
  assert.equal((finalMsgs[0].content[0] as TextPart).text, "compacted summary");
});

// ── Egress guard (secret redaction + spill-to-disk clipping) ─────────────────

test("egress: scrubs built-in token patterns and explicit secrets (ignoring <8 char values)", () => {
  const raw = [
    "gh=ghp_1234567890abcdefghij1234567890",
    "gemini=AIzaSyA1234567890abcdefghijklmnopqrstuv",
    "anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwx",
    "aws=AKIAIOSFODNN7EXAMPLE",
    "auth=Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload",
    "custom=MY_SUPER_SECRET_VALUE_99",
    "short=true",
  ].join("\n");

  const scrubbed = redactText(raw, {
    secrets: ["MY_SUPER_SECRET_VALUE_99", "true", undefined],
  });

  assert.doesNotMatch(scrubbed, /ghp_/);
  assert.doesNotMatch(scrubbed, /AIza/);
  assert.doesNotMatch(scrubbed, /sk-ant-/);
  assert.doesNotMatch(scrubbed, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(scrubbed, /eyJhbGci/);
  assert.doesNotMatch(scrubbed, /MY_SUPER_SECRET_VALUE_99/);
  assert.match(scrubbed, /short=true/, "values shorter than 8 chars must not be redacted");
});

test("egress: redacts secrets BEFORE spilling truncated output to disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-agent-egress-"));
  try {
    const secret = "AIzaSyD9876543210zyxwvutsrqponmlkjihgfe";
    const big = `HEADER ${secret}\n${"line\n".repeat(1000)}TAIL_MARKER ${secret}`;
    const events: { redacted: boolean; clipped: boolean; spillPath?: string }[] = [];

    const guarded = withEgressGuard({
      maxChars: 300,
      headRatio: 0.4,
      spillDir: dir,
      secrets: [secret],
      onEvent: (e) => events.push(e),
    })(async function* (calls) {
      for (const c of calls) {
        yield toolResult(c, [
          textPart(big),
          { type: "file", mediaType: "text/plain", url: "https://example.com/a.txt" },
        ]);
      }
    });

    const [res] = await collectExecute(guarded, [makeCall("call/1", "bash")]);
    assert.equal(res.content.length, 2);
    assert.equal(res.content[1].type, "file", "FilePart must pass through untouched");

    const out = textOf(res);
    assert.ok(out.length < 600);
    assert.match(out, /^HEADER \[REDACTED\]/);
    assert.match(out, /TAIL_MARKER \[REDACTED\]$/);
    assert.doesNotMatch(out, new RegExp(secret));

    assert.equal(events.length, 1);
    assert.equal(events[0].redacted, true);
    assert.equal(events[0].clipped, true);
    assert.ok(events[0].spillPath);

    // Crucial security invariant: spilled file on disk must ALSO be scrubbed
    const onDisk = readFileSync(events[0].spillPath!, "utf8");
    assert.doesNotMatch(onDisk, new RegExp(secret));
    assert.match(onDisk, /HEADER \[REDACTED\]/);
    assert.match(onDisk, /TAIL_MARKER \[REDACTED\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("egress: redactMessages scrubs user, model (text + tool_call input), and tool messages", () => {
  const secret = "ghp_SecretTokenValue1234567890abcdef";
  const msgs: AnyMessage[] = [
    user(textPart(`issue with ${secret}`)),
    {
      from: "model",
      content: [
        textPart(`saw ${secret}`),
        makeCall("c1", "bash", { cmd: `echo ${secret}` }),
      ],
      end: "stop",
    },
    { from: "tool", content: [toolResult(makeCall("c1", "bash"), [textPart(secret)])] },
  ];
  const clean = redactMessages(msgs);
  assert.doesNotMatch(JSON.stringify(clean), new RegExp(secret));
  assert.doesNotThrow(() => parseMessages(clean));
});

// ── End-to-end composition through `agentWith` ───────────────────────────────

test("composition: agentWith + compactingSession + piped Execute guards lets a blocked model wrap up cleanly", async () => {
  let clock = 0;
  const tracker = createLoopTracker({ repeatWarnAt: 2, repeatBlockAt: 3 });
  const deadline = createDeadline({ budgetMs: 60_000, windDownMs: 10_000, now: () => clock });
  const session = compactingSession(memorySession(), {
    highWatermark: 50_000,
    lowWatermark: 20_000,
  });

  let modelTurn = 0;
  const model: Provider<AnyMessage, Part> = async function* (req) {
    modelTurn++;
    const lastTool = req.messages.at(-1);
    const blocked =
      lastTool?.from === "tool" &&
      lastTool.content.some((r) => r.error === true && textOf(r).includes("execution blocked"));

    if (blocked) {
      yield textPart("Stopped cleanly after doom-loop block: needs clarification.");
      yield stop;
      return;
    }

    // Repeatedly issue the exact same tool call until blocked
    yield makeCall(`c${modelTurn}`, "run_cmd", { cmd: "npm test" });
    yield stop;
  };

  let toolExecutions = 0;
  const runCmd = tool(
    {
      name: "run_cmd",
      description: "runs a command",
      schema: {
        type: "object",
        properties: { cmd: { type: "string" } },
        required: ["cmd"],
      },
    },
    async () => {
      toolExecutions++;
      clock += 1_000;
      return [textPart("same output with secret ghp_1234567890abcdefghijklmnop")];
    },
  );

  const dispatch = (answer: Answer): Execute =>
    pipe(
      sequential(answer),
      withEgressGuard({ maxChars: 1_000 }),
      withDoomLoop(tracker),
      withDeadline(deadline),
    );

  const agent = agentWith(model, [runCmd], session, dispatch);
  const reply = await text(agent({ messages: [user(textPart("fix it"))] }));

  assert.equal(reply, "Stopped cleanly after doom-loop block: needs clarification.");
  assert.equal(toolExecutions, 2, "3rd identical call must be blocked before execution");
  assert.equal(tracker.stats().warnings, 1);
  assert.equal(tracker.stats().blocked, true);
  assert.equal(tracker.stats().aborted, false);

  const persisted = await session.messages();
  assert.doesNotThrow(() => parseMessages(persisted));
  assert.doesNotMatch(JSON.stringify(persisted), /ghp_1234567890/);
});

// ── Turn-budget wind-down ────────────────────────────────────────────────────

test("turn-budget: warns on final exploration turn and allows only submitTool on reserved turn", async () => {
  let turn = 1;
  const ran: string[] = [];
  const guarded = withTurnBudget({
    maxTurns: 5,
    currentTurn: () => turn,
    submitTool: "submit_triage",
    warnRemaining: 2,
  })(async function* (calls) {
    for (const c of calls) {
      ran.push(c.name);
      yield toolResult(c, [textPart("ok")]);
    }
  });

  // Turn 2/5 (3 remaining): clean pass-through
  turn = 2;
  const r2 = await collectExecute(guarded, [makeCall("c2", "read_file")]);
  assert.equal(textOf(r2[0]), "ok");

  // Turn 3/5 (2 remaining -> final exploration turn): runs tool + attaches warning footer
  turn = 3;
  const r3 = await collectExecute(guarded, [makeCall("c3", "read_file")]);
  assert.match(textOf(r3[0]), /final exploration turn/);
  assert.match(textOf(r3[0]), /submit_triage/);

  // Turn 4/5 (1 remaining -> reserved): blocks read_file, allows submit_triage
  turn = 4;
  const r4 = await collectExecute(guarded, [
    makeCall("c4a", "read_file"),
    makeCall("c4b", "submit_triage"),
  ]);
  assert.equal(r4[0].error, true);
  assert.match(textOf(r4[0]), /exploration tools are now closed/);
  assert.equal(r4[1].error, undefined);
  assert.equal(textOf(r4[1]), "ok");
  assert.deepEqual(ran, ["read_file", "read_file", "submit_triage"]);
});
