// `in-view.ts`, run through what the site's page does not show: a reader
// that does not ask, an agent that is another's model, failure, two runs
// speaking at once, and a reader that leaves early. Every model here is a
// stand-in. The file is run from top to bottom, and a failed check stops it.

import assert from "node:assert/strict";
import {
  append,
  collect,
  isText,
  isToolCall,
  text,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";
import { agent, tool } from "@ai-patterns/agent";
import type {
  AnthropicOut,
  AnthropicRequest,
} from "@ai-patterns/anthropic-provider";
import {
  heard,
  inView,
  isWork,
  open,
  type Say,
  type Work,
} from "./observer.ts";

type Model = Provider<AnyMessage, Part>;

/** The text among some parts, joined. */
const textIn = (parts: readonly Part[]): string =>
  parts
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("");

/** What the tools have said since the user last spoke, each result as text. */
const toldSince = (messages: readonly AnyMessage[]): string[] =>
  messages
    .slice(messages.findLastIndex((message) => message.from === "user") + 1)
    .flatMap((message) =>
      message.from === "tool"
        ? message.content.map((result) => textIn(result.content))
        : [],
    );

// ── Stand-ins that can be slow, can fail, and stop when they are told to ──

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => (clearTimeout(timer), reject(signal.reason)),
      { once: true },
    );
  });
const calls = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

/**
 * Makes `first`'s calls, then says what it was told. `fails` makes it throw:
 * before anything, or after its first chunks.
 */
const standIn = (
  first: readonly ToolCall[],
  fails?: "at once" | "midway",
): Model =>
  async function* ({ messages }) {
    if (fails === "at once") throw new Error("the model is down");
    const told = toldSince(messages);
    if (told.length === 0) yield* first;
    else yield textPart(`told: ${told.join(" | ")}`);
    if (fails === "midway") throw new Error("the model dropped the line");
    yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
  };
const spec = (name: string) =>
  ({
    name,
    description: name,
    schema: { type: "object", properties: {} },
  }) satisfies ToolSpec;

// What is running, counted by the tools themselves.
const running = { started: 0, finished: 0, stopped: 0 };
const fresh = () => Object.assign(running, { started: 0, finished: 0, stopped: 0 });
const slow = (ms: number, gives: string | Error, listens = true) =>
  tool(spec("look_up"), async (_input, signal) => {
    running.started++;
    try {
      await wait(ms, listens ? signal : undefined);
    } catch (error) {
      running.stopped++;
      throw error;
    }
    running.finished++;
    if (gives instanceof Error) throw gives;
    return [textPart(gives)];
  });

const go = [user(textPart("go"))];
const look = [calls("l", "look_up")];
const researcherWith = (model: Model, lookUp = slow(20, "Lima")) =>
  agent(model, [], [lookUp]);
const leadWith = (
  sub: Model,
  model: Model = standIn([calls("r", "research")]),
) =>
  agent(model, [], [
    tool(spec("research"), async (_input, signal) => [
      textPart(await text(sub({ messages: go, signal }))),
    ]),
  ]);
const leadOver = (sub: Model, model?: Model) =>
  open((say) => leadWith(heard(() => "the researcher", sub, say), model));

// ── Reading in view, and writing down what was seen ──

type Seen = { lines: string[]; threw?: string; ms: number };
const line = (part: Part) =>
  isToolCall(part)
    ? `calls ${part.name}`
    : isText(part)
      ? `says "${part.text}"`
      : part.type === "tool_result"
        ? (part as { error?: boolean }).error
          ? "is given a failure"
          : "is given the result"
        : undefined;
const read = async (
  provider: Model,
  options: { signal?: AbortSignal; leave?: (lines: string[]) => boolean } = {},
): Promise<Seen> => {
  const began = performance.now();
  const lines: string[] = [];
  let threw: string | undefined;
  try {
    const stream = inView(provider)({ messages: go, signal: options.signal });
    for await (const chunk of stream) {
      const said = isWork(chunk) ? line(chunk.part) : line(chunk);
      if (said) lines.push(isWork(chunk) ? `[${chunk.by}] ${said}` : said);
      if (options.leave?.(lines)) break;
    }
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }
  return { lines, threw, ms: performance.now() - began };
};
const shape = (messages: readonly AnyMessage[]) =>
  messages
    .map((m) => `${m.from}[${m.content.map((p) => p.type).join(", ")}]`)
    .join(" ");
let unheard = 0;
process.on("unhandledRejection", () => unheard++);

// ── A reader that does not ask ──

const own = "model[tool_call] tool[tool_result] model[text]";
const lead = leadOver(researcherWith(standIn(look)));

// It folds every chunk, and is left with the lead's own.
let blind: readonly AnyMessage[] = go;
for await (const chunk of lead({ messages: blind })) blind = append(blind, chunk);
assert.equal(shape(blind.slice(1)), own);
assert.equal(shape(await collect(lead({ messages: go }))), own);
assert.equal(await text(lead({ messages: go })), "told: told: Lima");

// As the model of another agent, whose loop folds every chunk.
const around = agent(lead, [], []);
let outer: readonly AnyMessage[] = go;
for await (const chunk of around({ messages: outer })) outer = append(outer, chunk);
assert.equal(shape(outer.slice(1)), own);
// And a reader that asks sees through the agent around it: what it asks is
// passed down with the request.
assert.ok((await read(around)).lines.includes("[the researcher] calls look_up"));

// ── Failure ──

// The researcher's model fails at once: the lead reads a failed call, and carries on.
let seen = await read(leadOver(researcherWith(standIn([], "at once"))));
assert.deepEqual(seen.lines, [
  "calls research",
  "is given a failure",
  'says "told: the model is down"',
]);
assert.equal(seen.threw, undefined);

// It fails after it has made its call: the call was seen before the failure.
seen = await read(leadOver(researcherWith(standIn(look, "midway"))));
assert.deepEqual(seen.lines, [
  "calls research",
  "[the researcher] calls look_up",
  "is given a failure",
  'says "told: the model dropped the line"',
]);

// The researcher's own tool fails: seen as its work. To the lead it is an answer.
seen = await read(
  leadOver(researcherWith(standIn(look), slow(5, new Error("no such country")))),
);
assert.deepEqual(seen.lines.slice(1, 5), [
  "[the researcher] calls look_up",
  "[the researcher] is given a failure",
  '[the researcher] says "told: no such country"',
  "is given the result",
]);

// The lead's own model fails: the stream throws, as the lead's would.
fresh();
seen = await read(
  leadOver(
    researcherWith(standIn(look)),
    standIn([calls("r", "research")], "midway"),
  ),
);
assert.equal(seen.threw, "the model dropped the line");
assert.equal(running.started, 0);

// The agent cannot be made: it throws at the first read, in view or not.
const unmade = open(() => agent(standIn([]), [], [slow(1, "a"), slow(1, "b")]));
assert.match((await read(unmade)).threw ?? "", /two tools are named look_up/);
await assert.rejects(text(unmade({ messages: go })), /two tools are named/);

// Something is said, and the stream throws in the same breath: what was said
// comes out first.
const stops = new AbortController();
seen = await read(
  open((say: Say) =>
    agent(standIn([calls("r", "research")]), [], [
      tool(spec("research"), async () => {
        say({ type: "work", by: "the tool", part: textPart("my last words") });
        stops.abort(new Error("stopped from inside"));
        throw new Error("gave up");
      }),
    ]),
  ),
  { signal: stops.signal },
);
assert.deepEqual(seen.lines, ["calls research", '[the tool] says "my last words"']);
assert.equal(seen.threw, "stopped from inside");

// Something is said after the agent has ended: it goes nowhere, and nothing is thrown.
let late: Say = () => {};
seen = await read(open((say: Say) => ((late = say), standIn([]))));
late({ type: "work", by: "nobody", part: textPart("too late") });
assert.deepEqual(seen, { lines: [], threw: undefined, ms: seen.ms });

// ── Two runs at once, speaking in pieces ──

/** Answers a word at a time, a few milliseconds apart. */
const inPieces: Model = async function* ({ messages, signal }) {
  const task = textIn(messages.at(-1)?.content ?? []);
  for (const word of `About ${task}: it is done.`.split(/(?<= )/)) {
    await wait(3, signal);
    yield textPart(word);
  }
  yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
};
const task = {
  name: "research",
  description: "research",
  schema: {
    type: "object",
    properties: { task: { type: "string" } },
    required: ["task"],
  },
} as const satisfies ToolSpec;
const twoAtOnce = (who: (request: { messages: readonly AnyMessage[] }) => string) =>
  open((say) =>
    agent(
      standIn([
        calls("a", "research", { task: "the capital of Peru" }),
        calls("b", "research", { task: "the capital of France" }),
      ]),
      [],
      [
        tool(task, async ({ task }, signal) => {
          const asked = { messages: [user(textPart(task))], signal };
          return [textPart(await text(heard(who, inPieces, say)(asked)))];
        }),
      ],
    ),
  );
const byName = async (provider: Model) => {
  const said = new Map<string, string>();
  const order: string[] = [];
  for await (const chunk of inView(provider)({ messages: go })) {
    if (!isWork(chunk) || !isText(chunk.part)) continue;
    said.set(chunk.by, (said.get(chunk.by) ?? "") + chunk.part.text);
    order.push(chunk.by);
  }
  return { said, order };
};

// Each named by what it was asked: their words come mixed, and by name each
// one's are its own, whole and in order.
const named = await byName(
  twoAtOnce(({ messages }) => `on ${textIn(messages.at(-1)?.content ?? [])}`),
);
const turns = named.order.filter((who, at) => who !== named.order[at - 1]).length;
assert.ok(turns > 3, `the two took turns ${turns} times`);
assert.deepEqual([...named.said], [
  ["on the capital of Peru", "About the capital of Peru: it is done."],
  ["on the capital of France", "About the capital of France: it is done."],
]);

// One name for both: neither sentence can be got back.
const unnamed = await byName(twoAtOnce(() => "the researcher"));
assert.equal(unnamed.said.size, 1);
assert.ok(!unnamed.said.get("the researcher")!.includes("of Peru: it is done."));

// ── Leaving early, and cancelling ──

const slowLead = (listens = true) =>
  leadOver(researcherWith(standIn(look), slow(400, "Lima", listens)));
const sawTheCall = (lines: string[]) =>
  lines.includes("[the researcher] calls look_up");

// The reader leaves while a lookup is running: it is not kept waiting, and
// the lookup stops.
fresh();
seen = await read(slowLead(), { leave: sawTheCall });
assert.ok(seen.ms < 200, `left after ${Math.round(seen.ms)} ms`);
await wait(450);
assert.deepEqual(running, { started: 1, finished: 0, stopped: 1 });

// The same, with a lookup that does not listen to the signal: it is still not
// kept waiting, and the lookup runs to its end, for nobody.
fresh();
seen = await read(slowLead(false), { leave: sawTheCall });
assert.ok(seen.ms < 200, `left after ${Math.round(seen.ms)} ms`);
await wait(450);
assert.deepEqual(running, { started: 1, finished: 1, stopped: 0 });

// The reader cancels by the request's signal: the stream throws the reason,
// and the lookup stops.
fresh();
const stopping = new AbortController();
setTimeout(() => stopping.abort(new Error("stopped by the reader")), 50);
seen = await read(slowLead(), { signal: stopping.signal });
assert.equal(seen.threw, "stopped by the reader");
assert.deepEqual(running, { started: 1, finished: 0, stopped: 1 });

// Nothing goes wrong, and nobody leaves: the signal that says the reader left
// is not aborted while the run is under way.
fresh();
seen = await read(leadOver(researcherWith(standIn(look), slow(20, "Lima"))));
assert.equal(seen.threw, undefined);
assert.deepEqual(running, { started: 1, finished: 1, stopped: 0 });

await wait(50);
assert.equal(unheard, 0);

// ── Any provider ──

// Against Anthropic's provider, which is named here for its types alone.
void ((claude: Takes<AnthropicRequest, AnthropicOut>) => {
  // Heard, it is still asked and read as Anthropic's provider is.
  const watched = open((say) => heard(() => "claude", claude, say));
  watched satisfies Takes<AnthropicRequest, AnthropicOut>;

  // In view, its stream holds the provider's own parts, and the work.
  const seen = inView(watched);
  seen satisfies Takes<AnthropicRequest, AnthropicOut | Work>;

  return seen({
    messages: [],
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});
