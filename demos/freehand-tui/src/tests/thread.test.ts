import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import {
  agentWith,
  attachTurn,
  parallel,
  type Session,
} from "@ai-patterns/agent-loop";
import { mapState } from "@ai-patterns/process";
import {
  createBashPolicy,
  strictSequential,
  withApproval,
  withToolLifecycle,
} from "../approval.ts";
import { bashIn } from "../bash.ts";
import { buildCatalog, type ProtocolFactory } from "../catalog.ts";
import { retryEmpty } from "../decorators.ts";
import { createMeter } from "../meter.ts";
import { freehandSystem } from "../prompt.ts";
import { freehandSession, isRevertable, withRollback } from "../session.ts";
import { newSessionFile, resolveXdgPaths } from "../store.ts";
import { createThread, type ThreadEvent } from "../thread.ts";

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

const memorySession = (): Session => {
  let live: readonly AnyMessage[] = [];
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

    // Thread A: full disk-backed Freehand agent composed directly via combinators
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
    let cancelA: (() => void) | undefined;
    const dispatchA = withToolLifecycle(strictSequential, (c) => {
      if (c.id === "c2") setTimeout(() => cancelA?.(), 60);
    });
    const agentA = agentWith(modelA, [bashIn(dir)], sessionA, dispatchA);
    const threadA = createThread(agentA, sessionA, freehandSystem(fileA, dir));
    cancelA = () => threadA.cancel();

    // Thread B: completely independent lightweight in-memory agent running concurrently
    const modelB: Provider<AnyMessage, Part> = async function* () {
      await new Promise((r) => setTimeout(r, 120));
      yield textPart("Thread B finished untouched.");
      yield stopEnd();
    };
    const sessionB = memorySession();
    const agentB = agentWith(modelB, [], sessionB, parallel);
    const threadB = createThread(agentB, sessionB);

    const eventsA: ThreadEvent[] = [];
    let textB = "";
    threadA.subscribe((e) => eventsA.push(e));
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
  const dynamicModel: Provider<AnyMessage, Part> = (req) => active.model(req);
  const session = memorySession();
  const thread = createThread(
    agentWith(dynamicModel, [], session, parallel),
    session,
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
  const thread = createThread(agentWith(model, [], session, parallel), session);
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

test("combinator stack: retryEmpty + withApproval deny-with-feedback + withRollback work together", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-combo-"));
  try {
    const file = join(dir, "transcript.json");
    let hit = 0;
    let sawReason = false;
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
      }
      if (hit === 1) {
        yield { type: "end", reason: "unknown", usage: { input: 50, output: 0 } };
        return;
      }
      if (hit === 2) {
        yield call("c1", "echo bad > forbidden.txt");
        yield stopEnd();
        return;
      }
      yield textPart("Skipped writing.");
      yield stopEnd();
    };

    const meter = createMeter();
    const session = freehandSession(file, { footer: meter.line });
    let emptyRetries = 0;
    const model = withRollback(
      retryEmpty(meter.counting(rawModel), 2, () => {
        emptyRetries++;
      }),
      session.accept,
      (err) => (isRevertable(err) ? session.rollback(err) : undefined),
    );
    const dispatch = withApproval(
      strictSequential,
      createBashPolicy(false).policy,
      async () => ({ kind: "deny", reason: "no file writes" }),
    );
    const agent = agentWith(model, [bashIn(dir)], session, dispatch);
    const thread = createThread(agent, session, freehandSystem(file, dir));

    let out = "";
    thread.subscribe((e) => {
      if (e.type === "text_delta") out += e.text;
    });
    await thread.send("write file");

    assert.equal(emptyRetries, 1);
    assert.equal(sawReason, true);
    assert.equal(out, "Skipped writing.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createThread exposes @ai-patterns/process snapshot(), mapState(), and await using disposal", async () => {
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
  let observedInFlight = "";
  let disposedThread: ReturnType<typeof createThread> | undefined;

  {
    await using thread = createThread(
      agentWith(model, [], session, parallel),
      session,
    );
    disposedThread = thread;
    const summary = mapState(thread, (s) => ({
      busy: s.busy,
      inFlight: s.inFlightText,
    }));

    thread.subscribe((ev) => {
      if (ev.type === "text_delta" && !observedInFlight) {
        observedInFlight = summary.snapshot().inFlight;
      }
    });

    await thread.send("hello");
    assert.equal(observedInFlight, "part-1 ");
    assert.equal(summary.snapshot().busy, false);
  }

  await assert.rejects(() => disposedThread!.send("after-dispose"), /disposed/i);
});
