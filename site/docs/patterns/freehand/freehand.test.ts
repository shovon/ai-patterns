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
  textPart,
  user,
  type AnyMessage,
  type End,
  type NativePart,
  type Part,
  type Provider,
  type ReasoningPart,
} from "@ai-patterns/conversation";
import { params, type AnthropicRequest } from "@ai-patterns/provider-anthropic";
import { answerWith } from "@ai-patterns/agent-loop";
import { calls, standIn, toldSince } from "../stand-ins.ts";
import { bashSimpleIn } from "./bash-simple.ts";
import { bashIn, cleanEnv, clipOutput } from "./bash.ts";
import {
  addUsage,
  createMeter,
  defaultLine,
  EMPTY_SPENT,
  type Price,
} from "./meter.ts";
import {
  editableSystem,
  freehandSystem,
  isContextWindowExceeded,
  isHttp400,
  isRevertable,
  parseHistory,
  read,
  restoreNative,
  stripForDisc,
  write,
} from "./transcript.ts";
import { run as runStep2 } from "./step-2.ts";
import { run as runStep3 } from "./step-3.ts";
import { run as runStep4 } from "./step-4.ts";
import { run as runStep5 } from "./step-5.ts";
import { run as runStep6 } from "./step-6.ts";
import {
  bashIn as mainBashIn,
  freehandSystem as mainSystem,
  run as runMain,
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
  const tools = [bashSimpleIn(dir)];
  const specs = tools.map((t) => t.spec);
  const answer = answerWith(tools);

  const fakeModel = standIn((messages) => {
    const outputs = toldSince(messages);
    return outputs.length === 0
      ? [calls("c1", "bash", { command: "echo hello-freehand" })]
      : [textPart(`Command printed: ${outputs[0]}`)];
  });

  const output = await runStep2({
    model: fakeModel,
    system: [textPart("Answer concisely.")],
    specs,
    answer,
    prompt: "Say hello via bash.",
  });

  assert.equal(output, "Command printed: hello-freehand");
};
// #endregion test-ch2

test("Chapter 2: bashSimpleIn + in-memory agent loop", async () => {
  await withTempDir(checkStep2);
});

test("Chapter 3: naive disk persistence supports happy-path self-editing", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const seenCounts: number[] = [];
    const fakeModel = standIn((messages) => {
      hits++;
      seenCounts.push(messages.length);
      if (hits === 1) {
        // Rewrite the initial user prompt inside transcript.json while preserving the active tool_call turn.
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

    const output = await runStep3({
      model: fakeModel,
      system: [textPart("Answer concisely.")],
      specs,
      answer,
      file,
      prompt: "Original long prompt.",
    });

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
  const tools = [bashSimpleIn(dir)];
  const specs = tools.map((t) => t.spec);
  const answer = answerWith(tools);

  const fakeModel = standIn((messages) => {
    const outputs = toldSince(messages);
    if (outputs.length === 0) {
      return [calls("c1", "bash", { command: `echo "broken" > ${file}` })];
    }
    return [textPart(outputs[0]!)];
  });

  const output = await runStep4({
    model: fakeModel,
    system: editableSystem(file),
    specs,
    answer,
    file,
    prompt: "Break the file.",
  });

  assert.match(output, /\[harness\] edit to .* reverted:/);
  assert.equal(read(file).length, 4);
};
// #endregion test-ch4-revert

test("Chapter 4: corrupt JSON and deleted trailing tool_call revert cleanly", async () => {
  await withTempDir(checkCorruptRevert);

  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    const fakeModel = standIn((messages) => {
      const outputs = toldSince(messages);
      if (outputs.length === 0) {
        return [calls("c1", "bash", { command: `echo '[]' > ${file}` })];
      }
      return [textPart(outputs[0]!)];
    });

    const output = await runStep4({
      model: fakeModel,
      system: editableSystem(file),
      specs,
      answer,
      file,
      prompt: "Wipe the file.",
    });

    assert.match(output, /tool message must follow a model message/);
  });
});

test("Chapter 5: in-flight reply protection lets bash append a user message cleanly", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    const fakeModel = standIn((messages) => {
      const outputs = toldSince(messages);
      if (outputs.length === 0) {
        // Append a new user message (e.g. a screenshot) to the end of transcript.json while bash runs.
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

    const output = await runStep5({
      model: fakeModel,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Attach a screenshot.",
    });

    // The appended user message sits BEFORE the re-attached model(tool_call) -> tool pair.
    assert.equal(output, "Order: user,user,model,tool");
  });
});

test("Chapter 5: stripForDisc removes reasoning, vendor thinking, details, tool_call details, and usage", () => {
  const reasoning: ReasoningPart = {
    type: "reasoning",
    text: "internal scratchpad",
  };
  const anthropicThinking: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "...", signature: "sig_123" },
  };
  const openaiReasoning: NativePart = {
    type: "native",
    provider: "openai",
    value: { type: "reasoning", summary: [] },
  };
  const geminiThought: NativePart = {
    type: "native",
    provider: "gemini",
    value: { type: "thought", text: "..." },
  };
  // Future/unknown vendor native part with no `.type` field at all
  const futureOpaque: NativePart = {
    type: "native",
    provider: "acme",
    value: { opaque: "cot_state_v9" },
  };
  const callWithDetails = {
    ...calls("c1", "bash", { command: "pwd" }),
    details: { anthropic: { toolset_name: "computer" } },
  };
  const raw: AnyMessage[] = [
    user(textPart("Think carefully.")),
    {
      from: "model",
      content: [
        reasoning,
        anthropicThinking,
        openaiReasoning,
        geminiThought,
        futureOpaque,
        callWithDetails,
        textPart("Final answer."),
      ],
      end: "stop",
      usage: { input: 100, output: 50 },
      details: { anthropic: { stop_reason: "end_turn" } },
    },
  ];

  const stripped = stripForDisc(raw);
  const turn = stripped[1]!;
  assert.equal(turn.from, "model");
  assert.deepEqual(turn.content, [
    calls("c1", "bash", { command: "pwd" }),
    textPart("Final answer."),
  ]);
  assert.equal("usage" in turn, false);
  assert.equal("details" in turn, false);
  assert.equal("details" in turn.content[0]!, false);

  // Thinking-only model turns are dropped instead of leaving empty content: [] turns.
  const thinkingOnly: AnyMessage[] = [
    user(textPart("Think.")),
    {
      from: "model",
      content: [reasoning, anthropicThinking],
      end: "length",
    },
    user(textPart("Continue.")),
  ];
  const strippedEmpty = stripForDisc(thinkingOnly);
  assert.equal(strippedEmpty.length, 2);
  assert.deepEqual(
    strippedEmpty.map((m) => m.from),
    ["user", "user"],
  );
});

// #region test-ch5-400
const checkHttp400Rollback = async (dir: string) => {
  const file = join(dir, "transcript.json");
  const tools = [bashSimpleIn(dir)];
  const specs = tools.map((t) => t.spec);
  const answer = answerWith(tools);

  let hits = 0;
  const fakeModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
    hits++;
    if (hits === 1) {
      // Model empties transcript.json — valid JSON array, rejected server-side with 400.
      yield calls("c1", "bash", { command: `echo '[]' > ${file}` });
      yield { type: "end", reason: "stop" };
      return;
    }
    if (hits === 2) {
      throw Object.assign(new Error("messages must start with a user turn"), {
        status: 400,
      });
    }
    // Third hit receives the reverted history with the [harness] notice attached.
    const outputs = toldSince(messages);
    yield textPart(`Recovered: ${outputs[0]}`);
    yield { type: "end", reason: "stop" };
  };

  const output = await runStep5({
    model: fakeModel,
    system: freehandSystem(file),
    specs,
    answer,
    file,
    prompt: "Try compacting.",
  });

  assert.equal(hits, 3);
  assert.match(
    output,
    /\[harness\] edit to .* reverted: messages must start with a user turn/,
  );
};
// #endregion test-ch5-400

test("Chapter 5: HTTP 400 fallback rollback and end === 'pause' continuation", async () => {
  await withTempDir(checkHttp400Rollback);

  // Verify transient 500 errors are NOT swallowed as edit rejections.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const flaky: Provider<AnyMessage, Part> = async function* () {
      hits++;
      if (hits === 1) {
        yield calls("c1", "bash", { command: `echo '[]' > ${file}` });
        yield { type: "end", reason: "stop" };
        return;
      }
      throw Object.assign(new Error("overloaded"), { status: 500 });
    };

    await assert.rejects(
      () =>
        runStep5({
          model: flaky,
          system: freehandSystem(file),
          specs,
          answer,
          file,
          prompt: "Transient error.",
        }),
      /overloaded/,
    );
  });

  // Verify end === "pause" continues and joins text across trailing model turns.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const pausing: Provider<AnyMessage, Part> = async function* () {
      hits++;
      if (hits === 1) {
        yield textPart("Part one. ");
        yield { type: "end", reason: "pause" } satisfies End;
        return;
      }
      yield textPart("Part two.");
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const output = await runStep5({
      model: pausing,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Continue after pause.",
    });

    assert.equal(hits, 2);
    assert.equal(output, "Part one. Part two.");
  });

  // Verify isHttp400 & isRevertable match 400s and provider/type validation errors, not 429/500.
  assert.equal(isHttp400({ status: 400 }), true);
  assert.equal(isHttp400({ statusCode: 400 }), true);
  assert.equal(isHttp400(new Error("INVALID_ARGUMENT: bad role")), true);
  assert.equal(isHttp400({ status: 429, message: "rate limit" }), false);
  assert.equal(isRevertable(new Error("anthropic: cannot send a message from \"assistant\"")), true);
  assert.equal(isRevertable(new TypeError("bad shape")), true);
  assert.equal(isRevertable({ status: 500, message: "overloaded" }), false);

  // Verify end === "length" continues via user("Continue.") (no trailing assistant prefill),
  // handles thinking-only cutoffs without empty turns, and answers cut-off tool calls without running them.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const truncatedText: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        yield textPart("First half. ");
        yield { type: "end", reason: "length" } satisfies End;
        return;
      }
      // Must NOT send trailing assistant prefill on length cutoff.
      const last = messages.at(-1);
      const part0 = last?.content[0];
      assert.equal(last?.from, "user");
      assert.equal(part0 && isText(part0) ? part0.text : "", "Continue.");
      yield textPart("Second half.");
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const output = await runStep5({
      model: truncatedText,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Continue after length cutoff.",
    });

    assert.equal(hits, 2);
    assert.equal(output, "First half. Second half.");
  });

  // Verify signed thinking blocks survive unedited tool turns in memory while staying stripped on disk,
  // and thinking-only length cutoffs never write empty content: [] turns to disk.
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);
    const thinkingBlock: NativePart = {
      type: "native",
      provider: "anthropic",
      value: { type: "thinking", thinking: "plan", signature: "sig_keep" },
    };

    let hits = 0;
    const thinkingModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        // Cutoff during thinking only.
        yield { type: "reasoning", text: "plan" };
        yield thinkingBlock;
        yield { type: "end", reason: "length" } satisfies End;
        return;
      }
      if (hits === 2) {
        assert.equal(messages.at(-1)?.from, "user");
        // Disk must not contain an empty model turn.
        const onDisk = JSON.parse(readFileSync(file, "utf8")) as AnyMessage[];
        assert.equal(
          onDisk.some((m) => m.from === "model" && m.content.length === 0),
          false,
        );
        yield thinkingBlock;
        yield calls("t1", "bash", { command: "echo ok" });
        yield { type: "end", reason: "stop" } satisfies End;
        return;
      }
      // Unedited tool turn: signed thinking block must survive in messages sent to the model,
      // while remaining stripped in transcript.json on disk.
      const prevModel = messages.at(-2);
      assert.equal(prevModel?.from, "model");
      assert.equal(
        prevModel?.content.some((p) => p.type === "native"),
        true,
      );
      const onDisk = JSON.parse(readFileSync(file, "utf8")) as AnyMessage[];
      assert.equal(
        onDisk.some((m) => m.from === "model" && m.content.some((p) => p.type === "native")),
        false,
      );
      yield textPart("Thinking preserved.");
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const output = await runStep5({
      model: thinkingModel,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Think then run bash.",
    });

    assert.equal(hits, 3);
    assert.equal(output, "Thinking preserved.");
  });

  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    let executed = false;
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = async () => {
      executed = true;
      return undefined;
    };

    let hits = 0;
    const truncatedCall: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        yield calls("cut1", "bash", { command: "echo should-not-run" });
        yield { type: "end", reason: "length" } satisfies End;
        return;
      }
      const outputs = toldSince(messages);
      yield textPart(`Notified: ${outputs[0]}`);
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const output = await runStep5({
      model: truncatedCall,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Cut off mid-tool-call.",
    });

    assert.equal(executed, false);
    assert.equal(hits, 2);
    assert.match(output, /turn reached max_tokens; command was not run/);
  });

  // Verify deleting transcript.json during bash reverts locally on the first try (no extra 400 hit).
  await withTempDir(async (dir) => {
    const file = join(dir, "session", "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const deleting: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        yield calls("c1", "bash", { command: `rm ${file}` });
        yield { type: "end", reason: "stop" } satisfies End;
        return;
      }
      const outputs = toldSince(messages);
      yield textPart(`Recovered: ${outputs[0]}`);
      yield { type: "end", reason: "stop" } satisfies End;
    };

    const output = await runStep5({
      model: deleting,
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Delete the file.",
    });

    assert.equal(hits, 2);
    assert.match(output, /\[harness\] edit to .* reverted:/);
    assert.equal(existsSync(`${file}.tmp`), false);
  });
});

// #region test-ch6-meter
const checkPricingMath = () => {
  const price: Price = { input: 8, cached: 0.8, caching: 10, output: 40 };

  // `input` (100_000) already includes `cacheRead` (80_000) + `cacheWrite` (10_000),
  // leaving 10_000 fresh uncached input tokens.
  const after = addUsage(
    EMPTY_SPENT,
    { input: 100_000, cacheRead: 80_000, cacheWrite: 10_000, output: 1_000 },
    price,
  );
  assert.equal(after.turn, 1);
  assert.equal(after.context, 100_000);
  // (10k * 8 + 80k * 0.8 + 10k * 10 + 1k * 40) / 1e6 = $0.284
  assert.ok(Math.abs(after.dollars - 0.284) < 1e-9);
  assert.match(
    defaultLine({ ...after, elapsedMs: 60_000 }),
    /\$0\.28 \| 1\.0 min elapsed/,
  );
};
// #endregion test-ch6-meter

test("Chapter 6: pure addUsage, paired createMeter decorators, bashIn errors, and budgets", async () => {
  checkPricingMath();
  const price: Price = { input: 8, cached: 0.8, caching: 10, output: 40 };

  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const meter = createMeter(price);
    const tools = [meter.wrap(bashIn(dir))];
    const specs = tools.map((t) => t.spec);
    const answer = answerWith(tools);

    let hits = 0;
    const baseModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      hits++;
      if (hits === 1) {
        // Non-zero exit command: bashIn includes stdout+stderr, meter.wrap still appends footer.
        yield calls("c1", "bash", { command: "echo oops && exit 2", timeout_s: 5 });
        yield {
          type: "end",
          reason: "stop",
          usage: { input: 10_000, cacheRead: 5_000, cacheWrite: 0, output: 200 },
        };
        return;
      }
      const outputs = toldSince(messages);
      yield textPart(outputs[0]!);
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 12_000, cacheRead: 9_000, cacheWrite: 0, output: 100 },
      };
    };

    const output = await runStep6({
      model: meter.counting(baseModel),
      system: freehandSystem(file),
      specs,
      answer,
      file,
      prompt: "Run a failing command.",
      checkBudget: () => {
        if (meter.stats().turn >= 10) throw new Error("maxTurns reached");
      },
    });

    assert.match(output, /oops/);
    assert.match(output, /\(exit 2\)/);
    assert.match(output, /\[harness\] turn 1 \| context 10000 tokens/);
    assert.equal(meter.stats().turn, 2);

    // Budget guardrail stops runaway tool loops cleanly.
    const cappedMeter = createMeter(price);
    const cappedTools = [cappedMeter.wrap(bashIn(dir))];
    const cappedSpecs = cappedTools.map((t) => t.spec);
    const cappedAnswer = answerWith(cappedTools);
    const loopingModel: Provider<AnyMessage, Part> = async function* () {
      yield calls("loop", "bash", { command: "echo again" });
      yield { type: "end", reason: "stop", usage: { input: 1_000, output: 100 } };
    };

    await assert.rejects(
      () =>
        runStep6({
          model: cappedMeter.counting(loopingModel),
          system: freehandSystem(join(dir, "capped.json")),
          specs: cappedSpecs,
          answer: cappedAnswer,
          file: join(dir, "capped.json"),
          prompt: "Loop forever.",
          checkBudget: () => {
            if (cappedMeter.stats().turn >= 2) {
              throw new Error("maxTurns (2) reached");
            }
          },
        }),
      /maxTurns \(2\) reached/,
    );
  });
});

test("Chapter 6 & 7: clipOutput, cleanEnv secret isolation, atomic write, and standalone main.ts with real Anthropic params()", async () => {
  // clipOutput preserves head + tail with truncation notice
  const clipped = clipOutput("A".repeat(60) + "B".repeat(60), 20);
  assert.match(clipped, /^A{10}\n\.\.\. \[truncated 100 chars\] \.\.\.\nB{10}$/);

  // freehandSystem documents loop contract, cwd, auto-revert, and image/file part format
  const sysText = freehandSystem("./session/transcript.json", "/work")[0]!.text;
  assert.match(sysText, /type: "file", mediaType: "image\/png"/);
  assert.match(sysText, /Commands run in \/work\./);
  assert.match(sysText, /automatically reverted/);

  const settings = {
    model: "claude-opus-5-5",
    max_tokens: 1024,
    cache_control: { type: "ephemeral" as const },
  };
  const anthropicCheck = (messages: readonly AnyMessage[]) =>
    params({
      system: freehandSystem("./session/transcript.json"),
      messages,
      tools: [],
      settings,
    } as AnthropicRequest);

  // parseMessages catches malformed shapes locally before even hitting Anthropic params()
  for (const [label, bad, pattern] of [
    ["string content", JSON.stringify([{ from: "user", content: "hello" }]), /message\.content must be an array/],
    ["null entry", JSON.stringify([null]), /message must be an object/],
    ["assistant role", JSON.stringify([{ from: "assistant", content: [{ type: "text", text: "hi" }] }]), /message\.from must be "user", "model", or "tool"/],
    ["non-tool_result in tool", JSON.stringify([{ from: "tool", content: [{ type: "text", text: "hi" }] }]), /tool message cannot contain a "text" part/],
  ] as const) {
    assert.throws(() => parseHistory(bad, anthropicCheck), { message: pattern }, label);
  }

  // bashIn strips API secrets via cleanEnv() and standalone main.ts works end-to-end
  await withTempDir(async (dir) => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-secret-do-not-leak";
    try {
      const out = await bashIn(dir).run({ command: 'printf "%s" "$ANTHROPIC_API_KEY"' });
      assert.equal(out[0]?.type === "text" ? out[0].text : "", "(no output)");

      // cleanEnv defaults keep TMPDIR and HOME outside cwd so caches don't pollute workspaces
      const env = cleanEnv();
      assert.notEqual(env.TMPDIR, dir);
      assert.notEqual(env.HOME, dir);
      assert.equal("ANTHROPIC_API_KEY" in env, false);

      // bashIn kills the whole process group on timeout (no surviving grandchild processes)
      const pidFile = join(dir, "child.pid");
      await assert.rejects(
        () =>
          bashIn(dir).run({
            command: `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; wait`,
            timeout_s: 1,
          }),
        /stopped after 1s/,
      );
      const childPid = Number(readFileSync(pidFile, "utf8").trim());
      assert.ok(Number.isInteger(childPid) && childPid > 0);
      assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });

      // Atomic write creates nested session directory and leaves no .tmp file
      const file = join(dir, "session", "transcript.json");
      write(file, [user(textPart("seed"))]);
      assert.equal(existsSync(file), true);
      assert.equal(existsSync(`${file}.tmp`), false);

      // End-to-end test of standalone main.ts with real Anthropic params()
      const mainFile = join(dir, "main-session", "transcript.json");
      const meter = createMeter({ input: 4, cached: 0.2, caching: 5, output: 20 });
      const tools = [meter.wrap(mainBashIn(dir))];
      const specs = tools.map((t) => t.spec);
      const answer = answerWith(tools);
      const validate = (req: {
        system: readonly import("@ai-patterns/conversation").TextPart[];
        messages: readonly AnyMessage[];
        tools: readonly import("@ai-patterns/conversation").ToolSpec[];
      }) => params({ ...(req as Omit<AnthropicRequest, "settings">), settings });

      let hit = 0;
      const fakeModel: Provider<AnyMessage, Part> = meter.counting(async function* ({ messages }) {
        hit++;
        if (hit === 1) {
          // Invalid edit caught locally by Anthropic params()
          yield calls("m1", "bash", {
            command: `printf '[{"from":"assistant","content":[{"type":"text","text":"bad"}]}]' > ${mainFile}`,
          });
          yield { type: "end", reason: "stop", usage: { input: 1000, output: 40 } } satisfies End;
          return;
        }
        if (hit === 2) {
          const outputs = toldSince(messages);
          assert.match(outputs[0]!, /message\.from must be "user", "model", or "tool"/);
          // Valid multimodal screenshot append
          yield calls("m2", "bash", {
            command: `node -e 'const fs=require("fs"); const list=JSON.parse(fs.readFileSync(${JSON.stringify(mainFile)},"utf8")); list.push({from:"user",content:[{type:"file",mediaType:"image/png",data:"iVBORw0KGgo="}]}); fs.writeFileSync(${JSON.stringify(mainFile)},JSON.stringify(list,null,2));'`,
          });
          yield { type: "end", reason: "stop", usage: { input: 1500, cacheRead: 800, output: 50 } } satisfies End;
          return;
        }
        // Verify screenshot survived and is accepted by Anthropic params()
        validate({ system: mainSystem(mainFile), messages, tools: specs });
        assert.equal(
          messages.some((m) => m.from === "user" && m.content.some((p) => p.type === "file")),
          true,
        );
        yield textPart("Verified main.ts!");
        yield { type: "end", reason: "stop", usage: { input: 2000, cacheRead: 1400, output: 20 } } satisfies End;
      });

      const result = await runMain({
        model: fakeModel,
        system: mainSystem(mainFile),
        specs,
        answer,
        file: mainFile,
        prompt: "Test main.ts end-to-end.",
        validate,
        checkBudget: () => {
          if (meter.stats().turn >= 10) throw new Error("budget");
        },
      });
      assert.equal(result, "Verified main.ts!");
      assert.equal(hit, 3);
    } finally {
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });
});

test("Chapter 5 & 7: mid-loop compaction preserves signed thinking blocks and context-window overflow fails loudly", async () => {
  const thinking1: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "step 1", signature: "sig_1" },
  };
  const thinking2: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { type: "thinking", thinking: "step 2", signature: "sig_2" },
  };

  // Unit check: restoreNative only re-attaches native state after the last user turn,
  // handles arbitrary unknown-vendor NativeParts (with no `.type` field), and preserves
  // exact part order on unedited turns.
  const futureNative: NativePart = {
    type: "native",
    provider: "acme",
    value: { opaque: "encrypted_cot" },
  };
  const preUserModel: AnyMessage = {
    from: "model",
    content: [thinking1, calls("old", "bash", { command: "ls" })],
    end: "stop",
  };
  const postUserModel: AnyMessage = {
    from: "model",
    content: [
      textPart("Step A."),
      futureNative,
      calls("cur", "bash", { command: "pwd" }),
    ],
    end: "stop",
  };
  const live: AnyMessage[] = [
    user(textPart("first")),
    preUserModel,
    { from: "tool", content: [{ type: "tool_result", id: "old", content: [textPart("ok")] }] },
    user(textPart("second")),
    postUserModel,
    { from: "tool", content: [{ type: "tool_result", id: "cur", content: [textPart("big")] }] },
  ];
  const compacted = stripForDisc(live);
  const restored = restoreNative(compacted, live);
  assert.equal(
    restored[1]!.content.some((p) => p.type === "native"),
    false,
    "turns before the last user message remain stripped",
  );
  // Unedited post-last-user turn is restored verbatim, preserving exact interleaved order.
  assert.deepEqual(restored[4]!.content, postUserModel.content);

  // End-to-end check on both step-5 and main.ts: compacting a tool result mid-loop
  // adopts the edit AND keeps the active chain's signed thinking blocks intact.
  for (const [label, runHarness] of [
    ["step-5", runStep5],
    ["main", runMain],
  ] as const) {
    await withTempDir(async (dir) => {
      const file = join(dir, "transcript.json");
      const tools = [bashSimpleIn(dir)];
      const specs = tools.map((t) => t.spec);
      const answer = answerWith(tools);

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
        // Turn 3: both active model turns keep their signed thinking blocks,
        // while the compacted tool result was adopted and disk stays stripped.
        assert.deepEqual(messages[1]!.content[0], thinking1, `${label}: thinking1 preserved`);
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

      const output = await runHarness({
        model,
        system: freehandSystem(file),
        specs,
        answer,
        file,
        prompt: "Run and compact mid-loop.",
      });
      assert.equal(hits, 3);
      assert.equal(output, "Compacted with thinking intact.");
    });

    // Context-window overflow stops loudly instead of appending "Continue.".
    await withTempDir(async (dir) => {
      const file = join(dir, "overflow.json");
      const tools = [bashSimpleIn(dir)];
      const specs = tools.map((t) => t.spec);
      const answer = answerWith(tools);

      let hits = 0;
      const overflowing: Provider<AnyMessage, Part> = async function* () {
        hits++;
        yield textPart("Partial output before window limit.");
        yield {
          type: "end",
          reason: "length",
          details: { anthropic: { stop_reason: "model_context_window_exceeded" } },
        } satisfies End;
      };

      await assert.rejects(
        () =>
          runHarness({
            model: overflowing,
            system: freehandSystem(file),
            specs,
            answer,
            file,
            prompt: "Overflow the context window.",
          }),
        /model context window exceeded/,
        label,
      );
      assert.equal(hits, 1, `${label}: must not loop into Continue.`);
    });
  }

  assert.equal(
    isContextWindowExceeded({
      from: "model",
      content: [textPart("x")],
      end: "length",
      details: { anthropic: { stop_reason: "max_tokens" } },
    }),
    false,
  );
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
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              customConditions: ["@ai-patterns/source"],
              paths: {
                "@anthropic-ai/sdk": [
                  join(repoDir, "node_modules", "@anthropic-ai", "sdk", "index.d.mts"),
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
      extractRegion("transcript.ts", "strip-for-disc"),
      extractRegion("transcript.ts", "is-http-400"),
      extractRegion("transcript.ts", "revert"),
    ].join("\n\n"),
    "step-5.ts": extractRegion("step-5.ts", "run"),
  });

  // Chapter 6: meter + standalone bash + full transcript + step-6
  await typecheckStage("Chapter 6", {
    "meter.ts": extractRegion("meter.ts", "meter"),
    "bash.ts": extractRegion("bash.ts", "bash"),
    "transcript.ts": [
      extractRegion("transcript.ts", "imports"),
      extractRegion("transcript.ts", "system-ch4"),
      extractRegion("transcript.ts", "freehand-system"),
      extractRegion("transcript.ts", "naive-io"),
      extractRegion("transcript.ts", "parse-history"),
      extractRegion("transcript.ts", "strip-for-disc"),
      extractRegion("transcript.ts", "is-http-400"),
      extractRegion("transcript.ts", "revert"),
    ].join("\n\n"),
    "step-6.ts": extractRegion("step-6.ts", "run"),
  });

  // Chapter 7: standalone copy-pasteable meter.ts + main.ts only
  await typecheckStage("Chapter 7", {
    "meter.ts": extractRegion("meter.ts", "meter"),
    "main.ts": extractRegion("main.ts", "main"),
  });
});
