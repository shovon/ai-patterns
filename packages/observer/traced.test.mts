// Every provider here is a stand-in: a function that yields the chunks it is
// given, or throws. So each test is about what `see` is handed and what a
// reader is shown, never about what a model says.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collect,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
  type Takes,
} from "@ai-patterns/conversation";
import type {
  AnthropicOut,
  AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { traced, type Seen } from "./observer.ts";

// ── Stand-ins ───────────────────────────────────────────────────────────────

type Model = Provider<AnyMessage, Part>;
type Asked = Request<AnyMessage>;
type Chunk = Part | End;

const stop: End = { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
const question: Asked = {
  messages: [user(textPart("What is the capital of Peru?"))],
};

/** A provider that yields `chunks`, and then throws `fails` if there is one. */
const gives = (chunks: readonly Chunk[], fails?: Error): Model =>
  async function* () {
    yield* chunks;
    if (fails !== undefined) throw fails;
  };
const answer = [textPart("It "), textPart("is Lima."), stop];

/** Everything a reader of `provider` is shown: its chunks, and what it threw. */
const shown = async (provider: Model, leaveAfter = Infinity) => {
  const chunks: Chunk[] = [];
  try {
    for await (const chunk of provider(question)) {
      chunks.push(chunk);
      if (chunks.length >= leaveAfter) break;
    }
    return { chunks };
  } catch (error) {
    return { chunks, threw: error };
  }
};

/** A `see` that keeps what it is handed. */
const keeping = () => {
  const seen: Seen<Asked, Part>[] = [];
  return { seen, see: (one: Seen<Asked, Part>) => void seen.push(one) };
};

// ── What is read is as it was ───────────────────────────────────────────────

test("what is read is what the provider gives, chunk for chunk", async () => {
  const model = gives(answer);

  assert.deepEqual(await shown(traced(model, () => {})), await shown(model));
});

test("the provider is asked with the request as it was given", async () => {
  let asked: Asked | undefined;
  const model: Model = (request) => ((asked = request), gives(answer)(request));

  await shown(traced(model, () => {}));

  assert.equal(asked, question);
});

test("a failure reaches the reader as it was thrown", async () => {
  const dropped = new Error("the line dropped");
  const model = gives([textPart("It is")], dropped);

  const read = await shown(traced(model, () => {}));

  assert.deepEqual(read.chunks, [textPart("It is")]);
  assert.equal(read.threw, dropped);
});

// ── What is seen ────────────────────────────────────────────────────────────

test("a run read to its end is seen whole: asked, each chunk, finished", async () => {
  const { seen, see } = keeping();

  await shown(traced(gives(answer), see));

  assert.deepEqual(seen, [
    { type: "asked", request: question },
    { type: "chunk", chunk: textPart("It ") },
    { type: "chunk", chunk: textPart("is Lima.") },
    { type: "chunk", chunk: stop },
    { type: "finished" },
  ]);
  assert.equal((seen[0] as { request: Asked }).request, question);
});

test("a run that fails is seen to fail, with what was thrown", async () => {
  const dropped = new Error("the line dropped");
  const { seen, see } = keeping();

  await shown(traced(gives([textPart("It is")], dropped), see));

  assert.deepEqual(seen.map((one) => one.type), ["asked", "chunk", "failed"]);
  assert.equal((seen.at(-1) as { error: unknown }).error, dropped);
});

test("a reader that leaves early is seen to leave", async () => {
  const { seen, see } = keeping();

  await shown(traced(gives(answer), see), 1);

  assert.deepEqual(seen, [
    { type: "asked", request: question },
    { type: "chunk", chunk: textPart("It ") },
    { type: "left" },
  ]);
});

test("a chunk is seen before the reader is shown it", async () => {
  const order: string[] = [];
  const see = (one: Seen<Asked, Part>) => void order.push(`seen: ${one.type}`);

  for await (const chunk of traced(gives([textPart("Lima"), stop]), see)(question))
    order.push(`shown: ${chunk.type}`);

  assert.deepEqual(order, [
    "seen: asked",
    "seen: chunk",
    "shown: text",
    "seen: chunk",
    "shown: end",
    "seen: finished",
  ]);
});

test("nothing is seen until the stream is read", async () => {
  const { seen, see } = keeping();

  const stream = traced(gives(answer), see)(question);
  assert.equal(seen.length, 0);

  await stream[Symbol.asyncIterator]().next();
  assert.deepEqual(seen.map((one) => one.type), ["asked", "chunk"]);
});

// ── What holds ──────────────────────────────────────────────────────────────

test("every run that is asked ends once, and its end is the last thing seen", async () => {
  const ends = ["finished", "failed", "left"];
  const runs: [Model, number?][] = [
    [gives(answer)],
    [gives([])],
    [gives([], new Error("down"))],
    [gives([textPart("It is")], new Error("the line dropped"))],
    [gives(answer), 1],
    [gives(answer), 3],
  ];

  for (const [model, leaveAfter] of runs) {
    const { seen, see } = keeping();
    await shown(traced(model, see), leaveAfter);
    const kinds = seen.map((one) => one.type);

    assert.equal(kinds[0], "asked");
    assert.equal(kinds.filter((kind) => kind === "asked").length, 1);
    assert.equal(kinds.filter((kind) => ends.includes(kind)).length, 1);
    assert.ok(ends.includes(kinds.at(-1)!));
  }
});

test("tracing twice sees the same thing twice, and changes nothing", async () => {
  const inner = keeping();
  const outer = keeping();
  const model = gives(answer);

  const read = await shown(traced(traced(model, inner.see), outer.see));

  assert.deepEqual(read, await shown(model));
  assert.deepEqual(inner.seen, outer.seen);
});

// ── Any provider ────────────────────────────────────────────────────────────

// Against Anthropic's provider, which is named here for its types alone.
void ((claude: Takes<AnthropicRequest, AnthropicOut>) => {
  const watched = traced(claude, (seen) => {
    // What is seen is typed as the provider's own request and parts.
    if (seen.type === "asked")
      seen.request.settings.model satisfies string;
    if (seen.type === "chunk") seen.chunk satisfies AnthropicOut | End;
  });
  watched satisfies Takes<AnthropicRequest, AnthropicOut>;

  return watched({
    messages: [],
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});

// Typed Ends flow through `traced` into both `see` and `collect()` (#143).
void (async (
  claude: ReturnType<typeof import("@ai-patterns/provider-anthropic").anthropic>,
) => {
  const watched = traced(claude, (seen) => {
    if (seen.type === "chunk" && seen.chunk.type === "end") {
      const reqId: string | null | undefined = seen.chunk.details?.anthropic?.request_id;
      void reqId;
    }
  });
  const [turn] = await collect(
    watched({
      messages: [],
      settings: { model: "claude-opus-5-5", max_tokens: 1024 },
    }),
  );
  if (turn?.from === "model") {
    const stopSeq: string | null | undefined = turn.details?.anthropic?.stop_sequence;
    void stopSeq;
  }
});
