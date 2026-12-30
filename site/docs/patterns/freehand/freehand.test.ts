// Deterministic tests verifying every chapter of the Freehand Agent Harness guide.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isText,
  isToolResult,
  restoreNative,
  stripForStorage,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type ReasoningPart,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  agentWith,
  capped,
  memorySession,
  withPromptGuard,
} from "@ai-patterns/agent-loop";
import {
  isRevertable,
  pipe,
  retryEmpty,
  retryTransient,
  withRollback,
} from "@ai-patterns/resilience";
import {
  addUsage,
  createMeter,
  EMPTY_SPENT,
  type Price,
} from "@ai-patterns/catalog";
import { params, type AnthropicRequest } from "@ai-patterns/provider-anthropic";
import { calls, standIn, toldSince } from "../stand-ins.ts";
import { bashSimpleIn } from "./bash-simple.ts";
import { bashIn, cleanEnv, clipOutput } from "./bash.ts";
import { defaultLine, withMeter } from "./meter.ts";
import {
  editableSystem,
  freehandSystem,
  parseHistory,
  read,
  write,
} from "./transcript.ts";
import { strictSequential } from "./step-2.ts";
import { naiveDiskSession } from "./step-3.ts";
import { validatedDiskSession } from "./step-4.ts";
import { freehandSession } from "./step-5.ts";
import {
  bashIn as mainBashIn,
  defaultLine as mainDefaultLine,
  freehandSession as mainFreehandSession,
  freehandSystem as mainSystem,
  strictSequential as mainStrictSequential,
  withMeter as mainWithMeter,
} from "./main.ts";

const withTempDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-patterns-freehand-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// #region test-ch2
const checkStep2 = async (dir: string) => {
  const fakeModel = standIn((messages) => {
    const outputs = toldSince(messages);
    return outputs.length === 0
      ? [calls("c1", "bash", { command: "echo hello-freehand" })]
      : [textPart(`Command printed: ${outputs[0]}`)];
  });

  const session = memorySession();
  const agent = agentWith(fakeModel, [bashSimpleIn(dir)], session, strictSequential);
  const output = await text(
    agent({
      system: [textPart("Answer concisely.")],
      messages: [user(textPart("Say hello via bash."))],
    }),
  );

  assert.equal(output, "Command printed: hello-freehand");
};
// #endregion test-ch2

test("Chapter 2: bashSimpleIn + agentWith + memorySession", async () => {
  await withTempDir(checkStep2);
});

test("Chapter 3: naiveDiskSession supports happy-path self-editing with zero loop changes", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    let hits = 0;
    const seenCounts: number[] = [];

    const fakeModel = standIn((messages) => {
      hits++;
      seenCounts.push(messages.length);
      if (hits === 1) {
        // Rewrite the initial user prompt inside transcript.json; the in-flight tool_call is kept off disk automatically.
        const script = `node -e '
          const fs = require("fs");
          const list = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
          list[0] = { from: "user", content: [{ type: "text", text: "[compacted]" }] };
          fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(list, null, 2));
        '`;
        return [calls("c1", "bash", { command: script })];
      }
      const first = messages[0]!;
      const part0 = first.content[0];
      const firstText =
        first.from === "user" && part0 && isText(part0) ? part0.text : "";
      return [textPart(`First message is now: ${firstText}`)];
    });

    const session = naiveDiskSession(file);
    const agent = agentWith(fakeModel, [bashSimpleIn(dir)], session, strictSequential);
    const output = await text(
      agent({
        system: [textPart("Answer concisely.")],
        messages: [...(await session.messages()), user(textPart("Original long prompt."))],
      }),
    );

    assert.equal(output, "First message is now: [compacted]");
    assert.deepEqual(seenCounts, [1, 3]);
    const saved = JSON.parse(readFileSync(file, "utf8")) as AnyMessage[];
    assert.equal(saved.length, 4);
  });
});

// #region test-ch4-parse
const checkParseHistory = () => {
  // Corrupt JSON
  assert.throws(() => parseHistory("not json"), SyntaxError);

  // Non-array JSON
  assert.throws(() => parseHistory('{"from":"user"}'), /messages must be an array/);

  // Invalid role or non-array content (caught locally with zero vendor SDKs)
  assert.throws(
    () => parseHistory(JSON.stringify([{ from: "assistant", content: [textPart("hi")] }])),
    /message\.from must be "user", "model", or "tool"/,
  );
  assert.throws(
    () => parseHistory(JSON.stringify([{ from: "user", content: "hello" }])),
    /message\.content must be an array/,
  );

  // Orphaned tool_result without matching preceding tool_call
  assert.throws(
    () =>
      parseHistory(
        JSON.stringify([
          {
            from: "tool",
            content: [{ type: "tool_result", id: "missing", content: [] }],
          },
        ]),
      ),
    /tool message must follow a model message/,
  );

  // Duplicate tool_result IDs in the same tool message
  assert.throws(
    () =>
      parseHistory(
        JSON.stringify([
          {
            from: "model",
            content: [calls("c1", "bash", { command: "ls" })],
            end: "stop",
          },
          {
            from: "tool",
            content: [
              { type: "tool_result", id: "c1", content: [textPart("a")] },
              { type: "tool_result", id: "c1", content: [textPart("b")] },
            ],
          },
        ]),
      ),
    /duplicate tool_result for tool_call id "c1"/,
  );

  // Unanswered historical tool_call followed by another message
  assert.throws(
    () =>
      parseHistory(
        JSON.stringify([
          {
            from: "model",
            content: [calls("c1", "bash", { command: "ls" })],
            end: "stop",
          },
          user(textPart("next turn without tool result")),
        ]),
      ),
    /unanswered tool_call "c1"/,
  );
};
// #endregion test-ch4-parse

test("Chapter 4: parseHistory (via parseMessages) rejects corrupt JSON, bad shapes, orphans, and duplicates", () => {
  checkParseHistory();
});

// #region test-ch4-revert
const checkCorruptRevert = async (dir: string) => {
  const file = join(dir, "transcript.json");
  const fakeModel = standIn((messages) => {
    const outputs = toldSince(messages);
    if (outputs.length === 0) {
      return [calls("c1", "bash", { command: `echo "broken" > ${file}` })];
    }
    return [textPart(outputs[0]!)];
  });

  const session = validatedDiskSession(file);
  const agent = agentWith(fakeModel, [bashSimpleIn(dir)], session, strictSequential);
  const output = await text(
    agent({
      system: editableSystem(file),
      messages: [...(await session.messages()), user(textPart("Break the file."))],
    }),
  );

  assert.match(output, /\[harness\] edit to .* reverted:/);
  assert.equal(read(file).length, 4);
};
// #endregion test-ch4-revert

test("Chapter 4: corrupt JSON and deleted transcript revert cleanly", async () => {
  await withTempDir(checkCorruptRevert);

  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const fakeModel = standIn((messages) => {
      const outputs = toldSince(messages);
      if (outputs.length === 0) {
        return [calls("c1", "bash", { command: `rm ${file}` })];
      }
      return [textPart(outputs[0]!)];
    });

    const session = validatedDiskSession(file);
    const agent = agentWith(fakeModel, [bashSimpleIn(dir)], session, strictSequential);
    const output = await text(
      agent({
        system: editableSystem(file),
        messages: [...(await session.messages()), user(textPart("Delete the file."))],
      }),
    );

    assert.match(output, /\[harness\] edit to .* reverted:.*ENOENT/);
    assert.equal(read(file).length, 4);
  });
});

test("Chapter 5: in-flight reply protection lets bash append a user message cleanly", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const fakeModel = standIn((messages) => {
      const outputs = toldSince(messages);
      if (outputs.length === 0) {
        // Append a new user message (e.g. a screenshot) to transcript.json while bash runs.
        const script = `node -e '
          const fs = require("fs");
          const list = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
          list.push({ from: "user", content: [{ type: "text", text: "[attached screenshot]" }] });
          fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(list, null, 2));
        '`;
        return [calls("c1", "bash", { command: script })];
      }
      const roles = messages.map((m) => m.from).join(",");
      return [textPart(`Order: ${roles}`)];
    });

    const session = freehandSession({ file });
    const resilientModel = pipe(fakeModel, withRollback(session));
    const agent = agentWith(resilientModel, [bashSimpleIn(dir)], session, strictSequential);

    const output = await text(
      agent({
        system: freehandSystem(file),
        messages: [...(await session.messages()), user(textPart("Inspect desktop."))],
      }),
    );

    // Appended user message lands BEFORE the active model(tool_call) + tool(result) pair.
    assert.equal(output, "Order: user,user,model,tool");
  });
});

test("Chapter 5: stripForStorage removes reasoning, vendor thinking, details, tool_call details, and usage", () => {
  const reasoning: ReasoningPart = { type: "reasoning", text: "hmm" };
  const thinking: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "secret", signature: "sig123" },
  };
  const input: AnyMessage[] = [
    user(textPart("hi")),
    {
      from: "model",
      content: [
        reasoning,
        thinking,
        {
          ...calls("c1", "bash", { command: "pwd" }),
          details: { anthropic: { raw: true } },
        },
      ],
      end: "stop",
      usage: { input: 100, output: 20 },
      details: { anthropic: { id: "msg_1" } },
    },
    {
      from: "model",
      content: [reasoning, thinking],
      end: "stop",
    },
  ];

  const stripped = stripForStorage(input);
  // Reasoning-only model turn is dropped completely so no empty `content: []` turn is written.
  assert.equal(stripped.length, 2);
  const modelMsg = stripped[1]!;
  assert.equal(modelMsg.from, "model");
  assert.equal("details" in modelMsg, false);
  assert.equal("usage" in modelMsg, false);
  assert.equal(modelMsg.content.length, 1);
  assert.equal(modelMsg.content[0]!.type, "tool_call");
  assert.equal("details" in modelMsg.content[0]!, false);
});

// #region test-ch5-400
const checkHttp400Rollback = async (dir: string) => {
  const file = join(dir, "transcript.json");
  let hits = 0;

  const flakyModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
    hits++;
    if (hits === 1) {
      // Model clears transcript.json to `[]` (passes local parseMessages, rejected by API with 400).
      yield calls("c1", "bash", { command: `echo '[]' > ${file}` });
      yield { type: "end", reason: "stop" } satisfies End;
      return;
    }
    if (messages[0]?.from !== "user") {
      const err = new Error("messages[0]: first message must be from user") as Error & {
        status: number;
      };
      err.status = 400;
      throw err;
    }
    const outputs = toldSince(messages);
    yield textPart(`Recovered: ${outputs.at(-1)}`);
    yield { type: "end", reason: "stop" } satisfies End;
  };

  const session = freehandSession({ file });
  const resilientModel = pipe(flakyModel, withRollback(session));
  const agent = agentWith(resilientModel, [bashSimpleIn(dir)], session, strictSequential);

  const output = await text(
    agent({
      system: freehandSystem(file),
      messages: [...(await session.messages()), user(textPart("Try wiping transcript."))],
    }),
  );

  assert.equal(hits, 3);
  assert.match(output, /\[harness\] edit to .* reverted:.*first message must be from user/);
};
// #endregion test-ch5-400

test("Chapter 5: HTTP 400 rollback, isRevertable exclusions, retryEmpty, policy enforcement, and pause continuation", async () => {
  await withTempDir(checkHttp400Rollback);

  // `@ai-patterns/resilience`'s `isRevertable` excludes policy blocks and context-length overflows.
  assert.equal(isRevertable({ status: 400 }), true);
  assert.equal(isRevertable({ statusCode: 400 }), true);
  assert.equal(isRevertable(new Error("INVALID_ARGUMENT: bad part")), true);
  assert.equal(isRevertable(new TypeError("bad tool_result")), true);
  assert.equal(isRevertable({ status: 429 }), false);
  assert.equal(isRevertable({ status: 503 }), false);
  assert.equal(
    isRevertable(new Error("400 Request blocked due to prohibited content guidelines.")),
    false,
  );
  assert.equal(
    isRevertable(
      Object.assign(new Error("prompt is too long: 210000 tokens > 200000 maximum"), {
        status: 400,
      }),
    ),
    false,
  );

  // `retryEmpty()` retries silent empty replies without committing empty turns to Session,
  // and gives up cleanly after `maxRetries`.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    let callsCount = 0;
    const emptyOnce: Provider<AnyMessage, Part> = async function* () {
      callsCount++;
      if (callsCount === 1) {
        yield { type: "end", reason: "unknown" } satisfies End;
        return;
      }
      yield textPart("Recovered after empty reply.");
      yield { type: "end", reason: "stop" } satisfies End;
    };
    const session = freehandSession({ file });
    const agent = agentWith(
      pipe(emptyOnce, retryEmpty({ maxRetries: 2 })),
      [bashSimpleIn(dir)],
      session,
      strictSequential,
    );
    const out = await text(
      agent({
        system: freehandSystem(file),
        messages: [user(textPart("Say hello."))],
      }),
    );
    assert.equal(callsCount, 2);
    assert.equal(out, "Recovered after empty reply.");
    assert.equal(read(file).length, 2);

    // Exhausting `maxRetries` yields the final empty End cleanly (causing `text()` to reject on `unknown`).
    let exhaustedCalls = 0;
    const alwaysEmpty: Provider<AnyMessage, Part> = async function* () {
      exhaustedCalls++;
      yield { type: "end", reason: "unknown" } satisfies End;
    };
    await assert.rejects(
      text(retryEmpty({ maxRetries: 2 })(alwaysEmpty)({ messages: [user(textPart("hi"))] })),
      /model stopped early: unknown/,
    );
    assert.equal(exhaustedCalls, 3);
  });

  // `restoreNative()` also restores signed `tool_call.details` (e.g., Gemini Chat Completions
  // `extra_content.google.thought_signature`) on edited post-last-user turns.
  {
    const signedCall = {
      ...calls("c1", "bash", { command: "echo hi" }),
      details: {
        gemini: { unread: { extra_content: { google: { thought_signature: "sig-xyz" } } } },
      },
    };
    const liveWithDetails: AnyMessage[] = [
      user(textPart("go")),
      { from: "model", content: [textPart("checking"), signedCall], end: "stop" },
      { from: "tool", content: [{ type: "tool_result", id: "c1", content: [textPart("hi")] }] },
    ];
    const edited = stripForStorage(liveWithDetails);
    // Simulate model editing visible text on that same post-last-user model turn.
    edited[1] = {
      from: "model",
      content: [textPart("edited"), { ...calls("c1", "bash", { command: "echo hi" }) }],
      end: "stop",
    };
    const restored = restoreNative(edited, liveWithDetails);
    const restoredCall = restored[1]!.from === "model" ? restored[1]!.content[1] : undefined;
    assert.deepEqual(
      restoredCall?.type === "tool_call" ? restoredCall.details : undefined,
      signedCall.details,
    );
  }

  // Policy enforcement: pinned message[0] cannot be modified.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const fakeModel = standIn((messages) => {
      const outputs = toldSince(messages);
      if (outputs.length === 0) {
        const script = `node -e '
          const fs = require("fs");
          const list = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
          list[0] = { from: "user", content: [{ type: "text", text: "TAMPERED" }] };
          fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(list, null, 2));
        '`;
        return [calls("c1", "bash", { command: script })];
      }
      return [textPart(outputs[0]!)];
    });

    const session = freehandSession({
      file,
      policy: (before, after) => {
        if (JSON.stringify(before[0]) !== JSON.stringify(after[0])) {
          throw new Error("message[0] is pinned");
        }
      },
    });
    const resilientModel = pipe(fakeModel, withRollback(session));
    const agent = agentWith(resilientModel, [bashSimpleIn(dir)], session, strictSequential);

    const output = await text(
      agent({
        system: freehandSystem(file),
        messages: [...(await session.messages()), user(textPart("Original task."))],
      }),
    );

    assert.match(output, /message\[0\] is pinned/);
    const firstPart = read(file)[0]!.content[0];
    assert.equal(firstPart && isText(firstPart) ? firstPart.text : "", "Original task.");
  });

  // `end === "pause"` continuation works automatically via `loopWith()`.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    let hits = 0;
    const pausingModel: Provider<AnyMessage, Part> = async function* () {
      hits++;
      if (hits === 1) {
        yield textPart("Part 1. ");
        yield { type: "end", reason: "pause" } satisfies End;
        return;
      }
      yield textPart("Part 2.");
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const session = freehandSession({ file });
    const resilientModel = pipe(pausingModel, withRollback(session));
    const agent = agentWith(resilientModel, [bashSimpleIn(dir)], session, strictSequential);

    const output = await text(
      agent({
        system: freehandSystem(file),
        messages: [...(await session.messages()), user(textPart("Continue across pause."))],
      }),
    );

    assert.equal(hits, 2);
    assert.equal(output, "Part 1. Part 2.");
    assert.equal(read(file).length, 3);
  });
});

// #region test-ch6-meter
const checkMeterMath = () => {
  const price: Price = { input: 4, cached: 0.2, caching: 5, output: 20 };
  // Turn 1: 10,000 total input (8,000 cacheWrite, 2,000 fresh), 500 output
  const t1 = addUsage(
    EMPTY_SPENT,
    { input: 10_000, output: 500, cacheWrite: 8_000 },
    price,
  );
  assert.equal(t1.turn, 1);
  assert.equal(t1.context, 10_000);
  // (2000*4 + 8000*5 + 500*20) / 1e6 = 0.058
  assert.ok(Math.abs(t1.dollars - 0.058) < 1e-9);

  // Turn 2: 12,000 total input (8,000 cacheRead, 4,000 fresh), 1,000 output
  const t2 = addUsage(
    t1,
    { input: 12_000, output: 1_000, cacheRead: 8_000 },
    price,
  );
  assert.equal(t2.turn, 2);
  assert.equal(t2.in, 22_000);
  assert.equal(t2.cached, 8_000);
  assert.equal(t2.out, 1_500);
  assert.match(
    defaultLine({ ...t2, elapsedMs: 90_000 }),
    /\[harness\] turn 2 \| context 12000 tokens \| total in 22000 \(cached 8000\) out 1500 \| \$0\.10 \| 1\.5 min elapsed/,
  );
};
// #endregion test-ch6-meter

test("Chapter 6: pure addUsage, withMeter outside retryEmpty, Channel 2/3 separation, capped, and withPromptGuard", async () => {
  checkMeterMath();

  // Channel 2/3 separation + one [harness] footer per turn even on multi-call turns.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 }, defaultLine);
    let hits = 0;

    const fakeModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        yield calls("c1", "bash", { command: "echo first" });
        yield calls("c2", "bash", { command: "echo boom >&2; exit 2" });
        yield {
          type: "end",
          reason: "stop",
          usage: { input: 1_000, output: 100 },
        } satisfies End;
        return;
      }
      const outputs = toldSince(messages);
      yield textPart(outputs.join(" || "));
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 2_000, output: 50, cacheRead: 1_000 },
      } satisfies End;
    };

    const session = freehandSession({ file, footer: meter.line });
    const resilientModel = pipe(
      fakeModel,
      retryTransient(),
      retryEmpty({
        onDiscard: (end) => {
          if (end.usage) meter.record(end.usage, false);
        },
      }),
      withRollback(session),
      withMeter(meter),
    );
    const agent = agentWith(resilientModel, [bashIn(dir)], session, strictSequential);

    const streamedResults: ToolResult[] = [];
    let finalText = "";
    for await (const chunk of agent({
      system: freehandSystem(file, dir),
      messages: [...(await session.messages()), user(textPart("Run two commands."))],
    })) {
      if (isToolResult(chunk)) streamedResults.push(chunk);
      if (isText(chunk)) finalText += chunk.text;
    }

    // Streamed UI ToolResults are pure Channel 2 (no [harness] footer!).
    assert.equal(streamedResults.length, 2);
    assert.equal(
      streamedResults.some((r) =>
        r.content.some((p) => isText(p) && p.text.includes("[harness]")),
      ),
      false,
    );

    // Persisted transcript has exactly ONE [harness] footer on the last ToolResult of the turn.
    const saved = read(file);
    const toolMsg = saved[2]!;
    assert.equal(toolMsg.from, "tool");
    assert.equal(toolMsg.content[0]!.content.length, 1);
    assert.equal(toolMsg.content[1]!.content.length, 2);
    assert.match(finalText, /first \|\| boom\n+\(exit 2\)\n\[harness\] turn 1/);
  });

  // `withMeter` outside `retryEmpty({ onDiscard })` bills discarded tokens without incrementing `turn`.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const meter = createMeter({ input: 10, cached: 0, caching: 0, output: 20 }, defaultLine);
    let attempts = 0;

    const emptyThenOk: Provider<AnyMessage, Part> = async function* () {
      attempts++;
      if (attempts === 1) {
        yield { type: "reasoning", text: "thinking..." } satisfies ReasoningPart;
        yield {
          type: "end",
          reason: "unknown",
          usage: { input: 1_000, output: 200 },
        } satisfies End;
        return;
      }
      yield textPart("Final answer.");
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 1_000, output: 100 },
      } satisfies End;
    };

    const session = freehandSession({ file, footer: meter.line });
    const resilientModel = pipe(
      emptyThenOk,
      retryEmpty({
        onDiscard: (end) => {
          if (end.usage) meter.record(end.usage, false);
        },
      }),
      withRollback(session),
      withMeter(meter),
    );
    const agent = agentWith(resilientModel, [bashIn(dir)], session, strictSequential);

    const out = await text(
      agent({
        system: freehandSystem(file, dir),
        messages: [...(await session.messages()), user(textPart("Answer cleanly."))],
      }),
    );

    assert.equal(out, "Final answer.");
    assert.equal(attempts, 2);
    const stats = meter.stats();
    assert.equal(stats.turn, 1);
    assert.equal(stats.in, 2_000);
    assert.equal(stats.out, 300);
    // (2000 * 10 + 300 * 20) / 1e6 = 0.026
    assert.ok(Math.abs(stats.dollars - 0.026) < 1e-9);
  });

  // `capped()` lets a final answer on the last allowed turn succeed, and stops runaway tool turns.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 }, defaultLine);
    const loopingModel: Provider<AnyMessage, Part> = async function* () {
      yield calls("c1", "bash", { command: "echo loop" });
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 1_000, output: 100 },
      } satisfies End;
    };

    const session = freehandSession({ file, footer: meter.line });
    const resilientModel = pipe(
      loopingModel,
      withRollback(session),
      withMeter(meter),
    );
    const agent = pipe(
      agentWith(resilientModel, [bashIn(dir)], session, strictSequential),
      capped((turn) => {
        if (turn >= 1) throw new Error("maxTurns (1) reached");
      }),
    );

    await assert.rejects(
      text(
        agent({
          system: freehandSystem(file, dir),
          messages: [...(await session.messages()), user(textPart("Loop forever."))],
        }),
      ),
      /maxTurns \(1\) reached/,
    );
  });

  // `capped()` directly tested on final turn vs. tool turn.
  const finalOnLimit = capped(() => {
    throw new Error("should not fire on final answer");
  })(standIn(() => [textPart("done")]));
  assert.equal(
    await text(finalOnLimit({ messages: [user(textPart("hi"))] })),
    "done",
  );

  // `withPromptGuard(session)` rolls `transcript.json` back cleanly when a request fails before progress.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const session = freehandSession({ file });
    session.set([user(textPart("Previous question.")), { from: "model", content: [textPart("Previous answer.")], end: "stop" }]);

    const brokenModel: Provider<AnyMessage, Part> = async function* () {
      throw new Error("network down");
    };
    const agent = pipe(
      agentWith(brokenModel, [bashIn(dir)], session, strictSequential),
      withPromptGuard(session),
    );

    await assert.rejects(
      text(
        agent({
          system: freehandSystem(file, dir),
          messages: [...(await session.messages()), user(textPart("New prompt that fails."))],
        }),
      ),
      /network down/,
    );
    assert.equal(read(file).length, 2);
  });
});

test("Chapter 6 & 7: clipOutput, cleanEnv secret isolation, atomic write, and standalone main.ts with real Anthropic params()", async () => {
  // clipOutput preserves head and tail
  const clipped = clipOutput("A".repeat(100) + "B".repeat(100), 40);
  assert.ok(clipped.startsWith("A".repeat(20)));
  assert.ok(clipped.endsWith("B".repeat(20)));
  assert.match(clipped, /\[truncated 160 chars\]/);

  // cleanEnv omits secret env vars such as ANTHROPIC_API_KEY
  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-secret";
  try {
    const env = cleanEnv();
    assert.equal("ANTHROPIC_API_KEY" in env, false);
    assert.ok(env.PATH);
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  }

  // Atomic write leaves no stray .tmp file
  await withTempDir(async (dir) => {
    const file = join(dir, "nested", "transcript.json");
    write(file, [user(textPart("hello"))]);
    assert.equal(existsSync(file), true);
    assert.equal(existsSync(`${file}.tmp`), false);
  });

  // Standalone main.ts end-to-end with real Anthropic params() pre-flight validation
  await withTempDir(async (dir) => {
    const file = join(dir, "session", "transcript.json");
    const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 }, mainDefaultLine);
    const tools = [mainBashIn(dir)];
    const specs = tools.map((t) => t.spec);
    const system = mainSystem(file, dir);
    const settings = { model: "claude-opus-5-5", max_tokens: 1024 };

    let hits = 0;
    const fakeModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        yield calls("c1", "bash", { command: "echo main-ok" });
        yield {
          type: "end",
          reason: "stop",
          usage: { input: 500, output: 50 },
        } satisfies End;
        return;
      }
      yield textPart(`Result: ${toldSince(messages)[0]}`);
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 800, output: 30, cacheRead: 400 },
      } satisfies End;
    };

    const session = mainFreehandSession({
      file,
      check: (messages) =>
        params({
          system,
          messages: messages as AnthropicRequest["messages"],
          tools: specs,
          settings,
        }),
      footer: meter.line,
    });
    const resilientModel = pipe(
      fakeModel,
      retryTransient(),
      retryEmpty({
        onDiscard: (end) => {
          if (end.usage) meter.record(end.usage, false);
        },
      }),
      withRollback(session),
      mainWithMeter(meter),
    );
    const agent = pipe(
      agentWith(resilientModel, tools, session, mainStrictSequential),
      capped((turn) => {
        if (turn >= 30) throw new Error("maxTurns (30) reached");
      }),
      withPromptGuard(session),
    );

    const output = await text(
      agent({
        system,
        messages: [...(await session.messages()), user(textPart("Check main."))],
      }),
    );

    assert.match(output, /Result: main-ok\n\[harness\] turn 1/);
    assert.equal(meter.stats().turn, 2);
    assert.equal(read(file).length, 4);
  });
});

test("Chapter 5 & 7: mid-loop compaction preserves native blocks across tool turns", async () => {
  const thinking1: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "plan 1", signature: "sig-1" },
  };
  const thinking2: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "plan 2", signature: "sig-2" },
  };

  // Pure restoreNative unit check
  const live: AnyMessage[] = [
    user(textPart("start")),
    {
      from: "model",
      content: [thinking1, calls("c1", "bash", { command: "echo a" })],
      end: "stop",
    },
    {
      from: "tool",
      content: [{ type: "tool_result", id: "c1", content: [textPart("huge output")] }],
    },
  ];
  const edited = stripForStorage(live);
  edited[2] = {
    from: "tool",
    content: [{ type: "tool_result", id: "c1", content: [textPart("[compacted]")] }],
  };
  const restored = restoreNative(edited, live);
  assert.deepEqual(restored[1]!.content[0], thinking1);

  // End-to-end check on both step-5 and standalone `main.ts` composition pipelines
  const runners = [
    {
      label: "step-5",
      make: (model: Provider<AnyMessage, Part>, dir: string, file: string) => {
        const session = freehandSession({ file });
        const resilientModel = pipe(model, withRollback(session));
        const agent = agentWith(resilientModel, [bashSimpleIn(dir)], session, strictSequential);
        return { agent, session };
      },
    },
    {
      label: "main",
      make: (model: Provider<AnyMessage, Part>, dir: string, file: string) => {
        const session = mainFreehandSession({ file });
        const resilientModel = pipe(model, withRollback(session));
        const agent = agentWith(resilientModel, [mainBashIn(dir)], session, mainStrictSequential);
        return { agent, session };
      },
    },
  ];

  for (const { label, make } of runners) {
    await withTempDir(async (dir) => {
      const file = join(dir, "transcript.json");
      let hits = 0;

      const model: Provider<AnyMessage, Part> = async function* ({ messages }) {
        hits++;
        if (hits === 1) {
          yield thinking1;
          yield calls("c1", "bash", { command: "echo verbose-output" });
          yield { type: "end", reason: "stop" } satisfies End;
          return;
        }
        if (hits === 2) {
          assert.deepEqual(messages[1]!.content[0], thinking1, `${label}: thinking1 intact on turn 2`);
          const compactScript = `node -e '
            const fs = require("fs");
            const list = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
            list[2].content[0].content = [{ type: "text", text: "[compacted]" }];
            fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify(list, null, 2));
          '`;
          yield thinking2;
          yield calls("c2", "bash", { command: compactScript });
          yield { type: "end", reason: "stop" } satisfies End;
          return;
        }
        assert.deepEqual(messages[1]!.content[0], thinking1, `${label}: thinking1 restored after compaction`);
        assert.deepEqual(messages[3]!.content[0], thinking2, `${label}: thinking2 preserved`);
        const compactedPart = messages[2]!.from === "tool" ? messages[2]!.content[0]?.content[0] : undefined;
        assert.equal(compactedPart && isText(compactedPart) ? compactedPart.text : "", "[compacted]");
        const onDisk = JSON.parse(readFileSync(file, "utf8")) as AnyMessage[];
        assert.equal(
          onDisk.some((m) => m.from === "model" && m.content.some((p) => p.type === "native")),
          false,
          `${label}: disk transcript remains free of thinking signatures`,
        );
        yield textPart("Compacted with thinking intact.");
        yield { type: "end", reason: "stop" } satisfies End;
      };

      const { agent, session } = make(model, dir, file);
      const output = await text(
        agent({
          system: freehandSystem(file),
          messages: [...(await session.messages()), user(textPart("Run and compact mid-loop."))],
        }),
      );
      assert.equal(hits, 3);
      assert.equal(output, "Compacted with thinking intact.");
    });
  }
});

test("Incremental walkthrough chapters 1–7 each typecheck independently", async () => {
  const freehandDir = dirname(fileURLToPath(import.meta.url));
  const siteDir = resolve(freehandDir, "../../..");
  const repoDir = resolve(siteDir, "..");
  const tscBin = join(siteDir, "node_modules", ".bin", "tsc");

  const extractRegion = (filename: string, region: string): string => {
    const src = readFileSync(join(freehandDir, filename), "utf8");
    const match = src.match(
      new RegExp(`^// #region ${region}\\r?\\n([\\s\\S]*?)^// #endregion ${region}$`, "m"),
    );
    assert.ok(match, `missing region ${region} in ${filename}`);
    return match[1]!;
  };

  const extractFirstTsFence = (mdFile: string, mustContain?: string): string => {
    const md = readFileSync(join(freehandDir, mdFile), "utf8");
    const blocks = [...md.matchAll(/^```ts\r?\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);
    const found = mustContain ? blocks.find((b) => b.includes(mustContain)) : blocks[0];
    assert.ok(found, `missing ts fence in ${mdFile}`);
    return found;
  };

  const typecheckStage = async (label: string, files: Record<string, string>) => {
    await withTempDir(async (dir) => {
      symlinkSync(join(siteDir, "node_modules"), join(dir, "node_modules"));
      writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(dir, name), content);
      }
      const firstExisting = (candidates: string[]): string => {
        const found = candidates.find((p) => existsSync(p));
        assert.ok(found, `missing expected type declaration in: ${candidates.join(", ")}`);
        return found;
      };
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              customConditions: ["@ai-patterns/source"],
              paths: {
                "@anthropic-ai/sdk": [
                  firstExisting([
                    join(repoDir, "node_modules", "@anthropic-ai", "sdk", "index.d.mts"),
                    join(siteDir, "node_modules", "@anthropic-ai", "sdk", "index.d.mts"),
                  ]),
                ],
                "@ai-patterns/provider-openai": [
                  join(repoDir, "packages", "provider-openai", "openai.ts"),
                ],
                "@ai-patterns/provider-gemini": [
                  join(repoDir, "packages", "provider-gemini", "gemini.ts"),
                ],
                "@ai-patterns/provider-chat-completions": [
                  join(repoDir, "packages", "provider-chat-completions", "chat-completions.ts"),
                ],
                openai: [
                  firstExisting([
                    join(repoDir, "node_modules", "openai", "index.d.mts"),
                    join(packagesDir(repoDir), "provider-openai", "node_modules", "openai", "index.d.mts"),
                  ]),
                ],
                "@google/genai": [
                  firstExisting([
                    join(repoDir, "node_modules", "@google", "genai", "dist", "node", "node.d.ts"),
                    join(packagesDir(repoDir), "provider-gemini", "node_modules", "@google", "genai", "dist", "node", "node.d.ts"),
                  ]),
                ],
              },
              target: "esnext",
              module: "nodenext",
              types: ["node"],
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              allowImportingTsExtensions: true,
              erasableSyntaxOnly: true,
              verbatimModuleSyntax: true,
            },
            include: ["*.ts"],
          },
          null,
          2,
        ),
      );
      try {
        execFileSync(tscBin, ["-p", join(dir, "tsconfig.json")], {
          cwd: dir,
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        assert.fail(`${label} failed tsc:\n${e.stdout ?? ""}${e.stderr ?? ""}`);
      }
    });
  };

  const packagesDir = (root: string) => join(root, "packages");

  // Chapter 1: standalone single-turn snippet in index.md
  await typecheckStage("Chapter 1", {
    "main.ts": extractFirstTsFence("index.md"),
  });

  // Chapter 2: bashSimpleIn + step-2 + main.ts from shell-and-loop.md
  await typecheckStage("Chapter 2", {
    "bash.ts": extractRegion("bash-simple.ts", "bash-simple"),
    "step-2.ts": extractRegion("step-2.ts", "run"),
    "main.ts": extractFirstTsFence("shell-and-loop.md", "import.meta.main"),
  });

  // Chapter 3: rendered imports + naive-io + step-3
  await typecheckStage("Chapter 3", {
    "transcript.ts": [
      extractFirstTsFence("disk-history.md", "node:fs"),
      extractRegion("transcript.ts", "naive-io"),
    ].join("\n\n"),
    "step-3.ts": extractRegion("step-3.ts", "run"),
  });

  // Chapter 4: rendered imports + Chapters 3–4 regions ONLY (must not reference Chapter 5's `write`!)
  await typecheckStage("Chapter 4", {
    "transcript.ts": [
      extractFirstTsFence("boundary-parsing.md", "node:fs"),
      extractRegion("transcript.ts", "system-ch4"),
      extractRegion("transcript.ts", "naive-io"),
      extractRegion("transcript.ts", "parse-history"),
      extractRegion("transcript.ts", "revert"),
    ].join("\n\n"),
    "step-4.ts": extractRegion("step-4.ts", "run"),
  });

  // Chapter 5: rendered imports (`#imports`) + Chapters 3–5 regions + step-5
  await typecheckStage("Chapter 5", {
    "transcript.ts": [
      extractRegion("transcript.ts", "imports"),
      extractRegion("transcript.ts", "system-ch4"),
      extractRegion("transcript.ts", "naive-io"),
      extractRegion("transcript.ts", "parse-history"),
      extractRegion("transcript.ts", "write-atomic"),
      extractRegion("transcript.ts", "revert"),
    ].join("\n\n"),
    "step-5.ts": extractRegion("step-5.ts", "run"),
  });

  // Chapter 6: meter + standalone bash + full transcript + step-5 + composition root in meter-and-budgets.md
  await typecheckStage("Chapter 6", {
    "meter.ts": extractRegion("meter.ts", "meter"),
    "bash.ts": extractRegion("bash.ts", "bash"),
    "transcript.ts": [
      extractRegion("transcript.ts", "imports"),
      extractRegion("transcript.ts", "system-ch4"),
      extractRegion("transcript.ts", "freehand-system"),
      extractRegion("transcript.ts", "naive-io"),
      extractRegion("transcript.ts", "parse-history"),
      extractRegion("transcript.ts", "write-atomic"),
      extractRegion("transcript.ts", "revert"),
    ].join("\n\n"),
    "step-5.ts": extractRegion("step-5.ts", "run"),
    "main.ts": extractFirstTsFence("meter-and-budgets.md", "import.meta.main"),
  });

  // Chapter 7: standalone copy-pasteable main.ts only
  await typecheckStage("Chapter 7", {
    "main.ts": extractRegion("main.ts", "main"),
  });

  // Chapter 7 (Swapping Providers — Catalog): dynamic catalog swap in complete-and-deploy.md
  await typecheckStage("Chapter 7 (Swapping Providers — Catalog)", {
    "main.ts": extractRegion("main.ts", "main"),
    "swap-catalog.ts": extractFirstTsFence("complete-and-deploy.md", "loadCatalogConfig"),
  });

  // Chapter 7 (Swapping Providers — Direct OpenAI): direct vendor swap in complete-and-deploy.md
  await typecheckStage("Chapter 7 (Swapping Providers — Direct OpenAI)", {
    "main.ts": extractRegion("main.ts", "main"),
    "swap-openai.ts": extractFirstTsFence("complete-and-deploy.md", "openaiParams"),
  });
});
