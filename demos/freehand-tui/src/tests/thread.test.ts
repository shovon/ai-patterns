import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isNative,
  isReasoning,
  isText,
  isToolCall,
  isToolResult,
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
  type ToolResult,
} from "@ai-patterns/conversation";
import { agentWith, attachTurn, type Answer } from "@ai-patterns/agent-loop";
import {
  createBashPolicy,
  strictSequential,
  withApproval,
} from "../approval.ts";
import { bashIn, bashWith } from "../bash.ts";
import { buildCatalog, type ProtocolFactory } from "../catalog.ts";
import {
  capped,
  pipe,
  resilient,
  TurnLimitError,
  withPromptGuard,
  type HarnessNotice,
  type NoticeSink,
  type ResilientOptions,
} from "../decorators.ts";
import {
  createCallProcesses,
  createHandleRegistry,
  type CallProcessState,
} from "../handles.ts";
import { createMeter } from "../meter.ts";
import { freehandSystem } from "../prompt.ts";
import { freehandSession, type FreehandSession } from "../session.ts";
import { newSessionFile, resolveXdgPaths } from "../store.ts";
import {
  createThread,
  type ThreadEvent,
  type ThreadTarget,
} from "../thread.ts";

const call = (id: string, command: string): ToolCall => ({
  type: "tool_call",
  id,
  name: "bash",
  input: { command },
});

const stopEnd = (input = 1000, output = 200): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const memorySession = (): FreehandSession => {
  let live: readonly AnyMessage[] = [];
  return {
    file: ":memory:",
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
    accept: () => {},
    rollback: () => undefined,
  };
};

const makeTarget = (
  getModel: () => Provider<AnyMessage, Part>,
  session: FreehandSession,
  cwd: string,
  opts: {
    system?: readonly ReturnType<typeof textPart>[];
    resilient?: ResilientOptions;
    maxTurns?: number;
    maxDollars?: number;
    onNotice?: NoticeSink;
  } = {},
): ThreadTarget & {
  processes: ReturnType<typeof createCallProcesses>;
  meter: ReturnType<typeof createMeter>;
} => {
  const processes = createCallProcesses();
  const meter = createMeter();
  const tools = [bashIn(cwd, processes)];
  const model = resilient(
    (req) => getModel()(req),
    session,
    meter,
    opts.onNotice,
    opts.resilient,
  );
  const agent = pipe(
    agentWith(model, tools, session, (answer: Answer) =>
      strictSequential(answer, processes),
    ),
    capped(meter, {
      ...(opts.maxTurns !== undefined && { maxTurns: opts.maxTurns }),
      ...(opts.maxDollars !== undefined && { maxDollars: opts.maxDollars }),
    }),
    withPromptGuard(session),
  );
  return {
    agent,
    session,
    ...(opts.system !== undefined && { system: opts.system }),
    processes,
    meter,
  };
};

test("generic createHandleRegistry supports early/late replay, auto-detach on terminal state, and scoped eviction", () => {
  const reg = createHandleRegistry<
    { count: number; log: string; done?: boolean },
    string
  >(() => ({ count: 0, log: "" }), { isTerminal: (s) => Boolean(s.done) });

  // Early subscriber latches before producer starts
  const earlySeen: Array<{ count: number; delta?: string }> = [];
  const hEarly = reg.of("job-1");
  const unsubEarly = hEarly.subscribe((snap, delta) => {
    earlySeen.push({ count: snap.count, ...(delta !== undefined && { delta }) });
  });

  // Producer updates the exact same handle by ID
  const hProd = reg.of("job-1");
  assert.equal(hEarly, hProd);
  hProd.update((prev) => ({ count: prev.count + 1, log: prev.log + "a" }), "a");
  hProd.update((prev) => ({ count: prev.count + 1, log: prev.log + "b" }), "b");

  // Late subscriber gets immediate replay of current snapshot
  const lateSeen: number[] = [];
  const unsubLate = reg.of("job-1").subscribe((snap) => lateSeen.push(snap.count));
  assert.deepEqual(lateSeen, [2]);
  assert.deepEqual(earlySeen, [
    { count: 0 },
    { count: 1, delta: "a" },
    { count: 2, delta: "b" },
  ]);

  unsubEarly();
  unsubLate();
  assert.equal(hProd.hasSubscribers(), false);
  assert.equal(reg.delete("job-1"), true);
  assert.equal(reg.size(), 0);

  // Scoped watch auto-evicts terminal handles (both async and synchronous replay) and cleans up queued ones on close()
  const scope = reg.scope();
  const seenAsync: boolean[] = [];
  scope.watch("job-async", (snap) => seenAsync.push(Boolean(snap.done)));
  reg.of("job-async").update({ count: 1, log: "done", done: true });
  assert.deepEqual(seenAsync, [false, true]);
  assert.equal(reg.peek("job-async"), undefined);

  // Synchronous terminal replay on already-finished handle does not throw or leak
  reg.of("job-sync").update({ count: 1, log: "already-done", done: true });
  const seenSync: string[] = [];
  scope.watch("job-sync", (snap) => seenSync.push(snap.log));
  assert.deepEqual(seenSync, ["already-done"]);
  assert.equal(reg.peek("job-sync"), undefined);

  // Queued handle never finished -> scope.close() evicts it cleanly
  scope.watch("job-queued", () => {});
  assert.equal(reg.size(), 1);
  scope.close();
  assert.equal(reg.size(), 0);
});

test("concurrent canvas threads: cancelling Freehand Thread A mid-bash does not disturb Thread B and leaves valid transcript.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-canvas-"));
  try {
    const paths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    const fileA = newSessionFile(dir, paths);

    let hitA = 0;
    const modelA: Provider<AnyMessage, Part> = async function* () {
      hitA++;
      if (hitA === 1) {
        yield call("c1", "pwd");
        yield stopEnd();
        return;
      }
      if (hitA === 2) {
        yield call("c2", "sleep 10");
        yield stopEnd();
        return;
      }
      yield textPart("Thread A recovered cleanly.");
      yield stopEnd();
    };
    const sessionA = freehandSession(fileA);
    const targetA = makeTarget(() => modelA, sessionA, dir, {
      system: freehandSystem(fileA, dir),
    });
    const threadA = createThread(targetA);

    const modelB: Provider<AnyMessage, Part> = async function* () {
      await new Promise((r) => setTimeout(r, 120));
      yield textPart("Thread B finished untouched.");
      yield stopEnd();
    };
    const sessionB = memorySession();
    const threadB = createThread(makeTarget(() => modelB, sessionB, dir));

    const eventsA: ThreadEvent[] = [];
    let textB = "";
    let cancelledC2Handle = false;
    threadA.subscribe((e) => {
      eventsA.push(e);
      if (e.type === "tool_call" && e.call.id === "c2") {
        let unsub: (() => void) | undefined;
        unsub = targetA.processes.of("c2").subscribe((snap) => {
          if (snap.status === "running") {
            setTimeout(() => threadA.cancel(), 60);
          } else if (snap.status === "cancelled") {
            cancelledC2Handle = true;
            unsub?.();
          }
        });
      }
    });
    threadB.subscribe((e) => {
      if (e.type === "text_delta") textB += e.text;
    });

    await Promise.all([
      threadA.send("run two bash commands"),
      threadB.send("answer on canvas node B"),
    ]);

    assert.ok(eventsA.some((e) => e.type === "aborted"));
    assert.equal(cancelledC2Handle, true);
    assert.equal(textB, "Thread B finished untouched.");

    // Thread A's transcript.json on disk is valid and has ZERO dangling tool_calls
    const onDisk = parseMessages(JSON.parse(readFileSync(fileA, "utf8")));
    assert.equal(pendingToolCalls(onDisk).length, 0);

    // Thread A continues cleanly on its next turn
    let followA = "";
    threadA.subscribe((e) => {
      if (e.type === "text_delta") followA += e.text;
    });
    await threadA.send("now finish");
    assert.equal(followA, "Thread A recovered cleanly.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mid-session cross-vendor model switch strips foreign native blocks", async () => {
  const seenNative: number[] = [];
  const makeProto = (name: string): ProtocolFactory => () => ({
    cleaned: (messages) =>
      messages.map((m) =>
        m.from !== "model"
          ? m
          : {
              ...m,
              content: m.content.filter(
                (p) =>
                  p.type !== "native" || (p as NativePart).provider === name,
              ),
            },
      ),
    provider: async function* ({ messages }) {
      const count = messages.flatMap((m) =>
        m.from === "model" ? m.content.filter((p) => p.type === "native") : [],
      ).length;
      seenNative.push(count);
      if (name === "alpha") {
        const nativePart: NativePart = {
          type: "native",
          provider: "alpha",
          value: { sig: "alpha-only" },
        };
        yield nativePart;
      }
      yield textPart(`from-${name}`);
      yield stopEnd();
    },
  });

  const catalog = buildCatalog(
    {
      default: "alpha/a1",
      providers: {
        alpha: { api: "anthropic", models: [{ id: "a1" }] },
        beta: { api: "openai", models: [{ id: "b1" }] },
      },
    },
    { anthropic: makeProto("alpha"), openai: makeProto("beta") },
    {},
  );

  let active = catalog.resolve("alpha/a1");
  const session = memorySession();
  const thread = createThread(
    makeTarget(() => active.model, session, process.cwd()),
  );

  await thread.send("turn 1 on alpha");
  active = catalog.resolve("beta/b1");
  await thread.send("turn 2 on beta");

  assert.deepEqual(seenNative, [0, 0]);
});

test("createThread queues prompts while busy and restores unsent prompt on hard turn-1 error", async () => {
  let calls = 0;
  const promptsSeen: string[] = [];
  const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
    calls++;
    const lastUser = messages.findLast((m) => m.from === "user");
    promptsSeen.push(
      lastUser
        ? lastUser.content
            .filter(isText)
            .map((p) => p.text)
            .join("")
        : "",
    );
    if (calls === 1) {
      await new Promise((r) => setTimeout(r, 70));
      yield textPart("first-ok");
      yield stopEnd();
      return;
    }
    if (calls === 2) {
      yield textPart("second-ok");
      yield stopEnd();
      return;
    }
    throw new Error("401 invalid api key");
  };

  const session = memorySession();
  const thread = createThread(
    makeTarget(() => model, session, process.cwd(), {
      resilient: { maxTransientRetries: 0 },
    }),
  );
  const events: ThreadEvent[] = [];
  thread.subscribe((e) => events.push(e));

  await Promise.all([
    thread.send("first prompt"),
    thread.send("queued follow-up"),
  ]);
  assert.deepEqual(promptsSeen, ["first prompt", "queued follow-up"]);
  assert.ok(events.some((e) => e.type === "queue_changed" && e.queued.length === 1));

  const beforeErr = (await thread.messages()).length;
  await thread.send("will fail");
  assert.equal((await thread.messages()).length, beforeErr);
  assert.ok(
    events.some((e) => e.type === "restore_prompt" && e.text === "will fail"),
  );
});

test("combinator stack handles empty retries without turn-counter drift, handle-backed approval deny-with-feedback, HTTP 400 rollback, and turn/dollar caps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-combinators-"));
  try {
    const file = join(dir, "transcript.json");
    let hit = 0;
    let sawReason = false;
    let sawRollbackNotice = false;
    const rawModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hit++;
      const last = messages.at(-1);
      if (last?.from === "tool") {
        const txt = last.content
          .flatMap((r) => r.content)
          .filter(isText)
          .map((p) => p.text)
          .join("");
        if (txt.includes("no file writes")) sawReason = true;
        if (txt.includes("was reverted")) sawRollbackNotice = true;
      }
      if (hit === 1) {
        // Silent empty reply -> bills tokens without advancing `turn`
        yield { type: "end", reason: "unknown", usage: { input: 50, output: 0 } };
        return;
      }
      if (hit === 2) {
        // Mutating command -> denied via process handle with feedback
        yield call("c1", "echo bad > forbidden.txt");
        yield stopEnd(100, 20);
        return;
      }
      if (hit === 3) {
        // Read-only command that edits transcript.json on disk
        yield call("c2", "pwd");
        yield stopEnd(200, 30);
        return;
      }
      if (hit === 4) {
        // Simulate provider rejecting edited transcript with HTTP 400
        const err = Object.assign(new Error("invalid_request_error"), {
          status: 400,
        });
        throw err;
      }
      yield textPart("Recovered after rollback.");
      yield stopEnd(300, 40);
    };

    const processes = createCallProcesses();
    const meter = createMeter({ input: 10, cached: 0, caching: 0, output: 0 });
    const policy = createBashPolicy(false);
    const noticeLog: HarnessNotice[] = [];
    const onNotice: NoticeSink = (n) => noticeLog.push(n);

    const session = freehandSession(file, {
      footer: meter.line,
      onNotice,
    });
    const tools = [
      bashWith(async (cmd) => {
        if (cmd === "pwd") {
          const cur = JSON.parse(readFileSync(file, "utf8")) as AnyMessage[];
          writeFileSync(
            file,
            JSON.stringify([
              ...cur,
              { from: "user", content: [textPart("edited on disk")] },
            ]),
          );
          return dir;
        }
        return "ok";
      }, processes),
    ];

    const model = resilient(rawModel, session, meter, onNotice);
    const agent = pipe(
      agentWith(model, tools, session, withApproval(policy, processes)),
      capped(meter),
      withPromptGuard(session),
    );

    const c1States: CallProcessState["status"][] = [];
    let outputText = "";

    for await (const chunk of agent({
      system: freehandSystem(file, dir),
      messages: [user(textPart("write file"))],
    })) {
      if (isText(chunk)) outputText += chunk.text;
      if (isToolCall(chunk) && chunk.id === "c1") {
        const h = processes.of("c1");
        h.subscribe((snap) => {
          c1States.push(snap.status);
          if (snap.status === "awaiting_approval") {
            h.respond({ kind: "deny", reason: "no file writes" });
          }
        });
      }
    }

    assert.equal(noticeLog.filter((n) => n.type === "retry_empty").length, 1);
    assert.deepEqual(
      noticeLog.filter((n) => n.type === "turn_start").map((n) => n.turn),
      [1, 2, 3],
    );
    // 3 accepted turns, and discarded empty-reply input tokens (50) were still billed!
    assert.equal(meter.stats().turn, 3);
    assert.equal(meter.stats().in, 50 + 100 + 200 + 300);
    assert.equal(sawReason, true);
    assert.equal(
      noticeLog.filter((n) => n.type === "transcript_reverted").length,
      1,
    );
    assert.equal(sawRollbackNotice, true);
    assert.equal(outputText, "Recovered after rollback.");
    // Denied call went queued -> awaiting_approval -> done (never running!)
    assert.deepEqual(c1States, ["queued", "awaiting_approval", "done"]);

    // Final answer on turn `maxTurns` succeeds cleanly without throwing!
    let turn2Hit = 0;
    const cleanFinalModel: Provider<AnyMessage, Part> = async function* () {
      turn2Hit++;
      if (turn2Hit === 1) {
        yield call("ok_1", "pwd");
        yield stopEnd();
        return;
      }
      yield textPart("Finished cleanly on turn 2.");
      yield stopEnd();
    };
    const cleanMeter = createMeter();
    const cleanSession = memorySession();
    const cleanProcs = createCallProcesses();
    const cleanAgent = pipe(
      agentWith(
        resilient(cleanFinalModel, cleanSession, cleanMeter),
        [bashWith(async () => dir, cleanProcs)],
        cleanSession,
        (a: Answer) => strictSequential(a, cleanProcs),
      ),
      capped(cleanMeter, { maxTurns: 2 }),
      withPromptGuard(cleanSession),
    );
    let cleanText = "";
    for await (const chunk of cleanAgent({
      messages: [user(textPart("finish on turn 2"))],
    })) {
      if (isText(chunk)) cleanText += chunk.text;
    }
    assert.equal(cleanText, "Finished cleanly on turn 2.");

    // Attempting tool calls on turn `maxTurns` throws TurnLimitError before tool execution
    let spinToolRuns = 0;
    const spinModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      yield call(`spin_${messages.length}`, "pwd");
      yield stopEnd();
    };
    const spinSession = memorySession();
    const spinMeter = createMeter();
    const spinProcs = createCallProcesses();
    const spinAgent = pipe(
      agentWith(
        resilient(spinModel, spinSession, spinMeter),
        [
          bashWith(async () => {
            spinToolRuns++;
            return dir;
          }, spinProcs),
        ],
        spinSession,
        (a: Answer) => strictSequential(a, spinProcs),
      ),
      capped(spinMeter, { maxTurns: 2 }),
      withPromptGuard(spinSession),
    );
    await assert.rejects(async () => {
      for await (const _chunk of spinAgent({
        messages: [user(textPart("loop forever"))],
      })) {
        // drain
      }
    }, (err: unknown) => err instanceof TurnLimitError);
    // Turn 1 executed 1 tool, Turn 2 threw TurnLimitError BEFORE executing tool #2
    assert.equal(spinToolRuns, 1);
    assert.equal(pendingToolCalls(await spinSession.messages()).length, 0);

    // Transient 429 error retries with backoff, and maxDollars caps runaway spend
    let flakyCalls = 0;
    const transientNotices: HarnessNotice[] = [];
    const flakyModel: Provider<AnyMessage, Part> = async function* () {
      flakyCalls++;
      if (flakyCalls === 1) {
        throw Object.assign(new Error("rate limit"), { status: 429 });
      }
      yield call(`spend_${flakyCalls}`, "pwd");
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 1_000_000, output: 0 },
      };
    };
    const flakySession = memorySession();
    const flakyMeter = createMeter({
      input: 15,
      cached: 0,
      caching: 0,
      output: 0,
    });
    const flakyProcs = createCallProcesses();
    const flakyAgent = pipe(
      agentWith(
        resilient(flakyModel, flakySession, flakyMeter, (n) => transientNotices.push(n), {
          transientBaseDelayMs: 5,
        }),
        [bashWith(async () => dir, flakyProcs)],
        flakySession,
        (a: Answer) => strictSequential(a, flakyProcs),
      ),
      capped(flakyMeter, { maxDollars: 10 }),
      withPromptGuard(flakySession),
    );
    await assert.rejects(async () => {
      for await (const _chunk of flakyAgent({
        messages: [user(textPart("expensive loop"))],
      })) {
        // drain
      }
    }, /maxDollars \(\$10\) reached/);
    assert.equal(
      transientNotices.filter((n) => n.type === "retry_transient").length,
      1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handle-backed approval aborts cleanly on AbortSignal, unknown tools return toolFailure, and multi-tool abort cleans up queued handles", async () => {
  // 1. Abort mid-approval transitions handle to `cancelled` and rejects cleanly
  const processes = createCallProcesses();
  const policy = createBashPolicy(false);
  const session = memorySession();
  const meter = createMeter();
  const approvalModel: Provider<AnyMessage, Part> = async function* () {
    yield call("need_ok", "rm -rf /tmp/demo");
    yield stopEnd();
  };
  const agent = pipe(
    agentWith(
      resilient(approvalModel, session, meter),
      [bashWith(async () => "ran", processes)],
      session,
      withApproval(policy, processes),
    ),
    capped(meter),
    withPromptGuard(session),
  );

  const ac = new AbortController();
  const seenStates: CallProcessState["status"][] = [];
  await assert.rejects(async () => {
    for await (const chunk of agent({
      messages: [user(textPart("delete temp"))],
      signal: ac.signal,
    })) {
      if (isToolCall(chunk)) {
        processes.of(chunk.id).subscribe((snap) => {
          seenStates.push(snap.status);
          if (snap.status === "awaiting_approval") {
            ac.abort(new DOMException("User hit Esc", "AbortError"));
          }
        });
      }
    }
  }, /User hit Esc|AbortError/);
  assert.deepEqual(seenStates, ["queued", "awaiting_approval", "cancelled"]);
  assert.equal(pendingToolCalls(await session.messages()).length, 0);

  // 2. Unknown tool returns toolFailure (never exits leaving an orphaned tool_call)
  const unknownProcs = createCallProcesses();
  const unknownSession = memorySession();
  const unknownMeter = createMeter();
  let unknownHit = 0;
  const unknownModel: Provider<AnyMessage, Part> = async function* () {
    unknownHit++;
    if (unknownHit === 1) {
      yield {
        type: "tool_call",
        id: "bad_1",
        name: "nonexistent_tool",
        input: {},
      };
      yield stopEnd();
      return;
    }
    yield textPart("handled unknown tool");
    yield stopEnd();
  };
  const unknownAgent = pipe(
    agentWith(
      resilient(unknownModel, unknownSession, unknownMeter),
      [bashWith(async () => "ok", unknownProcs)],
      unknownSession,
      withApproval(createBashPolicy(true), unknownProcs),
    ),
    capped(unknownMeter),
    withPromptGuard(unknownSession),
  );
  const results: ToolResult[] = [];
  for await (const chunk of unknownAgent({
    messages: [user(textPart("call missing tool"))],
  })) {
    if (isToolResult(chunk)) results.push(chunk);
  }
  assert.equal(results.length, 1);
  assert.equal(results[0]!.error, true);
  assert.equal(unknownProcs.of("bad_1").snapshot().status, "done");
  assert.equal(pendingToolCalls(await unknownSession.messages()).length, 0);

  // 3. Multi-tool batch abort mid-c1 cleans up queued c2 handle without leaks or orphan calls
  const batchProcs = createCallProcesses();
  const batchSession = memorySession();
  const batchMeter = createMeter();
  const batchModel: Provider<AnyMessage, Part> = async function* () {
    yield call("b1", "sleep 10");
    yield call("b2", "echo never-runs");
    yield stopEnd();
  };
  const batchAgent = pipe(
    agentWith(
      resilient(batchModel, batchSession, batchMeter),
      [bashIn(process.cwd(), batchProcs)],
      batchSession,
      (a: Answer) => strictSequential(a, batchProcs),
    ),
    capped(batchMeter),
    withPromptGuard(batchSession),
  );
  const batchAc = new AbortController();
  const scope = batchProcs.scope();
  let b1Cancelled = false;
  try {
    await assert.rejects(async () => {
      for await (const chunk of batchAgent({
        messages: [user(textPart("run two commands"))],
        signal: batchAc.signal,
      })) {
        if (isToolCall(chunk)) {
          scope.watch(chunk.id, (snap) => {
            if (chunk.id === "b1" && snap.status === "running") {
              setTimeout(() => batchAc.abort(), 40);
            } else if (chunk.id === "b1" && snap.status === "cancelled") {
              b1Cancelled = true;
            }
          });
        }
      }
    }, /AbortError|aborted/i);
  } finally {
    scope.close();
  }
  assert.equal(b1Cancelled, true);
  assert.equal(batchProcs.size(), 0);
  assert.equal(pendingToolCalls(await batchSession.messages()).length, 0);
});

test("createThread supports await using disposal and rejects sends after disposal", async () => {
  const model: Provider<AnyMessage, Part> = async function* ({ signal }) {
    yield textPart("part-1 ");
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 40);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    yield textPart("part-2");
    yield stopEnd();
  };

  const session = memorySession();
  let observedBusy = false;
  let disposedThread: ReturnType<typeof createThread> | undefined;

  {
    await using thread = createThread(
      makeTarget(() => model, session, process.cwd()),
    );
    disposedThread = thread;

    thread.subscribe((ev) => {
      if (ev.type === "text_delta" && thread.isBusy()) {
        observedBusy = true;
      }
    });

    await thread.send("hello");
    assert.equal(observedBusy, true);
    assert.equal(thread.isBusy(), false);
  }

  await assert.rejects(() => disposedThread!.send("after-dispose"), /disposed/i);
});

test("issue #238: retryEmpty streams reasoning live before text/tool_call while discarding native blocks on empty retry", async () => {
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
      // Attempt 1 ends empty with only a native thinking block + End -> must retry & drop native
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

  const session = memorySession();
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
        // Proves reasoning arrived LIVE while thinkingGate was still blocked!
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
  // Discarded attempt 1 native block never leaked downstream; only attempt 2's survived
  assert.equal(seenNative.length, 1);
  assert.deepEqual(seenNative[0]!.value, {
    type: "thinking",
    signature: "keep-me",
  });
  assert.equal(noticeLog.filter((n) => n.type === "retry_empty").length, 1);
  assert.equal(meter.stats().turn, 1);
  assert.equal(meter.stats().in, 140);
});

test("issue #238: aborting mid-tool after turn-1 text + tool_call rolls back dangling user message and restores prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-dangling-user-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const model: Provider<AnyMessage, Part> = async function* () {
      turn++;
      if (turn === 1) {
        // Emit text (marking stream progress) AND a slow tool call on turn 1
        yield textPart("Let me check that for you…");
        yield call("slow_1", "sleep 10");
        yield stopEnd();
        return;
      }
      yield textPart("Clean follow-up reply.");
      yield stopEnd();
    };

    const session = freehandSession(file);
    const target = makeTarget(() => model, session, dir);
    const thread = createThread(target);
    const events: ThreadEvent[] = [];

    thread.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "tool_call" && ev.call.id === "slow_1") {
        let unsub: (() => void) | undefined;
        unsub = target.processes.of("slow_1").subscribe((snap) => {
          if (snap.status === "running") {
            setTimeout(() => thread.cancel(), 40);
          } else if (snap.status === "cancelled" || snap.status === "done") {
            unsub?.();
          }
        });
      }
    });

    await thread.send("check system status");

    assert.ok(events.some((e) => e.type === "aborted"));
    assert.ok(
      events.some(
        (e) => e.type === "restore_prompt" && e.text === "check system status",
      ),
    );
    // Zero dangling unanswered user message left in memory or on disk!
    assert.deepEqual(await session.messages(), []);
    const onDisk = parseMessages(JSON.parse(readFileSync(file, "utf8")));
    assert.deepEqual(onDisk, []);

    // Next prompt starts cleanly without consecutive user messages
    let reply = "";
    thread.subscribe((ev) => {
      if (ev.type === "text_delta") reply += ev.text;
    });
    await thread.send("try again");
    assert.equal(reply, "Clean follow-up reply.");
    assert.deepEqual(
      (await session.messages()).map((m) => m.from),
      ["user", "model"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test("issue #221: disposing a thread running a SIGTERM-trapping bash command awaits SIGKILL escalation and leaves no orphaned child process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-sigkill-"));
  let bashPid: number | undefined;
  let sleepPid: number | undefined;
  try {
    const file = join(dir, "transcript.json");
    const cmd = `trap '' TERM; sleep 60 & echo "READY $$ $!"; wait`;
    const model: Provider<AnyMessage, Part> = async function* () {
      yield call("stubborn_1", cmd);
      yield stopEnd();
    };

    const session = freehandSession(file);
    const target = makeTarget(() => model, session, dir);
    const thread = createThread(target);

    let readyResolve!: (pids: { bashPid: number; sleepPid: number }) => void;
    const ready = new Promise<{ bashPid: number; sleepPid: number }>((r) => {
      readyResolve = r;
    });

    thread.subscribe((ev) => {
      if (ev.type === "tool_call" && ev.call.id === "stubborn_1") {
        let unsub: (() => void) | undefined;
        unsub = target.processes.of("stubborn_1").subscribe((snap) => {
          const match = /READY (\d+) (\d+)/.exec(snap.output);
          if (match) {
            unsub?.();
            readyResolve({
              bashPid: Number(match[1]),
              sleepPid: Number(match[2]),
            });
          }
        });
      }
    });

    const sendPromise = thread.send("run stubborn bash");
    ({ bashPid, sleepPid } = await ready);

    assert.equal(isPidAlive(bashPid), true, "bash child should be alive before dispose");
    assert.equal(isPidAlive(sleepPid), true, "grandchild sleep should be alive before dispose");

    const disposeStarted = Date.now();
    await thread[Symbol.asyncDispose]();
    const disposeElapsed = Date.now() - disposeStarted;
    await sendPromise;

    // Must await the ~1s SIGTERM -> SIGKILL escalation rather than returning early.
    assert.ok(
      disposeElapsed >= 850,
      `expected dispose to await 1s SIGKILL escalation, elapsed=${disposeElapsed}ms`,
    );
    assert.equal(isPidAlive(bashPid), false, "bash child should be dead after dispose");
    assert.equal(
      await waitForPidGone(sleepPid),
      true,
      "grandchild sleep should be dead with no orphan left behind",
    );

    // Abort-time session rollback completed before dispose resolved.
    assert.deepEqual(await session.messages(), []);
    const onDisk = parseMessages(JSON.parse(readFileSync(file, "utf8")));
    assert.equal(pendingToolCalls(onDisk).length, 0);
    assert.deepEqual(onDisk, []);
    await assert.rejects(() => thread.send("after-dispose"), /disposed/i);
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
