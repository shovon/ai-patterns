import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isText,
  parseMessages,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import { attachTurn } from "@ai-patterns/agent-loop";
import { createBashPolicy } from "../approval.ts";
import { buildCatalog, type ProtocolFactory } from "../catalog.ts";
import { createMeter } from "../meter.ts";
import { freehandSystem } from "../prompt.ts";
import {
  runTurn,
  TurnLimitError,
  type RunnerEvent,
} from "../runner.ts";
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
  extra: Partial<Parameters<typeof runTurn>[0]> = {},
): ThreadTarget => ({
  run: (prompt, { signal, onEvent }) =>
    runTurn({
      prompt,
      getModel,
      session,
      cwd,
      meter: createMeter(),
      policy: createBashPolicy(true),
      askUser: async () => ({ kind: "allow" }),
      signal,
      onEvent,
      ...extra,
    }),
  messages: () => session.messages(),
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
    const threadA = createThread(
      makeTarget(() => modelA, sessionA, dir, {
        system: freehandSystem(fileA, dir),
      }),
    );

    const modelB: Provider<AnyMessage, Part> = async function* () {
      await new Promise((r) => setTimeout(r, 120));
      yield textPart("Thread B finished untouched.");
      yield stopEnd();
    };
    const sessionB = memorySession();
    const threadB = createThread(makeTarget(() => modelB, sessionB, dir));

    const eventsA: ThreadEvent[] = [];
    let textB = "";
    threadA.subscribe((e) => {
      eventsA.push(e);
      if (e.type === "tool_start" && e.call.id === "c2") {
        setTimeout(() => threadA.cancel(), 60);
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
      maxTransientRetries: 0,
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

test("runTurn handles empty retries without turn-counter drift, approval deny-with-feedback, HTTP 400 rollback, and turn caps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-runner-"));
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
        // Silent empty reply -> should retry without advancing `turn`
        yield { type: "end", reason: "unknown", usage: { input: 50, output: 0 } };
        return;
      }
      if (hit === 2) {
        // Mutating command -> denied with feedback
        yield call("c1", "echo bad > forbidden.txt");
        yield stopEnd();
        return;
      }
      if (hit === 3) {
        // Read-only command that edits transcript.json on disk
        yield call("c2", "pwd");
        yield stopEnd();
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
      yield stopEnd();
    };

    const meter = createMeter();
    let reverted = 0;
    const session = freehandSession(file, {
      footer: meter.line,
      onRevert: () => {
        reverted++;
      },
    });
    const events: RunnerEvent[] = [];

    await runTurn({
      prompt: "write file",
      getModel: () => rawModel,
      session,
      system: freehandSystem(file, dir),
      cwd: dir,
      // Custom executor that mutates transcript.json on `c2` to arm rollback
      exec: async (cmd) => {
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
      },
      meter,
      policy: createBashPolicy(false),
      askUser: async () => ({ kind: "deny", reason: "no file writes" }),
      onEvent: (ev) => events.push(ev),
    });

    assert.equal(
      events.filter((e) => e.type === "retry_empty").length,
      1,
    );
    // Turn counter never drifted across the empty retry or HTTP 400 rollback:
    assert.deepEqual(
      events.filter((e) => e.type === "turn_start").map((e) => e.turn),
      [1, 2, 3],
    );
    assert.equal(meter.stats().turn, 3);
    assert.equal(sawReason, true);
    assert.equal(reverted, 1);
    assert.equal(sawRollbackNotice, true);
    assert.equal(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => e.text)
        .join(""),
      "Recovered after rollback.",
    );

    // Denied call emitted tool_pending -> tool_end (denied: true), never tool_start
    const c1Events = events
      .filter(
        (e) =>
          (e.type === "tool_pending" ||
            e.type === "tool_start" ||
            e.type === "tool_end") &&
          e.call.id === "c1",
      )
      .map((e) => e.type);
    assert.deepEqual(c1Events, ["tool_pending", "tool_end"]);

    // Turn cap throws TurnLimitError cleanly
    const spinModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      yield call(`spin_${messages.length}`, "pwd");
      yield stopEnd();
    };
    await assert.rejects(
      () =>
        runTurn({
          prompt: "loop forever",
          getModel: () => spinModel,
          session: memorySession(),
          cwd: dir,
          exec: async () => dir,
          meter: createMeter(),
          policy: createBashPolicy(true),
          askUser: async () => ({ kind: "allow" }),
          maxTurns: 2,
        }),
      (err: unknown) => err instanceof TurnLimitError,
    );

    // Transient 429 error retries with backoff, and maxDollars caps runaway spend
    let flakyCalls = 0;
    const transientEvents: RunnerEvent[] = [];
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
    await assert.rejects(
      () =>
        runTurn({
          prompt: "expensive loop",
          getModel: () => flakyModel,
          session: memorySession(),
          cwd: dir,
          exec: async () => dir,
          meter: createMeter({ input: 15, cached: 0, caching: 0, output: 0 }),
          policy: createBashPolicy(true),
          askUser: async () => ({ kind: "allow" }),
          maxDollars: 10,
          transientBaseDelayMs: 5,
          onEvent: (ev) => transientEvents.push(ev),
        }),
      /maxDollars \(\$10\) reached/,
    );
    assert.equal(
      transientEvents.filter((e) => e.type === "retry_transient").length,
      1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
