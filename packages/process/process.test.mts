import assert from "node:assert/strict";
import test from "node:test";
import { createProcess, events, mapState, queued } from "./process.ts";

type JobState = {
  status: "idle" | "running" | "aborted";
  output: string;
  runs: number;
};

type JobEvent =
  | { type: "started"; input: string }
  | { type: "chunk"; text: string }
  | { type: "log"; line: string }
  | { type: "done" }
  | { type: "aborted" };

const reduceJob = (state: JobState, ev: JobEvent): JobState => {
  switch (ev.type) {
    case "started":
      return { status: "running", output: "", runs: state.runs + 1 };
    case "chunk":
      return { ...state, output: state.output + ev.text };
    case "log":
      // Transient event: subscribers receive it, snapshot reference stays unchanged.
      return state;
    case "done":
      return { ...state, status: "idle" };
    case "aborted":
      return { ...state, status: "aborted" };
  }
};

const initialJob: JobState = { status: "idle", output: "", runs: 0 };

test("emit updates snapshot atomically before notifying subscribers and preserves ref on transient events", async () => {
  const proc = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit }) => {
      emit({ type: "started", input });
      emit({ type: "log", line: "debug-1" });
      emit({ type: "chunk", text: `ok:${input}` });
      emit({ type: "done" });
    },
  );

  const observed: { ev: JobEvent; snap: JobState }[] = [];
  let refBeforeLog: JobState | undefined;
  let refAfterLog: JobState | undefined;

  const unsub = proc.subscribe((ev) => {
    const snap = proc.snapshot();
    observed.push({ ev, snap });
    if (ev.type === "started") refBeforeLog = snap;
    if (ev.type === "log") refAfterLog = snap;
  });

  await proc.send("lint");
  unsub();

  assert.equal(observed.length, 4);
  assert.equal(observed[0]!.snap.status, "running");
  assert.equal(observed[2]!.snap.output, "ok:lint");
  assert.equal(observed[3]!.snap.status, "idle");
  assert.equal(Object.is(refBeforeLog, refAfterLog), true);

  // Pure reducer replay produces the identical final state.
  const replayed = observed.map((o) => o.ev).reduce(reduceJob, initialJob);
  assert.deepEqual(replayed, proc.snapshot());
});

test("subscriber isolation: throwing or unsubscribing listener never breaks the run or skips siblings", async () => {
  const proc = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit }) => {
      emit({ type: "started", input });
      emit({ type: "done" });
    },
  );

  const seenByA: string[] = [];
  const seenByC: string[] = [];

  let unsubA: (() => void) | undefined;
  unsubA = proc.subscribe((ev) => {
    seenByA.push(ev.type);
    unsubA?.();
  });

  proc.subscribe(() => {
    throw new Error("boom inside subscriber");
  });

  proc.subscribe((ev) => {
    seenByC.push(ev.type);
  });

  await proc.send("check");

  assert.deepEqual(seenByA, ["started"]);
  assert.deepEqual(seenByC, ["started", "done"]);
  assert.equal(proc.snapshot().status, "idle");
});

test("createProcess is single-flight by default and rejects overlapping sends", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });

  const proc = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit }) => {
      emit({ type: "started", input });
      await gate;
      emit({ type: "done" });
    },
  );

  const first = proc.send("one");
  await assert.rejects(() => proc.send("two"), /already running/i);

  release();
  await first;
  assert.equal(proc.snapshot().runs, 1);
});

test("per-turn AbortSignal stops only the current run and leaves the process reusable", async () => {
  const proc = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit, signal }) => {
      emit({ type: "started", input });
      if (input === "hang") {
        await new Promise<void>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              emit({ type: "aborted" });
              reject(signal.reason);
            },
            { once: true },
          );
        });
      }
      emit({ type: "chunk", text: input });
      emit({ type: "done" });
    },
  );

  const turnAc = new AbortController();
  const hung = proc.send("hang", { signal: turnAc.signal });
  setTimeout(() => turnAc.abort(new DOMException("stop", "AbortError")), 10);

  await assert.rejects(hung, /stop/);
  assert.equal(proc.snapshot().status, "aborted");

  // Process is still alive for subsequent turns.
  await proc.send("recover");
  assert.deepEqual(proc.snapshot(), {
    status: "idle",
    output: "recover",
    runs: 2,
  });

  // Pre-aborted signal rejects without invoking run.
  const preAborted = new AbortController();
  preAborted.abort(new Error("already aborted"));
  await assert.rejects(
    () => proc.send("nope", { signal: preAborted.signal }),
    /already aborted/,
  );
  assert.equal(proc.snapshot().runs, 2);
});

test("await using ([Symbol.asyncDispose]) aborts in-flight work, awaits cleanup, is idempotent, and closes process", async () => {
  let cleanupFinished = false;
  let capturedProc:
    | ReturnType<typeof createProcess<JobState, JobEvent, string>>
    | undefined;
  let inFlightSend: Promise<void> | undefined;

  {
    await using proc = createProcess<JobState, JobEvent, string>(
      initialJob,
      reduceJob,
      async (input, { emit, signal }) => {
        emit({ type: "started", input });
        try {
          await new Promise<void>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        } finally {
          await new Promise((r) => setTimeout(r, 15));
          emit({ type: "aborted" });
          cleanupFinished = true;
        }
      },
    );
    capturedProc = proc;
    inFlightSend = proc.send("long-job");
    // Leaving the `await using` block triggers `[Symbol.asyncDispose]()`.
  }

  assert.equal(cleanupFinished, true);
  assert.equal(capturedProc!.snapshot().status, "aborted");
  await assert.rejects(inFlightSend!, /disposed/i);

  // Calling dispose again is a no-op, and future sends reject.
  await capturedProc![Symbol.asyncDispose]!();
  await assert.rejects(() => capturedProc!.send("after"), /disposed/i);
});

test("queued() serializes overlapping sends in FIFO order, honors mid-queue abort, and drains on dispose", async () => {
  const order: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((r) => {
    releaseFirst = r;
  });

  const base = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit, signal }) => {
      order.push(`start:${input}`);
      emit({ type: "started", input });
      if (input === "first") {
        await firstGate;
      } else if (input === "block") {
        await new Promise<void>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      }
      order.push(`end:${input}`);
      emit({ type: "done" });
    },
  );

  const proc = queued(base);
  const p1 = proc.send("first");
  const cancelMid = new AbortController();
  const p2 = proc.send("skipped", { signal: cancelMid.signal });
  const p3 = proc.send("third");

  // Cancel p2 while it is still sitting in the queue behind p1.
  cancelMid.abort(new Error("cancelled in queue"));
  await assert.rejects(p2, /cancelled in queue/);

  releaseFirst();
  await Promise.all([p1, p3]);
  assert.deepEqual(order, [
    "start:first",
    "end:first",
    "start:third",
    "end:third",
  ]);

  // Disposing rejects both the active run and waiting queue items cleanly.
  const pBlock = proc.send("block");
  const pWaiting = proc.send("never-runs");
  await proc[Symbol.asyncDispose]!();
  await assert.rejects(pBlock, /disposed/i);
  await assert.rejects(pWaiting, /disposed/i);
  await assert.rejects(() => proc.send("after-dispose"), /disposed/i);
});

test("mapState() projects snapshot with Object.is memoization and forwards lifecycle", async () => {
  const base = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit }) => {
      emit({ type: "started", input });
      emit({ type: "log", line: "noop" });
      emit({ type: "done" });
    },
  );

  let projections = 0;
  const summary = mapState(base, (s) => {
    projections++;
    return { status: s.status, runs: s.runs };
  });

  const s1 = summary.snapshot();
  const s2 = summary.snapshot();
  assert.equal(Object.is(s1, s2), true);
  assert.equal(projections, 1);

  await summary.send("go");
  assert.deepEqual(summary.snapshot(), { status: "idle", runs: 1 });
  assert.equal(projections, 2);

  await summary[Symbol.asyncDispose]!();
  await assert.rejects(() => base.send("after"), /disposed/i);
});

test("events() bridges hot subscribe() to a pull AsyncIterable and cleans up on break or signal", async () => {
  const proc = createProcess<JobState, JobEvent, string>(
    initialJob,
    reduceJob,
    async (input, { emit }) => {
      emit({ type: "started", input });
      emit({ type: "chunk", text: "a" });
      emit({ type: "chunk", text: "b" });
      emit({ type: "done" });
    },
  );

  // Stop via `break`
  const collected: string[] = [];
  const iterTask = (async () => {
    for await (const ev of events(proc)) {
      collected.push(ev.type);
      if (ev.type === "done") break;
    }
  })();

  await proc.send("run-1");
  await iterTask;
  assert.deepEqual(collected, ["started", "chunk", "chunk", "done"]);

  // Stop via AbortSignal while idle
  const ac = new AbortController();
  const signalCollected: string[] = [];
  const signalTask = (async () => {
    for await (const ev of events(proc, { signal: ac.signal })) {
      signalCollected.push(ev.type);
    }
  })();

  await proc.send("run-2");
  ac.abort();
  await signalTask;
  assert.deepEqual(signalCollected, ["started", "chunk", "chunk", "done"]);
});
