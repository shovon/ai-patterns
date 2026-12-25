// Every model here is a stand-in: a provider that returns what a function of
// the history gives. So each test verifies what an agent loop sends and what
// a history holds, never what a live model says.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  append,
  collect,
  file,
  isEnd,
  isSchemaError,
  isToolResult,
  pendingToolCalls,
  text,
  textPart,
  toolFailure,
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
  agentLoop,
  agentWith,
  answerWith,
  attachTurn,
  firstAnswer,
  loop,
  resultTool,
  sequential,
  tool,
  withTools,
  type AgentLoopRequest,
  type Answer,
  type Execute,
  type AnyTool,
  type LoopRequest,
  type ResultTool,
  type Session,
  type ToolOutcome,
} from "./agent-loop.ts";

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
const CALLER: Parts = [textPart("CALLER")];
const [x, y, z] = [
  calls("1", "x", {}),
  calls("2", "y", {}),
  calls("3", "z", {}),
];

// ── It is asked and read as a model is ──────────────────────────────────────

test("an agent loop is asked as a model is", async () => {
  const made = agentLoop(calling([x]), [named("x")]);
  assert.equal(await text(made({ messages: question })), "x ran");
});

test("its stream is everything that happened, and folds onto the caller's history", async () => {
  const made = agentLoop(calling([x]), [named("x")]);
  const history = await run(made, { messages: question });
  assert.deepEqual(
    history.map((message) => message.from),
    ["user", "model", "tool", "model"],
  );
});

test("asked again with a longer history, it carries on: it keeps nothing itself", async () => {
  const made = agentLoop(calling([x]), [named("x")]);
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
  const made = agentLoop(calling([x]), [failing]);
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
  const made = agentLoop(calling([x], log), [mistaken]);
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
  const made = agentLoop(calling([x]), [stopped]);
  await assert.rejects(
    run(made, { messages: question, signal: controller.signal }),
    /stopped by the caller/,
  );
});

test("a runner is given the call's input, read by its schema, and `{ call, signal }` context", async () => {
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
    async ({ city }, { signal, call }) => {
      given.push(city, signal, call);
      return [textPart(city)];
    },
  );
  const sentCall = calls("1", "x", { city: "Lima" });
  const made = agentLoop(calling([sentCall]), [echo]);
  await run(made, { messages: question, signal: controller.signal });
  assert.deepEqual(given, ["Lima", controller.signal, sentCall]);
});

test("a tool invoked directly with no context defaults `context` to `{}` for destructuring", async () => {
  const seen: unknown[] = [];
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
    async ({ city }, { signal, call }) => {
      seen.push(city, signal, call);
      return [textPart(city)];
    },
  );
  assert.deepEqual(await echo.run({ city: "Lima" }), [textPart("Lima")]);
  assert.deepEqual(seen, ["Lima", undefined, undefined]);
});

test("`answerWith` omits `signal` from context when none was given", async () => {
  let hasSignalKey = true;
  let seenId: string | undefined;
  const inspect = tool({ name: "x", description: "x", schema: none }, async (_input, ctx) => {
    hasSignalKey = "signal" in ctx;
    seenId = ctx.call?.id;
    return [textPart("ok")];
  });
  const res = await answerWith([inspect])(x);
  assert.ok(res && !res.error);
  assert.equal(hasSignalKey, false);
  assert.equal(seenId, "1");
});

test("a call to a tool of the request's has no runner here, and is left waiting", async () => {
  const made = agentLoop(calling([z]), [named("x")]);
  const history = await run(made, { messages: question, tools: [outside] });
  assert.equal(waitingOn(history), "z");
});

test("an agent loop is a model to another agent loop", async () => {
  const inner = agentLoop(calling([x]), [named("x")]);
  const outer = agentLoop(inner, []);
  assert.equal(await text(outer({ messages: question })), "x ran");
});

// ── Request forwarding and tool merging ─────────────────────────────────────

test("the request's tools go after the loop's own, and `system` forwards untouched on every turn", async () => {
  const log: Asked[] = [];
  const made = agentLoop(calling([x], log), [named("x")]);
  await run(made, { messages: question, system: CALLER, tools: [outside] });
  // On every request of the run, not only the first.
  assert.deepEqual(log.map(sent), [
    { system: "CALLER", tools: "x, z" },
    { system: "CALLER", tools: "x, z" },
  ]);
  assert.equal(log[0]!.system, CALLER);
  assert.equal(log[1]!.system, CALLER);
});

test("every other field of the request goes to the model as it is", async () => {
  const log: Asked[] = [];
  const settings = { some_provider: { model: "a-model" } };
  const shape = { schema: { type: "object" } };
  await run(agentLoop(calling([], log), []), {
    messages: question,
    system: CALLER,
    settings,
    shape,
  });
  assert.equal(log[0]!.system, CALLER);
  assert.equal(log[0]!.settings, settings);
  assert.equal(log[0]!.shape, shape);
  assert.equal(log[0]!.messages, question);
});

test("an agent loop with no tools of its own is the model", async () => {
  for (const system of [CALLER, [textPart("CALL"), textPart("ER")], undefined]) {
    const [through, straight]: [Asked[], Asked[]] = [[], []];
    const request = { messages: question, system, tools: [outside] };
    // Its stream is the model's.
    assert.deepEqual(
      await read(agentLoop(calling([], through), []), request),
      await read(calling([], straight), request),
    );
    // And the model is sent the instructions as they were given, and the same tools.
    assert.equal(through[0]!.system, system);
    assert.deepEqual(through[0]!.tools, straight[0]!.tools);
  }
});

test("`agentLoop` is `loop` over `answerWith`, with the request's tools added after its own", async () => {
  const tools = [named("x"), named("y")] as const;
  const request = { messages: question, system: CALLER, tools: [outside] };
  const byHand = loop(calling([x, y]), answerWith(tools));
  assert.deepEqual(
    await read(agentLoop(calling([x, y]), tools), request),
    await read(byHand, {
      ...request,
      tools: [...tools.map((known) => known.spec), outside],
    }),
  );
});

// ── Law 1. A loop inside a loop is one loop with both sets of answers ───────

const answers =
  (name: string, says: string): Answer =>
  (call) =>
    call.name === name ? toolResult(call, [textPart(says)]) : null;
const [a, b] = [answers("x", "from a"), answers("y", "from b")];
const nobody: Answer = () => null;

test("a loop inside a loop gives every call the result one loop with both gives it", async () => {
  // Whichever call comes first in the turn. What can differ is the order of
  // the results in the tool message, when the outer loop's call comes first.
  const exactly: boolean[] = [];
  for (const turn of [
    [x, y],
    [y, x],
  ]) {
    const nested = await run(loop(loop(calling(turn), a), b), {
      messages: question,
    });
    const flat = await run(loop(calling(turn), firstAnswer(a, b)), {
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
    await run(loop(loop(lost, a), b), { messages: question }),
    await run(loop(lost, firstAnswer(a, b)), { messages: question }),
  );
});

test("the same loop twice is that loop once", async () => {
  const model = calling([x]);
  assert.deepEqual(
    await read(loop(loop(model, a), a), { messages: question }),
    await read(loop(model, a), { messages: question }),
  );
});

test("a loop that answers nothing is the model", async () => {
  for (const turn of [[], [x]]) {
    const model = calling(turn);
    assert.deepEqual(
      await read(loop(model, nobody), { messages: question }),
      await read(model, { messages: question }),
    );
  }
});

// ── Law 2. An agent loop inside an agent loop is one agent loop with both ───

test("an agent loop inside an agent loop is one agent loop with both lists of tools", async () => {
  for (const turn of [
    [x, y],
    [y, x],
  ])
    for (const system of [CALLER, undefined]) {
      const [nestedLog, flatLog]: [Asked[], Asked[]] = [[], []];
      const nested = agentLoop(
        agentLoop(calling(turn, nestedLog), [named("x")]),
        [named("y")],
      );
      const flat = agentLoop(calling(turn, flatLog), [named("x"), named("y")]);
      const request = { messages: question, system, tools: [outside] };
      assert.deepEqual(
        ordered(await run(nested, request)),
        ordered(await run(flat, request)),
      );
      // The model is sent the same by both, request for request.
      assert.deepEqual(nestedLog.map(sent), flatLog.map(sent));
      assert.deepEqual(nestedLog.map(sent)[0], {
        system: system ? "CALLER" : "",
        tools: "x, y, z",
      });
      assert.equal(nestedLog.length, 2);
    }
});

// ── Law 3. A call that is not its own passes outward as it was made ─────────

test("a turn with a call of the inner loop's, one of the outer loop's and one of neither, in each of the six orders", async () => {
  let exactly = 0;
  for (const turn of orders([x, y, z])) {
    const [nestedLog, flatLog]: [Asked[], Asked[]] = [[], []];
    const nested = agentLoop(
      agentLoop(calling(turn, nestedLog), [named("x")]),
      [named("y")],
    );
    const flat = agentLoop(calling(turn, flatLog), [named("x"), named("y")]);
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
  // Exactly the same where the inner loop's call comes before the outer one's.
  assert.equal(exactly, 3);
});

// ── Law 4. Stopped where it is waiting and asked again, it comes to the same end ──
//
// Each run is cut after each of its chunks. What was read is folded onto the
// history, and the agent loop is asked again with that.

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
    const made = agentLoop(speaking(script.turn, log), [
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
  const made = agentLoop(calling([z], log), [named("x")]);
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
  const made = agentLoop(speaking(scripts[1]!.turn, log), [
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

test("a name on two of a loop's own tools is refused when the loop is made", () => {
  const log: Asked[] = [];
  assert.throws(
    () => agentLoop(calling([x], log), [named("x"), named("y"), named("x")]),
    /two tools are named x/,
  );
  assert.equal(log.length, 0);
});

test("a name on one of its tools and on one of the request's is refused when the loop is asked, at the first read", async () => {
  const log: Asked[] = [];
  const shared = { ...outside, name: "x" };
  const made = agentLoop(calling([x], log), [named("x")]);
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

test("two nested agent loops with one name between them are refused when the outer one is asked", async () => {
  // Each loop's own names differ, so both are made. The outer loop's tools
  // reach the inner one as the request's.
  const log: Asked[] = [];
  const nested = agentLoop(agentLoop(calling([x], log), [named("x")]), [
    named("x"),
  ]);
  await assert.rejects(
    run(nested, { messages: question }),
    /the request has a tool named x/,
  );
  assert.equal(log.length, 0);
});

test("an agent loop used as a tool of another may share a tool's name with it", async () => {
  // The inner loop is asked with a request of its own there, with none of
  // the outer loop's tools on it.
  const inner = agentLoop(calling([x]), [named("x", "the inner x")]);
  const outer = agentLoop(calling([x, y]), [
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

test("a sub-agent that stops on pending tool calls fails text() instead of returning empty or preamble text (#86)", async () => {
  const leadWith = (sub: Model, requestTools?: readonly ToolSpec[]) =>
    agentLoop(
      async function* (request: Asked) {
        const last = request.messages.at(-1);
        if (last?.from === "tool") {
          const [res] = last.content;
          const body = textIn(res!.content);
          yield textPart(res!.error ? `FAILED: ${body}` : `OK: ${body}`);
          yield stop;
          return;
        }
        yield calls("lead-1", "delegate", {});
        yield stop;
      },
      [
        tool(
          { name: "delegate", description: "delegate", schema: none },
          async (_input, { signal }) => [
            textPart(
              await text(
                sub({
                  messages: question,
                  ...(requestTools ? { tools: requestTools } : {}),
                  ...(signal ? { signal } : {}),
                }),
              ),
            ),
          ],
        ),
      ],
    );

  // 1. Sub-agent stops on an unowned tool call alone.
  const onlyPending = agentLoop(calling([z]), []);
  assert.match(
    await text(leadWith(onlyPending, [outside])({ messages: question })),
    /^FAILED: no final answer: pending tool calls \(z\)$/,
  );

  // 2. Sub-agent emits preamble text before the unowned tool call.
  const withPreamble = agentLoop(
    speaking(() => [textPart("Let me check with someone."), z]),
    [],
  );
  assert.match(
    await text(leadWith(withPreamble, [outside])({ messages: question })),
    /^FAILED: no final answer: pending tool calls \(z\)$/,
  );

  // 3. Sub-agent calls both an owned tool and an unowned tool in the same turn.
  const mixed = agentLoop(calling([x, z]), [named("x", "owned")]);
  assert.match(
    await text(leadWith(mixed, [outside])({ messages: question })),
    /^FAILED: no final answer: the reply ended on tool results$/,
  );

  // 4. Sub-agent hallucinates an unknown tool name even with no request.tools.
  const hallucinated = agentLoop(
    speaking(() => [
      textPart("Looking it up."),
      calls("sub-2", "nonexistent", {}),
    ]),
    [],
  );
  assert.match(
    await text(leadWith(hallucinated)({ messages: question })),
    /^FAILED: no final answer: pending tool calls \(nonexistent\)$/,
  );
});

test("what a request repeats among its own tools is not looked at", async () => {
  const log: Asked[] = [];
  await run(agentLoop(calling([], log), []), {
    messages: question,
    tools: [outside, outside],
  });
  assert.equal(sent(log[0]!).tools, "z, z");
});

// ── Answering calls directly with `answerWith` ──────────────────────────────

test("`answerWith` dispatches known tools and returns null for unknown ones", async () => {
  const answer = answerWith([named("x"), named("y", "why")]);
  const res = await answer(y);
  assert.ok(res !== null && !res.error);
  assert.equal(textIn(res.content), "why");
  assert.equal(await answer(z), null);
});

// ── Composing handlers with `firstAnswer` ───────────────────────────────────

test("`firstAnswer` returns null with zero handlers or when none matches", async () => {
  assert.equal(await firstAnswer()(x), null);
  const visited: string[] = [];
  const combined = firstAnswer(
    (call) => {
      visited.push(`first:${call.name}`);
      return null;
    },
    async (call) => {
      visited.push(`second:${call.name}`);
      return null;
    },
  );
  assert.equal(await combined(z), null);
  assert.deepEqual(visited, ["first:z", "second:z"]);
});

test("`firstAnswer` stops at the first non-null ToolResult, including toolFailure", async () => {
  let secondCalled = false;
  const second: Answer = (call) => {
    secondCalled = true;
    return toolResult(call, [textPart("from second")]);
  };

  // First handler returns a normal ToolResult.
  const res = await firstAnswer(answers("x", "from first"), second)(x);
  assert.ok(res !== null && !res.error);
  assert.equal(textIn(res.content), "from first");
  assert.equal(secondCalled, false);

  // First handler returns a toolFailure: still counts as handled and short-circuits.
  const failed = await firstAnswer(
    (call) => toolFailure(call, new Error("boom")),
    second,
  )(x);
  assert.ok(failed !== null && failed.error === true);
  assert.equal(textIn(failed.content), "boom");
  assert.equal(secondCalled, false);
});

test("`firstAnswer` propagates thrown errors without calling later handlers", async () => {
  let secondCalled = false;
  const second: Answer = (call) => {
    secondCalled = true;
    return toolResult(call, [textPart("fallback")]);
  };

  const syncBroken = firstAnswer(() => {
    throw new TypeError("sync failure");
  }, second);
  await assert.rejects(async () => syncBroken(x), {
    name: "TypeError",
    message: "sync failure",
  });
  assert.equal(secondCalled, false);

  const asyncBroken = firstAnswer(async () => {
    throw new RangeError("async failure");
  }, second);
  await assert.rejects(async () => asyncBroken(x), {
    name: "RangeError",
    message: "async failure",
  });
  assert.equal(secondCalled, false);
});

test("`firstAnswer` forwards signal unchanged to each attempted handler", async () => {
  const controller = new AbortController();
  const seen: (AbortSignal | undefined)[] = [];
  const combined = firstAnswer(
    (_call, signal) => {
      seen.push(signal);
      return null;
    },
    (call, signal) => {
      seen.push(signal);
      return toolResult(call, [textPart("ok")]);
    },
  );

  await combined(x, controller.signal);
  await combined(x);
  assert.deepEqual(seen, [
    controller.signal,
    controller.signal,
    undefined,
    undefined,
  ]);
});

test("`firstAnswer` satisfies monoid laws (associativity and identity)", async () => {
  const c = answers("x", "from c");
  const d = answers("z", "from d");
  const empty = firstAnswer();

  for (const call of [x, y, z]) {
    // Associativity across overlapping (a, c) and disjoint (b, d) handlers.
    assert.deepEqual(
      await firstAnswer(firstAnswer(a, b), c)(call),
      await firstAnswer(a, firstAnswer(b, c))(call),
    );
    assert.deepEqual(
      await firstAnswer(firstAnswer(a, b), d)(call),
      await firstAnswer(a, firstAnswer(b, d))(call),
    );
    // Left and right identity.
    assert.deepEqual(await firstAnswer(empty, a)(call), await a(call));
    assert.deepEqual(await firstAnswer(a, empty)(call), await a(call));
  }
});

test("`loop` with `firstAnswer` resolves resumed pending calls across all handlers in call order", async () => {
  // History already ends with unanswered tool calls owned by different handlers.
  const waitingHistory = await run(loop(calling([y, x]), nobody), {
    messages: question,
  });
  const afterCalls = calling([y, x]);

  const flat = await run(loop(afterCalls, firstAnswer(a, b)), {
    messages: waitingHistory,
  });
  assert.deepEqual(
    flat.map((message) => message.from),
    ["user", "model", "tool", "model"],
  );
  const toolMsg = flat[2]!;
  assert.equal(toolMsg.from, "tool");
  // Preserves original [y, x] call order.
  assert.deepEqual(
    toolMsg.content.map((part) => part.id),
    [y.id, x.id],
  );
  assert.equal(textIn(flat[3]!.content), "from a and from b");
});

// ── Rich tool results and conditional deferral with `resultTool` (#80) ───────

test("`resultTool` returns rich failures (error: true with FilePart) and outbound settings alongside plain tools in `agentLoop`", async () => {
  const png = new Uint8Array([137, 80, 78, 71]);
  const openPage = resultTool(
    {
      name: "open_page",
      description: "Navigate to a URL and capture the page.",
      schema: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    },
    async ({ url }, { call, signal }) => {
      assert.equal(call?.name, "open_page");
      // Multi-call parallel batch provides a non-aborted per-batch AbortSignal.
      assert.equal(signal?.aborted, false);
      if (url.includes("broken")) {
        return {
          content: [textPart(`Failed to load ${url}`), file("image/png", png)],
          error: true,
        };
      }
      return {
        content: [textPart(`Loaded ${url}`)],
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      };
    },
  );

  const okCall = calls("c1", "open_page", { url: "https://example.test" });
  const failCall = calls("c2", "open_page", { url: "https://broken.test" });
  const made = agentLoop(calling([x, okCall, failCall]), [named("x"), openPage]);
  const history = await run(made, { messages: question });

  const toolMsg = history[2]!;
  assert.equal(toolMsg.from, "tool");
  assert.equal(toolMsg.content.length, 3);

  const [plainRes, okRes, failRes] = toolMsg.content;
  assert.equal(plainRes!.id, x.id);
  assert.equal(plainRes!.error, undefined);
  assert.equal(plainRes!.settings, undefined);

  assert.equal(okRes!.id, okCall.id);
  assert.equal(okRes!.error, undefined);
  assert.deepEqual(okRes!.settings, {
    anthropic: { cache_control: { type: "ephemeral" } },
  });
  assert.equal(textIn(okRes!.content), "Loaded https://example.test");

  assert.equal(failRes!.id, failCall.id);
  assert.equal(failRes!.error, true);
  assert.equal(failRes!.settings, undefined);
  assert.equal(failRes!.content.length, 2);
  assert.deepEqual(failRes!.content[0], textPart("Failed to load https://broken.test"));
  assert.deepEqual(failRes!.content[1], file("image/png", png));
});

test("`resultTool` returning `null` pauses `agentLoop` / `agentWith` for conditional approval and falls through in `firstAnswer`", async () => {
  const guardedBash = resultTool(
    {
      name: "bash",
      description: "Run a shell command.",
      schema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    async ({ command }) => {
      if (command.startsWith("rm ")) return null;
      return { content: [textPart(`ran:${command}`)] };
    },
  );

  const safeCall = calls("b1", "bash", { command: "git status" });
  const riskyCall = calls("b2", "bash", { command: "rm -rf tmp" });

  // 1. Inside `agentLoop`: safe call runs, risky call stays pending until caller approves.
  const made = agentLoop(calling([safeCall, riskyCall]), [guardedBash]);
  const paused = await run(made, { messages: question });
  assert.deepEqual(
    pendingToolCalls(paused).map((c) => c.id),
    ["b2"],
  );
  const resumed = await run(made, {
    messages: append(paused, toolResult(riskyCall, [textPart("approved:rm")])),
  });
  assert.equal(waitingOn(resumed), "");
  assert.equal(textIn(resumed.at(-1)!.content), "approved:rm and ran:git status");

  // 2. Inside `agentWith` + `Session`: persists partial turn and resumes cleanly.
  let live: readonly AnyMessage[] = [];
  const session: Session = {
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
  };
  const sessionAgent = agentWith(
    calling([safeCall, riskyCall]),
    [guardedBash],
    session,
    sequential,
  );
  for await (const _ of sessionAgent({ messages: question })) {
    // consume until pause
  }
  assert.deepEqual(
    pendingToolCalls(live).map((c) => c.id),
    ["b2"],
  );
  const final = await text(
    sessionAgent({
      messages: append(live, toolResult(riskyCall, [textPart("approved:rm")])),
    }),
  );
  assert.equal(final, "approved:rm and ran:git status");

  // 3. Inside `firstAnswer`: returning `null` falls through to the next handler.
  const fallback: Answer = (call) =>
    toolResult(call, [textPart(`fallback:${call.name}`)], { error: true });
  const combined = firstAnswer(answerWith([guardedBash]), fallback);
  const safeRes = await combined(safeCall);
  assert.ok(safeRes !== null && !safeRes.error);
  assert.equal(textIn(safeRes.content), "ran:git status");

  const riskyRes = await combined(riskyCall);
  assert.ok(riskyRes !== null && riskyRes.error === true);
  assert.equal(textIn(riskyRes.content), "fallback:bash");
});

test("`resultTool` shares `answerWith` error, schema, abort, context, duplicate-name, and direct-call behavior", async () => {
  const controller = new AbortController();
  const seen: unknown[] = [];
  const inspect = resultTool(
    {
      name: "inspect",
      description: "Inspect input.",
      schema: {
        type: "object",
        properties: { item: { type: "string" } },
        required: ["item"],
      },
    },
    async ({ item }, { signal, call }) => {
      seen.push(item, signal, call);
      return { content: [textPart(item)] };
    },
  );

  // Direct call defaults context to `{}` and infers non-null `ToolOutcome` directly.
  const direct = await inspect.answer({ item: "tea" });
  assert.deepEqual(direct, { content: [textPart("tea")] });
  assert.deepEqual(seen, ["tea", undefined, undefined]);

  // Runtime throw becomes `toolFailure`.
  const throwing = resultTool(
    { name: "x", description: "x", schema: none },
    async () => {
      throw new Error("boom");
    },
  );
  const failed = await answerWith([throwing])(x);
  assert.ok(failed !== null && failed.error === true);
  assert.equal(textIn(failed.content), "boom");

  // Invalid model input becomes `toolFailure`.
  const badInput = await answerWith([inspect])(calls("i1", "inspect", {}));
  assert.ok(badInput !== null && badInput.error === true);

  // SchemaError is rethrown, not turned into `toolFailure`.
  const brokenSchema = resultTool(
    {
      name: "x",
      description: "x",
      schema: {
        type: "object",
        properties: { a: { type: "string", pattern: "^a" } },
      },
    },
    async () => ({ content: [textPart("ok")] }),
  );
  await assert.rejects(
    async () => answerWith([brokenSchema])(x),
    isSchemaError,
  );

  // Aborted signal is rethrown, not turned into `toolFailure`.
  const aborted = resultTool(
    { name: "x", description: "x", schema: none },
    async () => {
      controller.abort(new Error("cancelled by user"));
      throw new Error("ignored");
    },
  );
  await assert.rejects(
    async () => answerWith([aborted])(x, controller.signal),
    /cancelled by user/,
  );

  // Duplicate name between a `tool` and a `resultTool` is rejected synchronously.
  assert.throws(
    () => agentLoop(calling([x]), [named("x"), throwing]),
    /two tools are named x/,
  );
});

// ── Custom generic wrappers typed with public exports (#279) ────────────────

test("a generic custom `agentLoop` wrapper typed with `AgentLoopRequest` and `AnyTool` runs mixed `tool` and `resultTool` arrays", async () => {
  const customAgentLoop = <
    R extends AgentLoopRequest,
    C extends Part,
    const T extends readonly AnyTool[],
  >(
    model: (request: R) => AsyncIterable<C>,
    tools: T,
  ): ((request: R) => AsyncIterable<C | ToolResult>) => {
    const specs = tools.map((t) => t.spec);
    const looped = loop(model, answerWith(tools));
    return (request) =>
      looped({
        ...request,
        tools: [...specs, ...(request.tools ?? [])],
      });
  };

  const greet = tool(
    {
      name: "greet",
      description: "Greet a person.",
      schema: {
        type: "object",
        properties: { who: { type: "string" } },
        required: ["who"],
      },
    },
    async ({ who }) => [textPart(`hi ${who}`)],
  );

  const check = resultTool(
    {
      name: "check",
      description: "Check a flag.",
      schema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
    },
    async ({ ok }) => ({
      content: [textPart(ok ? "passed" : "failed")],
      error: !ok,
    }),
  );

  const greetCall = calls("g1", "greet", { who: "Ada" });
  const checkCall = calls("c1", "check", { ok: true });
  const log: Asked[] = [];
  const wrapped = customAgentLoop(calling([greetCall, checkCall], log), [
    greet,
    check,
  ]);

  const history = await run(wrapped, { messages: question, tools: [outside] });
  assert.equal(textIn(history.at(-1)!.content), "hi Ada and passed");
  assert.deepEqual(
    log[0]!.tools?.map((t) => t.name),
    ["greet", "check", "z"],
  );
});

// ── `answerWith(tools, rethrow)` & `withTools()` (#326) ─────────────────────

test("`answerWith(tools, rethrow)` rethrows matching runner errors while isolating `parse()` and `SchemaError`", async () => {
  class FatalError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "FatalError";
    }
  }
  class RecoverableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "RecoverableError";
    }
  }

  const strictInput = {
    type: "object",
    properties: { mode: { type: "string" } },
    required: ["mode"],
  } as const;

  const plain = tool(
    { name: "plain", description: "plain", schema: strictInput },
    async ({ mode }) => {
      if (mode === "fatal") throw new FatalError("budget blown");
      if (mode === "recoverable") throw new RecoverableError("file missing");
      return [textPart("ok")];
    },
  );

  const rich = resultTool(
    { name: "rich", description: "rich", schema: strictInput },
    async ({ mode }) => {
      if (mode === "fatal") throw new FatalError("rich fatal");
      if (mode === "recoverable") throw new RecoverableError("rich missing");
      return { content: [textPart("ok")] };
    },
  );

  const isFatal = (err: unknown) => err instanceof FatalError;
  const answer = answerWith([plain, rich], isFatal);

  // Matching runner errors rethrow for both `tool()` and `resultTool()`.
  await assert.rejects(
    async () => answer(calls("1", "plain", { mode: "fatal" })),
    FatalError,
  );
  await assert.rejects(
    async () => answer(calls("2", "rich", { mode: "fatal" })),
    FatalError,
  );

  // Non-matching runner errors become `toolFailure`.
  const plainFail = await answer(calls("3", "plain", { mode: "recoverable" }));
  assert.ok(plainFail !== null && plainFail.error === true);
  assert.equal(textIn(plainFail.content), "file missing");

  const richFail = await answer(calls("4", "rich", { mode: "recoverable" }));
  assert.ok(richFail !== null && richFail.error === true);
  assert.equal(textIn(richFail.content), "rich missing");

  // Even `rethrow: () => true` keeps invalid model input from `parse()` as `toolFailure`.
  const rethrowAll = answerWith([plain, rich], () => true);
  const badPlain = await rethrowAll(calls("5", "plain", { mode: 123 }));
  assert.ok(badPlain !== null && badPlain.error === true);
  const badRich = await rethrowAll(calls("6", "rich", {}));
  assert.ok(badRich !== null && badRich.error === true);

  // `rethrow: () => false` still rethrows `SchemaError` and aborted `signal`.
  const brokenSchema = tool(
    {
      name: "broken",
      description: "broken",
      schema: {
        type: "object",
        properties: { a: { type: "string", pattern: "^a" } },
      },
    },
    async () => [textPart("ok")],
  );
  await assert.rejects(
    async () => answerWith([brokenSchema], () => false)(calls("7", "broken", { a: "a" })),
    isSchemaError,
  );

  const ac = new AbortController();
  const aborter = tool(
    { name: "aborter", description: "aborter", schema: none },
    async () => {
      ac.abort(new Error("user cancelled"));
      throw new Error("ignored");
    },
  );
  await assert.rejects(
    async () => answerWith([aborter], () => false)(calls("8", "aborter", {}), ac.signal),
    /user cancelled/,
  );

  // When both `rethrow(error)` is true AND `signal` is aborted, the originating error wins.
  const ac2 = new AbortController();
  const fatalAndAbort = tool(
    { name: "fatal_abort", description: "fatal_abort", schema: none },
    async () => {
      const err = new FatalError("originating fatal");
      ac2.abort(new Error("sibling abort"));
      throw err;
    },
  );
  await assert.rejects(
    async () => answerWith([fatalAndAbort], isFatal)(calls("9", "fatal_abort", {}), ac2.signal),
    (err) => err instanceof FatalError && err.message === "originating fatal",
  );
});

test("`withTools()` merges AnyTool and ToolSpec entries, validates duplicates/collisions, and composes with `loop()`", async () => {
  const extraSpec: ToolSpec = {
    name: "extra",
    description: "External spec.",
    schema: none,
  };
  const log: Asked[] = [];
  const xTool = named("x", "from x");
  const wrapped = withTools(
    loop(calling([x], log), answerWith([xTool])),
    [xTool, extraSpec],
  );

  const history = await run(wrapped, { messages: question, tools: [outside] });
  assert.equal(textIn(history.at(-1)!.content), "from x");
  assert.deepEqual(
    log[0]!.tools?.map((t) => t.name),
    ["x", "extra", "z"],
  );

  // Duplicate names throw synchronously on creation (across tools and specs).
  assert.throws(
    () => withTools(calling([]), [xTool, { name: "x", description: "dup", schema: none }]),
    /two tools are named x/,
  );

  // Collision with `request.tools` throws on first stream read before calling provider.
  const hitLog: Asked[] = [];
  const colliding = withTools(calling([], hitLog), [xTool]);
  await assert.rejects(
    async () => run(colliding, { messages: question, tools: [xTool.spec] }),
    /the request has a tool named x/,
  );
  assert.equal(hitLog.length, 0);
});

// ── Fail-fast `parallel()` & stateless `dispatch` on `loop()` / `agentLoop()` (#329) ──

test("`parallel()` aborts sibling calls and awaits teardown on fatal throw, while skipping AbortController on single-call turns", async () => {
  class FatalError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "FatalError";
    }
  }

  let siblingAborted = false;
  let siblingCleanedUp = false;
  let singleCallSignal: AbortSignal | undefined;

  const boom = tool({ name: "x", description: "x", schema: none }, async () => {
    await new Promise((r) => setTimeout(r, 5));
    throw new FatalError("budget blown");
  });

  const slow = tool(
    { name: "y", description: "y", schema: none },
    async (_input, { signal }) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          siblingAborted = true;
          siblingCleanedUp = true;
          reject(signal.reason);
          return;
        }
        const timer = setTimeout(() => resolve([textPart("too late")]), 5000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            siblingAborted = true;
            // Delay teardown slightly to verify `parallel` awaits `allSettled` before rethrowing.
            setTimeout(() => {
              siblingCleanedUp = true;
              reject(signal.reason);
            }, 10);
          },
          { once: true },
        );
      }),
  );

  const probe = tool(
    { name: "p", description: "p", schema: none },
    async (_input, { signal }) => {
      singleCallSignal = signal;
      return [textPart("ok")];
    },
  );

  // Fatal throw in multi-call batch aborts sibling AND awaits sibling teardown before rejecting.
  const fatalLoop = withTools(
    loop(
      calling([x, y]),
      answerWith([boom, slow], (err) => err instanceof FatalError),
    ),
    [boom, slow],
  );
  await assert.rejects(
    async () => run(fatalLoop, { messages: question }),
    FatalError,
  );
  assert.equal(siblingAborted, true);
  assert.equal(siblingCleanedUp, true);

  // Single-call fast path forwards the caller's exact `signal` without wrapping.
  const ac = new AbortController();
  const singleCall = calls("p1", "p", {});
  await run(agentLoop(calling([singleCall]), [probe]), {
    messages: question,
    signal: ac.signal,
  });
  assert.equal(singleCallSignal, ac.signal);

  // Multi-call batch forwards both pre-aborted and in-flight parent `signal.reason`
  // without relying on `AbortSignal.any`.
  const preAborted = new AbortController();
  preAborted.abort(new Error("already cancelled"));
  const seenReasons: unknown[] = [];
  const checkSignal = tool(
    { name: "x", description: "x", schema: none },
    async (_input, { signal }) => {
      seenReasons.push(signal?.reason);
      signal?.throwIfAborted();
      return [textPart("ok")];
    },
  );
  const checkSignalY = tool(
    { name: "y", description: "y", schema: none },
    async (_input, { signal }) => {
      seenReasons.push(signal?.reason);
      signal?.throwIfAborted();
      return [textPart("ok")];
    },
  );
  await assert.rejects(
    async () =>
      run(agentLoop(calling([x, y]), [checkSignal, checkSignalY]), {
        messages: question,
        signal: preAborted.signal,
      }),
    /already cancelled/,
  );
  assert.equal(seenReasons.length, 2);
  assert.ok(seenReasons.every((r) => r instanceof Error && r.message === "already cancelled"));

  const inFlight = new AbortController();
  const waitAbort = (name: string) =>
    tool({ name, description: name, schema: none }, async (_input, { signal }) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
    );
  const running = run(
    agentLoop(calling([x, y]), [waitAbort("x"), waitAbort("y")]),
    { messages: question, signal: inFlight.signal },
  );
  setTimeout(() => inFlight.abort(new Error("parent cancelled mid-batch")), 5);
  await assert.rejects(running, /parent cancelled mid-batch/);
});

test("`loop()` and `agentLoop()` accept stateless `dispatch` (sequential, concurrent re-entry, empty-batch skip, and mismatched ID detection)", async () => {
  const order: string[] = [];
  const slowX = tool({ name: "x", description: "x", schema: none }, async () => {
    order.push("start:x");
    await new Promise((r) => setTimeout(r, 15));
    order.push("end:x");
    return [textPart("x")];
  });
  const fastY = tool({ name: "y", description: "y", schema: none }, async () => {
    order.push("start:y");
    order.push("end:y");
    return [textPart("y")];
  });

  // `agentLoop(..., sequential)` runs tools one-at-a-time in call order with no Session.
  const seqAgent = agentLoop(calling([x, y]), [slowX, fastY], sequential);
  const seqHistory = await run(seqAgent, { messages: question });
  assert.equal(textIn(seqHistory.at(-1)!.content), "x and y");
  assert.deepEqual(order, ["start:x", "end:x", "start:y", "end:y"]);

  // Overlapping concurrent runs on the same stateless `agentLoop(..., sequential)` succeed.
  const [r1, r2] = await Promise.all([
    text(seqAgent({ messages: question })),
    text(seqAgent({ messages: question })),
  ]);
  assert.equal(r1, "x and y");
  assert.equal(r2, "x and y");

  // Custom `Execute` is NOT invoked on normal entry when `calls.length === 0`.
  let batchInvocations = 0;
  const countingDispatch = (answer: Answer): Execute =>
    async function* (batch, signal) {
      batchInvocations++;
      yield* sequential(answer)(batch, signal);
    };
  await run(loop(calling([]), answerWith([]), countingDispatch), {
    messages: question,
  });
  assert.equal(batchInvocations, 0);

  // Mismatched `ToolResult.id` leaves the real call pending and stops the loop safely.
  const wrongIdDispatch = (): Execute =>
    async function* () {
      yield {
        type: "tool_result",
        id: "wrong-id",
        content: [textPart("spoofed")],
      };
    };
  const log: Asked[] = [];
  const mismatchedHistory = await run(
    loop(calling([x], log), answerWith([named("x")]), wrongIdDispatch),
    { messages: question },
  );
  assert.equal(log.length, 1);
  assert.deepEqual(
    pendingToolCalls(mismatchedHistory).map((c) => c.id),
    [x.id],
  );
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
  // @ts-expect-error a runner gives back a promise of text and file parts
  tool({ name: "t", description: "t", schema: none }, () => "done");
  // @ts-expect-error a runner reads only what its schema names
  tool(weather.spec, async ({ country }) => [textPart(country)]);
  // @ts-expect-error Answer uses `null` (not `undefined`) for unhandled calls (#275)
  const _undefinedAnswer: Answer = () => undefined;
  // @ts-expect-error Answer catches accidental missing return branches under strictNullChecks (#275)
  const _missingReturn: Answer = async (call) => {
    if (call.name === "x") return toolResult(call, [textPart("ok")]);
  };
  // @ts-expect-error resultTool rejects `undefined` (missing return branch) under strictNullChecks (#80)
  const _missingOutcome = resultTool(weather.spec, async ({ city }) => {
    if (city === "Lima") return { content: [textPart("ok")] };
  });
  // @ts-expect-error resultTool reads only what its schema names (#80)
  const _badField = resultTool(weather.spec, async ({ country }) => ({
    content: [textPart(country)],
  }));
  // Non-deferring `resultTool` infers `ToolOutcome` directly without `| null`.
  const nonDeferring = resultTool(weather.spec, async ({ city }) => ({
    content: [textPart(city)],
  }));
  const _directOutcome: Promise<ToolOutcome> = nonDeferring.answer({
    city: "Lima",
  });
  // Deferring `resultTool` infers `ToolOutcome | null` and satisfies `ResultTool`.
  const deferring = resultTool(weather.spec, async ({ city }) =>
    city === "secret" ? null : { content: [textPart(city)] },
  );
  const _maybeOutcome: Promise<ToolOutcome | null> = deferring.answer({
    city: "Lima",
  });
  const _asResultTool: ResultTool<typeof weather.spec> = deferring;
  void [
    _undefinedAnswer,
    _missingReturn,
    _missingOutcome,
    _badField,
    _directOutcome,
    _maybeOutcome,
    _asResultTool,
  ];
});

// A model whose request names no `system` works directly with `agentLoop`.
void ((model: Takes<{ messages: readonly AnyMessage[] }, Part>) => {
  agentLoop(model, [weather]);
});

// Against Anthropic's provider, which is named here for its types alone.
void ((claude: Takes<AnthropicRequest, AnthropicOut | End>) => {
  // What `agentLoop` returns accepts the exact same request (including
  // Anthropic-specific `system` hints like `cache_control`) and yields the
  // provider's own parts, so it substitutes anywhere `claude` does.
  const looped = agentLoop(claude, [weather]);
  looped satisfies Takes<AnthropicRequest, AnthropicOut | ToolResult | End>;

  const nested = agentLoop(looped, []);
  return nested({
    messages: [],
    system: [
      {
        type: "text",
        text: "You say what the weather is.",
        settings: { anthropic: { cache_control: { type: "ephemeral" } } },
      },
    ],
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
});

// Typed Ends flow through `agentLoop` (and nested `agentLoop`) into `collect()` (#143).
void (async (
  claude: ReturnType<typeof import("@ai-patterns/provider-anthropic").anthropic>,
) => {
  const looped = agentLoop(claude, [weather]);
  const nested = agentLoop(looped, []);
  const reply = await collect(
    nested({
      messages: [],
      settings: { model: "claude-opus-5-5", max_tokens: 1024 },
    }),
  );
  const turn = reply.at(-1);
  if (turn?.from === "model") {
    const stopSeq: string | null | undefined = turn.details?.anthropic?.stop_sequence;
    const reqId: string | null | undefined = turn.details?.anthropic?.request_id;
    void [stopSeq, reqId];
  }
});

// Generic wrappers constrained with `LoopRequest` / `AgentLoopRequest` and `AnyTool`
// preserve provider-specific request and output types under `tsc --strict` (#279).
void ((claude: Takes<AnthropicRequest, AnthropicOut | End>) => {
  const customLoop = <R extends LoopRequest, C extends Part>(
    model: (request: R) => AsyncIterable<C>,
    answer: Answer,
  ): ((request: R) => AsyncIterable<C | ToolResult>) => loop(model, answer);

  const customAgent = <
    R extends AgentLoopRequest,
    C extends Part,
    const T extends readonly AnyTool[],
  >(
    model: (request: R) => AsyncIterable<C>,
    tools: T,
  ): ((request: R) => AsyncIterable<C | ToolResult>) => {
    const specs = tools.map((t) => t.spec);
    const looped = customLoop(model, answerWith(tools));
    return (request) =>
      looped({ ...request, tools: [...specs, ...(request.tools ?? [])] });
  };

  const rich = resultTool(weather.spec, async ({ city }) => ({
    content: [textPart(city)],
  }));
  const wrapped = customAgent(claude, [weather, rich]);
  const withToolsWrapped = withTools(
    loop(claude, answerWith([weather, rich], () => false), sequential),
    [weather, rich, outside],
  );
  withToolsWrapped satisfies Takes<
    AnthropicRequest,
    AnthropicOut | ToolResult | End
  >;
  const seqAgentLoop = agentLoop(claude, [weather, rich], sequential);
  seqAgentLoop satisfies Takes<
    AnthropicRequest,
    AnthropicOut | ToolResult | End
  >;
  wrapped satisfies Takes<AnthropicRequest, AnthropicOut | ToolResult | End>;
});
