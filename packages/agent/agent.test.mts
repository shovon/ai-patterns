// Every model here is a stand-in: a provider that says what a function of the
// history gives. So each test is about what an agent sends and what a history
// holds, never about what a model says.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  append,
  isEnd,
  isSchemaError,
  isToolResult,
  pendingToolCalls,
  text,
  textPart,
  toolResult,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Takes,
  type TextPart,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "@ai-patterns/conversation";
import type {
  AnthropicOut,
  AnthropicRequest,
} from "@ai-patterns/provider-anthropic";
import {
  agent,
  answerWith,
  joined,
  looping,
  runnersOf,
  specsOf,
  tool,
  type Answer,
} from "./agent.ts";

// ── Stand-ins, and what the tests are made of ───────────────────────────────

type Model = Provider<AnyMessage, Part>;
type Asked = Parameters<Model>[0];
type Chunk = Part | End;
type Parts = readonly TextPart[];

const stop: End = { type: "end", reason: "stop" };
const calls = (id: string, name: string, input: unknown): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

/** The text among some parts, joined. */
const textIn = (parts: readonly Part[]): string =>
  parts
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("");

const sinceTheUser = (messages: readonly AnyMessage[]) =>
  messages.slice(
    messages.findLastIndex((message) => message.from === "user") + 1,
  );

/** What the tools have said since the user last spoke, each result as text. */
const toldSince = (messages: readonly AnyMessage[]): string[] =>
  sinceTheUser(messages).flatMap((message) =>
    message.from === "tool"
      ? message.content.map((result) => textIn(result.content))
      : [],
  );

/** How many times the model has spoken since the user last did. */
const turnsSince = (messages: readonly AnyMessage[]) =>
  sinceTheUser(messages).filter((message) => message.from === "model").length;

/**
 * A provider that says what `turn` gives for the history it is sent, and
 * keeps every request it is sent in `log`.
 */
const speaking = (
  turn: (messages: readonly AnyMessage[]) => readonly Chunk[],
  log: Asked[] = [],
): Model =>
  async function* (request) {
    log.push(request);
    const said = turn(request.messages);
    yield* said;
    if (!said.some(isEnd)) yield stop;
  };

/**
 * Makes the calls of `turn` at once, then says what it was told. It does not
 * mind the order it is told in; a model might.
 */
const calling = (turn: readonly ToolCall[], log: Asked[] = []): Model =>
  speaking((messages) => {
    const told = toldSince(messages);
    return told.length === 0
      ? turn
      : [textPart([...told].sort().join(" and "))];
  }, log);

/** What a model was sent with one request: its instructions as text, and the names of its tools. */
const sent = (request: Asked) => ({
  system: textIn(request.system ?? []),
  tools: (request.tools ?? []).map((known) => known.name).join(", "),
});

const read = async (provider: Model, request: Asked) => {
  const chunks: Chunk[] = [];
  for await (const chunk of provider(request)) chunks.push(chunk);
  return chunks;
};
const fold = (history: readonly AnyMessage[], chunks: readonly Chunk[]) => {
  for (const chunk of chunks) history = append(history, chunk);
  return history;
};
/** Asks, and gives the history with everything that came back folded onto it. */
const run = async (provider: Model, request: Asked) =>
  fold(request.messages, await read(provider, request));

/** The same history, with the results of each tool message put in one order. */
const ordered = (history: readonly AnyMessage[]) =>
  history.map((message) =>
    message.from === "tool"
      ? {
          ...message,
          content: [...message.content].sort((a: ToolResult, b: ToolResult) =>
            a.id.localeCompare(b.id),
          ),
        }
      : message,
  );
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const waitingOn = (history: readonly AnyMessage[]) =>
  pendingToolCalls(history)
    .map((call) => call.name)
    .join(", ");

const orders = <T,>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, at) =>
        orders(items.toSpliced(at, 1)).map((rest) => [item, ...rest]),
      );

const none = { type: "object", properties: {} } as const;
/** A tool called `name` whose runner says `says`. */
const named = (name: string, says = `${name} ran`) =>
  tool({ name, description: name, schema: none }, async () => [
    textPart(says),
  ]);
const outside = {
  name: "z",
  description: "z",
  schema: none,
} as const satisfies ToolSpec;

const question = [user(textPart("Go."))];
const [INNER, OUTER, CALLER]: [Parts, Parts, Parts] = [
  [textPart("INNER")],
  [textPart("OUTER")],
  [textPart("CALLER")],
];
const [x, y, z] = [
  calls("1", "x", {}),
  calls("2", "y", {}),
  calls("3", "z", {}),
];

// ── It is asked and read as a model is ──────────────────────────────────────

test("an agent is asked as a model is", async () => {
  const made = agent(calling([x]), INNER, [named("x")]);
  assert.equal(await text(made({ messages: question })), "x ran");
});

test("its stream is everything that happened, and folds onto the caller's history", async () => {
  const made = agent(calling([x]), INNER, [named("x")]);
  const history = await run(made, { messages: question });
  assert.deepEqual(
    history.map((message) => message.from),
    ["user", "model", "tool", "model"],
  );
});

test("asked again with a longer history, it carries on: it keeps nothing itself", async () => {
  const made = agent(calling([x]), INNER, [named("x")]);
  const first = await run(made, { messages: question });
  const second = await run(made, {
    messages: [...first, user(textPart("Again."))],
  });
  assert.deepEqual(
    second.map((message) => message.from),
    ["user", "model", "tool", "model", "user", "model", "tool", "model"],
  );
});

test("a runner that throws is a failure the model reads, and the loop goes on", async () => {
  const failing = tool({ name: "x", description: "x", schema: none }, async () => {
    throw new Error("x is out of order");
  });
  const made = agent(calling([x]), INNER, [failing]);
  const history = await run(made, { messages: question });
  const told = history[2]!;
  assert.ok(told.from === "tool" && told.content[0]?.error === true);
  assert.equal(textIn(history.at(-1)!.content), "x is out of order");
});

test("a mistake in a schema is thrown, not told to the model", async () => {
  // `pattern` is a keyword the library does not check, so a schema that uses
  // it is a mistake, whatever the input.
  const mistaken = tool(
    {
      name: "x",
      description: "x",
      schema: {
        type: "object",
        properties: { a: { type: "string", pattern: "^a" } },
      },
    },
    async () => [textPart("ran")],
  );
  const log: Asked[] = [];
  const made = agent(calling([x], log), INNER, [mistaken]);
  await assert.rejects(run(made, { messages: question }), isSchemaError);
  // The model made its call, and was not asked again.
  assert.equal(log.length, 1);
});

test("a cancelled call is thrown, not told to the model", async () => {
  const controller = new AbortController();
  const stopped = tool({ name: "x", description: "x", schema: none }, async () => {
    controller.abort(new Error("stopped by the caller"));
    throw new Error("x gave up");
  });
  const made = agent(calling([x]), INNER, [stopped]);
  await assert.rejects(
    run(made, { messages: question, signal: controller.signal }),
    /stopped by the caller/,
  );
});

test("a runner is given the call's input, read by its schema, and the request's signal", async () => {
  const controller = new AbortController();
  const given: unknown[] = [];
  const echo = tool(
    {
      name: "x",
      description: "x",
      schema: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    },
    async ({ city }, signal) => {
      given.push(city, signal);
      return [textPart(city)];
    },
  );
  const made = agent(calling([calls("1", "x", { city: "Lima" })]), INNER, [echo]);
  await run(made, { messages: question, signal: controller.signal });
  assert.deepEqual(given, ["Lima", controller.signal]);
});

test("a call to a tool of the request's has no runner here, and is left waiting", async () => {
  const made = agent(calling([z]), INNER, [named("x")]);
  const history = await run(made, { messages: question, tools: [outside] });
  assert.equal(waitingOn(history), "z");
});

test("an agent is a model to another agent", async () => {
  const inner = agent(calling([x]), INNER, [named("x")]);
  const outer = agent(inner, OUTER, []);
  assert.equal(await text(outer({ messages: question })), "x ran");
});

// ── What it is asked with is added to its own ───────────────────────────────

test("the request's instructions go after the agent's, with a blank line between, and its tools after the agent's", async () => {
  const log: Asked[] = [];
  const made = agent(calling([x], log), INNER, [named("x")]);
  await run(made, { messages: question, system: CALLER, tools: [outside] });
  // On every request of the run, not only the first.
  assert.deepEqual(log.map(sent), [
    { system: "INNER\n\nCALLER", tools: "x, z" },
    { system: "INNER\n\nCALLER", tools: "x, z" },
  ]);
});

test("a request with no instructions is sent the agent's alone", async () => {
  const log: Asked[] = [];
  await run(agent(calling([], log), INNER, []), { messages: question });
  assert.deepEqual(log[0]!.system, INNER);
});

test("every other field of the request goes to the model as it is", async () => {
  const log: Asked[] = [];
  const settings = { some_provider: { model: "a-model" } };
  const shape = { schema: { type: "object" } };
  await run(agent(calling([], log), INNER, []), {
    messages: question,
    settings,
    shape,
  });
  assert.equal(log[0]!.settings, settings);
  assert.equal(log[0]!.shape, shape);
  assert.equal(log[0]!.messages, question);
});

test("an agent with nothing of its own is the model", async () => {
  for (const system of [CALLER, [textPart("CALL"), textPart("ER")], undefined]) {
    const [through, straight]: [Asked[], Asked[]] = [[], []];
    const request = { messages: question, system, tools: [outside] };
    // Its stream is the model's.
    assert.deepEqual(
      await read(agent(calling([], through), [], []), request),
      await read(calling([], straight), request),
    );
    // And the model is sent the instructions as they were given, and the same tools.
    assert.equal(through[0]!.system, system);
    assert.deepEqual(through[0]!.tools, straight[0]!.tools);
  }
});

test("`joined` is the same whichever pair is joined first, and what says nothing adds nothing", () => {
  const [a, b, c]: Parts[] = [
    [textPart("A")],
    [textPart("B1"), textPart("B2")],
    [textPart("C")],
  ];
  assert.deepEqual(joined(joined(a, b), c), joined(a, joined(b, c)));
  assert.equal(textIn(joined(joined(a, b), c)!), "A\n\nB1B2\n\nC");
  for (const nothing of [undefined, [], [textPart("")]]) {
    assert.equal(joined<Parts | undefined>(a, nothing), a);
    assert.equal(joined<Parts | undefined>(nothing, a), a);
  }
});

test("`agent` is `looping` over `answerWith`, with the request added to its own", async () => {
  const tools = [named("x"), named("y")] as const;
  const request = { messages: question, system: CALLER, tools: [outside] };
  const byHand = looping(
    calling([x, y]),
    answerWith(specsOf(tools), runnersOf(tools)),
  );
  assert.deepEqual(
    await read(agent(calling([x, y]), INNER, tools), request),
    await read(byHand, {
      ...request,
      system: joined(INNER, CALLER),
      tools: [...specsOf(tools), outside],
    }),
  );
});

// ── Law 1. A loop inside a loop is one loop with both sets of answers ───────

const answers =
  (name: string, says: string): Answer =>
  (call) =>
    call.name === name ? toolResult(call, [textPart(says)]) : undefined;
const either =
  (...all: Answer[]): Answer =>
  async (call, signal) => {
    for (const answer of all) {
      const result = await answer(call, signal);
      if (result !== undefined) return result;
    }
    return undefined;
  };
const [a, b] = [answers("x", "from a"), answers("y", "from b")];
const nobody: Answer = () => undefined;

test("a loop inside a loop gives every call the result one loop with both gives it", async () => {
  // Whichever call comes first in the turn. What can differ is the order of
  // the results in the tool message, when the outer loop's call comes first.
  const exactly: boolean[] = [];
  for (const turn of [
    [x, y],
    [y, x],
  ]) {
    const nested = await run(looping(looping(calling(turn), a), b), {
      messages: question,
    });
    const flat = await run(looping(calling(turn), either(a, b)), {
      messages: question,
    });
    assert.deepEqual(ordered(nested), ordered(flat));
    exactly.push(same(nested, flat));
  }
  assert.deepEqual(exactly, [true, false]);
});

test("a call neither loop answers is left waiting by both", async () => {
  const lost = calling([z]);
  assert.deepEqual(
    await run(looping(looping(lost, a), b), { messages: question }),
    await run(looping(lost, either(a, b)), { messages: question }),
  );
});

test("the same loop twice is that loop once", async () => {
  const model = calling([x]);
  assert.deepEqual(
    await read(looping(looping(model, a), a), { messages: question }),
    await read(looping(model, a), { messages: question }),
  );
});

test("a loop that answers nothing is the model", async () => {
  for (const turn of [[], [x]]) {
    const model = calling(turn);
    assert.deepEqual(
      await read(looping(model, nobody), { messages: question }),
      await read(model, { messages: question }),
    );
  }
});

// ── Law 2. An agent inside an agent is one agent with both ──────────────────

test("an agent inside an agent is one agent with both sets of instructions and both lists of tools", async () => {
  for (const turn of [
    [x, y],
    [y, x],
  ])
    for (const system of [CALLER, undefined]) {
      const [nestedLog, flatLog]: [Asked[], Asked[]] = [[], []];
      const nested = agent(
        agent(calling(turn, nestedLog), INNER, [named("x")]),
        OUTER,
        [named("y")],
      );
      const flat = agent(calling(turn, flatLog), joined(INNER, OUTER), [
        named("x"),
        named("y"),
      ]);
      const request = { messages: question, system, tools: [outside] };
      assert.deepEqual(
        ordered(await run(nested, request)),
        ordered(await run(flat, request)),
      );
      // The model is sent the same by both, request for request.
      assert.deepEqual(nestedLog.map(sent), flatLog.map(sent));
      assert.deepEqual(nestedLog.map(sent)[0], {
        system: system ? "INNER\n\nOUTER\n\nCALLER" : "INNER\n\nOUTER",
        tools: "x, y, z",
      });
      assert.equal(nestedLog.length, 2);
    }
});

// ── Law 3. A call that is not its own passes outward as it was made ─────────

test("a turn with a call of the inner agent's, one of the outer agent's and one of neither, in each of the six orders", async () => {
  let exactly = 0;
  for (const turn of orders([x, y, z])) {
    const [nestedLog, flatLog]: [Asked[], Asked[]] = [[], []];
    const nested = agent(
      agent(calling(turn, nestedLog), INNER, [named("x")]),
      OUTER,
      [named("y")],
    );
    const flat = agent(calling(turn, flatLog), joined(INNER, OUTER), [
      named("x"),
      named("y"),
    ]);
    const request = { messages: question, system: CALLER, tools: [outside] };

    // Both answer their own two and leave the third waiting, for whoever asked.
    let [stoppedNested, stoppedFlat] = [
      await run(nested, request),
      await run(flat, request),
    ];
    assert.deepEqual(ordered(stoppedNested), ordered(stoppedFlat));
    assert.equal(waitingOn(stoppedNested), "z");
    assert.equal(waitingOn(stoppedFlat), "z");
    assert.equal(nestedLog.length, 1);
    if (same(stoppedNested, stoppedFlat)) exactly++;

    // The caller answers it and asks again, and both carry on to the same end.
    const answered = toolResult(z, [textPart("z ran")]);
    stoppedNested = append(stoppedNested, answered);
    stoppedFlat = append(stoppedFlat, answered);
    const [endNested, endFlat] = [
      await run(nested, { ...request, messages: stoppedNested }),
      await run(flat, { ...request, messages: stoppedFlat }),
    ];
    assert.deepEqual(ordered(endNested), ordered(endFlat));
    assert.equal(waitingOn(endNested), "");
    assert.equal(
      textIn(endNested.at(-1)!.content),
      "x ran and y ran and z ran",
    );
    assert.deepEqual(nestedLog.map(sent), flatLog.map(sent));
    assert.equal(nestedLog.length, 2);
  }
  // Exactly the same where the inner agent's call comes before the outer one's.
  assert.equal(exactly, 3);
});

// ── Law 4. Stopped where it is waiting and asked again, it comes to the same end ──
//
// Each run is cut after each of its chunks. What was read is folded onto the
// history, and the agent is asked again with that.

const pause: End = { type: "end", reason: "pause" };
const scripts: {
  name: string;
  turn: (messages: readonly AnyMessage[]) => readonly Chunk[];
  /** What asking again gives after 0, 1, 2… chunks. */
  found: string;
}[] = [
  {
    name: "two calls, then an answer",
    turn: (messages) =>
      turnsSince(messages) === 0 ? [x, y] : [textPart("Done.")],
    found: "same differs differs same same same differs over",
  },
  {
    name: "a call, another call, then an answer",
    turn: (messages) => [[x], [y]][turnsSince(messages)] ?? [textPart("Done.")],
    found: "same differs same same differs same same differs over",
  },
  {
    name: "words and a call in one turn, then an answer",
    turn: (messages) =>
      turnsSince(messages) === 0
        ? [textPart("Let me look."), x]
        : [textPart("Done.")],
    found: "same differs differs same same differs over",
  },
  {
    name: "an answer and nothing else",
    turn: () => [textPart("Done.")],
    found: "same differs over",
  },
  {
    name: "a turn that pauses, then a call, then an answer",
    turn: (messages) =>
      [[textPart("One,"), pause], [textPart(" two."), x]][
        turnsSince(messages)
      ] ?? [textPart("Done.")],
    found: "same differs same differs differs same same differs over",
  },
];

for (const script of scripts)
  test(`stopped after each chunk and asked again: ${script.name}`, async () => {
    const log: Asked[] = [];
    const made = agent(speaking(script.turn, log), INNER, [
      named("x"),
      named("y"),
    ]);
    const chunks = await read(made, { messages: question });
    const end = fold(question, chunks);
    const found: string[] = [];

    for (let cut = 0; cut <= chunks.length; cut++) {
      const last = chunks[cut - 1];
      const stopped = fold(question, chunks.slice(0, cut));
      const asked = log.length;
      const again = await run(made, { messages: stopped });

      if (cut === chunks.length) {
        // The run was over, so this is not carrying on: the model is asked
        // again and speaks again, as a model would.
        assert.ok(again.length > end.length);
        assert.deepEqual(again.slice(0, end.length), end);
        assert.equal(log.length, asked + 1);
        found.push("over");
      } else if (last === undefined || isEnd(last) || isToolResult(last)) {
        // Between turns, or between the results of one turn: the same end.
        assert.deepEqual(again, end);
        found.push("same");
      } else {
        // In the middle of a turn: the unfinished turn is still in the
        // history when the model is asked.
        assert.ok(!same(again, end));
        found.push("differs");
      }
    }
    assert.equal(found.join(" "), script.found);
  });

test("asked again on a call that is not its own, with nothing answered: nothing is added and the model is not asked", async () => {
  const log: Asked[] = [];
  const made = agent(calling([z], log), INNER, [named("x")]);
  const stopped = await run(made, { messages: question, tools: [outside] });
  assert.equal(waitingOn(stopped), "z");
  assert.deepEqual(
    await run(made, { messages: stopped, tools: [outside] }),
    stopped,
  );
  assert.equal(log.length, 1);
});

test("a limit on turns is a wrapper that stops reading, and the run carries on from where it stopped", async () => {
  const upTo =
    (turns: number, provider: Model): Model =>
    async function* (request) {
      let ended = 0;
      for await (const chunk of provider(request)) {
        yield chunk;
        if (isEnd(chunk) && ++ended === turns) return;
      }
    };
  const log: Asked[] = [];
  const made = agent(speaking(scripts[1]!.turn, log), INNER, [
    named("x"),
    named("y"),
  ]);
  const end = await run(made, { messages: question });
  log.length = 0;

  const stopped = await run(upTo(2, made), { messages: question });
  assert.equal(log.length, 2);
  assert.equal(waitingOn(stopped), "y");
  assert.deepEqual(await run(made, { messages: stopped }), end);
});

// ── Every tool needs a name of its own ──────────────────────────────────────

test("a name on two of an agent's own tools is refused when the agent is made", () => {
  const log: Asked[] = [];
  assert.throws(
    () => agent(calling([x], log), INNER, [named("x"), named("y"), named("x")]),
    /two tools are named x/,
  );
  assert.equal(log.length, 0);
});

test("a name on one of its tools and on one of the request's is refused when the agent is asked, at the first read", async () => {
  const log: Asked[] = [];
  const shared = { ...outside, name: "x" };
  const made = agent(calling([x], log), INNER, [named("x")]);
  // Asking gives a stream as ever. It is the first read that throws.
  const stream = made({ messages: question, tools: [outside, shared] });
  await assert.rejects(
    async () => {
      for await (const _ of stream);
    },
    /the request has a tool named x/,
  );
  // The model was not asked.
  assert.equal(log.length, 0);
});

test("two nested agents with one name between them are refused when the outer one is asked", async () => {
  // Each agent's own names differ, so both are made. The outer agent's tools
  // reach the inner one as the request's.
  const log: Asked[] = [];
  const nested = agent(agent(calling([x], log), INNER, [named("x")]), OUTER, [
    named("x"),
  ]);
  await assert.rejects(
    run(nested, { messages: question }),
    /the request has a tool named x/,
  );
  assert.equal(log.length, 0);
});

test("an agent used as a tool of another may share a tool's name with it", async () => {
  // The inner agent is asked with a request of its own there, with none of
  // the outer agent's tools on it.
  const inner = agent(calling([x]), INNER, [named("x", "the inner x")]);
  const outer = agent(calling([x, y]), OUTER, [
    named("x", "the outer x"),
    tool({ name: "y", description: "y", schema: none }, async () => [
      textPart(await text(inner({ messages: question }))),
    ]),
  ]);
  assert.equal(
    await text(outer({ messages: question })),
    "the inner x and the outer x",
  );
});

test("what a request repeats among its own tools is not looked at", async () => {
  const log: Asked[] = [];
  await run(agent(calling([], log), [], []), {
    messages: question,
    tools: [outside, outside],
  });
  assert.equal(sent(log[0]!).tools, "z, z");
});

// ── A tool taken apart ──────────────────────────────────────────────────────

test("`specsOf` and `runnersOf` give back the two halves of each tool", async () => {
  const tools = [named("x"), named("y", "why")] as const;
  assert.deepEqual(
    specsOf(tools).map((spec) => spec.name),
    ["x", "y"],
  );
  const runners = runnersOf(tools) as Record<string, () => Promise<Parts>>;
  assert.deepEqual(Object.keys(runners), ["x", "y"]);
  assert.equal(textIn(await runners["y"]!()), "why");
});

// ── By the compiler: none of what follows is called ─────────────────────────

const weather = tool(
  {
    name: "get_weather",
    description: "The weather in a city.",
    schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
  // The runner's input is typed from the schema, with no `as const`.
  async ({ city }) => [textPart(city.toUpperCase())],
);

void (() => {
  const model = calling([]);
  // @ts-expect-error instructions are text parts in order, never one string
  agent(model, "You are a researcher.", [weather]);
  // @ts-expect-error a runner gives back a promise of text and file parts
  tool({ name: "t", description: "t", schema: none }, () => "done");
  // @ts-expect-error a runner reads only what its schema names
  tool(weather.spec, async ({ country }) => [textPart(country)]);
});

// A model whose request names no `system` still takes text parts for an
// agent's instructions, and nothing else.
void ((model: Takes<{ messages: readonly AnyMessage[] }, Part>) => {
  agent(model, [textPart("Hello.")], []);
  // @ts-expect-error a string is not instructions
  agent(model, "Hello.", []);
});

// Against Anthropic's provider, which is named here for its types alone.
void ((claude: Takes<AnthropicRequest, AnthropicOut | End>) => {
  // The agent's instructions may be anything the model's own may: here, a
  // part that asks to be cached.
  const cached = agent(
    claude,
    [
      {
        type: "text",
        text: "You say what the weather is.",
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      },
    ],
    [weather],
  );
  agent(
    claude,
    // @ts-expect-error a hint Anthropic does not take is refused
    [{ type: "text", text: "Hello.", settings: { anthropic: { cache_control: "yes" } } }],
    [],
  );

  // What it gives back takes the same request and yields the provider's own
  // parts, so it goes where the model does, another agent included.
  cached satisfies Takes<AnthropicRequest, AnthropicOut | ToolResult | End>;
  const french = agent(cached, [textPart("Answer in French.")], []);
  return french({
    messages: [],
    system: [textPart("Be brief.")],
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});
