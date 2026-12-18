// End-to-end proof of Provider closure:
// Takes the exact same composed Freehand `Provider<AnyMessage, Part>` (`agentWith` +
// `resilient` + `capped` + `withPromptGuard`), wraps it in `@ai-patterns/observer`
// (`traced`), and serves it directly through `@ai-patterns/endpoint-anthropic`
// (`/v1/messages`) with real streaming SSE and bash tool execution.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isText,
  parseMessages,
  pendingToolCalls,
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import { agentWith, type Answer } from "@ai-patterns/agent-loop";
import { anthropicEndpoint } from "@ai-patterns/endpoint-anthropic";
import { traced, type Seen } from "@ai-patterns/observer";
import { strictSequential } from "../approval.ts";
import { bashIn } from "../bash.ts";
import {
  capped,
  pipe,
  resilient,
  withPromptGuard,
} from "../decorators.ts";
import { createCallProcesses } from "../handles.ts";
import { createMeter } from "../meter.ts";
import { createNoticeChannel } from "../notices.ts";
import { freehandSystem } from "../prompt.ts";
import { freehandSession } from "../session.ts";

const stopEnd: End = {
  type: "end",
  reason: "stop",
  usage: { input: 120, output: 30 },
};

test("Provider closure: composed Freehand agent plugs directly into traced() and @ai-patterns/endpoint-anthropic", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-endpoint-"));
  try {
    const file = join(dir, "transcript.json");
    let turn = 0;
    const rawModel: Provider<AnyMessage, Part> = async function* ({ messages }) {
      turn++;
      if (turn === 1) {
        const bashCall: ToolCall = {
          type: "tool_call",
          id: "toolu_endpoint_1",
          name: "bash",
          input: { command: "printf 'closure-works'" },
        };
        yield bashCall;
        yield stopEnd;
        return;
      }
      const last = messages.at(-1);
      const toolText =
        last?.from === "tool"
          ? last.content
              .flatMap((r) => r.content)
              .filter(isText)
              .map((p) => p.text)
              .join("")
          : "";
      yield textPart(`Observed from bash: ${toolText.trim().split("\n")[0]}`);
      yield stopEnd;
    };

    // Exact same ~10-line flat composition root used by cli/tui/acp:
    const processes = createCallProcesses();
    const notices = createNoticeChannel();
    const meter = createMeter();
    const system = freehandSystem(file, dir);
    const tools = [bashIn(dir, processes)];
    const session = freehandSession(file, { footer: meter.line, notices });
    const model = resilient(rawModel, session, meter, notices);

    const traceEvents: Array<Seen<unknown, Part>> = [];
    const agent = pipe(
      agentWith(model, tools, session, (answer: Answer) =>
        strictSequential(answer, processes),
      ),
      capped(meter),
      withPromptGuard(session),
      (p) => traced(p, (ev) => traceEvents.push(ev)),
    );

    // Expose the composed multi-turn agent as an Anthropic /v1/messages endpoint:
    const handler = anthropicEndpoint((req) =>
      agent({
        ...req,
        system: [...system, ...(req.system ?? [])],
      }),
    );

    const response = await handler(
      new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "freehand-agent",
          max_tokens: 1024,
          stream: true,
          messages: [{ role: "user", content: "verify provider closure" }],
        }),
      }),
    );

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const sse = await response.text();
    assert.match(sse, /Observed from bash: closure-works/);
    assert.match(sse, /event: message_stop/);

    // Observer saw full lifecycle on the composed agent Provider
    assert.ok(traceEvents.some((e) => e.type === "asked"));
    assert.ok(traceEvents.some((e) => e.type === "finished"));

    // Disk transcript is valid plain JSON with zero dangling tool calls
    const onDisk = parseMessages(JSON.parse(readFileSync(file, "utf8")));
    assert.equal(pendingToolCalls(onDisk).length, 0);
    assert.equal(meter.stats().turn, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
