// Every provider here is a stand-in: a function that yields the chunks it is
// given, or throws. So each test is about what a reader of a fallback is
// shown, never about what a model says.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collect,
  text,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Takes,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  cleaned as forClaude,
  type AnthropicOut,
  type AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import { cleaned as forGpt, type OpenAIOut, type OpenAIRequest } from "@ai-patterns/provider-openai";
import { fallback, unlessRefused } from "./fallback.ts";

// ── Stand-ins ───────────────────────────────────────────────────────────────

type Model = Provider<AnyMessage, Part>;
type Chunk = Part | End;

const stop: End = { type: "end", reason: "stop" };
const refusal: End = { type: "end", reason: "refusal" };
const question = { messages: [user(textPart("What is the capital of Peru?"))] };

/** A provider that yields `chunks`, and then throws `fails` if there is one. */
const gives = (chunks: readonly Chunk[], fails?: string): Model =>
  async function* () {
    yield* chunks;
    if (fails !== undefined) throw new Error(fails);
  };
const says = (words: string) => gives([textPart(words), stop]);
const down = (why = "overloaded") => gives([], why);

/** Everything a reader of `provider` is shown: its chunks, and what it threw. */
const shown = async (
  provider: Model,
  request: Parameters<Model>[0] = question,
) => {
  const chunks: Chunk[] = [];
  try {
    for await (const chunk of provider(request)) chunks.push(chunk);
    return { chunks };
  } catch (error) {
    return { chunks, threw: (error as Error).message };
  }
};

/** A provider that counts how often it is asked, and with what. */
const counted = (provider: Model) => {
  const asked: Parameters<Model>[0][] = [];
  const counting: Model = (request) => (asked.push(request), provider(request));
  return { provider: counting, asked };
};

// ── `fallback` ──────────────────────────────────────────────────────────────

test("a first that answers is read as it is, and the second is never asked", async () => {
  const first = gives([textPart("It "), textPart("is Lima."), stop]);
  const second = counted(says("It is Paris."));

  assert.deepEqual(
    await shown(fallback(first, second.provider)),
    await shown(first),
  );
  assert.equal(second.asked.length, 0);
});

test("a first that fails before it has said anything gives way to the second", async () => {
  const second = says("It is Lima.");

  assert.deepEqual(await shown(fallback(down(), second)), await shown(second));
  assert.equal(await text(fallback(down(), second)(question)), "It is Lima.");
});

test("the second is asked with the request the first was", async () => {
  const second = counted(says("It is Lima."));

  await shown(fallback(down(), second.provider));

  assert.equal(second.asked.length, 1);
  assert.equal(second.asked[0], question);
});

test("once something has been said, a failure is the reader's to see", async () => {
  const halfway = gives([textPart("It is")], "the line dropped");
  const second = counted(says("It is Lima."));

  assert.deepEqual(await shown(fallback(halfway, second.provider)), {
    chunks: [textPart("It is")],
    threw: "the line dropped",
  });
  assert.equal(second.asked.length, 0);
});

test("a request that was cancelled is not tried again", async () => {
  const cancelled = new AbortController();
  cancelled.abort();
  const second = counted(says("It is Lima."));

  assert.deepEqual(
    await shown(fallback(down(), second.provider), {
      ...question,
      signal: cancelled.signal,
    }),
    { chunks: [], threw: "overloaded" },
  );
  assert.equal(second.asked.length, 0);
});

test("a request cancelled while the first is at work is not tried again", async () => {
  const cancelling = new AbortController();
  const first: Model = async function* () {
    cancelling.abort();
    throw new Error("stopped");
  };
  const second = counted(says("It is Lima."));

  assert.deepEqual(
    await shown(fallback(first, second.provider), {
      ...question,
      signal: cancelling.signal,
    }),
    { chunks: [], threw: "stopped" },
  );
  assert.equal(second.asked.length, 0);
});

test("when both fail, the second's failure is the one that is thrown", async () => {
  assert.deepEqual(
    await shown(fallback(down("the first is down"), down("so is the second"))),
    { chunks: [], threw: "so is the second" },
  );
});

test("a first that ends having said nothing is an answer, and is kept", async () => {
  const silent = gives([]);
  const second = counted(says("It is Lima."));

  assert.deepEqual(await shown(fallback(silent, second.provider)), {
    chunks: [],
  });
  assert.equal(second.asked.length, 0);
});

// ── What holds of `fallback` ────────────────────────────────────────────────

// Each of three providers in each of the ways one can go: it answers, it
// fails at once, or it fails after it has said something.
const ways = (name: string): Model[] => [
  says(`${name} answers.`),
  down(`${name} is down`),
  gives([textPart(`${name} began`)], `${name} dropped the line`),
];

test("a provider that fails at once changes nothing, on either side of an answer", async () => {
  for (const one of ways("a")) {
    assert.deepEqual(await shown(fallback(down(), one)), await shown(one));
    // On the right it is asked only when `one` failed at once too, and then
    // its failure is the one that is seen.
    const alone = await shown(one);
    const either = await shown(fallback(one, down("the last is down")));
    if (alone.chunks.length === 0 && alone.threw !== undefined)
      assert.deepEqual(either, { chunks: [], threw: "the last is down" });
    else assert.deepEqual(either, alone);
  }
});

test("three fall back the same way however they are paired", async () => {
  for (const a of ways("a"))
    for (const b of ways("b"))
      for (const c of ways("c"))
        assert.deepEqual(
          await shown(fallback(fallback(a, b), c)),
          await shown(fallback(a, fallback(b, c))),
        );
});

test("a fallback is a provider, so a list of them folds into one", async () => {
  const any = [down(), down(), says("It is Lima.")].reduce(fallback);

  assert.equal(await text(any(question)), "It is Lima.");
});

// ── `unlessRefused` ─────────────────────────────────────────────────────────

const declines = gives([textPart("I cannot"), refusal]);

test("a first that does not decline is read as it is, chunk for chunk", async () => {
  const first = gives([textPart("It "), textPart("is Lima."), stop]);
  const second = counted(says("It is Paris."));

  assert.deepEqual(
    await shown(unlessRefused(first, second.provider)),
    await shown(first),
  );
  assert.deepEqual(
    await collect(unlessRefused(first, second.provider)(question)),
    await collect(first(question)),
  );
  assert.equal(second.asked.length, 0);
});

test("a first that declines gives way to the second, and nothing of it is shown", async () => {
  const second = counted(says("It is Lima."));

  assert.deepEqual(
    await shown(unlessRefused(declines, second.provider)),
    await shown(says("It is Lima.")),
  );
  assert.equal(second.asked[0], question);
});

test("nothing of the first is shown until it has ended", async () => {
  const order: string[] = [];
  const first: Model = async function* () {
    order.push("the first speaks");
    yield textPart("It is Lima.");
    order.push("the first ends");
    yield stop;
  };

  for await (const chunk of unlessRefused(first, declines)(question))
    order.push(`the reader is shown ${chunk.type}`);

  assert.deepEqual(order, [
    "the first speaks",
    "the first ends",
    "the reader is shown text",
    "the reader is shown end",
  ]);
});

test("only how the first ended counts: a turn that declined on the way does not", async () => {
  const call: ToolCall = { type: "tool_call", id: "a", name: "look_up", input: {} };
  // An agent's stream: a turn that declines, then a turn that answers.
  const recovered = gives([textPart("I cannot"), refusal, textPart("It is Lima."), stop]);
  // And one that ends on a tool's result, with no turn after it.
  const waiting = gives([call, stop, toolResult(call, [textPart("Lima")])]);
  const second = counted(says("It is Paris."));

  for (const first of [recovered, waiting])
    assert.deepEqual(
      await shown(unlessRefused(first, second.provider)),
      await shown(first),
    );
  assert.equal(second.asked.length, 0);
});

test("a stream with no end is passed on as it came", async () => {
  const cut = gives([textPart("It is")]);

  assert.deepEqual(await shown(unlessRefused(cut, declines)), await shown(cut));
});

test("a first that fails throws, with nothing shown, and the second is not asked", async () => {
  const halfway = gives([textPart("It is")], "the line dropped");
  const second = counted(says("It is Lima."));

  assert.deepEqual(await shown(unlessRefused(halfway, second.provider)), {
    chunks: [],
    threw: "the line dropped",
  });
  assert.equal(second.asked.length, 0);
});

test("the two go together: a first that fails or declines gives way", async () => {
  const second = says("It is Lima.");
  const careful = (first: Model) =>
    fallback(unlessRefused(first, second), second);

  for (const first of [down(), declines])
    assert.equal(await text(careful(first)(question)), "It is Lima.");
});

// ── Two that are not alike ──────────────────────────────────────────────────

// Two made-up providers that take different requests and give different
// parts: each asks for a field of its own, and says a part of its own kind.
type Red = { type: "red"; said: string };
type Blue = { type: "blue"; said: string };
type AskedRed = { settings: { red: { works: boolean } }; signal?: AbortSignal };
type AskedBlue = { settings: { blue: { words: string } } };

const red: Takes<AskedRed, Red> = async function* ({ settings }) {
  if (!settings.red.works) throw new Error("red is down");
  yield { type: "red", said: "red answers" };
  yield stop;
};
const blue: Takes<AskedBlue, Blue> = async function* ({ settings }) {
  yield { type: "blue", said: settings.blue.words };
  yield stop;
};
const refusing: Takes<AskedRed, Red> = async function* () {
  yield { type: "red", said: "I cannot" };
  yield refusal;
};

/** The parts a stream gives, without each turn's end. */
const partsOf = async <Out extends Part>(stream: AsyncIterable<Out | End>) => {
  const parts: Out[] = [];
  for await (const chunk of stream) if (chunk.type !== "end") parts.push(chunk as Out);
  return parts;
};

test("two that are not alike go behind one fallback: it takes a request both take, and gives the parts of either", async () => {
  const either = fallback(red, blue);
  either satisfies Takes<AskedRed & AskedBlue, Red | Blue>;

  // The request says what each needs, under each one's name.
  const asked = (works: boolean) => ({
    settings: { red: { works }, blue: { words: "blue answers" } },
  });

  assert.deepEqual(await partsOf(either(asked(true))), [
    { type: "red", said: "red answers" },
  ]);
  assert.deepEqual(await partsOf(either(asked(false))), [
    { type: "blue", said: "blue answers" },
  ]);

  // @ts-expect-error a request that leaves out what the second needs is refused
  void (() => either({ settings: { red: { works: true } } }));
});

test("the same holds of a first that declines", async () => {
  const careful = unlessRefused(refusing, blue);
  careful satisfies Takes<AskedRed & AskedBlue, Red | Blue>;

  assert.deepEqual(
    await partsOf(
      careful({ settings: { red: { works: true }, blue: { words: "blue answers" } } }),
    ),
    [{ type: "blue", said: "blue answers" }],
  );
});

test("two that are alike are as they were: the request is the one both take", () => {
  fallback(red, red) satisfies Takes<AskedRed, Red>;
  unlessRefused(blue, blue) satisfies Takes<AskedBlue, Blue>;
});

// ── Any provider ────────────────────────────────────────────────────────────

// Against Anthropic's provider, which is named here for its types alone.
void ((claude: Takes<AnthropicRequest, AnthropicOut>) => {
  // Each gives back what it was given: the same request in, the provider's
  // own parts out.
  const steady = fallback(claude, claude);
  const careful = unlessRefused(steady, claude);
  careful satisfies Takes<AnthropicRequest, AnthropicOut>;

  return careful({
    messages: [],
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});

// Against two vendors' providers at once, each named for its types alone.
void (async (
  claude: Takes<AnthropicRequest, AnthropicOut>,
  gpt: Takes<OpenAIRequest, OpenAIOut>,
) => {
  // Each is bound to its own settings first, so the request carries none, and
  // has its own cleaning before it, so each vendor is sent a history it takes.
  const opus = (request: Omit<AnthropicRequest, "settings">) =>
    claude({
      ...request,
      messages: forClaude(request.messages),
      settings: { model: "claude-opus-5-5", max_tokens: 1024 },
    });
  const gpt55 = (request: Omit<OpenAIRequest, "settings">) =>
    gpt({ ...request, messages: forGpt(request.messages), settings: { model: "gpt-5.5" } });

  // Claude, or GPT when Claude fails or declines.
  const either = fallback(unlessRefused(opus, gpt55), gpt55);
  either satisfies Takes<
    Omit<AnthropicRequest, "settings"> & Omit<OpenAIRequest, "settings">,
    AnthropicOut | OpenAIOut
  >;

  const question = [user(textPart("What is the capital of Peru?"))];
  const reply = await collect(either({ messages: question }));

  // What it gave is folded and sent back through it, whichever of the two
  // said it.
  void either({ messages: [...question, ...reply] });

  // Not bound, the two are handed the one `settings`. That compiles wherever a
  // value fits both vendors' types, and each is then sent what was written for
  // the other. `fallback` does not guard against it: binding each first does.
  const unbound = fallback(claude, gpt);
  void unbound({
    messages: question,
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});
