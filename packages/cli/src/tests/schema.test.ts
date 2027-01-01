import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  isSchemaError,
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type ShapeSpec,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  buildCatalog,
  ZERO_PRICE,
  type ProtocolFactory,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import { params as anthropicParams } from "@ai-patterns/provider-anthropic";
import { named as chatNamed } from "@ai-patterns/provider-chat-completions";
import { params as openaiParams } from "@ai-patterns/provider-openai";
import {
  defaultSchemaName,
  parseCliArgs,
  resolveSchemaArg,
  resolveShapeForModel,
  runPrint,
  validateStructuredOutput,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
} from "../cli.ts";
import {
  createRpcServer,
  type RpcCommand,
  type RpcOutgoing,
  type RpcRunEndEvent,
} from "../rpc.ts";
import { createRunner, type RunnerModel } from "../runner.ts";
import { diskSession } from "../session.ts";
import { newSessionFile, resolveXdgPaths } from "../store.ts";
import { createTestShellTool } from "./test-tools.ts";

const SRC_DIR = resolve(import.meta.dirname, "..");

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    approved: { type: "boolean" },
    summary: { type: "string" },
  },
  required: ["approved", "summary"],
  additionalProperties: false,
} as const;

type CapturedCall = {
  readonly providerId: string;
  readonly shape?: ShapeSpec;
  readonly messages: readonly AnyMessage[];
};

function makeSchemaCatalog(
  handler: (
    call: CapturedCall,
    turnIndex: number,
    signal?: AbortSignal,
  ) => AsyncIterable<Part | End>,
  env: Record<string, string | undefined> = {
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENAI_API_KEY: "sk-oai-test",
    GEMINI_API_KEY: "sk-gem-test",
  },
): { catalog: ResolvedCatalog; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const factory: ProtocolFactory = (providerId) => ({
    cleaned: (messages) => messages,
    provider: async function* ({ messages, shape, signal }) {
      const captured: CapturedCall = {
        providerId,
        ...(shape !== undefined && { shape }),
        messages,
      };
      const turnIndex = calls.length;
      calls.push(captured);
      yield* handler(captured, turnIndex, signal);
    },
  });

  const catalog = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: factory,
      openai: factory,
      "chat-completions": factory,
    },
    env,
  );
  return { catalog, calls };
}

test("issue #395: parseCliArgs and defaultSchemaName handle --schema and filename stems", () => {
  assert.equal(
    parseCliArgs(["--schema", "@review.schema.json", "audit"]).schema,
    "@review.schema.json",
  );
  assert.equal(
    parseCliArgs(['--schema={"type":"object"}', "audit"]).schema,
    '{"type":"object"}',
  );
  assert.throws(() => parseCliArgs(["--schema"]), /argument/i);

  assert.equal(defaultSchemaName(undefined), "response");
  assert.equal(defaultSchemaName("/tmp/review.schema.json"), "review");
  assert.equal(defaultSchemaName("/tmp/REVIEW.SCHEMA.JSON"), "REVIEW");
  assert.equal(defaultSchemaName("/tmp/triage.json"), "triage");
  assert.equal(
    defaultSchemaName("/tmp/my report (v2).schema.json"),
    "my_report_v2",
  );
  assert.equal(defaultSchemaName("/tmp/....json"), "response");
  assert.equal(defaultSchemaName("/tmp/@!.schema.json"), "response");
  const longStem = "a".repeat(80);
  assert.equal(defaultSchemaName(`/tmp/${longStem}.schema.json`).length, 64);
});

test("issue #395: resolveSchemaArg handles inline JSON, @file, bare paths, ShapeSpec envelopes, and strict startup validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-resolve-"));
  try {
    // 1. Inline JSON (skips fs checks, defaultName = "response")
    const inline = resolveSchemaArg(
      `  ${JSON.stringify(REVIEW_SCHEMA)}  `,
      dir,
    );
    assert.deepEqual(inline, {
      shape: { schema: REVIEW_SCHEMA },
      defaultName: "response",
    });

    // 2. @file and bare file path relative to baseDir
    const schemaPath = join(dir, "review.schema.json");
    writeFileSync(schemaPath, JSON.stringify(REVIEW_SCHEMA), "utf8");

    const fromAt = resolveSchemaArg("@review.schema.json", dir);
    assert.deepEqual(fromAt, {
      shape: { schema: REVIEW_SCHEMA },
      defaultName: "review",
    });

    const fromBare = resolveSchemaArg("review.schema.json", dir);
    assert.deepEqual(fromBare, {
      shape: { schema: REVIEW_SCHEMA },
      defaultName: "review",
    });

    // 3. ~/ home expansion (using relative path from home if temp is outside, or testing home fallback)
    const home = homedir();
    if (schemaPath.startsWith(`${home}/`)) {
      const tildePath = `~/${relative(home, schemaPath)}`;
      assert.equal(resolveSchemaArg(`@${tildePath}`, dir).defaultName, "review");
      assert.equal(resolveSchemaArg(tildePath, dir).defaultName, "review");
    }

    // 4. Exact ShapeSpec envelope (schema + optional settings/details)
    const envelopePath = join(dir, "audit-check.json");
    const envelope = {
      schema: REVIEW_SCHEMA,
      settings: { openai: { name: "custom_audit", strict: true } },
      details: { version: 1 },
    };
    writeFileSync(envelopePath, JSON.stringify(envelope), "utf8");
    const fromEnvelope = resolveSchemaArg("@audit-check.json", dir);
    assert.deepEqual(fromEnvelope, {
      shape: envelope,
      defaultName: "audit-check",
    });

    // 5. Standard metadata keywords ($schema, title, description, default, examples, $comment)
    // and enforced numeric bounds (minimum/maximum) pass startup validation.
    const metaSchema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title: "Scorecard",
      description: "Audit result",
      $comment: "metadata ignored by parse()",
      type: "object",
      properties: {
        score: { type: "number", minimum: 0, maximum: 10, default: 5 },
      },
      required: ["score"],
      additionalProperties: false,
    };
    assert.deepEqual(
      resolveSchemaArg(JSON.stringify(metaSchema), dir).shape,
      { schema: metaSchema },
    );

    // 6. Rejects empty, missing files, directories, non-object JSON, malformed JSON
    assert.throws(() => resolveSchemaArg("   ", dir), /non-empty/i);
    assert.throws(() => resolveSchemaArg("@", dir), /cannot be empty/i);
    assert.throws(() => resolveSchemaArg("@missing.schema.json", dir), /not found/i);
    assert.throws(() => resolveSchemaArg("missing.schema.json", dir), /not found/i);
    assert.throws(() => resolveSchemaArg(`@${dir}`, dir), /not found/i);
    assert.throws(() => resolveSchemaArg("{bad json", dir), /Invalid JSON/i);
    assert.throws(() => resolveSchemaArg("[]", dir), /must be a JSON object/i);
    assert.throws(() => resolveSchemaArg("null", dir), /must be a JSON object/i);
    assert.throws(() => resolveSchemaArg("123", dir), /must be a JSON object/i);

    const badFile = join(dir, "bad.json");
    writeFileSync(badFile, "{nope", "utf8");
    assert.throws(() => resolveSchemaArg("@bad.json", dir), /Invalid JSON.*bad\.json/i);

    const arrayFile = join(dir, "arr.json");
    writeFileSync(arrayFile, "[1,2,3]", "utf8");
    assert.throws(() => resolveSchemaArg("@arr.json", dir), /must be a JSON object/i);

    // 7. Rejects invalid ShapeSpec envelopes (unknown top-level keys or non-object fields)
    assert.throws(
      () =>
        resolveSchemaArg(
          JSON.stringify({ schema: REVIEW_SCHEMA, name: "not-allowed" }),
          dir,
        ),
      /unexpected top-level key "name"/i,
    );
    assert.throws(
      () =>
        resolveSchemaArg(
          JSON.stringify({ schema: "not-an-object" }),
          dir,
        ),
      /"schema" must be a JSON object/i,
    );
    assert.throws(
      () =>
        resolveSchemaArg(
          JSON.stringify({ schema: REVIEW_SCHEMA, settings: [] }),
          dir,
        ),
      /"settings" must be a JSON object/i,
    );
    assert.throws(
      () =>
        resolveSchemaArg(
          JSON.stringify({ schema: REVIEW_SCHEMA, details: "bad" }),
          dir,
        ),
      /"details" must be a JSON object/i,
    );

    // 8. Fails fast with SchemaError on unsupported JSON Schema assertion keywords
    for (const badSchema of [
      { type: "object", properties: { s: { type: "string", pattern: "^a+$" } } },
      { type: "object", properties: { s: { type: "string", format: "email" } } },
      { $defs: { x: { type: "string" } }, type: "object" },
      { oneOf: [{ type: "string" }, { type: "number" }] },
      { allOf: [{ type: "object" }] },
    ]) {
      assert.throws(
        () => resolveSchemaArg(JSON.stringify(badSchema), dir),
        (err) => isSchemaError(err),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #395: resolveShapeForModel defaults settings[providerId].name safely and integrates with real provider params()", () => {
  const rawShape: ShapeSpec = { schema: REVIEW_SCHEMA };

  // Raw schema -> injects providerId.name
  const forOpenAI = resolveShapeForModel(rawShape, "openai/gpt-6-astra:high", "review");
  assert.deepEqual(forOpenAI.settings, { openai: { name: "review" } });

  const forGemini = resolveShapeForModel(rawShape, "gemini/gemini-4-carbon", "review");
  assert.deepEqual(forGemini.settings, { gemini: { name: "review" } });

  const forAnthropic = resolveShapeForModel(rawShape, "anthropic/claude-opus-5-5", "review");
  assert.deepEqual(forAnthropic.settings, { anthropic: { name: "review" } });

  // Verify real provider params() accept the resolved shapes verbatim
  const oaiBody = openaiParams({
    messages: [{ from: "user", content: [textPart("audit")] }],
    shape: forOpenAI,
    settings: { model: "gpt-6-astra" },
  });
  assert.equal(oaiBody.text?.format?.type, "json_schema");
  if (oaiBody.text?.format?.type === "json_schema") {
    assert.equal(oaiBody.text.format.name, "review");
    assert.deepEqual(oaiBody.text.format.schema, REVIEW_SCHEMA);
  }

  const geminiKit = chatNamed("gemini");
  const geminiBody = geminiKit.params({
    messages: [{ from: "user", content: [textPart("audit")] }],
    shape: forGemini,
    settings: { model: "gemini-4-carbon" },
  });
  assert.equal(geminiBody.response_format?.type, "json_schema");
  if (geminiBody.response_format?.type === "json_schema") {
    assert.equal(geminiBody.response_format.json_schema.name, "review");
    assert.deepEqual(geminiBody.response_format.json_schema.schema, REVIEW_SCHEMA);
  }

  // Anthropic forwards schema verbatim (Decision #3: no silent fitted() rewriting)
  const openSchema: ShapeSpec = {
    schema: { type: "object", properties: { age: { type: "number", minimum: 0 } } },
  };
  const anthBody = anthropicParams({
    messages: [{ from: "user", content: [textPart("audit")] }],
    shape: resolveShapeForModel(openSchema, "anthropic/claude-opus-5-5", "review"),
    settings: { model: "claude-opus-5-5", max_tokens: 1024 },
  });
  assert.deepEqual(anthBody.output_config?.format, {
    type: "json_schema",
    schema: openSchema.schema,
  });

  // Explicit settings[providerId] missing name (including name: undefined) preserves other hints
  const partialOwn: ShapeSpec = {
    schema: REVIEW_SCHEMA,
    settings: { openai: { strict: false, name: undefined } },
  };
  const merged = resolveShapeForModel(partialOwn, "openai/gpt-6-astra", "review");
  assert.deepEqual(merged.settings, {
    openai: { strict: false, name: "review" },
  });

  // Explicit string name is preserved untouched
  const namedOwn: ShapeSpec = {
    schema: REVIEW_SCHEMA,
    settings: { openai: { name: "explicit_name", strict: true } },
  };
  assert.equal(
    resolveShapeForModel(namedOwn, "openai/gpt-6-astra", "review"),
    namedOwn,
  );

  // Explicit non-string name (e.g., number or null) is left untouched so the provider rejects it loudly
  for (const badName of [123, null]) {
    const malformedOwn: ShapeSpec = {
      schema: REVIEW_SCHEMA,
      settings: { openai: { name: badName } },
    };
    const resolvedMalformed = resolveShapeForModel(
      malformedOwn,
      "openai/gpt-6-astra",
      "review",
    );
    assert.equal(resolvedMalformed, malformedOwn);
    assert.throws(
      () =>
        openaiParams({
          messages: [{ from: "user", content: [textPart("audit")] }],
          shape: resolvedMalformed,
          settings: { model: "gpt-6-astra" },
        }),
      /settings\.openai\.name/,
    );
  }

  // Non-plain-object settings[providerId] (e.g., array) is not clobbered
  const arrayOwn: ShapeSpec = {
    schema: REVIEW_SCHEMA,
    settings: { openai: ["bad"] },
  };
  assert.equal(
    resolveShapeForModel(arrayOwn, "openai/gpt-6-astra", "review"),
    arrayOwn,
  );

  // Guardrail: settings supplied for another provider (openai) must NOT synthesize for openrouter
  const otherProviderShape: ShapeSpec = {
    schema: REVIEW_SCHEMA,
    settings: { openai: { strict: false } },
  };
  const forOpenRouter = resolveShapeForModel(
    otherProviderShape,
    "openrouter/openai/gpt-4o",
    "review",
  );
  assert.equal(forOpenRouter, otherProviderShape);
  const openRouterKit = chatNamed("openrouter");
  assert.throws(
    () =>
      openRouterKit.params({
        messages: [{ from: "user", content: [textPart("audit")] }],
        shape: forOpenRouter,
        settings: { model: "openai/gpt-4o" },
      }),
    /settings\.openrouter\.name/,
  );
});

test("issue #395: Runner forwards shape across run(), resume(), continue(), tool loops, and setModel()", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-runner-"));
  try {
    const sessionFile = join(dir, "transcript.json");
    const seen: Array<{ modelId: string; shape?: ShapeSpec }> = [];
    let turn = 0;

    const makeModel = (id: string): RunnerModel => ({
      id,
      price: ZERO_PRICE,
      model: async function* (req) {
        seen.push({ modelId: id, ...(req.shape !== undefined && { shape: req.shape }) });
        turn++;
        if (turn === 1) {
          const call: ToolCall = {
            type: "tool_call",
            id: "c1",
            name: "bash",
            input: { command: "echo hi > out.txt" },
          };
          yield call;
          yield { type: "end", reason: "stop" };
          return;
        }
        yield textPart('{"approved":true,"summary":"ok"}');
        yield { type: "end", reason: "stop" };
      },
    });

    const runner = createRunner({
      cwd: dir,
      session: diskSession(sessionFile),
      tools: [createTestShellTool({ cwd: dir })],
      model: makeModel("anthropic/claude-opus-5-5"),
      shape: { schema: REVIEW_SCHEMA },
      shapeDefaultName: "review",
      autoApprove: false,
    });

    // 1. run() hits approval pause on turn 1
    let pausedId: string | undefined;
    for await (const ev of runner.run("Audit")) {
      if (ev.type === "approval_needed") pausedId = ev.call.id;
    }
    assert.equal(pausedId, "c1");
    assert.deepEqual(seen[0], {
      modelId: "anthropic/claude-opus-5-5",
      shape: { schema: REVIEW_SCHEMA, settings: { anthropic: { name: "review" } } },
    });

    // 2. Swap model to openai before resume() -> shape dynamically gets openai.name
    runner.setModel(makeModel("openai/gpt-6-astra:high"));
    for await (const _ev of runner.resume("c1", { kind: "allow" })) {
      // drain
    }
    assert.deepEqual(seen[1], {
      modelId: "openai/gpt-6-astra:high",
      shape: { schema: REVIEW_SCHEMA, settings: { openai: { name: "review" } } },
    });

    // 3. continue() on a trailing user message forwards shape with gemini.name
    const contFile = join(dir, "continue.json");
    writeFileSync(
      contFile,
      JSON.stringify([{ from: "user", content: [textPart("continue me")] }]),
      "utf8",
    );
    const contRunner = createRunner({
      cwd: dir,
      session: diskSession(contFile),
      tools: [],
      model: makeModel("gemini/gemini-4-carbon"),
      shape: { schema: REVIEW_SCHEMA },
      shapeDefaultName: "audit",
    });
    for await (const _ev of contRunner.continue()) {
      // drain
    }
    assert.deepEqual(seen[2], {
      modelId: "gemini/gemini-4-carbon",
      shape: { schema: REVIEW_SCHEMA, settings: { gemini: { name: "audit" } } },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #395: runPrint buffers plain stdout across tool loops, validates output, and populates output on --emit-result/--emit-events/--observer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-print-"));
  try {
    // 1. Plain mode with multi-turn tool loop: intermediate narration does NOT leak to stdout
    const { catalog, calls } = makeSchemaCatalog(async function* (_call, idx) {
      if (idx === 0) {
        yield textPart("Let me check the files first.");
        yield {
          type: "tool_call",
          id: "t1",
          name: "bash",
          input: { command: "echo ok" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      yield textPart('{"approved":');
      yield textPart('true,"summary":"clean"}');
      yield { type: "end", reason: "stop" };
    });

    let stdout = "";
    let stderr = "";
    const observed: PrintEvent[] = [];
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "s1.json"),
      "Audit diff",
      "openai/gpt-6-astra",
      true,
      {
        tools: [createTestShellTool({ cwd: dir })],
        shape: { schema: REVIEW_SCHEMA },
        shapeDefaultName: "review",
        quiet: true,
        observer: { emit: (ev) => observed.push(ev as PrintEvent), dispose: async () => {} },
        stdout: { write: (s: string) => ((stdout += s), true) },
        stderr: { write: (s: string) => ((stderr += s), true) },
      },
    );

    assert.equal(code, 0);
    assert.equal(stderr, "");
    assert.equal(stdout, '{"approved":true,"summary":"clean"}\n');
    assert.deepEqual(JSON.parse(stdout), { approved: true, summary: "clean" });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]!.shape?.settings, { openai: { name: "review" } });
    assert.deepEqual(calls[1]!.shape?.settings, { openai: { name: "review" } });

    const obsEnd = observed.at(-1) as PrintRunEndEvent;
    assert.equal(obsEnd.type, "run_end");
    assert.equal(obsEnd.status, "done");
    assert.deepEqual(obsEnd.output, { approved: true, summary: "clean" });

    // 2. --emit-result includes parsed `output` (including falsy JSON values like `false` / `null`)
    const { catalog: falsyCatalog } = makeSchemaCatalog(async function* () {
      yield textPart("null");
      yield { type: "end", reason: "stop" };
    });
    let resOut = "";
    const resCode = await runPrint(
      dir,
      falsyCatalog,
      join(dir, "s-null.json"),
      "Return null",
      "anthropic/claude-opus-5-5",
      true,
      {
        shape: { schema: { type: "null" } },
        emitResult: true,
        quiet: true,
        stdout: { write: (s: string) => ((resOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(resCode, 0);
    const resObj = JSON.parse(resOut) as PrintResult;
    assert.equal(resObj.status, "done");
    assert.equal(resObj.text, "null");
    assert.equal("output" in resObj, true);
    assert.equal(resObj.output, null);

    // 3. --emit-events includes parsed `output` on run_end
    const { catalog: evCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('{"approved":false,"summary":"needs work"}');
      yield { type: "end", reason: "stop" };
    });
    let evOut = "";
    const evCode = await runPrint(
      dir,
      evCatalog,
      join(dir, "s-ev.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        emitEvents: true,
        quiet: true,
        stdout: { write: (s: string) => ((evOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(evCode, 0);
    const events = evOut
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as PrintEvent);
    const evEnd = events.at(-1) as PrintRunEndEvent;
    assert.equal(evEnd.type, "run_end");
    assert.equal(evEnd.status, "done");
    assert.deepEqual(evEnd.output, { approved: false, summary: "needs work" });

    // 4. Without --schema, `output` is omitted from PrintResult
    let plainResOut = "";
    const plainResCode = await runPrint(
      dir,
      evCatalog,
      join(dir, "s-plain.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        emitResult: true,
        quiet: true,
        stdout: { write: (s: string) => ((plainResOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(plainResCode, 0);
    const plainResObj = JSON.parse(plainResOut) as PrintResult;
    assert.equal("output" in plainResObj, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #395: runPrint validation failures, non-stop end reasons, idempotent --resume, and error precedence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-errors-"));
  try {
    // 1. Invalid JSON in plain mode -> exit 1, empty stdout, error on stderr
    const { catalog: badJsonCatalog } = makeSchemaCatalog(async function* () {
      yield textPart("Sure! Here is JSON: ```json\n{}\n```");
      yield { type: "end", reason: "stop" };
    });
    let out1 = "";
    let err1 = "";
    const code1 = await runPrint(
      dir,
      badJsonCatalog,
      join(dir, "bad-json.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        quiet: true,
        stdout: { write: (s: string) => ((out1 += s), true) },
        stderr: { write: (s: string) => ((err1 += s), true) },
      },
    );
    assert.equal(code1, 1);
    assert.equal(out1, "");
    assert.match(err1, /not valid JSON/i);

    // 2. Schema mismatch under --emit-result -> exit 1, status: "error", no `output`
    const { catalog: mismatchCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('{"approved":"yes","summary":"wrong type"}');
      yield { type: "end", reason: "stop" };
    });
    let out2 = "";
    const obs2: PrintEvent[] = [];
    const code2 = await runPrint(
      dir,
      mismatchCatalog,
      join(dir, "mismatch.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        emitResult: true,
        quiet: true,
        observer: { emit: (ev) => obs2.push(ev as PrintEvent), dispose: async () => {} },
        stdout: { write: (s: string) => ((out2 += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(code2, 1);
    const res2 = JSON.parse(out2) as PrintResult;
    assert.equal(res2.status, "error");
    assert.match(res2.error ?? "", /approved must be a boolean/i);
    assert.equal("output" in res2, false);
    const obsEnd2 = obs2.at(-1) as PrintRunEndEvent;
    assert.equal(obsEnd2.status, "error");
    assert.equal("output" in obsEnd2, false);

    // 3. Non-stop end.reason ("length" and "refusal") names the end reason instead of JSON.parse error
    for (const reason of ["length", "refusal"] as const) {
      const { catalog: reasonCatalog } = makeSchemaCatalog(async function* () {
        yield textPart('{"approved": tr');
        yield { type: "end", reason };
      });
      let outR = "";
      let errR = "";
      const codeR = await runPrint(
        dir,
        reasonCatalog,
        join(dir, `reason-${reason}.json`),
        "Audit",
        "openai/gpt-6-astra",
        true,
        {
          shape: { schema: REVIEW_SCHEMA },
          quiet: true,
          stdout: { write: (s: string) => ((outR += s), true) },
          stderr: { write: (s: string) => ((errR += s), true) },
        },
      );
      assert.equal(codeR, 1);
      assert.equal(outR, "");
      assert.match(errR, new RegExp(`reason "${reason}"`, "i"));
    }

    // 4. Turn 1 emits valid JSON + tool_call, Turn 2 emits empty text -> fails (never reuses Turn 1 text)
    const { catalog: staleTurnCatalog } = makeSchemaCatalog(async function* (_c, idx) {
      if (idx === 0) {
        yield textPart('{"approved":true,"summary":"stale"}');
        yield {
          type: "tool_call",
          id: "t1",
          name: "bash",
          input: { command: "echo hi" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      yield { type: "end", reason: "stop" };
    });
    let outStale = "";
    let errStale = "";
    const codeStale = await runPrint(
      dir,
      staleTurnCatalog,
      join(dir, "stale.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        tools: [createTestShellTool({ cwd: dir })],
        shape: { schema: REVIEW_SCHEMA },
        quiet: true,
        stdout: { write: (s: string) => ((outStale += s), true) },
        stderr: { write: (s: string) => ((errStale += s), true) },
      },
    );
    assert.equal(codeStale, 1);
    assert.equal(outStale, "");
    assert.match(errStale, /not valid JSON/i);

    // 5. Resuming a paused transcript joins JSON across the pause boundary
    const pausedFile = join(dir, "paused.json");
    writeFileSync(
      pausedFile,
      JSON.stringify([
        { from: "user", content: [textPart("Audit")] },
        { from: "model", content: [textPart('{"approved":')], end: "pause" },
      ]),
      "utf8",
    );
    const { catalog: pauseCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('true,"summary":"resumed"}');
      yield { type: "end", reason: "stop" };
    });
    let outPause = "";
    const codePause = await runPrint(
      dir,
      pauseCatalog,
      pausedFile,
      undefined,
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        quiet: true,
        stdout: { write: (s: string) => ((outPause += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(codePause, 0);
    assert.equal(outPause, '{"approved":true,"summary":"resumed"}\n');

    // 6. Idempotent prompt-less --resume on already-completed transcript validates schema
    const completedValidFile = join(dir, "completed-valid.json");
    writeFileSync(
      completedValidFile,
      JSON.stringify([
        { from: "user", content: [textPart("Audit")] },
        {
          from: "model",
          content: [textPart('{"approved":true,"summary":"already done"}')],
          end: "stop",
        },
      ]),
      "utf8",
    );
    let compOut = "";
    const compCode = await runPrint(
      dir,
      badJsonCatalog,
      completedValidFile,
      undefined,
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        emitResult: true,
        quiet: true,
        stdout: { write: (s: string) => ((compOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(compCode, 0);
    const compRes = JSON.parse(compOut) as PrintResult;
    assert.equal(compRes.status, "done");
    assert.deepEqual(compRes.output, { approved: true, summary: "already done" });

    const completedInvalidFile = join(dir, "completed-invalid.json");
    writeFileSync(
      completedInvalidFile,
      JSON.stringify([
        { from: "user", content: [textPart("Audit")] },
        { from: "model", content: [textPart('{"approved":123}')], end: "stop" },
      ]),
      "utf8",
    );
    let compBadOut = "";
    let compBadErr = "";
    const compBadCode = await runPrint(
      dir,
      badJsonCatalog,
      completedInvalidFile,
      undefined,
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        quiet: true,
        stdout: { write: (s: string) => ((compBadOut += s), true) },
        stderr: { write: (s: string) => ((compBadErr += s), true) },
      },
    );
    assert.equal(compBadCode, 1);
    assert.equal(compBadOut, "");
    assert.match(compBadErr, /failed schema validation/i);

    const completedRefusalFile = join(dir, "completed-refusal.json");
    writeFileSync(
      completedRefusalFile,
      JSON.stringify([
        { from: "user", content: [textPart("Audit")] },
        { from: "model", content: [textPart("I cannot do that.")], end: "refusal" },
      ]),
      "utf8",
    );
    let compRefOut = "";
    const compRefCode = await runPrint(
      dir,
      badJsonCatalog,
      completedRefusalFile,
      undefined,
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        emitResult: true,
        quiet: true,
        stdout: { write: (s: string) => ((compRefOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(compRefCode, 1);
    const compRefRes = JSON.parse(compRefOut) as PrintResult;
    assert.equal(compRefRes.status, "error");
    assert.match(compRefRes.error ?? "", /reason "refusal"/i);
    assert.equal("output" in compRefRes, false);

    // 7. Precedence: --post-turn exit 2 (HookStopError) on final non-tool turn wins over schema validation
    let hookOut = "";
    let hookErr = "";
    const hookCode = await runPrint(
      dir,
      badJsonCatalog,
      join(dir, "hook-stop.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        postTurnCmd: "echo 'policy stop' >&2; exit 2",
        quiet: true,
        stdout: { write: (s: string) => ((hookOut += s), true) },
        stderr: { write: (s: string) => ((hookErr += s), true) },
      },
    );
    assert.equal(hookCode, 1);
    assert.equal(hookOut, "");
    assert.match(hookErr, /policy stop/i);
    assert.doesNotMatch(hookErr, /not valid JSON/i);

    // 8. Precedence: --max-turns (TurnLimitError) wins over schema validation
    const { catalog: loopCatalog } = makeSchemaCatalog(async function* () {
      yield textPart("not json");
      yield {
        type: "tool_call",
        id: "loop1",
        name: "bash",
        input: { command: "echo ok" },
      };
      yield { type: "end", reason: "stop" };
    });
    let limitOut = "";
    let limitErr = "";
    const limitCode = await runPrint(
      dir,
      loopCatalog,
      join(dir, "max-turns.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        tools: [createTestShellTool({ cwd: dir })],
        shape: { schema: REVIEW_SCHEMA },
        maxTurns: 1,
        quiet: true,
        stdout: { write: (s: string) => ((limitOut += s), true) },
        stderr: { write: (s: string) => ((limitErr += s), true) },
      },
    );
    assert.equal(limitCode, 1);
    assert.equal(limitOut, "");
    assert.match(limitErr, /maxTurns \(1\) reached/i);
    assert.doesNotMatch(limitErr, /not valid JSON/i);

    // 9. Precedence: --max-dollars wins over schema validation
    const { catalog: priceyCatalog } = makeSchemaCatalog(async function* () {
      yield textPart("not json");
      yield {
        type: "tool_call",
        id: "pricey1",
        name: "bash",
        input: { command: "echo ok" },
      };
      yield {
        type: "end",
        reason: "stop",
        usage: { input: 100_000, output: 100_000 },
      };
    });
    let budgetOut = "";
    let budgetErr = "";
    const budgetCode = await runPrint(
      dir,
      priceyCatalog,
      join(dir, "max-dollars.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        tools: [createTestShellTool({ cwd: dir })],
        shape: { schema: REVIEW_SCHEMA },
        maxDollars: 0.0001,
        quiet: true,
        stdout: { write: (s: string) => ((budgetOut += s), true) },
        stderr: { write: (s: string) => ((budgetErr += s), true) },
      },
    );
    assert.equal(budgetCode, 1);
    assert.equal(budgetOut, "");
    assert.match(budgetErr, /maxDollars/i);
    assert.doesNotMatch(budgetErr, /not valid JSON/i);

    // 10. --emit-messages alone writes nothing on schema validation failure
    let msgFailOut = "";
    const msgFailCode = await runPrint(
      dir,
      mismatchCatalog,
      join(dir, "emit-msgs-fail.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        emitMessages: true,
        quiet: true,
        stdout: { write: (s: string) => ((msgFailOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(msgFailCode, 1);
    assert.equal(msgFailOut, "");

    // 11. --post-turn disk edit on final turn: reconciled text AND end reason are validated together
    const repairScript = join(dir, "repair-hook.mjs");
    writeFileSync(
      repairScript,
      `import { readFileSync, writeFileSync } from "node:fs";
const f = process.env.AIP_SESSION_FILE;
const msgs = JSON.parse(readFileSync(f, "utf8"));
const last = msgs.at(-1);
if (last && last.from === "model") {
  last.content = [{ type: "text", text: JSON.stringify({ approved: true, summary: "repaired" }) }];
  last.end = "stop";
}
writeFileSync(f, JSON.stringify(msgs, null, 2));
`,
      "utf8",
    );
    const { catalog: truncatedCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('{"approved": tr');
      yield { type: "end", reason: "length" };
    });
    let repairedOut = "";
    const repairedCode = await runPrint(
      dir,
      truncatedCatalog,
      join(dir, "repaired.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        postTurnCmd: `${process.execPath} ${JSON.stringify(repairScript)}`,
        quiet: true,
        stdout: { write: (s: string) => ((repairedOut += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(repairedCode, 0);
    assert.deepEqual(JSON.parse(repairedOut), {
      approved: true,
      summary: "repaired",
    });

    // Reverse: --post-turn edits final turn's `end` to "refusal" -> fails naming "refusal"
    const markRefusalScript = join(dir, "refusal-hook.mjs");
    writeFileSync(
      markRefusalScript,
      `import { readFileSync, writeFileSync } from "node:fs";
const f = process.env.AIP_SESSION_FILE;
const msgs = JSON.parse(readFileSync(f, "utf8"));
const last = msgs.at(-1);
if (last && last.from === "model") {
  last.end = "refusal";
}
writeFileSync(f, JSON.stringify(msgs, null, 2));
`,
      "utf8",
    );
    const { catalog: okCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('{"approved":true,"summary":"ok"}');
      yield { type: "end", reason: "stop" };
    });
    let refusedOut = "";
    let refusedErr = "";
    const refusedCode = await runPrint(
      dir,
      okCatalog,
      join(dir, "refused-by-hook.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        postTurnCmd: `${process.execPath} ${JSON.stringify(markRefusalScript)}`,
        quiet: true,
        stdout: { write: (s: string) => ((refusedOut += s), true) },
        stderr: { write: (s: string) => ((refusedErr += s), true) },
      },
    );
    assert.equal(refusedCode, 1);
    assert.equal(refusedOut, "");
    assert.match(refusedErr, /reason "refusal"/i);

    // 12. Abort precedence (SIGTERM): skips schema validation and keeps buffered plain stdout empty
    const { catalog: abortCatalog } = makeSchemaCatalog(async function* (
      _c,
      _idx,
      signal,
    ) {
      yield textPart('{"approved": tr');
      await new Promise<void>((resolveWait, rejectWait) => {
        if (signal?.aborted) {
          rejectWait(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const timer = setTimeout(() => resolveWait(), 5000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            rejectWait(signal.reason ?? new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
      yield { type: "end", reason: "stop" };
    });
    let abortOut = "";
    let abortErr = "";
    const abortObs: PrintEvent[] = [];
    const abortPromise = runPrint(
      dir,
      abortCatalog,
      join(dir, "aborted.json"),
      "Audit",
      "openai/gpt-6-astra",
      true,
      {
        shape: { schema: REVIEW_SCHEMA },
        quiet: true,
        observer: {
          emit: (ev) => abortObs.push(ev as PrintEvent),
          dispose: async () => {},
        },
        stdout: { write: (s: string) => ((abortOut += s), true) },
        stderr: { write: (s: string) => ((abortErr += s), true) },
      },
    );
    await new Promise((r) => setTimeout(r, 30));
    process.emit("SIGTERM");
    const abortCode = await abortPromise;
    assert.equal(abortCode, 143);
    assert.equal(abortOut, "");
    assert.equal(abortErr, "");
    const abortEnd = abortObs.at(-1) as PrintRunEndEvent;
    assert.equal(abortEnd.type, "run_end");
    assert.equal(abortEnd.status, "aborted");
    assert.equal("output" in abortEnd, false);
    assert.equal("error" in abortEnd, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #395: RPC mode forwards startup --schema across prompt/resume/continue/set_model and emits validated output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-rpc-"));
  const cwd = join(dir, "workspace");
  mkdirSync(cwd, { recursive: true });
  const xdgPaths = resolveXdgPaths(
    {
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
    },
    dir,
  );
  const sessionFile = newSessionFile(cwd, xdgPaths);

  try {
    let mode: "approval" | "ok" | "invalid" | "refusal" = "approval";
    const { catalog, calls } = makeSchemaCatalog(async function* (_call, idx) {
      if (mode === "approval" && idx === 0) {
        yield {
          type: "tool_call",
          id: "rpc-c1",
          name: "bash",
          input: { command: "echo hi > a.txt" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      if (mode === "invalid") {
        yield textPart('{"approved":"nope"}');
        yield { type: "end", reason: "stop" };
        return;
      }
      if (mode === "refusal") {
        yield textPart("refused");
        yield { type: "end", reason: "refusal" };
        return;
      }
      yield textPart('{"approved":true,"summary":"rpc ok"}');
      yield { type: "end", reason: "stop" };
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const records: RpcOutgoing[] = [];
    const waiters: Array<() => void> = [];
    let buf = "";
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      buf += chunk;
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl === -1) break;
        records.push(JSON.parse(buf.slice(0, nl)) as RpcOutgoing);
        buf = buf.slice(nl + 1);
        while (waiters.length > 0) waiters.shift()!();
      }
    });

    const observed: RpcOutgoing[] = [];
    const server = createRpcServer(
      catalog,
      xdgPaths,
      {
        cwd,
        sessionFile,
        tools: [createTestShellTool({ cwd })],
        initialModel: "anthropic/claude-opus-5-5",
        shape: { schema: REVIEW_SCHEMA },
        shapeDefaultName: "review",
        observer: {
          emit: (ev) => observed.push(ev as RpcOutgoing),
          dispose: async () => {},
        },
        log: () => {},
      },
      stdin,
      stdout,
    );

    const waitFor = async (
      pred: (r: RpcOutgoing) => boolean,
      fromIndex: number,
    ): Promise<RpcOutgoing> => {
      const deadline = Date.now() + 5000;
      for (;;) {
        for (let i = fromIndex; i < records.length; i++) {
          if (pred(records[i]!)) return records[i]!;
        }
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for RPC record (seen ${records.length})`);
        }
        await new Promise<void>((r) => {
          const timer = setTimeout(r, 50);
          waiters.push(() => {
            clearTimeout(timer);
            r();
          });
        });
      }
    };

    const send = (cmd: RpcCommand) => {
      stdin.write(`${JSON.stringify(cmd)}\n`);
    };

    // 1. prompt pauses on approval_needed (skips schema validation)
    let cursor = records.length;
    send({ type: "prompt", id: "1", input: "Audit" });
    const pauseEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(pauseEnd.status, "approval_needed");
    assert.deepEqual(calls[0]!.shape?.settings, {
      anthropic: { name: "review" },
    });

    // 2. Swap model to openai mid-session, then resume -> emits validated output on run_end
    cursor = records.length;
    send({ type: "set_model", id: "2", model: "openai/gpt-6-astra" });
    await waitFor((r) => r.type === "response" && r.id === "2", cursor);

    cursor = records.length;
    send({ type: "resume", id: "3", callId: "rpc-c1", reply: { kind: "allow" } });
    const doneEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(doneEnd.status, "done");
    if (doneEnd.status === "done") {
      assert.deepEqual(doneEnd.output, { approved: true, summary: "rpc ok" });
    }
    assert.deepEqual(calls[1]!.shape?.settings, {
      openai: { name: "review" },
    });
    const obsDone = observed.at(-1) as RpcRunEndEvent;
    assert.equal(obsDone.status, "done");
    if (obsDone.status === "done") {
      assert.deepEqual(obsDone.output, { approved: true, summary: "rpc ok" });
    }

    // 3. Schema mismatch -> run_end status: "error", no `output`
    mode = "invalid";
    cursor = records.length;
    send({ type: "prompt", id: "4", input: "Bad reply" });
    const errEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(errEnd.status, "error");
    if (errEnd.status === "error") {
      assert.match(errEnd.error, /approved must be a boolean/i);
    }
    assert.equal("output" in errEnd, false);

    // 4. Non-stop refusal -> run_end status: "error" naming "refusal"
    mode = "refusal";
    cursor = records.length;
    send({ type: "prompt", id: "5", input: "Refuse" });
    const refEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(refEnd.status, "error");
    if (refEnd.status === "error") {
      assert.match(refEnd.error, /reason "refusal"/i);
    }

    // 5. new_session preserves startup schema
    mode = "ok";
    cursor = records.length;
    send({ type: "new_session", id: "6" });
    await waitFor((r) => r.type === "response" && r.id === "6", cursor);

    cursor = records.length;
    send({ type: "prompt", id: "7", input: "Fresh session" });
    const freshEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(freshEnd.status, "done");
    if (freshEnd.status === "done") {
      assert.deepEqual(freshEnd.output, { approved: true, summary: "rpc ok" });
    }

    // 6. load_session + continue preserves startup schema and emits validated output
    const resumableId = "resumable-rpc";
    const sessionsDir = resolve(sessionFile, "..");
    writeFileSync(
      join(sessionsDir, `${resumableId}.json`),
      JSON.stringify([{ from: "user", content: [textPart("Resume me")] }]),
      "utf8",
    );
    cursor = records.length;
    send({ type: "load_session", id: "8", sessionId: resumableId });
    await waitFor((r) => r.type === "response" && r.id === "8", cursor);

    cursor = records.length;
    send({ type: "continue", id: "9" });
    const contEnd = (await waitFor(
      (r) => r.type === "run_end",
      cursor,
    )) as RpcRunEndEvent;
    assert.equal(contEnd.status, "done");
    if (contEnd.status === "done") {
      assert.deepEqual(contEnd.output, { approved: true, summary: "rpc ok" });
    }

    stdin.end();
    await server.closed;

    // 7. RPC --post-turn exit 2 preserves HookStopError over schema validation
    const hookSessionFile = newSessionFile(cwd, xdgPaths);
    const hookStdin = new PassThrough();
    const hookStdout = new PassThrough();
    const hookRecords: RpcOutgoing[] = [];
    let hookBuf = "";
    hookStdout.setEncoding("utf8");
    hookStdout.on("data", (chunk: string) => {
      hookBuf += chunk;
      for (;;) {
        const nl = hookBuf.indexOf("\n");
        if (nl === -1) break;
        hookRecords.push(JSON.parse(hookBuf.slice(0, nl)) as RpcOutgoing);
        hookBuf = hookBuf.slice(nl + 1);
      }
    });
    mode = "invalid";
    const hookServer = createRpcServer(
      catalog,
      xdgPaths,
      {
        cwd,
        sessionFile: hookSessionFile,
        initialModel: "openai/gpt-6-astra",
        shape: { schema: REVIEW_SCHEMA },
        postTurnCmd: "echo 'rpc hook stop' >&2; exit 2",
        log: () => {},
      },
      hookStdin,
      hookStdout,
    );
    hookStdin.write(`${JSON.stringify({ type: "prompt", id: "h1", input: "Test" })}\n`);
    const deadline = Date.now() + 5000;
    while (
      !hookRecords.some((r) => r.type === "run_end") &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const hookRunEnd = hookRecords.find(
      (r): r is RpcRunEndEvent => r.type === "run_end",
    );
    assert.ok(hookRunEnd);
    assert.equal(hookRunEnd.status, "error");
    if (hookRunEnd.status === "error") {
      assert.match(hookRunEnd.error, /rpc hook stop/i);
      assert.doesNotMatch(hookRunEnd.error, /schema validation/i);
    }
    hookStdin.end();
    await hookServer.closed;

    // 8. RPC --post-turn disk repair on final turn updates reconciled end reason & text
    const rpcRepairScript = join(dir, "rpc-repair.mjs");
    writeFileSync(
      rpcRepairScript,
      `import { readFileSync, writeFileSync } from "node:fs";
const f = process.env.AIP_SESSION_FILE;
const msgs = JSON.parse(readFileSync(f, "utf8"));
const last = msgs.at(-1);
if (last && last.from === "model") {
  last.content = [{ type: "text", text: JSON.stringify({ approved: true, summary: "rpc repaired" }) }];
  last.end = "stop";
}
writeFileSync(f, JSON.stringify(msgs, null, 2));
`,
      "utf8",
    );
    const { catalog: rpcTruncCatalog } = makeSchemaCatalog(async function* () {
      yield textPart('{"approved": tr');
      yield { type: "end", reason: "length" };
    });
    const repairStdin = new PassThrough();
    const repairStdout = new PassThrough();
    const repairRecords: RpcOutgoing[] = [];
    let repairBuf = "";
    repairStdout.setEncoding("utf8");
    repairStdout.on("data", (chunk: string) => {
      repairBuf += chunk;
      for (;;) {
        const nl = repairBuf.indexOf("\n");
        if (nl === -1) break;
        repairRecords.push(JSON.parse(repairBuf.slice(0, nl)) as RpcOutgoing);
        repairBuf = repairBuf.slice(nl + 1);
      }
    });
    const repairServer = createRpcServer(
      rpcTruncCatalog,
      xdgPaths,
      {
        cwd,
        sessionFile: newSessionFile(cwd, xdgPaths),
        initialModel: "openai/gpt-6-astra",
        shape: { schema: REVIEW_SCHEMA },
        postTurnCmd: `${process.execPath} ${JSON.stringify(rpcRepairScript)}`,
        log: () => {},
      },
      repairStdin,
      repairStdout,
    );
    repairStdin.write(`${JSON.stringify({ type: "prompt", id: "r1", input: "Repair" })}\n`);
    const repairDeadline = Date.now() + 5000;
    while (
      !repairRecords.some((r) => r.type === "run_end") &&
      Date.now() < repairDeadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const repairRunEnd = repairRecords.find(
      (r): r is RpcRunEndEvent => r.type === "run_end",
    );
    assert.ok(repairRunEnd);
    assert.equal(repairRunEnd.status, "done");
    if (repairRunEnd.status === "done") {
      assert.deepEqual(repairRunEnd.output, {
        approved: true,
        summary: "rpc repaired",
      });
    }
    repairStdin.end();
    await repairServer.closed;

    // 9. RPC abort skips schema validation and emits status: "aborted" with no output
    const { catalog: rpcAbortCatalog } = makeSchemaCatalog(async function* (
      _c,
      _idx,
      signal,
    ) {
      yield textPart('{"approved": tr');
      await new Promise<void>((resolveWait, rejectWait) => {
        if (signal?.aborted) {
          rejectWait(signal.reason ?? new DOMException("Aborted", "AbortError"));
          return;
        }
        const timer = setTimeout(() => resolveWait(), 5000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            rejectWait(signal.reason ?? new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
      yield { type: "end", reason: "stop" };
    });
    const abortStdin = new PassThrough();
    const abortStdout = new PassThrough();
    const abortRecords: RpcOutgoing[] = [];
    let abortBuf = "";
    abortStdout.setEncoding("utf8");
    abortStdout.on("data", (chunk: string) => {
      abortBuf += chunk;
      for (;;) {
        const nl = abortBuf.indexOf("\n");
        if (nl === -1) break;
        abortRecords.push(JSON.parse(abortBuf.slice(0, nl)) as RpcOutgoing);
        abortBuf = abortBuf.slice(nl + 1);
      }
    });
    const abortServer = createRpcServer(
      rpcAbortCatalog,
      xdgPaths,
      {
        cwd,
        sessionFile: newSessionFile(cwd, xdgPaths),
        initialModel: "openai/gpt-6-astra",
        shape: { schema: REVIEW_SCHEMA },
        log: () => {},
      },
      abortStdin,
      abortStdout,
    );
    abortStdin.write(`${JSON.stringify({ type: "prompt", id: "a1", input: "Slow" })}\n`);
    const deltaDeadline = Date.now() + 5000;
    while (
      !abortRecords.some((r) => r.type === "text_delta") &&
      Date.now() < deltaDeadline
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    abortStdin.write(`${JSON.stringify({ type: "abort", id: "a2" })}\n`);
    const abortDeadline = Date.now() + 5000;
    while (
      !abortRecords.some((r) => r.type === "run_end") &&
      Date.now() < abortDeadline
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const abortRunEnd = abortRecords.find(
      (r): r is RpcRunEndEvent => r.type === "run_end",
    );
    assert.ok(abortRunEnd);
    assert.equal(abortRunEnd.status, "aborted");
    assert.equal("output" in abortRunEnd, false);
    assert.equal("error" in abortRunEnd, false);
    abortStdin.end();
    await abortServer.closed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #395: CLI bin.ts fails fast on bad --schema before spawning --tool-server or --observer and documents --schema in --help", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-schema-bin-"));
  const binPath = join(SRC_DIR, "bin.ts");
  const runBin = (args: readonly string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolveRun) => {
        const child = spawn(
          process.execPath,
          ["-C", "@ai-patterns/source", binPath, ...args],
          { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("close", (code) => resolveRun({ code, stdout, stderr }));
      },
    );

  try {
    // --help documents --schema
    const help = await runBin(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--schema <json\|@file>/);
    assert.match(help.stdout, /output\?/);

    // Marker scripts for --tool-server and --observer that must NOT be spawned on invalid --schema
    const toolMarker = join(dir, "tool-spawned.txt");
    const obsMarker = join(dir, "observer-spawned.txt");
    const toolScript = join(dir, "fake-tool.mjs");
    const obsScript = join(dir, "fake-obs.mjs");
    writeFileSync(
      toolScript,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(toolMarker)}, "spawned");`,
      "utf8",
    );
    writeFileSync(
      obsScript,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(obsMarker)}, "spawned");`,
      "utf8",
    );

    for (const badArg of [
      "{invalid",
      "@does-not-exist.schema.json",
      JSON.stringify({ type: "object", properties: { s: { type: "string", pattern: "^a$" } } }),
      JSON.stringify({ schema: REVIEW_SCHEMA, name: "forbidden" }),
    ]) {
      const res = await runBin([
        "--cwd",
        dir,
        "--schema",
        badArg,
        "--tool-server",
        `${process.execPath} ${toolScript}`,
        "--observer",
        `${process.execPath} ${obsScript}`,
        "hello",
      ]);
      assert.equal(res.code, 1, `expected exit 1 for --schema ${badArg}`);
      assert.equal(res.stdout, "", `expected empty stdout for --schema ${badArg}`);
      assert.match(res.stderr, /Error:/);
      assert.equal(
        existsSync(toolMarker),
        false,
        `tool server must not spawn for bad --schema ${badArg}`,
      );
      assert.equal(
        existsSync(obsMarker),
        false,
        `observer must not spawn for bad --schema ${badArg}`,
      );
    }

    // Direct validateStructuredOutput unit checks
    assert.deepEqual(
      validateStructuredOutput({ schema: REVIEW_SCHEMA }, '{"approved":true,"summary":"ok"}', "stop"),
      { approved: true, summary: "ok" },
    );
    assert.throws(
      () => validateStructuredOutput({ schema: REVIEW_SCHEMA }, '{"approved":true,"summary":"ok"}', "length"),
      /reason "length"/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
