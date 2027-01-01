import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isEnd,
  isNative,
  isReasoning,
  isText,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type ReasoningPart,
} from "@ai-patterns/conversation";
import {
  isRevertable,
  isTransientError,
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "./resilience.ts";

const stopEnd: End = {
  type: "end",
  reason: "stop",
  usage: { input: 10, output: 5 },
};

test("pipe composes endomorphic decorators left-to-right", () => {
  const res = pipe(
    2,
    (n) => n + 3,
    (n) => n * 4,
  );
  assert.equal(res, 20);
});

test("retryTransient retries pre-stream 429/5xx errors and never retries after yielding or abort", async () => {
  assert.equal(isTransientError({ status: 429 }), true);
  assert.equal(isTransientError({ statusCode: 503 }), true);
  assert.equal(isTransientError(new Error("RESOURCE_EXHAUSTED")), true);
  assert.equal(isTransientError({ status: 400, message: "bad request" }), false);

  let attempts = 0;
  const retries: number[] = [];
  const flaky: Provider<AnyMessage, Part> = async function* () {
    attempts++;
    if (attempts <= 2) {
      throw Object.assign(new Error("rate_limit"), { status: 429 });
    }
    yield textPart("ok");
    yield stopEnd;
  };

  const wrapped = retryTransient({
    maxRetries: 2,
    baseDelayMs: 1,
    onRetry: ({ attempt }) => retries.push(attempt),
  })(flaky);
  assert.equal(await text(wrapped({ messages: [] })), "ok");
  assert.deepEqual(retries, [1, 2]);

  // Mid-stream failure after yielding is never retried
  let midAttempts = 0;
  const midStreamFail: Provider<AnyMessage, Part> = async function* () {
    midAttempts++;
    yield textPart("partial");
    throw Object.assign(new Error("503"), { status: 503 });
  };
  await assert.rejects(
    async () => {
      for await (const _ of retryTransient({ maxRetries: 2, baseDelayMs: 1 })(midStreamFail)({ messages: [] })) {
        // consume
      }
    },
    /503/,
  );
  assert.equal(midAttempts, 1);
});

test("retryEmpty streams reasoning live, discards buffered native/whitespace on empty retry, and bills onDiscard", async () => {
  let attempts = 0;
  const discarded: End[] = [];
  const retries: number[] = [];
  const reasoning1: ReasoningPart = { type: "reasoning", text: "thinking 1" };
  const native1: NativePart = { type: "native", provider: "anthropic", value: { sig: "bad" } };
  const reasoning2: ReasoningPart = { type: "reasoning", text: "thinking 2" };
  const native2: NativePart = { type: "native", provider: "anthropic", value: { sig: "good" } };

  const flaky: Provider<AnyMessage, Part> = async function* () {
    attempts++;
    if (attempts === 1) {
      yield reasoning1;
      yield native1;
      yield textPart("   \n");
      yield stopEnd;
      return;
    }
    yield reasoning2;
    yield native2;
    yield textPart("real answer");
    yield stopEnd;
  };

  const wrapped = retryEmpty({
    maxRetries: 2,
    onDiscard: (e) => discarded.push(e),
    onRetry: ({ attempt }) => retries.push(attempt),
  })(flaky);

  const chunks: (Part | End)[] = [];
  for await (const c of wrapped({ messages: [] })) chunks.push(c);

  assert.equal(attempts, 2);
  assert.deepEqual(retries, [1]);
  assert.equal(discarded.length, 1);
  // Both reasoning chunks streamed live, but native1 from discarded attempt was dropped
  assert.deepEqual(
    chunks.filter(isReasoning).map((r) => r.text),
    ["thinking 1", "thinking 2"],
  );
  assert.deepEqual(
    chunks.filter(isNative).map((n) => n.value),
    [{ sig: "good" }],
  );
  assert.equal(chunks.filter(isText).map((t) => t.text).join(""), "real answer");
  assert.equal(chunks.filter(isEnd).length, 1);
});

test("isRevertable excludes prohibited_content and context-length 400s; withRollback recovers once", async () => {
  assert.equal(isRevertable({ status: 400, message: "invalid_request_error: bad tool_result" }), true);
  assert.equal(isRevertable(new TypeError("invalid message shape")), true);
  assert.equal(isRevertable({ status: 400, message: "PROHIBITED_CONTENT" }), false);
  assert.equal(isRevertable({ status: 400, message: "prompt is too long: 210000 tokens > 200000 maximum" }), false);
  assert.equal(isRevertable({ status: 400, message: "context_length_exceeded" }), false);
  assert.equal(isRevertable({ status: 429, message: "rate limit" }), false);

  const badHistory = [user(textPart("corrupt"))];
  const goodHistory = [user(textPart("clean"))];
  let accepted = 0;
  let rollbacks = 0;
  const seen: AnyMessage[][] = [];

  const api: Provider<AnyMessage, Part> = async function* ({ messages }) {
    seen.push([...messages]);
    if (seen.length === 1) {
      throw Object.assign(new Error("invalid_request_error"), { status: 400 });
    }
    yield textPart("recovered");
    yield stopEnd;
  };

  const wrapped = withRollback({
    accept: () => {
      accepted++;
    },
    rollback: () => {
      rollbacks++;
      return goodHistory;
    },
  })(api);

  assert.equal(await text(wrapped({ messages: badHistory })), "recovered");
  assert.equal(rollbacks, 1);
  assert.equal(accepted, 1);
  assert.deepEqual(seen, [badHistory, goodHistory]);
});

test("withRollback skips rollback when request.signal is already aborted", async () => {
  const ac = new AbortController();
  let rollbacks = 0;
  let attempts = 0;
  const api: Provider<AnyMessage, Part> = async function* ({ signal }) {
    attempts++;
    ac.abort(new Error("timed out after 400"));
    signal?.throwIfAborted();
    yield stopEnd;
  };

  const wrapped = withRollback({
    accept: () => {},
    rollback: () => {
      rollbacks++;
      return [];
    },
  })(api);

  await assert.rejects(
    async () => {
      for await (const _ of wrapped({ messages: [user(textPart("hi"))], signal: ac.signal })) {
        // consume
      }
    },
    /timed out after 400/,
  );
  assert.equal(attempts, 1);
  assert.equal(rollbacks, 0);
});
