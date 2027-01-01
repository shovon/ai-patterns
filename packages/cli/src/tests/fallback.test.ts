import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  APIConnectionError as AnthropicConnectionError,
  APIConnectionTimeoutError as AnthropicConnectionTimeoutError,
  APIUserAbortError as AnthropicUserAbortError,
} from "@anthropic-ai/sdk";
import {
  APIConnectionError as OpenAIConnectionError,
  APIConnectionTimeoutError as OpenAIConnectionTimeoutError,
  APIUserAbortError as OpenAIUserAbortError,
} from "openai";
import {
  isText,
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
  MissingCredentialError,
  ZERO_PRICE,
  type ProtocolFactory,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import { cleaned as anthropicCleaned } from "@ai-patterns/provider-anthropic";
import { cleaned as openaiCleaned } from "@ai-patterns/provider-openai";
import { named as chatNamed } from "@ai-patterns/provider-chat-completions";
import {
  formatDoctorReport,
  isFailoverError,
  parseCliArgs,
  parseFallbackEnv,
  resolveStartupFallbacks,
  runPrint,
  type PrintEvent,
  type PrintResult,
  type PrintRunEndEvent,
  type PrintRunStartEvent,
} from "../cli.ts";
import {
  createRpcServer,
  type RpcCommand,
  type RpcOutgoing,
  type RpcRunEndEvent,
  type RpcRunStartEvent,
  type RpcStateData,
} from "../rpc.ts";
import { createRunner, type RunnerEvent, type RunnerModel } from "../runner.ts";
import { diskSession } from "../session.ts";
import { resolveXdgPaths } from "../store.ts";
import { createTestShellTool } from "./test-tools.ts";

const SRC_DIR = resolve(import.meta.dirname, "..");

const httpError = (status: number, message: string): Error =>
  Object.assign(new Error(message), { status });

type CapturedCall = {
  readonly providerId: string;
  readonly model: string;
  readonly messages: readonly AnyMessage[];
  readonly shape?: ShapeSpec;
};

function makeMultiProviderCatalog(
  handler: (
    call: CapturedCall,
    callIndex: number,
    signal?: AbortSignal,
  ) => AsyncIterable<Part | End>,
  env: Record<string, string | undefined> = {
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENAI_API_KEY: "sk-oai-test",
    GEMINI_API_KEY: "sk-gem-test",
  },
): { catalog: ResolvedCatalog; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const makeFactory =
    (
      cleaner: <M extends AnyMessage>(messages: readonly M[]) => readonly AnyMessage[],
    ): ProtocolFactory =>
    (providerId) => ({
      cleaned: (messages) => cleaner(messages),
      provider: async function* ({ messages, shape, settings, signal }) {
        const call: CapturedCall = {
          providerId,
          model: String(settings.model ?? ""),
          messages,
          ...(shape !== undefined && { shape }),
        };
        const idx = calls.length;
        calls.push(call);
        yield* handler(call, idx, signal);
      },
    });

  const catalog = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: makeFactory(anthropicCleaned),
      openai: makeFactory(openaiCleaned),
      "chat-completions": makeFactory(chatNamed("gemini").cleaned),
    },
    env,
  );
  return { catalog, calls };
}

test("issue #396: parseCliArgs, parseFallbackEnv, resolveStartupFallbacks, and formatDoctorReport", () => {
  // 1. Repeatable --fallback parsing and validation
  const parsed = parseCliArgs([
    "--model",
    "anthropic",
    "--fallback",
    "openai",
    "--fallback",
    " gemini/gemini-4-carbon:low ",
    "triage",
  ]);
  assert.deepEqual(parsed.fallbacks, ["openai", "gemini/gemini-4-carbon:low"]);
  assert.equal("fallbacks" in parseCliArgs(["triage"]), false);
  assert.throws(() => parseCliArgs(["--fallback"]), /argument/i);
  assert.throws(() => parseCliArgs(["--fallback", "   ", "triage"]), /non-empty/i);

  // 2. AI_PATTERNS_FALLBACK comma-separated env parsing
  assert.equal(parseFallbackEnv(undefined), undefined);
  assert.equal(parseFallbackEnv(""), undefined);
  assert.equal(parseFallbackEnv("   "), undefined);
  assert.deepEqual(parseFallbackEnv("openai"), ["openai"]);
  assert.deepEqual(
    parseFallbackEnv(" openai/gpt-6-astra , gemini/gemini-4-carbon:low "),
    ["openai/gpt-6-astra", "gemini/gemini-4-carbon:low"],
  );
  assert.throws(() => parseFallbackEnv("openai,,gemini"), /AI_PATTERNS_FALLBACK/);
  assert.throws(() => parseFallbackEnv(",openai"), /AI_PATTERNS_FALLBACK/);
  assert.throws(() => parseFallbackEnv("openai,"), /AI_PATTERNS_FALLBACK/);

  // 3. Startup resolution, deduplication, and credential/ref fail-fast
  const { catalog } = makeMultiProviderCatalog(async function* () {
    yield { type: "end", reason: "stop" };
  });
  const deduped = resolveStartupFallbacks(catalog, [
    "openai",
    "openai/gpt-6-astra",
    "gemini",
    "openai/gpt-6-astra",
  ]);
  assert.deepEqual(
    deduped.map((e) => e.id),
    ["openai/gpt-6-astra", "gemini/gemini-4-carbon"],
  );

  assert.throws(
    () => resolveStartupFallbacks(catalog, ["unknown/model"]),
    /Unknown provider/,
  );

  const { catalog: partialCatalog } = makeMultiProviderCatalog(
    async function* () {
      yield { type: "end", reason: "stop" };
    },
    { ANTHROPIC_API_KEY: "sk-ant-test" },
  );
  assert.throws(
    () => resolveStartupFallbacks(partialCatalog, ["openai"]),
    (err) => err instanceof MissingCredentialError && err.providerId === "openai",
  );

  // 4. --doctor surfaces Fallbacks line with CLI precedence over AI_PATTERNS_FALLBACK
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-doctor-"));
  try {
    const xdgPaths = resolveXdgPaths({ HOME: dir });
    const envReport = formatDoctorReport({
      version: "0.6.0",
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog,
      envModel: "anthropic",
      envFallbacks: ["openai", "gemini"],
      baseEnv: {},
      mergedEnv: {},
      dotEnvLoaded: false,
      sessionCount: 0,
      configWarnings: [],
    });
    assert.match(envReport, /Fallbacks:\s+openai, gemini \(AI_PATTERNS_FALLBACK\)/);

    const cliReport = formatDoctorReport({
      version: "0.6.0",
      cwd: dir,
      modelsFile: xdgPaths.modelsFile,
      xdgPaths,
      catalog,
      cliModel: "anthropic",
      envFallbacks: ["gemini"],
      cliFallbacks: ["openai"],
      baseEnv: {},
      mergedEnv: {},
      dotEnvLoaded: false,
      sessionCount: 0,
      configWarnings: [],
    });
    assert.match(cliReport, /Fallbacks:\s+openai \(--fallback\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: isFailoverError gates outage/transient/auth errors and excludes 400, SchemaError, TypeError, and AbortError", () => {
  // Failover-eligible HTTP statuses
  for (const status of [401, 402, 403, 404, 408, 429, 500, 502, 503, 504, 529]) {
    assert.equal(
      isFailoverError(httpError(status, `HTTP ${status}`)),
      true,
      `HTTP ${status} should trigger failover`,
    );
  }
  // Network codes, Node fetch() TypeErrors, AggregateError causes, and real SDK connection/timeout errors
  assert.equal(
    isFailoverError(Object.assign(new Error("socket closed"), { code: "ECONNRESET" })),
    true,
  );
  assert.equal(
    isFailoverError(
      Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }),
    ),
    true,
  );
  assert.equal(isFailoverError(new TypeError("fetch failed")), true);
  assert.equal(
    isFailoverError(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect timeout"), {
          code: "UND_ERR_CONNECT_TIMEOUT",
        }),
      }),
    ),
    true,
  );
  const dualStackFetchErr = new TypeError("fetch failed", {
    cause: new AggregateError(
      [
        Object.assign(new Error("connect ECONNREFUSED ::1:443"), {
          code: "ECONNREFUSED",
        }),
        Object.assign(new Error("connect ENETUNREACH 1.2.3.4:443"), {
          code: "ENETUNREACH",
        }),
      ],
      "AggregateError",
    ),
  });
  assert.equal(isFailoverError(dualStackFetchErr), true);
  assert.equal(
    isFailoverError(new AnthropicConnectionError({ cause: dualStackFetchErr })),
    true,
  );
  assert.equal(isFailoverError(new AnthropicConnectionTimeoutError()), true);
  assert.equal(
    isFailoverError(new OpenAIConnectionError({ cause: dualStackFetchErr })),
    true,
  );
  assert.equal(isFailoverError(new OpenAIConnectionTimeoutError()), true);
  // 2-hop nested network code under an arbitrary outer Error message
  assert.equal(
    isFailoverError(
      new Error("upstream unreachable", {
        cause: new Error("socket layer", {
          cause: Object.assign(new Error("headers timeout"), {
            code: "UND_ERR_HEADERS_TIMEOUT",
          }),
        }),
      }),
    ),
    true,
  );
  assert.equal(isFailoverError(new Error("503 Service Unavailable")), true);
  assert.equal(isFailoverError(new Error("401 authentication_error")), true);
  assert.equal(isFailoverError(new Error("402 insufficient_quota")), true);
  assert.equal(isFailoverError(new Error("403 permission_error")), true);
  assert.equal(isFailoverError(new Error("404 not_found_error")), true);

  // Non-failover errors (fail fast / let withRollback handle 400)
  assert.equal(
    isFailoverError(httpError(400, "invalid_request_error: maximum is not supported")),
    false,
  );
  assert.equal(isFailoverError(httpError(422, "Unprocessable Entity")), false);
  assert.equal(
    isFailoverError(new Error("400 INVALID_ARGUMENT: bad schema")),
    false,
  );
  assert.equal(isFailoverError(new TypeError("invalid messages")), false);
  assert.equal(
    isFailoverError(new TypeError("Cannot read properties of undefined")),
    false,
  );
  assert.equal(
    isFailoverError(Object.assign(new Error("schema: bad"), { name: "SchemaError" })),
    false,
  );
  assert.equal(isFailoverError(new DOMException("Aborted", "AbortError")), false);
  assert.equal(isFailoverError(new AnthropicUserAbortError()), false);
  assert.equal(isFailoverError(new OpenAIUserAbortError()), false);
  assert.equal(
    isFailoverError(
      new AnthropicConnectionError({
        cause: new DOMException("Aborted", "AbortError"),
      }),
    ),
    false,
  );
  // Cyclic cause chains must terminate cleanly
  const cyclic: Error & { cause?: unknown } = new Error("non-network cycle");
  cyclic.cause = cyclic;
  assert.equal(isFailoverError(cyclic), false);
  assert.equal(isFailoverError(null), false);
});

test("issue #396: sticky per-run failover, reset on next run, 3-model chain, immediate 401/404 switch, and mid-stream / abort invariants", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-runner-"));
  try {
    // 1. Primary 503 (retries twice) -> fallback sticky across turn 1 & turn 2 -> next run probes primary again
    const calls: string[] = [];
    let primaryOnline = false;
    let secondaryTurn = 0;

    const primary: RunnerModel = {
      id: "anthropic/claude-opus-5-5",
      price: ZERO_PRICE,
      model: async function* () {
        calls.push("primary");
        if (!primaryOnline) {
          throw httpError(503, "anthropic overloaded");
        }
        yield textPart("primary back online");
        yield { type: "end", reason: "stop" };
      },
    };
    const secondary: RunnerModel = {
      id: "openai/gpt-6-astra",
      price: ZERO_PRICE,
      model: async function* () {
        calls.push("secondary");
        secondaryTurn++;
        if (secondaryTurn === 1) {
          const call: ToolCall = {
            type: "tool_call",
            id: "call_1",
            name: "bash",
            input: { command: "echo hi" },
          };
          yield call;
          yield { type: "end", reason: "stop" };
          return;
        }
        yield textPart("done on secondary");
        yield { type: "end", reason: "stop" };
      },
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "sticky.json")),
      tools: [createTestShellTool({ cwd: dir })],
      model: primary,
      fallbacks: [secondary],
      autoApprove: true,
      resilient: { maxTransientRetries: 2, transientBaseDelayMs: 1 },
    });

    const events1: RunnerEvent[] = [];
    for await (const ev of runner.run("run tool")) {
      events1.push(ev);
    }

    // Primary attempted 1 + 2 retries = 3 times on turn 1; secondary served turn 1 AND turn 2 without re-probing primary!
    assert.deepEqual(calls, ["primary", "primary", "primary", "secondary", "secondary"]);
    const notices1 = events1
      .filter((e) => e.type === "notice")
      .map((e) => e.notice);
    assert.equal(
      notices1.filter((n) => n.type === "retry_transient").length,
      2,
    );
    const fallbacks1 = notices1.filter((n) => n.type === "model_fallback");
    assert.equal(fallbacks1.length, 1);
    assert.equal(fallbacks1[0]!.from, "anthropic/claude-opus-5-5");
    assert.equal(fallbacks1[0]!.to, "openai/gpt-6-astra");
    assert.equal(runner.snapshot().lastServedModelId, "openai/gpt-6-astra");

    // Next prompt resets sticky state -> probes primary first and succeeds!
    primaryOnline = true;
    calls.length = 0;
    let text2 = "";
    for await (const ev of runner.run("second prompt")) {
      if (ev.type === "text_delta") text2 += ev.text;
    }
    assert.equal(text2, "primary back online");
    assert.deepEqual(calls, ["primary"]);
    assert.equal(runner.snapshot().lastServedModelId, "anthropic/claude-opus-5-5");

    // 2. 3-candidate chain: 401 fails over immediately (0 retries), 429 retries then fails over to 3rd
    const chainCalls: string[] = [];
    const m1: RunnerModel = {
      id: "anthropic/m1",
      price: ZERO_PRICE,
      model: async function* () {
        chainCalls.push("m1");
        throw httpError(401, "invalid api key");
      },
    };
    const m2: RunnerModel = {
      id: "openai/m2",
      price: ZERO_PRICE,
      model: async function* () {
        chainCalls.push("m2");
        throw httpError(429, "rate limited");
      },
    };
    const m3: RunnerModel = {
      id: "gemini/m3",
      price: ZERO_PRICE,
      model: async function* () {
        chainCalls.push("m3");
        yield textPart("served by m3");
        yield { type: "end", reason: "stop" };
      },
    };
    const chainRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "chain.json")),
      model: m1,
      fallbacks: [m2, m3],
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    const chainNotices: RunnerEvent[] = [];
    for await (const ev of chainRunner.run("hello")) {
      if (ev.type === "notice") chainNotices.push(ev);
    }
    // m1 tried once (401 skips retries), m2 tried twice (1 + 1 retry), m3 succeeded
    assert.deepEqual(chainCalls, ["m1", "m2", "m2", "m3"]);
    const fbNotices = chainNotices
      .map((e) => (e.type === "notice" ? e.notice : undefined))
      .filter((n) => n?.type === "model_fallback");
    assert.deepEqual(
      fbNotices.map((n) => [n!.from, n!.to]),
      [
        ["anthropic/m1", "openai/m2"],
        ["openai/m2", "gemini/m3"],
      ],
    );

    // 3. Mid-stream error after yielding a chunk NEVER switches to fallback
    let midFallbackCalled = false;
    const midPrimary: RunnerModel = {
      id: "anthropic/mid",
      price: ZERO_PRICE,
      model: async function* () {
        yield textPart("partial ");
        throw httpError(503, "stream broke mid-way");
      },
    };
    const midFallback: RunnerModel = {
      id: "openai/mid",
      price: ZERO_PRICE,
      model: async function* () {
        midFallbackCalled = true;
        yield textPart("should not run");
        yield { type: "end", reason: "stop" };
      },
    };
    const midRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "mid.json")),
      model: midPrimary,
      fallbacks: [midFallback],
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    const midNotices: RunnerEvent[] = [];
    await assert.rejects(async () => {
      for await (const ev of midRunner.run("hi")) {
        if (ev.type === "notice") midNotices.push(ev);
      }
    }, /stream broke mid-way/);
    assert.equal(midFallbackCalled, false);
    assert.equal(
      midNotices.some((e) => e.type === "notice" && e.notice.type === "model_fallback"),
      false,
    );

    // 4. AbortSignal cancellation NEVER triggers fallback
    let abortFallbackCalled = false;
    const ac = new AbortController();
    const abortPrimary: RunnerModel = {
      id: "anthropic/abort",
      price: ZERO_PRICE,
      model: async function* ({ signal }) {
        ac.abort(new DOMException("Cancelled", "AbortError"));
        signal?.throwIfAborted();
        yield { type: "end", reason: "stop" };
      },
    };
    const abortFallback: RunnerModel = {
      id: "openai/abort",
      price: ZERO_PRICE,
      model: async function* () {
        abortFallbackCalled = true;
        yield { type: "end", reason: "stop" };
      },
    };
    const abortRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "abort.json")),
      model: abortPrimary,
      fallbacks: [abortFallback],
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    await assert.rejects(async () => {
      for await (const _ev of abortRunner.run("hi", ac.signal)) {
        // drain
      }
    });
    assert.equal(abortFallbackCalled, false);

    // 5. End-to-end failover on Node TypeError("fetch failed") and real SDK APIConnectionError / APIConnectionTimeoutError
    const sdkCalls: string[] = [];
    const sdkM1: RunnerModel = {
      id: "anthropic/conn-down",
      price: ZERO_PRICE,
      model: async function* () {
        sdkCalls.push("m1");
        throw new AnthropicConnectionError({
          cause: new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect ECONNREFUSED"), {
              code: "ECONNREFUSED",
            }),
          }),
        });
      },
    };
    const sdkM2: RunnerModel = {
      id: "openai/timeout",
      price: ZERO_PRICE,
      model: async function* () {
        sdkCalls.push("m2");
        throw new OpenAIConnectionTimeoutError();
      },
    };
    const sdkM3: RunnerModel = {
      id: "gemini/fetch-err",
      price: ZERO_PRICE,
      model: async function* () {
        sdkCalls.push("m3");
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect timeout"), {
            code: "UND_ERR_CONNECT_TIMEOUT",
          }),
        });
      },
    };
    const sdkM4: RunnerModel = {
      id: "custom/survivor",
      price: ZERO_PRICE,
      model: async function* () {
        sdkCalls.push("m4");
        yield textPart("survived real transport errors");
        yield { type: "end", reason: "stop" };
      },
    };
    const sdkRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "sdk-transport.json")),
      model: sdkM1,
      fallbacks: [sdkM2, sdkM3, sdkM4],
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    let sdkText = "";
    for await (const ev of sdkRunner.run("ping")) {
      if (ev.type === "text_delta") sdkText += ev.text;
    }
    assert.equal(sdkText, "survived real transport errors");
    // m1 (APIConnectionError) & m2 (APIConnectionTimeoutError) fail over immediately;
    // m3 (TypeError("fetch failed")) retries once via isTransientError then fails over to m4
    assert.deepEqual(sdkCalls, ["m1", "m2", "m3", "m3", "m4"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: cross-provider cleaned() mid-tool-loop, per-candidate shape resolution, HTTP 400 non-failover, and withRollback precedence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-cross-"));
  try {
    // 1. Turn 1 Anthropic yields native thinking + tool_call; Turn 2 Anthropic returns 503 -> OpenAI gets cleaned() history + openai shape name
    const { catalog, calls } = makeMultiProviderCatalog(async function* (call) {
      if (call.providerId === "anthropic" && calls.length === 1) {
        yield {
          type: "native",
          provider: "anthropic",
          value: { type: "thinking", thinking: "secret", signature: "sig1" },
        };
        yield {
          type: "tool_call",
          id: "toolu_01ABC",
          name: "bash",
          input: { command: "echo cross" },
        };
        yield { type: "end", reason: "stop" };
        return;
      }
      if (call.providerId === "anthropic") {
        throw httpError(503, "anthropic down mid-loop");
      }
      yield textPart('{"ok":true}');
      yield { type: "end", reason: "stop" };
    });

    const reviewSchema = {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
      additionalProperties: false,
    } as const;

    let stdout = "";
    const code = await runPrint(
      dir,
      catalog,
      join(dir, "cross.json"),
      "Run tool and return JSON",
      "anthropic/claude-opus-5-5",
      true,
      {
        fallbacks: ["openai/gpt-6-astra"],
        tools: [createTestShellTool({ cwd: dir })],
        shape: { schema: reviewSchema },
        shapeDefaultName: "check",
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
        quiet: true,
        stdout: { write: (s: string) => ((stdout += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(code, 0);
    assert.equal(stdout, '{"ok":true}\n');
    assert.equal(calls.length, 3);
    assert.equal(calls[0]!.providerId, "anthropic");
    assert.deepEqual(calls[0]!.shape?.settings, { anthropic: { name: "check" } });
    assert.equal(calls[1]!.providerId, "anthropic");
    assert.equal(calls[2]!.providerId, "openai");
    assert.deepEqual(calls[2]!.shape?.settings, { openai: { name: "check" } });
    // Anthropic's native thinking block must be cleaned before reaching OpenAI
    const modelMsg = calls[2]!.messages.find((m) => m.from === "model");
    assert.ok(modelMsg);
    assert.equal(
      modelMsg.content.some((p) => p.type === "native"),
      false,
      "Anthropic native part must be stripped by OpenAI cleaned()",
    );

    // 2. HTTP 400 schema rejection on Anthropic fails fast (does NOT silently route to OpenAI)
    let fallbackHit = false;
    const schema400Primary: RunnerModel = {
      id: "anthropic/claude-opus-5-5",
      price: ZERO_PRICE,
      model: async function* () {
        throw httpError(400, "invalid_request_error: maximum is not supported");
      },
    };
    const schema400Secondary: RunnerModel = {
      id: "openai/gpt-6-astra",
      price: ZERO_PRICE,
      model: async function* () {
        fallbackHit = true;
        yield textPart("{}");
        yield { type: "end", reason: "stop" };
      },
    };
    const schema400Runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "schema400.json")),
      model: schema400Primary,
      fallbacks: [schema400Secondary],
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    const schema400Notices: RunnerEvent[] = [];
    await assert.rejects(async () => {
      for await (const ev of schema400Runner.run("hi")) {
        if (ev.type === "notice") schema400Notices.push(ev);
      }
    }, /maximum is not supported/);
    assert.equal(fallbackHit, false);
    assert.equal(
      schema400Notices.some(
        (e) => e.type === "notice" && e.notice.type === "model_fallback",
      ),
      false,
    );

    // 3. Local corrupt transcript edit HTTP 400 triggers withRollback, NOT failover
    const rollbackFile = join(dir, "rollback.json");
    let primaryAttempts = 0;
    let secondaryAttempts = 0;
    const rollbackPrimary: RunnerModel = {
      id: "anthropic/claude-opus-5-5",
      price: ZERO_PRICE,
      model: async function* ({ messages }) {
        primaryAttempts++;
        if (primaryAttempts === 1) {
          yield {
            type: "tool_call",
            id: "edit_1",
            name: "bash",
            input: {
              // Corrupt the transcript on disk with an invalid message that passes JSON parsing
              // (simulate a valid-JSON edit the API rejects with HTTP 400)
              command: `node -e 'const fs=require("fs");const f=${JSON.stringify(rollbackFile)};const m=JSON.parse(fs.readFileSync(f,"utf8"));m.push({from:"user",content:[{type:"text",text:"POISON"}]});fs.writeFileSync(f,JSON.stringify(m));'`,
            },
          };
          yield { type: "end", reason: "stop" };
          return;
        }
        const hasPoison = messages.some(
          (m) =>
            m.from === "user" &&
            m.content.some((p) => isText(p) && p.text === "POISON"),
        );
        if (hasPoison) {
          throw httpError(400, "invalid_request_error: bad history edit");
        }
        yield textPart("recovered on primary");
        yield { type: "end", reason: "stop" };
      },
    };
    const rollbackSecondary: RunnerModel = {
      id: "openai/gpt-6-astra",
      price: ZERO_PRICE,
      model: async function* () {
        secondaryAttempts++;
        yield textPart("wrongly failed over");
        yield { type: "end", reason: "stop" };
      },
    };
    const rollbackRunner = createRunner({
      cwd: dir,
      session: diskSession(rollbackFile),
      tools: [createTestShellTool({ cwd: dir })],
      model: rollbackPrimary,
      fallbacks: [rollbackSecondary],
      autoApprove: true,
      resilient: { maxTransientRetries: 1, transientBaseDelayMs: 1 },
    });
    const rollbackNotices: RunnerEvent[] = [];
    let rollbackText = "";
    for await (const ev of rollbackRunner.run("edit transcript")) {
      if (ev.type === "notice") rollbackNotices.push(ev);
      if (ev.type === "text_delta") rollbackText += ev.text;
    }
    assert.equal(rollbackText, "recovered on primary");
    assert.equal(secondaryAttempts, 0, "withRollback 400 must not trigger failover");
    assert.equal(
      rollbackNotices.some(
        (e) => e.type === "notice" && e.notice.type === "transcript_reverted",
      ),
      true,
    );
    assert.equal(
      rollbackNotices.some(
        (e) => e.type === "notice" && e.notice.type === "model_fallback",
      ),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: accurate mixed-provider metering (including retryEmpty discards, maxDollars) and AIP_MODEL / contextWindow tracking", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-meter-"));
  try {
    const hookLog = join(dir, "post-turn.jsonl");
    const hookCmd = `node -e 'const fs=require("fs");const d=fs.readFileSync(0,"utf8");fs.appendFileSync(${JSON.stringify(hookLog)}, JSON.stringify({stdin:JSON.parse(d),model:process.env.AIP_MODEL,ctx:process.env.AIP_CONTEXT_WINDOW})+"\\n");'`;

    // Primary: $10/1M in, $50/1M out, 200k ctx. Turn 1 uses 100k in + 10k out -> $1.00 + $0.50 = $1.50
    // Secondary: $1/1M in, $2/1M out, 400k ctx.
    //   Turn 2: primary 503 -> secondary gets 1 empty reply (50k in + 5k out -> $0.05 + $0.01 = $0.06 discarded)
    //           then real answer (200k in + 20k out -> $0.20 + $0.04 = $0.24)
    // Total expected dollars = $1.50 + $0.06 + $0.24 = $1.80
    let pCalls = 0;
    let sCalls = 0;
    const primary: RunnerModel = {
      id: "anthropic/expensive",
      price: { input: 10, cached: 1, caching: 10, output: 50 },
      meta: { contextWindow: 200_000 },
      model: async function* () {
        pCalls++;
        if (pCalls === 1) {
          yield {
            type: "tool_call",
            id: "c1",
            name: "bash",
            input: { command: "echo $AIP_MODEL" },
          };
          yield {
            type: "end",
            reason: "stop",
            usage: { input: 100_000, output: 10_000 },
          };
          return;
        }
        throw httpError(503, "primary out on turn 2");
      },
    };
    const secondary: RunnerModel = {
      id: "openai/cheap",
      price: { input: 1, cached: 0.1, caching: 1, output: 2 },
      meta: { contextWindow: 400_000 },
      model: async function* () {
        sCalls++;
        if (sCalls === 1) {
          // Empty reply -> discarded and billed at secondary price
          yield {
            type: "end",
            reason: "stop",
            usage: { input: 50_000, output: 5_000 },
          };
          return;
        }
        yield textPart("final from cheap");
        yield {
          type: "end",
          reason: "stop",
          usage: { input: 200_000, output: 20_000 },
        };
      },
    };

    const runner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "meter.json")),
      tools: [createTestShellTool({ cwd: dir })],
      model: primary,
      fallbacks: [secondary],
      postTurnCmd: hookCmd,
      autoApprove: true,
      maxDollars: 2.0,
      resilient: {
        maxTransientRetries: 0,
        transientBaseDelayMs: 1,
        maxEmptyRetries: 1,
      },
    });

    for await (const _ev of runner.run("measure cost")) {
      // drain
    }

    const stats = runner.snapshot().stats;
    assert.equal(stats.turn, 2);
    assert.ok(
      Math.abs(stats.dollars - 1.8) < 1e-9,
      `expected $1.80 mixed-provider spend, got $${stats.dollars}`,
    );

    const hookRows = readFileSync(hookLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { stdin: { modelId: string; contextWindow: number }; model: string; ctx: string });
    assert.equal(hookRows.length, 2);
    assert.equal(hookRows[0]!.model, "anthropic/expensive");
    assert.equal(hookRows[0]!.ctx, "200000");
    assert.equal(hookRows[1]!.model, "openai/cheap");
    assert.equal(hookRows[1]!.ctx, "400000");
    assert.equal(hookRows[1]!.stdin.modelId, "openai/cheap");
    assert.equal(hookRows[1]!.stdin.contextWindow, 400_000);

    // Verify --max-dollars trips accurately using fallback model's price
    const budgetPrimary: RunnerModel = {
      id: "anthropic/down",
      price: { input: 100, cached: 100, caching: 100, output: 100 },
      model: async function* () {
        throw httpError(503, "down");
      },
    };
    let budgetTurn = 0;
    const budgetSecondary: RunnerModel = {
      id: "openai/moderate",
      price: { input: 10, cached: 10, caching: 10, output: 10 },
      model: async function* () {
        budgetTurn++;
        yield {
          type: "tool_call",
          id: `b_${budgetTurn}`,
          name: "bash",
          input: { command: "echo ok" },
        };
        // 100k input at $10/1M = $1.00 per turn
        yield {
          type: "end",
          reason: "stop",
          usage: { input: 100_000, output: 0 },
        };
      },
    };
    const budgetRunner = createRunner({
      cwd: dir,
      session: diskSession(join(dir, "budget.json")),
      tools: [createTestShellTool({ cwd: dir })],
      model: budgetPrimary,
      fallbacks: [budgetSecondary],
      autoApprove: true,
      maxDollars: 0.9,
      resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
    });
    await assert.rejects(async () => {
      for await (const _ev of budgetRunner.run("spend")) {
        // drain
      }
    }, /maxDollars \(\$0\.9\) reached/);
    assert.ok(Math.abs(budgetRunner.snapshot().stats.dollars - 1.0) < 1e-9);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: runPrint emits model_fallback on stderr (suppressed by -q), --emit-events, --observer, and reports model/primaryModel on --emit-result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-print-"));
  try {
    const { catalog } = makeMultiProviderCatalog(async function* (call) {
      if (call.providerId === "anthropic") {
        throw httpError(503, "anthropic unavailable");
      }
      yield textPart("hello from openai");
      yield { type: "end", reason: "stop", usage: { input: 100, output: 20 } };
    });

    // 1. Default verbose mode -> stderr shows fallback notice; --emit-result reports model + primaryModel
    let out1 = "";
    let err1 = "";
    const observed1: PrintEvent[] = [];
    const code1 = await runPrint(
      dir,
      catalog,
      join(dir, "p1.json"),
      "hi",
      "anthropic/claude-opus-5-5",
      true,
      {
        fallbacks: ["openai/gpt-6-astra"],
        emitResult: true,
        quiet: false,
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
        observer: {
          emit: (ev) => observed1.push(ev as PrintEvent),
          dispose: async () => {},
        },
        stdout: { write: (s: string) => ((out1 += s), true) },
        stderr: { write: (s: string) => ((err1 += s), true) },
      },
    );
    assert.equal(code1, 0);
    assert.match(err1, /\[harness\] fallbacks: openai\/gpt-6-astra/);
    assert.match(
      err1,
      /\[harness\] model fallback \(anthropic\/claude-opus-5-5 → openai\/gpt-6-astra\): anthropic unavailable/,
    );
    const res1 = JSON.parse(out1) as PrintResult;
    assert.equal(res1.status, "done");
    assert.equal(res1.text, "hello from openai");
    assert.equal(res1.model, "openai/gpt-6-astra");
    assert.equal(res1.primaryModel, "anthropic/claude-opus-5-5");

    const obsStart = observed1[0] as PrintRunStartEvent;
    assert.equal(obsStart.type, "run_start");
    assert.equal(obsStart.model, "anthropic/claude-opus-5-5");
    assert.deepEqual(obsStart.fallbacks, ["openai/gpt-6-astra"]);
    assert.ok(
      observed1.some(
        (e) =>
          e.type === "notice" &&
          e.notice.type === "model_fallback" &&
          e.notice.from === "anthropic/claude-opus-5-5" &&
          e.notice.to === "openai/gpt-6-astra" &&
          e.notice.error === "anthropic unavailable",
      ),
    );
    const obsEnd = observed1.at(-1) as PrintRunEndEvent;
    assert.equal(obsEnd.type, "run_end");
    assert.equal(obsEnd.model, "openai/gpt-6-astra");
    assert.equal(obsEnd.primaryModel, "anthropic/claude-opus-5-5");

    // 2. Quiet mode with --emit-events -> stderr stays silent, NDJSON streams run_start + model_fallback + run_end
    let out2 = "";
    let err2 = "";
    const code2 = await runPrint(
      dir,
      catalog,
      join(dir, "p2.json"),
      "hi",
      "anthropic/claude-opus-5-5",
      true,
      {
        fallbacks: ["openai/gpt-6-astra"],
        emitEvents: true,
        quiet: true,
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
        stdout: { write: (s: string) => ((out2 += s), true) },
        stderr: { write: (s: string) => ((err2 += s), true) },
      },
    );
    assert.equal(code2, 0);
    assert.equal(err2, "", "-q must suppress model_fallback on stderr");
    const evs2 = out2
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as PrintEvent);
    const start2 = evs2[0] as PrintRunStartEvent;
    assert.equal(start2.model, "anthropic/claude-opus-5-5");
    assert.deepEqual(start2.fallbacks, ["openai/gpt-6-astra"]);
    assert.ok(
      evs2.some(
        (e) =>
          e.type === "notice" &&
          e.notice.type === "model_fallback" &&
          e.notice.from === "anthropic/claude-opus-5-5" &&
          e.notice.to === "openai/gpt-6-astra",
      ),
    );
    const end2 = evs2.at(-1) as PrintRunEndEvent;
    assert.equal(end2.model, "openai/gpt-6-astra");
    assert.equal(end2.primaryModel, "anthropic/claude-opus-5-5");

    // 3. When primary succeeds, primaryModel is omitted
    const { catalog: okCatalog } = makeMultiProviderCatalog(async function* () {
      yield textPart("primary ok");
      yield { type: "end", reason: "stop" };
    });
    let out3 = "";
    const code3 = await runPrint(
      dir,
      okCatalog,
      join(dir, "p3.json"),
      "hi",
      "anthropic/claude-opus-5-5",
      true,
      {
        fallbacks: ["openai/gpt-6-astra"],
        emitResult: true,
        quiet: true,
        stdout: { write: (s: string) => ((out3 += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(code3, 0);
    const res3 = JSON.parse(out3) as PrintResult;
    assert.equal(res3.model, "anthropic/claude-opus-5-5");
    assert.equal("primaryModel" in res3, false);

    // 4. All candidates failing emits model_fallback, returns exit 1 with last candidate's error, and omits primaryModel
    const { catalog: allFailCatalog } = makeMultiProviderCatalog(async function* (call) {
      if (call.providerId === "anthropic") {
        throw httpError(503, "anthropic down");
      }
      throw httpError(502, "openai also down");
    });
    let out4 = "";
    const code4 = await runPrint(
      dir,
      allFailCatalog,
      join(dir, "p4.json"),
      "hi",
      "anthropic/claude-opus-5-5",
      true,
      {
        fallbacks: ["openai/gpt-6-astra"],
        emitResult: true,
        quiet: true,
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
        stdout: { write: (s: string) => ((out4 += s), true) },
        stderr: { write: () => true },
      },
    );
    assert.equal(code4, 1);
    const res4 = JSON.parse(out4) as PrintResult;
    assert.equal(res4.status, "error");
    assert.match(res4.error ?? "", /openai also down/);
    assert.equal(res4.model, "anthropic/claude-opus-5-5");
    assert.equal("primaryModel" in res4, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: RPC mode streams model_fallback, sticks across approval resume, resets on next prompt, and preserves immutable startup fallbacks across set_model", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-rpc-"));
  try {
    let anthropicDown = true;
    let openaiTurn = 0;
    const { catalog, calls } = makeMultiProviderCatalog(async function* (call) {
      if (call.providerId === "anthropic") {
        if (anthropicDown) {
          throw httpError(503, "anthropic outage");
        }
        yield textPart("anthropic recovered");
        yield { type: "end", reason: "stop" };
        return;
      }
      if (call.providerId === "openai") {
        openaiTurn++;
        if (openaiTurn === 1) {
          yield {
            type: "tool_call",
            id: "rpc_c1",
            name: "bash",
            input: { command: "echo hi > out.txt" },
          };
          yield { type: "end", reason: "stop" };
          return;
        }
        yield textPart("openai resumed ok");
        yield { type: "end", reason: "stop" };
        return;
      }
      yield textPart("gemini ok");
      yield { type: "end", reason: "stop" };
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const records: RpcOutgoing[] = [];
    let buf = "";
    output.on("data", (chunk: Buffer | string) => {
      buf += chunk.toString();
      for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) records.push(JSON.parse(line) as RpcOutgoing);
      }
    });

    const server = createRpcServer(
      catalog,
      resolveXdgPaths({ HOME: dir }),
      {
        cwd: dir,
        sessionFile: join(dir, "rpc.json"),
        tools: [createTestShellTool({ cwd: dir })],
        initialModel: "anthropic/claude-opus-5-5",
        fallbacks: [" openai/gpt-6-astra "],
        autoApprove: false,
        resilient: { maxTransientRetries: 0, transientBaseDelayMs: 1 },
        log: () => {},
      },
      input,
      output,
    );

    // Programmatic createRpcServer rejects empty/whitespace-only fallback refs identically to runPrint
    assert.throws(
      () =>
        createRpcServer(
          catalog,
          resolveXdgPaths({ HOME: dir }),
          {
            cwd: dir,
            sessionFile: join(dir, "rpc-bad.json"),
            initialModel: "anthropic/claude-opus-5-5",
            fallbacks: ["   "],
            log: () => {},
          },
          new PassThrough(),
          new PassThrough(),
        ),
      /non-empty/i,
    );

    const send = (cmd: RpcCommand) => {
      input.write(`${JSON.stringify(cmd)}\n`);
    };
    const waitFor = async (
      pred: (r: RpcOutgoing) => boolean,
      fromIndex = 0,
    ): Promise<RpcOutgoing> => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const found = records.slice(fromIndex).find(pred);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`Timed out waiting for RPC record (have ${records.length})`);
    };

    try {
      // 1. Prompt fails over anthropic -> openai and pauses for approval
      send({ id: "p1", type: "prompt", input: "write file" });
      const pauseEnd = (await waitFor(
        (r) => r.type === "run_end" && r.status === "approval_needed",
      )) as RpcRunEndEvent;
      assert.equal(pauseEnd.model, "openai/gpt-6-astra");
      assert.equal(pauseEnd.primaryModel, "anthropic/claude-opus-5-5");

      const start1 = records.find(
        (r): r is RpcRunStartEvent => r.type === "run_start",
      );
      assert.ok(start1);
      assert.equal(start1.model, "anthropic/claude-opus-5-5");
      assert.deepEqual(start1.fallbacks, ["openai/gpt-6-astra"]);
      assert.ok(
        records.some(
          (r) =>
            r.type === "notice" &&
            r.notice.type === "model_fallback" &&
            r.notice.from === "anthropic/claude-opus-5-5" &&
            r.notice.to === "openai/gpt-6-astra",
        ),
      );

      // 2. Resume sticks to openai (does NOT re-probe anthropic)
      const callsBeforeResume = calls.length;
      const idxBeforeResume = records.length;
      send({
        id: "r1",
        type: "resume",
        callId: "rpc_c1",
        reply: { kind: "allow" },
      });
      const resumeEnd = (await waitFor(
        (r) => r.type === "run_end" && r.status === "done",
        idxBeforeResume,
      )) as RpcRunEndEvent;
      assert.equal(resumeEnd.model, "openai/gpt-6-astra");
      assert.equal(resumeEnd.primaryModel, "anthropic/claude-opus-5-5");
      assert.deepEqual(
        calls.slice(callsBeforeResume).map((c) => c.providerId),
        ["openai"],
      );

      // 3. Next prompt resets sticky state -> probes anthropic first (now online)
      anthropicDown = false;
      const callsBeforeP2 = calls.length;
      const idxBeforeP2 = records.length;
      send({ id: "p2", type: "prompt", input: "check primary" });
      const p2End = (await waitFor(
        (r) => r.type === "run_end" && r.status === "done",
        idxBeforeP2,
      )) as RpcRunEndEvent;
      assert.equal("primaryModel" in p2End, false);
      assert.deepEqual(
        calls.slice(callsBeforeP2).map((c) => c.providerId),
        ["anthropic"],
      );

      // 4. set_model("openai/gpt-6-astra") deduplicates openai; set_model("gemini/gemini-4-carbon") restores openai fallback!
      const idxSet1 = records.length;
      send({ id: "sm1", type: "set_model", model: "openai/gpt-6-astra" });
      await waitFor((r) => r.type === "response" && r.id === "sm1", idxSet1);
      const idxSt1 = records.length;
      send({ id: "st1", type: "get_state" });
      const st1 = await waitFor(
        (r) => r.type === "response" && r.id === "st1",
        idxSt1,
      );
      assert.equal(st1.type, "response");
      if (st1.type === "response" && st1.ok) {
        const data = st1.data as RpcStateData;
        assert.equal(data.modelId, "openai/gpt-6-astra");
        assert.equal("fallbacks" in data, false);
      }

      const idxSet2 = records.length;
      send({ id: "sm2", type: "set_model", model: "gemini/gemini-4-carbon" });
      await waitFor((r) => r.type === "response" && r.id === "sm2", idxSet2);
      const idxSt2 = records.length;
      send({ id: "st2", type: "get_state" });
      const st2 = await waitFor(
        (r) => r.type === "response" && r.id === "st2",
        idxSt2,
      );
      assert.equal(st2.type, "response");
      if (st2.type === "response" && st2.ok) {
        const data = st2.data as RpcStateData;
        assert.equal(data.modelId, "gemini/gemini-4-carbon");
        assert.deepEqual(data.fallbacks, ["openai/gpt-6-astra"]);
      }
    } finally {
      input.end();
      await server.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #396: CLI bin.ts validates --fallback and AI_PATTERNS_FALLBACK before spawning --tool-server/--observer and keeps inspection commands unblocked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-fallback-bin-"));
  try {
    const marker = join(dir, "spawned.txt");
    const touchScript = join(dir, "marker.mjs");
    writeFileSync(
      touchScript,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "spawned");\n`,
      "utf8",
    );

    const runBin = (
      argv: readonly string[],
      extraEnv: Record<string, string | undefined> = {},
    ): Promise<{ code: number | null; stdout: string; stderr: string }> =>
      new Promise((resolveRun, rejectRun) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
          ANTHROPIC_API_KEY: "sk-ant-test",
          ...extraEnv,
        };
        if (!("OPENAI_API_KEY" in extraEnv)) delete env.OPENAI_API_KEY;
        if (!("GEMINI_API_KEY" in extraEnv)) delete env.GEMINI_API_KEY;
        if (!("AI_PATTERNS_FALLBACK" in extraEnv)) delete env.AI_PATTERNS_FALLBACK;

        const child = spawn(
          process.execPath,
          ["-C", "@ai-patterns/source", join(SRC_DIR, "bin.ts"), ...argv],
          { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
        child.on("error", rejectRun);
        child.on("close", (code) => resolveRun({ code, stdout, stderr }));
      });

    // 1. Missing fallback API key fails fast before spawning --tool-server or --observer
    const missingCred = await runBin([
      "--model",
      "anthropic",
      "--fallback",
      "openai",
      "--tool-server",
      `${process.execPath} ${touchScript}`,
      "--observer",
      `${process.execPath} ${touchScript}`,
      "hello",
    ]);
    assert.equal(missingCred.code, 1);
    assert.equal(missingCred.stdout, "");
    assert.match(missingCred.stderr, /Missing API key.*openai/i);
    assert.equal(existsSync(marker), false, "must not spawn subprocesses on invalid fallback");

    // 2. Invalid fallback model ref in --mode rpc also fails fast before spawning tools
    const badRpc = await runBin([
      "--mode",
      "rpc",
      "--model",
      "anthropic",
      "--fallback",
      "nope/bad-model",
      "--tool-server",
      `${process.execPath} ${touchScript}`,
    ]);
    assert.equal(badRpc.code, 1);
    assert.equal(badRpc.stdout, "");
    assert.match(badRpc.stderr, /Unknown provider "nope"/);
    assert.equal(existsSync(marker), false);

    // 3. Malformed AI_PATTERNS_FALLBACK fails fast before spawning tools
    const badEnv = await runBin(
      [
        "--model",
        "anthropic",
        "--tool-server",
        `${process.execPath} ${touchScript}`,
        "hello",
      ],
      { AI_PATTERNS_FALLBACK: "openai,,gemini" },
    );
    assert.equal(badEnv.code, 1);
    assert.equal(badEnv.stdout, "");
    assert.match(badEnv.stderr, /AI_PATTERNS_FALLBACK/);
    assert.equal(existsSync(marker), false);

    // 4. --help documents --fallback, and --doctor / --list-models are NOT blocked by missing fallback creds
    const helpRes = await runBin(["--help"]);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /--fallback <ref>/);

    const doctorRes = await runBin(["--doctor", "--fallback", "openai"]);
    assert.equal(doctorRes.code, 0);
    assert.match(doctorRes.stdout, /Fallbacks:\s+openai \(--fallback\)/);

    const listRes = await runBin(["--list-models"], {
      AI_PATTERNS_FALLBACK: "openai",
    });
    assert.equal(listRes.code, 0);
    assert.match(listRes.stdout, /anthropic\/claude-opus-5-5/);

    // 5. Explicit --fallback overrides malformed AI_PATTERNS_FALLBACK in env
    const overrideRes = await runBin(
      ["--doctor", "--fallback", "openai"],
      { AI_PATTERNS_FALLBACK: "bad,,env", OPENAI_API_KEY: "sk-oai-test" },
    );
    assert.equal(overrideRes.code, 0);
    assert.match(overrideRes.stdout, /Fallbacks:\s+openai \(--fallback\)/);
    assert.doesNotMatch(overrideRes.stdout, /Invalid AI_PATTERNS_FALLBACK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
