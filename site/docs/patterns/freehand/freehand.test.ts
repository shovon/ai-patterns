// Deterministic tests verifying every chapter of the Freehand Agent Harness guide.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
import { answering, runnersOf, specsOf } from "@ai-patterns/agent";
import { calls, standIn, toldSince } from "../stand-ins.ts";
import { bashIn, bashSimpleIn } from "./bash.ts";
import {
  addUsage,
  createMeter,
  defaultLine,
  EMPTY_SPENT,
  type Price,
} from "./meter.ts";
import {
  checkToolPairs,
  editableSystem,
  freehandSystem,
  isHttp400,
  parseHistory,
  read,
  stripForDisc,
} from "./transcript.ts";
import { run as runStep2 } from "./step-2.ts";
import { run as runStep3 } from "./step-3.ts";
import { run as runStep4 } from "./step-4.ts";
import { run as runStep5 } from "./step-5.ts";
import { run as runStep6 } from "./step-6.ts";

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
  const specs = specsOf(tools);
  const answer = answering(specs, runnersOf(tools));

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
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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
  assert.throws(() => parseHistory('{"from":"user"}'), /JSON array/);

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
    /orphaned or duplicate tool_result/,
  );

  // Duplicate tool_result IDs in the same tool message
  assert.equal(
    checkToolPairs([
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
    false,
  );
};
// #endregion test-ch4-parse

test("Chapter 4: parseHistory & checkToolPairs reject corrupt JSON, orphans, and duplicates", () => {
  checkParseHistory();
});

// #region test-ch4-revert
const checkCorruptRevert = async (dir: string) => {
  const file = join(dir, "transcript.json");
  const tools = [bashSimpleIn(dir)];
  const specs = specsOf(tools);
  const answer = answering(specs, runnersOf(tools));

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
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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

    assert.match(output, /orphaned or duplicate tool_result/);
  });
});

test("Chapter 5: in-flight reply protection lets bash append a user message cleanly", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "transcript.json");
    const tools = [bashSimpleIn(dir)];
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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

test("Chapter 5: stripForDisc removes reasoning, vendor thinking, details, and usage", () => {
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
  const raw: AnyMessage[] = [
    user(textPart("Think carefully.")),
    {
      from: "model",
      content: [
        reasoning,
        anthropicThinking,
        openaiReasoning,
        geminiThought,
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
  assert.deepEqual(turn.content, [textPart("Final answer.")]);
  assert.equal("usage" in turn, false);
  assert.equal("details" in turn, false);
});

// #region test-ch5-400
const checkHttp400Rollback = async (dir: string) => {
  const file = join(dir, "transcript.json");
  const tools = [bashSimpleIn(dir)];
  const specs = specsOf(tools);
  const answer = answering(specs, runnersOf(tools));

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
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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

  // Verify isHttp400 matches status, statusCode, and Gemini INVALID_ARGUMENT messages.
  assert.equal(isHttp400({ status: 400 }), true);
  assert.equal(isHttp400({ statusCode: 400 }), true);
  assert.equal(isHttp400(new Error("INVALID_ARGUMENT: bad role")), true);
  assert.equal(isHttp400({ status: 429, message: "rate limit" }), false);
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
    const specs = specsOf(tools);
    const answer = answering(specs, runnersOf(tools));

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
    const cappedSpecs = specsOf(cappedTools);
    const cappedAnswer = answering(cappedSpecs, runnersOf(cappedTools));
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
