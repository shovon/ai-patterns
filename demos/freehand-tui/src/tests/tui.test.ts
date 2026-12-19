import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { parseCliArgs } from "../cli.ts";
import {
  BashCard,
  StatusBar,
  ThinkingBlock,
  sanitizeBashText,
  type StatusSnapshot,
} from "../tui-components.ts";

test("sanitizeBashText strips ANSI escapes and collapses carriage-return progress bars", () => {
  const raw = "\u001B[31m10%\r50%\r\u001B[32m100% done\u001B[0m\r\nnext\u0007line";
  assert.equal(sanitizeBashText(raw), "100% done\nnextline");
});

test("BashCard streams bounded tail, collapses on finish, and expands on toggle", () => {
  const card = new BashCard("c1", "npm test");
  for (let i = 1; i <= 15; i++) {
    card.append(`test line ${i}\n`);
  }

  // While running: capped at 10 tail lines + header + hidden notice
  const runningLines = card.render(80).map(stripTerminalSequences);
  assert.ok(runningLines[0]!.includes("$ npm test"));
  assert.ok(runningLines.some((l) => l.includes("earlier lines")));
  assert.ok(runningLines.some((l) => l.includes("test line 15")));
  assert.ok(!runningLines.some((l) => l.includes("test line 1\b")));

  // After finish: collapsed to 4 tail lines
  card.finish(true, 1200);
  const collapsed = card.render(80).map(stripTerminalSequences);
  assert.ok(collapsed[0]!.includes("✓"));
  assert.ok(collapsed[0]!.includes("1.2s"));
  assert.ok(collapsed.some((l) => l.includes("test line 12")));
  assert.ok(!collapsed.some((l) => l.includes("test line 11")));

  // Expanded: shows all 15 lines
  assert.equal(card.toggleExpanded(), true);
  const expanded = card.render(80).map(stripTerminalSequences);
  assert.ok(expanded.some((l) => l.includes("test line 1")));
  assert.ok(expanded.some((l) => l.includes("test line 15")));
});

test("issue #238: BashCard.deny renders visible denied badge, command, and reason", () => {
  const card = new BashCard("c_deny", "rm -rf /tmp/demo");
  card.deny("user denied command: no file deletes");
  const lines = card.render(80).map(stripTerminalSequences);
  assert.ok(lines[0]!.includes("⊘"));
  assert.ok(lines[0]!.includes("$ rm -rf /tmp/demo"));
  assert.ok(lines[0]!.includes("(denied)"));
  assert.ok(
    lines.some((l) => l.includes("user denied command: no file deletes")),
  );
  for (const rawLine of card.render(40)) {
    assert.ok(visibleWidth(rawLine) <= 40);
  }
});

test("ThinkingBlock renders collapsed preview and expands cleanly", () => {
  const tb = new ThinkingBlock();
  assert.deepEqual(tb.render(80), []);
  tb.append("Step 1: check files.\nStep 2: run tests.");
  const collapsed = tb.render(80).map(stripTerminalSequences);
  assert.equal(collapsed.length, 1);
  assert.match(collapsed[0]!, /▸ Thinking/);

  tb.toggleExpanded();
  const expanded = tb.render(80).map(stripTerminalSequences);
  assert.ok(expanded.length >= 3);
  assert.match(expanded[0]!, /▾ Thinking/);
});

test("StatusBar stays within viewport width and surfaces model, ctx %, cache %, spend, yolo, queue, and git branch", () => {
  const snap: StatusSnapshot = {
    modelId: "anthropic/claude-opus-5-5:high",
    contextWindow: 200_000,
    stats: {
      turn: 3,
      context: 42_000,
      in: 100_000,
      cached: 68_000,
      out: 2_500,
      dollars: 0.123,
      elapsedMs: 12_000,
    },
    yolo: true,
    queuedCount: 1,
    busy: false,
  };

  const bar = new StatusBar(snap, "ai-agent-library", "main");
  const lines = bar.render(120);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 120);
  }
  const plain = stripTerminalSequences(lines[0]!);
  assert.match(plain, /anthropic\/claude-opus-5-5:high/);
  assert.match(plain, /ctx 42\.0k\/200k \(21%\)/);
  assert.match(plain, /cache 68%/);
  assert.match(plain, /\$0\.123/);
  assert.match(plain, /YOLO/);
  assert.match(plain, /queued:1/);
  assert.match(plain, /ai-agent-library \(main\)/);

  // Narrow terminal still respects width cleanly
  for (const line of bar.render(50)) {
    assert.ok(visibleWidth(line) <= 50);
  }
});

test("parseCliArgs handles acp, -p, -m, -c, --resume, --yolo, --models-file, and prompt", () => {
  assert.deepEqual(
    parseCliArgs([
      "-p",
      "-m",
      "openai/gpt-6-astra:low",
      "-c",
      "--yolo",
      "--models-file",
      "/tmp/m.json",
      "check",
      "status",
    ]),
    {
      acp: false,
      print: true,
      model: "openai/gpt-6-astra:low",
      continueLast: true,
      yolo: true,
      modelsFile: "/tmp/m.json",
      help: false,
      prompt: "check status",
    },
  );
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.deepEqual(parseCliArgs(["acp", "--yolo", "-m", "openai"]), {
    acp: true,
    print: false,
    model: "openai",
    continueLast: false,
    yolo: true,
    help: false,
    prompt: "",
  });
  assert.equal(parseCliArgs(["--acp"]).acp, true);
  // Positional "acp" after -p or after another word stays part of the prompt.
  assert.equal(parseCliArgs(["-p", "acp"]).acp, false);
  assert.equal(parseCliArgs(["-p", "acp"]).prompt, "acp");
  assert.equal(parseCliArgs(["explain", "acp"]).acp, false);
  assert.equal(parseCliArgs(["explain", "acp"]).prompt, "explain acp");
});
