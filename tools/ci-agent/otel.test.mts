import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { context, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
import {
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  DEFAULT_BRAINTRUST_OTLP_URL,
  DEFAULT_BRAINTRUST_PROJECT_NAME,
  parseOtlpHeaders,
  resolveOtelConfig,
  TRACER_NAME,
} from "./otel.ts";
import { implementIssue, triageIssue, type IssueInput } from "./runner.ts";

// ── Helpers ──────────────────────────────────────────────────────────────────

const stopWithUsage = (input = 1000, output = 200): End => ({
  type: "end",
  reason: "stop",
  model: "gemini-4-hydrogen",
  usage: { input, output, cacheRead: 250 },
});

const call = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const makeTempGitRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ci-agent-otel-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "math.ts"),
    "export const add = (a: number, b: number) => a - b;\n",
    "utf8",
  );
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
  return dir;
};

const withMemoryOtel = async <T,>(
  fn: (ctx: {
    readonly exporter: InMemorySpanExporter;
    readonly tracer: ReturnType<TracerProvider["getTracer"]>;
  }) => Promise<T>,
): Promise<{ readonly result: T; readonly spans: readonly ReadableSpan[] }> => {
  const cm = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(cm);
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const tracer = provider.getTracer(TRACER_NAME);

  try {
    const result = await fn({ exporter, tracer });
    await provider.forceFlush();
    const spans = [...exporter.getFinishedSpans()];
    return { result, spans };
  } finally {
    await provider.shutdown();
    cm.disable();
    context.disable();
  }
};

const sampleIssue: IssueInput = {
  number: 77,
  title: "Fix subtraction bug in add()",
  body: "`src/math.ts` should return `a + b`.",
  labels: ["bug"],
  author: "shovon",
  authorAssociation: "OWNER",
  url: "https://github.com/shovon/ai-patterns/issues/77",
};

// ── Config resolution tests ──────────────────────────────────────────────────

test("otel: resolveOtelConfig handles disabled, Braintrust defaults/overrides, and generic OTLP", () => {
  assert.deepEqual(resolveOtelConfig({}), { enabled: false });

  const btDefault = resolveOtelConfig({ BRAINTRUST_API_KEY: "sk-bt-test" });
  assert.equal(btDefault.enabled, true);
  if (btDefault.enabled) {
    assert.equal(btDefault.backend, "braintrust");
    assert.equal(btDefault.url, DEFAULT_BRAINTRUST_OTLP_URL);
    assert.equal(btDefault.headers.Authorization, "Bearer sk-bt-test");
    assert.equal(
      btDefault.headers["x-bt-parent"],
      `project_name:${DEFAULT_BRAINTRUST_PROJECT_NAME}`,
    );
  }

  const btById = resolveOtelConfig({
    BRAINTRUST_API_KEY: "sk-bt-test",
    BRAINTRUST_PROJECT_ID: "proj-123",
  });
  assert.equal(btById.enabled, true);
  if (btById.enabled) {
    assert.equal(btById.headers["x-bt-parent"], "project_id:proj-123");
  }

  const btParentOverride = resolveOtelConfig({
    BRAINTRUST_API_KEY: "sk-bt-test",
    BRAINTRUST_PROJECT_ID: "proj-123",
    BRAINTRUST_PARENT: "project_name:custom-ci",
  });
  assert.equal(btParentOverride.enabled, true);
  if (btParentOverride.enabled) {
    assert.equal(btParentOverride.headers["x-bt-parent"], "project_name:custom-ci");
  }

  const genericOtlp = resolveOtelConfig({
    BRAINTRUST_API_KEY: "sk-bt-test",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.com/",
    OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer%20tok,x-env=ci",
  });
  assert.equal(genericOtlp.enabled, true);
  if (genericOtlp.enabled) {
    assert.equal(genericOtlp.backend, "otlp");
    assert.equal(genericOtlp.url, "https://otlp.example.com/v1/traces");
    assert.deepEqual(genericOtlp.headers, {
      Authorization: "Bearer tok",
      "x-env": "ci",
    });
  }
});

test("otel: parseOtlpHeaders handles URL decoding and ignores malformed entries", () => {
  assert.deepEqual(
    parseOtlpHeaders("x-a=1, badpair, =empty, x-b=hello%20world"),
    { "x-a": "1", "x-b": "hello world" },
  );
  assert.deepEqual(parseOtlpHeaders(undefined), {});
});

// ── End-to-end nested span tree & secret redaction tests ─────────────────────

test("otel: triageIssue emits nested root -> llm + tool spans with GenAI & Braintrust attributes", async () => {
  const repo = makeTempGitRepo();
  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("t1", "read_file", { path: "src/math.ts" });
        yield stopWithUsage(500, 60);
        return;
      }
      if (step === 2) {
        yield call("t2", "submit_triage", {
          summary: "`add()` subtracts instead of adding.",
          low_hanging_fruit: true,
          estimated_files: 1,
          suggested_labels: ["bug"],
          relevant_files: ["src/math.ts"],
          clarifying_questions: [],
          plan: "Replace `-` with `+`.",
        });
        yield stopWithUsage(700, 90);
        return;
      }
      yield textPart("Triage done.");
      yield stopWithUsage(800, 15);
    };

    const { result, spans } = await withMemoryOtel(({ tracer }) =>
      triageIssue(sampleIssue, {
        repoDir: repo,
        model: stubModel,
        modelId: "gemini-4-hydrogen",
        tracer,
      }),
    );

    assert.equal(result.status, "ok");

    const root = spans.find((s) => s.name === "ci_agent.triage");
    assert.ok(root, "expected ci_agent.triage root span");
    assert.equal(root.status.code, SpanStatusCode.OK);
    assert.equal(root.attributes["github.issue.number"], 77);
    assert.equal(root.attributes["ci_agent.mode"], "triage");
    assert.equal(root.attributes["ci_agent.status"], "ok");
    assert.equal(root.attributes["ci_agent.low_hanging_fruit"], true);
    assert.equal(root.attributes["ci_agent.turns"], 3);
    assert.equal(root.attributes["gen_ai.request.model"], "gemini-4-hydrogen");

    const traceId = root.spanContext().traceId;
    const rootSpanId = root.spanContext().spanId;

    const llmSpans = spans.filter((s) => s.name === "gemini");
    assert.equal(llmSpans.length, 3);
    for (const llm of llmSpans) {
      assert.equal(llm.spanContext().traceId, traceId);
      assert.equal(llm.parentSpanContext?.spanId, rootSpanId);
      assert.equal(llm.attributes["gen_ai.operation.name"], "chat");
      assert.equal(llm.attributes["gen_ai.request.model"], "gemini-4-hydrogen");
      assert.equal(llm.attributes["gen_ai.response.model"], "gemini-4-hydrogen");
      assert.equal(llm.attributes["gen_ai.usage.cache_read.input_tokens"], 250);
      assert.equal(
        llm.attributes["braintrust.span_attributes"],
        JSON.stringify({ type: "llm" }),
      );
      assert.equal(typeof llm.attributes["gen_ai.client.ttft_ms"], "number");
    }

    const toolSpans = spans.filter((s) => s.name.startsWith("execute_tool "));
    assert.deepEqual(
      toolSpans.map((s) => s.name),
      ["execute_tool read_file", "execute_tool submit_triage"],
    );
    for (const t of toolSpans) {
      assert.equal(t.spanContext().traceId, traceId);
      assert.equal(t.parentSpanContext?.spanId, rootSpanId);
      assert.equal(t.attributes["gen_ai.operation.name"], "execute_tool");
      assert.equal(
        t.attributes["braintrust.span_attributes"],
        JSON.stringify({ type: "tool" }),
      );
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("otel: implementIssue emits verification_gate child span and scrubs secrets from all exported spans", async () => {
  const repo = makeTempGitRepo();
  const fakeSecret = "sk-bt-SuperSecretTokenValue1234567890";

  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("i1", "bash", {
          command: `printf 'export const add = (a: number, b: number) => a + b;\\n' > src/math.ts && echo "oops ${fakeSecret}"`,
        });
        yield stopWithUsage(1_000, 100);
        return;
      }
      if (step === 2) {
        yield call("i2", "submit_report", {
          outcome: "implemented",
          summary: `Fixed add() without leaking ${fakeSecret}.`,
          pr_title: "fix: add() sums numbers",
        });
        yield stopWithUsage(1_200, 80);
        return;
      }
      yield textPart(`All done (${fakeSecret}).`);
      yield stopWithUsage(1_300, 10);
    };

    const { result, spans } = await withMemoryOtel(({ tracer }) =>
      implementIssue(
        { ...sampleIssue, body: `Contains accidental key ${fakeSecret}` },
        {
          repoDir: repo,
          model: stubModel,
          modelId: "gemini-4-carbon",
          secrets: [fakeSecret],
          checks: [{ name: "verify", command: "grep -q 'a + b' src/math.ts" }],
          tracer,
        },
      ),
    );

    assert.equal(result.status, "ready_for_pr");

    const root = spans.find((s) => s.name === "ci_agent.implement");
    assert.ok(root, "expected ci_agent.implement root span");
    assert.equal(root.status.code, SpanStatusCode.OK);
    assert.equal(root.attributes["ci_agent.status"], "ready_for_pr");
    assert.equal(root.attributes["ci_agent.changed_files_count"], 1);

    const gateSpan = spans.find((s) => s.name === "verification_gate");
    assert.ok(gateSpan, "expected verification_gate child span");
    assert.equal(gateSpan.parentSpanContext?.spanId, root.spanContext().spanId);
    assert.equal(gateSpan.attributes["ci_agent.gate.ok"], true);
    assert.equal(gateSpan.attributes["ci_agent.gate.changed_files_count"], 1);
    assert.equal(gateSpan.status.code, SpanStatusCode.OK);

    // Every single attribute on every exported span must be free of fakeSecret.
    for (const span of spans) {
      const serialized = JSON.stringify(span.attributes);
      assert.doesNotMatch(
        serialized,
        new RegExp(fakeSecret),
        `secret leaked in OTel span '${span.name}'`,
      );
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("otel: captureContent=false omits prompt/tool payloads while keeping structural metrics", async () => {
  const repo = makeTempGitRepo();
  try {
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      yield textPart("Sensitive assistant output");
      yield stopWithUsage(400, 40);
    };

    const { spans } = await withMemoryOtel(({ tracer }) =>
      triageIssue(sampleIssue, {
        repoDir: repo,
        model: stubModel,
        tracer,
        captureContent: false,
      }),
    );

    const root = spans.find((s) => s.name === "ci_agent.triage");
    const llm = spans.find((s) => s.name === "gemini");
    assert.ok(root && llm);
    assert.equal(root.attributes["braintrust.input_json"], undefined);
    assert.equal(root.attributes["braintrust.output_json"], undefined);
    assert.equal(llm.attributes["gen_ai.input.messages"], undefined);
    assert.equal(llm.attributes["gen_ai.output.messages"], undefined);
    assert.equal(llm.attributes["gen_ai.usage.input_tokens"], 400);
    assert.equal(llm.attributes["gen_ai.usage.output_tokens"], 40);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
