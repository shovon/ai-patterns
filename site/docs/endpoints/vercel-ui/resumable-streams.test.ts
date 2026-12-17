// Runnable examples embedded in `site/docs/endpoints/vercel-ui/index.md`.

import assert from "node:assert/strict";
import test from "node:test";
import { textPart, type End } from "@ai-patterns/conversation";

// #region bare-provider
import type {
  Part,
  PortableMessage,
  Provider,
} from "@ai-patterns/conversation";
import {
  decode,
  encodeChunks,
  sse,
  UI_MESSAGE_STREAM_HEADERS,
  type UIMessageChunk,
} from "@ai-patterns/endpoint-vercel-ui";

type ChunkBuffer = {
  create: (runId: string) => void;
  has: (runId: string) => boolean;
  append: (runId: string, chunk: UIMessageChunk) => void;
  finish: (runId: string) => void;
  readFrom: (
    runId: string,
    startIndex: number,
    signal?: AbortSignal,
  ) => AsyncIterable<UIMessageChunk>;
};

// In-memory reference buffer. On multi-instance or serverless hosts, swap this
// for Redis Streams (`XADD` / `XREAD`) or a database table keyed by `(runId, idx)`.
const memoryChunkBuffer = (): ChunkBuffer => {
  type Entry = {
    chunks: UIMessageChunk[];
    done: boolean;
    waiters: Set<() => void>;
  };
  const runs = new Map<string, Entry>();
  const wake = (entry: Entry) => {
    for (const notify of entry.waiters) notify();
    entry.waiters.clear();
  };

  return {
    create(runId) {
      runs.set(runId, { chunks: [], done: false, waiters: new Set() });
    },
    has: (runId) => runs.has(runId),
    append(runId, chunk) {
      const entry = runs.get(runId);
      if (!entry) return;
      entry.chunks.push(chunk);
      wake(entry);
    },
    finish(runId) {
      const entry = runs.get(runId);
      if (!entry) return;
      entry.done = true;
      wake(entry);
    },
    async *readFrom(runId, startIndex, signal) {
      const entry = runs.get(runId);
      if (!entry) return;
      let cursor = Math.max(0, startIndex);

      while (!signal?.aborted) {
        while (cursor < entry.chunks.length) {
          yield entry.chunks[cursor++]!;
          if (signal?.aborted) return;
        }
        if (entry.done) return;

        await new Promise<void>((resolve) => {
          const onWake = () => {
            signal?.removeEventListener("abort", onWake);
            entry.waiters.delete(onWake);
            resolve();
          };
          entry.waiters.add(onWake);
          signal?.addEventListener("abort", onWake, { once: true });
        });
      }
    },
  };
};

// Decouple a bare Provider from the HTTP lifecycle so `WorkflowChatTransport`
// can reconnect via `GET /:runId/stream?startIndex=N` after disconnects.
const resumableRoutes = <Out extends Part>(
  provider: Provider<PortableMessage, Out>,
  buffer: ChunkBuffer,
  nextId: () => string = () => crypto.randomUUID(),
) => {
  const streamFrom = (
    runId: string,
    startIndex: number,
    reqSignal: AbortSignal,
    headers: Record<string, string>,
  ): Response => {
    const readerAc = new AbortController();
    const signal = AbortSignal.any([reqSignal, readerAc.signal]);
    return new Response(
      sse(buffer.readFrom(runId, startIndex, signal), {
        // Wake the suspended reader immediately on tab close without aborting the run.
        onCancel: () => readerAc.abort(),
      }),
      { headers },
    );
  };

  return {
    // POST /api/chat — starts background producer, returns stream + x-workflow-run-id.
    async post(req: Request): Promise<Response> {
      const { request } = decode(await req.json());
      const runId = nextId();
      buffer.create(runId);

      // Run `encodeChunks()` inside the background producer (not per HTTP response)
      // so chunk indices 0, 1, 2, ... stay identical across reconnects.
      void (async () => {
        try {
          for await (const chunk of encodeChunks(provider(request))) {
            buffer.append(runId, chunk);
          }
        } catch (error) {
          buffer.append(runId, {
            type: "error",
            errorText: error instanceof Error ? error.message : String(error),
          });
        } finally {
          buffer.finish(runId);
        }
      })();

      return streamFrom(runId, 0, req.signal, {
        ...UI_MESSAGE_STREAM_HEADERS,
        "x-workflow-run-id": runId,
      });
    },

    // GET /api/chat/:runId/stream?startIndex=N — reconnects from chunk index N.
    get(req: Request, runId: string): Response {
      if (!buffer.has(runId)) {
        return new Response("Run not found", { status: 404 });
      }
      const raw = new URL(req.url).searchParams.get("startIndex") ?? "0";
      const startIndex = Number.isFinite(Number(raw)) ? Number(raw) : 0;

      return streamFrom(runId, startIndex, req.signal, UI_MESSAGE_STREAM_HEADERS);
    },
  };
};
// #endregion bare-provider

// #region process-runner
import { createProcess, type Process } from "@ai-patterns/process";

type StreamState = {
  readonly chunks: readonly UIMessageChunk[];
  readonly done: boolean;
};

type StreamEvent =
  | { readonly type: "chunk"; readonly chunk: UIMessageChunk }
  | { readonly type: "done" };

type StreamProcess = Process<
  StreamState,
  StreamEvent,
  Parameters<Provider<PortableMessage, Part>>[0]
>;

// Single-server variant backed by `@ai-patterns/process`: holds buffered chunks
// in `State`, tails live chunks via `subscribe()`, and exposes explicit `/stop`.
const processResumableRoutes = <Out extends Part>(
  provider: Provider<PortableMessage, Out>,
  nextId: () => string = () => crypto.randomUUID(),
) => {
  const runs = new Map<string, StreamProcess>();

  const readProcessFrom = async function* (
    proc: StreamProcess,
    startIndex: number,
    signal?: AbortSignal,
  ): AsyncIterable<UIMessageChunk> {
    let cursor = Math.max(0, startIndex);
    let wake: (() => void) | undefined;
    const notify = () => {
      const fn = wake;
      wake = undefined;
      fn?.();
    };

    // Subscribe before reading `snapshot()` so no chunk is lost in between.
    const unsub = proc.subscribe(notify);
    signal?.addEventListener("abort", notify, { once: true });
    try {
      while (!signal?.aborted) {
        const { chunks, done } = proc.snapshot();
        if (cursor < chunks.length) {
          yield chunks[cursor++]!;
          continue;
        }
        if (done) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      unsub();
      signal?.removeEventListener("abort", notify);
    }
  };

  const streamProcessFrom = (
    proc: StreamProcess,
    startIndex: number,
    reqSignal: AbortSignal,
    headers: Record<string, string>,
  ): Response => {
    const readerAc = new AbortController();
    const signal = AbortSignal.any([reqSignal, readerAc.signal]);
    return new Response(
      sse(readProcessFrom(proc, startIndex, signal), {
        onCancel: () => readerAc.abort(),
      }),
      { headers },
    );
  };

  return {
    // POST /api/chat
    async post(req: Request): Promise<Response> {
      const { request } = decode(await req.json());
      const runId = nextId();

      const proc: StreamProcess = createProcess<
        StreamState,
        StreamEvent,
        Parameters<Provider<PortableMessage, Out>>[0]
      >(
        { chunks: [], done: false },
        (state, ev) =>
          ev.type === "chunk"
            ? { ...state, chunks: [...state.chunks, ev.chunk] }
            : { ...state, done: true },
        async (input, { emit, signal }) => {
          try {
            for await (const chunk of encodeChunks(
              provider({ ...input, signal }),
            )) {
              emit({ type: "chunk", chunk });
            }
          } catch (error) {
            if (!signal.aborted) {
              emit({
                type: "chunk",
                chunk: {
                  type: "error",
                  errorText:
                    error instanceof Error ? error.message : String(error),
                },
              });
            }
          } finally {
            emit({ type: "done" });
          }
        },
      );

      runs.set(runId, proc);
      // Fire-and-forget: closing the POST tab must not cancel `proc`.
      void proc.send(request).catch(() => {});

      return streamProcessFrom(proc, 0, req.signal, {
        ...UI_MESSAGE_STREAM_HEADERS,
        "x-workflow-run-id": runId,
      });
    },

    // GET /api/chat/:runId/stream?startIndex=N
    get(req: Request, runId: string): Response {
      const proc = runs.get(runId);
      if (!proc) return new Response("Run not found", { status: 404 });
      const raw = new URL(req.url).searchParams.get("startIndex") ?? "0";
      const startIndex = Number.isFinite(Number(raw)) ? Number(raw) : 0;

      return streamProcessFrom(
        proc,
        startIndex,
        req.signal,
        UI_MESSAGE_STREAM_HEADERS,
      );
    },

    // POST /api/chat/:runId/stop — explicit server-side cancellation.
    async stop(runId: string): Promise<Response> {
      const proc = runs.get(runId);
      if (!proc) return new Response("Run not found", { status: 404 });
      await proc[Symbol.asyncDispose]?.();
      return new Response(null, { status: 204 });
    },
  };
};
// #endregion process-runner

// ── Test helpers ────────────────────────────────────────────────────────────

const postChatRequest = (text: string) =>
  new Request("https://example.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "chat-1",
      messages: [
        { id: "m1", role: "user", parts: [{ type: "text", text }] },
      ],
    }),
  });

const readFirstNFrames = async (
  response: Response,
  count: number,
): Promise<UIMessageChunk[]> => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: UIMessageChunk[] = [];
  let pending = "";

  while (frames.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let boundary = pending.indexOf("\n\n");
    while (boundary !== -1 && frames.length < count) {
      const block = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      if (block.startsWith("data: ") && block !== "data: [DONE]") {
        frames.push(JSON.parse(block.slice(6)) as UIMessageChunk);
      }
      boundary = pending.indexOf("\n\n");
    }
  }
  await reader.cancel();
  return frames;
};

const readAllFrames = async (
  response: Response,
): Promise<{ frames: UIMessageChunk[]; sawDone: boolean }> => {
  const body = await response.text();
  const frames: UIMessageChunk[] = [];
  let sawDone = false;
  for (const block of body.split("\n\n")) {
    if (!block.startsWith("data: ")) continue;
    const payload = block.slice(6);
    if (payload === "[DONE]") {
      sawDone = true;
    } else {
      frames.push(JSON.parse(payload) as UIMessageChunk);
    }
  }
  return { frames, sawDone };
};

const controlledProvider = () => {
  let releaseSecondHalf!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseSecondHalf = resolve;
  });
  let aborted = false;
  let completed = false;

  const provider: Provider<PortableMessage, Part> = async function* (req) {
    yield textPart("Hello ");
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        aborted = true;
        resolve();
      };
      if (req.signal?.aborted) {
        onAbort();
        return;
      }
      req.signal?.addEventListener("abort", onAbort, { once: true });
      void gate.then(() => {
        req.signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    if (req.signal?.aborted) return;
    yield textPart("world!");
    yield { type: "end", reason: "stop" } satisfies End;
    completed = true;
  };

  return {
    provider,
    release: () => releaseSecondHalf(),
    wasAborted: () => aborted,
    isCompleted: () => completed,
  };
};

// ── Tests ───────────────────────────────────────────────────────────────────

test("bare Provider: mid-stream disconnect preserves background run and GET ?startIndex=N resumes cleanly", async () => {
  // Capture baseline chunks from an uninterrupted run for exact comparison.
  const baseline = controlledProvider();
  baseline.release();
  const expected: UIMessageChunk[] = [];
  for await (const chunk of encodeChunks(
    baseline.provider({ messages: [] }),
  )) {
    expected.push(chunk);
  }

  const run = controlledProvider();
  const routes = resumableRoutes(
    run.provider,
    memoryChunkBuffer(),
    () => "run-1",
  );

  const postRes = await routes.post(postChatRequest("Hi"));
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get("x-vercel-ai-ui-message-stream"), "v1");
  assert.equal(postRes.headers.get("x-workflow-run-id"), "run-1");

  // Client reads 3 chunks (start, start-step, text-start) then drops connection.
  const firstPart = await readFirstNFrames(postRes, 3);
  assert.equal(firstPart.length, 3);

  // Release remaining chunks while no client is attached.
  run.release();

  // Reconnect from startIndex=3 and read to [DONE].
  const getRes = routes.get(
    new Request("https://example.test/api/chat/run-1/stream?startIndex=3"),
    "run-1",
  );
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("x-vercel-ai-ui-message-stream"), "v1");

  const { frames: rest, sawDone } = await readAllFrames(getRes);
  assert.equal(sawDone, true);
  assert.equal(run.wasAborted(), false);
  assert.equal(run.isCompleted(), true);

  // Reconnecting after completion with startIndex=0 replays the entire stream.
  const replayRes = routes.get(
    new Request("https://example.test/api/chat/run-1/stream?startIndex=0"),
    "run-1",
  );
  const replayed = await readAllFrames(replayRes);
  assert.equal(replayed.sawDone, true);

  // Stitching POST chunks + reconnected GET chunks matches the full replayed stream
  // (exact indices, zero gaps, zero duplicates) and matches baseline chunk sequence.
  const stitched = [...firstPart, ...rest];
  assert.deepEqual(stitched, replayed.frames);
  assert.deepEqual(
    stitched.map((f) => f.type),
    expected.map((f) => f.type),
  );
  const fullText = stitched
    .filter((f) => f.type === "text-delta")
    .map((f) => f.delta)
    .join("");
  assert.equal(fullText, "Hello world!");

  // Unknown runId returns 404.
  assert.equal(
    routes.get(
      new Request("https://example.test/api/chat/missing/stream"),
      "missing",
    ).status,
    404,
  );
});

test("bare Provider: mid-stream error is buffered and terminates reconnecting clients with [DONE]", async () => {
  const failing: Provider<PortableMessage, Part> = async function* () {
    yield textPart("partial ");
    throw new Error("upstream 503");
  };
  const routes = resumableRoutes(failing, memoryChunkBuffer(), () => "run-err");

  const postRes = await routes.post(postChatRequest("Hi"));
  const { frames, sawDone } = await readAllFrames(postRes);
  assert.equal(sawDone, true);
  assert.ok(
    frames.some((f) => f.type === "error" && f.errorText === "upstream 503"),
  );

  // Reconnecting later also receives the error chunk and closes cleanly.
  const getRes = routes.get(
    new Request("https://example.test/api/chat/run-err/stream?startIndex=0"),
    "run-err",
  );
  const replayed = await readAllFrames(getRes);
  assert.equal(replayed.sawDone, true);
  assert.deepEqual(replayed.frames, frames);
});

test("@ai-patterns/process: live tailing reconnect and explicit /stop cancellation", async () => {
  const run = controlledProvider();
  const routes = processResumableRoutes(run.provider, () => "proc-1");

  const postRes = await routes.post(postChatRequest("Hi"));
  assert.equal(postRes.headers.get("x-workflow-run-id"), "proc-1");

  // Drop POST after 2 chunks while provider is still blocked on `gate`.
  const firstPart = await readFirstNFrames(postRes, 2);
  assert.equal(firstPart.length, 2);
  assert.equal(run.wasAborted(), false);

  // Reconnect BEFORE releasing `gate` so GET must both replay buffered chunks
  // and tail newly emitted live chunks.
  const getRes = routes.get(
    new Request("https://example.test/api/chat/proc-1/stream?startIndex=2"),
    "proc-1",
  );
  const tailPromise = readAllFrames(getRes);
  run.release();

  const { frames: rest, sawDone } = await tailPromise;
  assert.equal(sawDone, true);
  assert.equal(run.isCompleted(), true);
  const fullText = [...firstPart, ...rest]
    .filter((f) => f.type === "text-delta")
    .map((f) => f.delta)
    .join("");
  assert.equal(fullText, "Hello world!");

  // Second run: test explicit server-side /stop cancellation.
  const cancellable = controlledProvider();
  const stopRoutes = processResumableRoutes(
    cancellable.provider,
    () => "proc-stop",
  );
  const started = await stopRoutes.post(postChatRequest("Cancel me"));
  const partial = await readFirstNFrames(started, 2);
  assert.equal(partial.length, 2);
  assert.equal(cancellable.wasAborted(), false);

  // Explicit /stop aborts the provider's AbortSignal and finishes the process.
  const stopRes = await stopRoutes.stop("proc-stop");
  assert.equal(stopRes.status, 204);
  assert.equal(cancellable.wasAborted(), true);

  const afterStop = stopRoutes.get(
    new Request("https://example.test/api/chat/proc-stop/stream?startIndex=2"),
    "proc-stop",
  );
  const closed = await readAllFrames(afterStop);
  assert.equal(closed.sawDone, true);
});
