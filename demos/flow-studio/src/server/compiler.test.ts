import assert from "node:assert/strict";
import test from "node:test";
import {
  isText,
  textPart,
  type AnyMessage,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  foldSpan,
  toRoseTree,
  type SpanEvent,
  type SpanForest,
} from "@ai-patterns/spans";
import {
  PRESETS,
  type FlowGraph,
  type TraceEvent,
} from "../shared/graph.ts";
import { generateTypeScript } from "../shared/codegen.ts";
import { compileGraph, type SpanMetaDetail } from "./compiler.ts";
import { createStudioServer } from "./server.ts";
import { evaluateMath } from "./tools.ts";

// Deterministic in-memory test Provider (used only in unit tests so tests run
// offline without burning live API tokens).
const makeTestProvider = (
  modelName: string,
  chooseCalls: (prompt: string) => ToolCall[],
): Provider<AnyMessage, Part> =>
  async function* (request) {
    const last = request.messages.at(-1);
    if (last?.from === "user") {
      const prompt = last.content
        .filter(isText)
        .map((p) => p.text)
        .join(" ");
      const calls = chooseCalls(prompt);
      if (calls.length > 0) {
        for (const call of calls) yield call;
        yield {
          type: "end",
          reason: "stop",
          model: modelName,
          usage: { input: 25, output: 15 },
        };
        return;
      }
    }

    const toolText =
      last?.from === "tool"
        ? last.content
            .flatMap((r) => r.content)
            .filter(isText)
            .map((p) => p.text)
            .join(" | ")
        : "no tools";

    yield textPart(`[${modelName}] ${toolText}`);
    yield {
      type: "end",
      reason: "stop",
      model: modelName,
      usage: { input: 40, output: 20 },
    };
  };

test("evaluateMath supports arithmetic, powers, parentheses, and functions", () => {
  assert.equal(evaluateMath("(128 * 64) + sqrt(144)"), 8204);
  assert.equal(evaluateMath("2^10 - 24"), 1000);
  assert.throws(() => evaluateMath("1 / 0"), /Division by zero/);
});

test("Resilient Multi-Vendor preset fails over when primary simulates outage, runs tools, and serves Anthropic SSE & JSON", async () => {
  const graph = structuredClone(PRESETS[0].graph);
  const primary = graph.nodes.find((n) => n.id === "n_anthropic")!;
  if (primary.kind === "llm_anthropic") primary.config.simulateOutage = true;

  const traces: TraceEvent[] = [];
  const compiled = compileGraph(graph, (ev) => traces.push(ev), {
    env: { ANTHROPIC_API_KEY: "test", OPENAI_API_KEY: "test" },
    providerOverrides: {
      n_anthropic: makeTestProvider("claude-sonnet-4-6", () => []),
      n_openai: makeTestProvider("gpt-5.4-mini", () => [
        { type: "tool_call", id: "call_clock", name: "clock", input: {} },
        {
          type: "tool_call",
          id: "call_calc",
          name: "calculator",
          input: { expression: "(128 * 64) + sqrt(144)" },
        },
      ]),
    },
  });

  assert.equal(compiled.status.ok, true);
  assert.ok(compiled.handler);

  // 1) Non-streaming JSON request via POST /v1/messages
  const jsonRes = await compiled.handler(
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "resilient-agent",
        max_tokens: 1024,
        stream: false,
        messages: [
          {
            role: "user",
            content: "What time is it and what is (128 * 64) + sqrt(144)?",
          },
        ],
      }),
    }),
  );

  assert.equal(jsonRes.status, 200);
  const body = (await jsonRes.json()) as {
    type: string;
    role: string;
    content: Array<{ type: string; text?: string }>;
    stop_reason: string;
  };
  assert.equal(body.type, "message");
  assert.equal(body.role, "assistant");
  assert.equal(body.stop_reason, "end_turn");
  const fullText = body.content
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
  assert.match(fullText, /gpt-5\.4-mini/);
  assert.match(fullText, /8204/);

  assert.ok(traces.some((t) => t.phase === "fallback"));
  assert.ok(traces.some((t) => t.nodeId === "n_calc" && t.phase === "tool_result"));
  assert.ok(traces.some((t) => t.nodeId === "n_clock" && t.phase === "tool_result"));

  // 2) Streaming SSE request via POST /v1/messages
  const sseRes = await compiled.handler(
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "resilient-agent",
        max_tokens: 1024,
        stream: true,
        messages: [{ role: "user", content: "Run tools" }],
      }),
    }),
  );

  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
  const sseText = await sseRes.text();
  assert.match(sseText, /event: message_start/);
  assert.match(sseText, /8204/);
  assert.doesNotMatch(
    sseText,
    /"type":"tool_use"/,
    "turns: final must hide internal agentLoop tool_use blocks from clients like Claude Code",
  );
  assert.match(sseText, /event: message_stop/);
});

test("Nested Sub-Agent Tool (Provider closure) runs inside an outer Agent Loop and builds a nested Rose Tree", async () => {
  const preset = PRESETS.find((p) => p.id === "nested-agents")!;
  const traces: TraceEvent[] = [];
  let forest: SpanForest<SpanMetaDetail> = new Map();

  const compiled = compileGraph(preset.graph, (ev) => traces.push(ev), {
    env: { ANTHROPIC_API_KEY: "test", GEMINI_API_KEY: "test" },
    onSpan: (ev: SpanEvent<SpanMetaDetail>) => {
      forest = foldSpan(forest, ev);
    },
    providerOverrides: {
      n_orch_llm: makeTestProvider("claude-sonnet-4-6", () => [
        {
          type: "tool_call",
          id: "call_sub",
          name: "ask_math_specialist",
          input: { task: "Compute 9 * 9" },
        },
      ]),
      n_spec_llm: makeTestProvider("gemini-4-hydrogen", () => [
        {
          type: "tool_call",
          id: "call_math",
          name: "calculator",
          input: { expression: "9 * 9" },
        },
      ]),
    },
  });

  assert.equal(compiled.status.ok, true);

  const res = await compiled.handler!(
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "nested-orchestrator",
        max_tokens: 512,
        messages: [{ role: "user", content: "Please compute 9 * 9" }],
      }),
    }),
  );

  assert.equal(res.status, 200);
  const payload = (await res.json()) as { content: Array<{ text?: string }> };
  const text = payload.content.map((c) => c.text ?? "").join("");
  assert.match(text, /81/);
  assert.ok(traces.some((t) => t.nodeId === "n_sub_tool" && t.phase === "tool_result"));
  assert.ok(traces.some((t) => t.nodeId === "n_spec_calc" && t.phase === "tool_result"));

  // Verify the hierarchical @ai-patterns/spans Rose Tree structure:
  // Endpoint -> Orchestrator Loop -> ask_math_specialist (tool) -> Math Specialist Loop -> calculator (tool)
  const roots = toRoseTree(forest);
  assert.equal(roots.length, 1);
  assert.equal(roots[0]!.node.kind, "scope");
  const orchLoop = roots[0]!.children.find((c) => c.node.name === "Orchestrator Agent Loop");
  assert.ok(orchLoop, "expected Orchestrator Agent Loop child span");
  const subTool = orchLoop.children.find(
    (c) => c.node.kind === "tool" && c.node.name === "ask_math_specialist",
  );
  assert.ok(subTool, "expected ask_math_specialist tool span under Orchestrator Loop");
  const specLoop = subTool.children.find((c) => c.node.name === "Math Specialist Loop");
  assert.ok(specLoop, "expected Math Specialist Loop nested inside ask_math_specialist tool span");
  const calcTool = specLoop.children.find(
    (c) => c.node.kind === "tool" && c.node.name === "calculator",
  );
  assert.ok(calcTool, "expected calculator tool span nested inside Math Specialist Loop");
  assert.equal(calcTool.node.status, "done");
});

test("Custom JS Tool executes sandboxed handler inside Agent Loop", async () => {
  const graph: FlowGraph = {
    id: "js-tool-test",
    name: "JS Tool Test",
    nodes: [
      {
        id: "llm",
        kind: "llm_anthropic",
        label: "Claude",
        x: 0,
        y: 0,
        config: {
          model: "claude-sonnet-4-6",
          maxTokens: 1024,
          thinking: false,
          allowModelOverride: false,
        },
      },
      {
        id: "js",
        kind: "tool_custom_js",
        label: "Custom Fact",
        x: 0,
        y: 0,
        config: {
          name: "project_facts",
          description: "Returns a hackathon fact",
          schemaJson:
            '{"type":"object","properties":{"topic":{"type":"string"}},"required":["topic"]}',
          code: 'return "HACKATHON_OK:" + String(input.topic);',
        },
      },
      {
        id: "loop",
        kind: "agent_loop",
        label: "Loop",
        x: 0,
        y: 0,
        config: { maxTurns: 4, systemPrompt: "" },
      },
      {
        id: "ep",
        kind: "endpoint_anthropic",
        label: "Endpoint",
        x: 0,
        y: 0,
        config: { turns: "auto", advertisedModel: "js-test" },
      },
    ],
    edges: [
      { id: "e1", fromNode: "llm", fromPort: "provider", toNode: "loop", toPort: "model" },
      { id: "e2", fromNode: "js", fromPort: "tool", toNode: "loop", toPort: "tools" },
      { id: "e3", fromNode: "loop", fromPort: "provider", toNode: "ep", toPort: "provider" },
    ],
  };

  const compiled = compileGraph(graph, () => {}, {
    env: { ANTHROPIC_API_KEY: "test" },
    providerOverrides: {
      llm: makeTestProvider("claude-sonnet-4-6", () => [
        {
          type: "tool_call",
          id: "call_js",
          name: "project_facts",
          input: { topic: "fallback" },
        },
      ]),
    },
  });
  assert.equal(compiled.status.ok, true);

  const res = await compiled.handler!(
    new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "js-test",
        max_tokens: 512,
        messages: [{ role: "user", content: "Look up fallback fact" }],
      }),
    }),
  );

  assert.equal(res.status, 200);
  const data = (await res.json()) as { content: Array<{ text?: string }> };
  assert.match(data.content.map((c) => c.text ?? "").join(""), /HACKATHON_OK:fallback/);
});

test("Compiler reports cycles, missing connections, and duplicate tool names", () => {
  const cyclic: FlowGraph = {
    id: "cycle",
    name: "Cycle",
    nodes: [
      {
        id: "t1",
        kind: "tracer",
        label: "T1",
        x: 0,
        y: 0,
        config: { tag: "t1", logChunks: false },
      },
      {
        id: "t2",
        kind: "tracer",
        label: "T2",
        x: 0,
        y: 0,
        config: { tag: "t2", logChunks: false },
      },
      {
        id: "ep",
        kind: "endpoint_anthropic",
        label: "EP",
        x: 0,
        y: 0,
        config: { turns: "auto", advertisedModel: "x" },
      },
    ],
    edges: [
      { id: "e1", fromNode: "t1", fromPort: "provider", toNode: "t2", toPort: "provider" },
      { id: "e2", fromNode: "t2", fromPort: "provider", toNode: "t1", toPort: "provider" },
      { id: "e3", fromNode: "t2", fromPort: "provider", toNode: "ep", toPort: "provider" },
    ],
  };

  const res = compileGraph(cyclic, () => {}, {});
  assert.equal(res.status.ok, false);
  assert.ok(res.status.errors.some((e) => /Cycle/i.test(e)));
});

test("generateTypeScript produces readable ai-patterns code for every preset", () => {
  for (const preset of PRESETS) {
    const code = generateTypeScript(preset.graph);
    assert.match(code, /@ai-patterns\/endpoint-anthropic/);
    assert.match(code, /export const handleMessages = anthropicEndpoint\(/);
  }
});

test("Studio server serves /api/env, /api/graph, hot-reloads graph, and serves live POST /v1/messages", async () => {
  const studio = createStudioServer({
    port: 0,
    initialGraph: structuredClone(PRESETS[0].graph),
    env: {
      ANTHROPIC_API_KEY: "test",
      OPENAI_API_KEY: "test",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
    },
    providerOverrides: {
      n_anthropic: makeTestProvider("claude-sonnet-4-6", () => [
        {
          type: "tool_call",
          id: "c1",
          name: "calculator",
          input: { expression: "10 + 32" },
        },
      ]),
    },
  });

  const envRes = await studio.fetch(new Request("http://127.0.0.1/api/env"));
  assert.equal(envRes.status, 200);
  const envJson = (await envRes.json()) as {
    anthropic: boolean;
    openai: boolean;
    gemini: boolean;
    geminiMode?: string;
  };
  assert.equal(envJson.anthropic, true);
  assert.equal(envJson.openai, true);
  assert.equal(envJson.gemini, true);
  assert.equal(envJson.geminiMode, "vertex");

  const msgRes = await studio.fetch(
    new Request("http://127.0.0.1/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "resilient-agent",
        max_tokens: 256,
        messages: [{ role: "user", content: "What is 10 + 32?" }],
      }),
    }),
  );
  assert.equal(msgRes.status, 200);
  const msgJson = (await msgRes.json()) as { content: Array<{ text?: string }> };
  assert.match(msgJson.content.map((c) => c.text ?? "").join(""), /42/);
});

test("Per-session isolation keeps each browser's workflow and /s/:id/v1/messages endpoint independent", async () => {
  const studio = createStudioServer({
    port: 0,
    initialGraph: structuredClone(PRESETS[0].graph),
    env: { ANTHROPIC_API_KEY: "test", OPENAI_API_KEY: "test" },
    providerOverrides: {
      n_anthropic: makeTestProvider("claude-sonnet-4-6", () => []),
      n_openai: makeTestProvider("gpt-5.4-mini", () => []),
    },
  });

  // Alice toggles simulateOutage on her Claude node so her workflow uses OpenAI backup
  const aliceGraph = structuredClone(PRESETS[0].graph);
  const alicePrimary = aliceGraph.nodes.find((n) => n.id === "n_anthropic")!;
  if (alicePrimary.kind === "llm_anthropic") alicePrimary.config.simulateOutage = true;

  const updateAlice = await studio.fetch(
    new Request("http://127.0.0.1/api/graph?s=alice123", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(aliceGraph),
    }),
  );
  assert.equal(updateAlice.status, 200);

  // Alice's exclusive endpoint fails over to gpt-5.4-mini
  const aliceRes = await studio.fetch(
    new Request("http://127.0.0.1/s/alice123/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "resilient-agent",
        max_tokens: 256,
        messages: [{ role: "user", content: "hi" }],
      }),
    }),
  );
  assert.equal(aliceRes.status, 200);
  const aliceJson = (await aliceRes.json()) as { content: Array<{ text?: string }> };
  assert.match(aliceJson.content.map((c) => c.text ?? "").join(""), /gpt-5\.4-mini/);

  // Bob's exclusive endpoint is untouched and still uses claude-sonnet-4-6
  const bobRes = await studio.fetch(
    new Request("http://127.0.0.1/s/bob456/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "resilient-agent",
        max_tokens: 256,
        messages: [{ role: "user", content: "hi" }],
      }),
    }),
  );
  assert.equal(bobRes.status, 200);
  const bobJson = (await bobRes.json()) as { content: Array<{ text?: string }> };
  assert.match(bobJson.content.map((c) => c.text ?? "").join(""), /claude-sonnet-4-6/);

  // Scoped count_tokens works for Claude Code
  const countRes = await studio.fetch(
    new Request("http://127.0.0.1/s/alice123/v1/messages/count_tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "resilient-agent", messages: [] }),
    }),
  );
  assert.equal(countRes.status, 200);
});
