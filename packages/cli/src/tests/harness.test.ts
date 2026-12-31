import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  isText,
  text,
  textPart,
  user,
  type NativePart,
  type ToolCall,
  type ToolSpec,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  MissingCredentialError,
  buildCatalog,
  type ProtocolFactory,
} from "@ai-patterns/catalog";
import { loadCatalogConfig } from "@ai-patterns/catalog/defaults";
import { createTriage, sessionScopeKey } from "../approval.ts";
import {
  assertSupportedPlatform,
  loadDotEnvIfPresent,
  resolvePostTurnCmd,
  resolvePromptArg,
} from "../cli.ts";
import {
  meterEnvVars,
  postTurnEnvVars,
  runPostTurnHook,
  stripAipEnv,
  toPostTurnContext,
  type MeterContext,
} from "../meter.ts";
import { clipOutput, terminateProcessTree } from "../process.ts";
import { composeSystemPrompt, defaultSystem } from "../prompt.ts";
import { createRpcServer } from "../rpc.ts";
import { diskSession } from "../session.ts";
import {
  cwdSlug,
  latestSession,
  listSessions,
  loadAuthStore,
  loadSettings,
  newSessionFile,
  removeAuthEntry,
  resolveXdgPaths,
  saveSettings,
  setAuthApiKey,
} from "../store.ts";

const sampleCall = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

test("createTriage separates tool-surfaced assessments from harness triage", () => {
  const triage = createTriage();

  const safeCall = sampleCall("1", "sql", { query: "SELECT 1" });
  assert.equal(triage.decide(safeCall, { concern: { level: "none" } }), "allow");

  const mutatingCall = sampleCall("2", "sql", { query: "INSERT INTO t VALUES (1)" });
  const mutatingAssessment = {
    concern: { level: "confirm" as const, reason: "mutates rows" },
    scope: { key: "sql:insert", label: "Allow INSERT" },
  };
  assert.equal(triage.decide(mutatingCall, mutatingAssessment), "ask");

  triage.allowForSession(sessionScopeKey(mutatingCall, mutatingAssessment));
  assert.equal(triage.decide(sampleCall("3", "sql", { query: "INSERT INTO t VALUES (2)" }), mutatingAssessment), "allow");
  assert.equal(
    triage.decide(sampleCall("4", "sql", { query: "UPDATE t SET x = 1" }), {
      concern: { level: "confirm", reason: "updates rows" },
      scope: { key: "sql:update" },
    }),
    "ask",
  );
  assert.equal(triage.isAutoApprove(), false);

  // Unassessed tool (no assessment or missing concern) fails safe to "ask"
  const opaqueCall = sampleCall("u1", "deploy", { env: "prod" });
  assert.equal(triage.decide(opaqueCall), "ask");
  triage.allowForSession(sessionScopeKey(opaqueCall));
  assert.equal(triage.decide(opaqueCall), "allow");

  // autoApprove ignores both confirm and danger concerns
  triage.setAutoApprove(true);
  assert.equal(triage.isAutoApprove(), true);
  assert.equal(
    triage.decide(sampleCall("5", "sql", { query: "DROP TABLE t" }), {
      concern: { level: "danger", reason: "drops table" },
    }),
    "allow",
  );
});

test("process helpers clipOutput and terminateProcessTree handle bounds and detached teardown", async () => {
  assert.equal(clipOutput("hello", 10), "hello");
  assert.equal(clipOutput("abcdefgh", 4), "ab\n... [truncated 4 chars] ...\ngh");
  assert.equal(clipOutput("abcdefgh", 1), "a\n... [truncated 7 chars] ...");
  assert.equal(clipOutput("abcdefgh", 0), "... [truncated 8 chars] ...");

  // Safe no-op on undefined PID
  assert.doesNotThrow(() => terminateProcessTree(undefined, "SIGTERM"));

  // Actually tears down a live detached child process
  const child = spawn(
    process.execPath,
    ["-e", "process.stdout.write('READY\\n'); setTimeout(() => {}, 30000);"],
    { detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise<void>((res) => {
    child.stdout?.once("data", () => res());
  });
  const exited = new Promise<void>((res) => {
    child.once("exit", () => res());
  });
  terminateProcessTree(child.pid, "SIGTERM");
  await exited;
  let alive = false;
  try {
    if (child.pid !== undefined) {
      process.kill(child.pid, 0);
      alive = true;
    }
  } catch {
    alive = false;
  }
  assert.equal(alive, false, "detached child process should be terminated");
});

test("catalog merges ~/.config/ai-patterns/models.json overlay, detects available env keys, and cleans cross-vendor history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-cat-"));
  try {
    const overlayFile = join(dir, "models.json");
    writeFileSync(
      overlayFile,
      JSON.stringify({
        providers: {
          ollama: {
            api: "chat-completions",
            client: { baseURL: "http://localhost:11434/v1", apiKey: "ollama" },
            models: [
              {
                id: "qwen3-coder:30b",
                name: "Qwen3 Coder 30B",
                meta: { contextWindow: 65_536 },
              },
            ],
          },
        },
      }),
    );

    const { config, overlayLoaded, overlayError } = loadCatalogConfig(overlayFile);
    assert.equal(overlayLoaded, true);
    assert.equal(overlayError, undefined);
    assert.ok(config.providers.ollama);
    assert.ok(config.providers.anthropic);

    const seenNative: string[][] = [];
    const fakeFactory: ProtocolFactory = (providerId) => ({
      cleaned: (messages) =>
        messages.map((m) =>
          m.from !== "model"
            ? m
            : {
                ...m,
                content: m.content.filter(
                  (p) =>
                    p.type !== "native" ||
                    (p as NativePart).provider === providerId,
                ),
              },
        ),
      provider: async function* ({ messages, settings }) {
        seenNative.push(
          messages.flatMap((m) =>
            m.from === "model"
              ? m.content
                  .filter((p): p is NativePart => p.type === "native")
                  .map((p) => p.provider)
              : [],
          ),
        );
        yield textPart(`${providerId}:${String(settings.model)}`);
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });

    const cat = buildCatalog(
      config,
      {
        anthropic: fakeFactory,
        openai: fakeFactory,
        "chat-completions": fakeFactory,
      },
      { OPENAI_API_KEY: "sk-test" },
    );

    // Anthropic missing key, OpenAI & Ollama available -> pickDefault picks OpenAI first
    assert.equal(cat.pickDefault(), "openai/gpt-6-astra");
    const list = cat.list();
    const ant = list.find((i) => i.id === "anthropic/claude-opus-5-5")!;
    assert.equal(ant.available, false);
    assert.equal(ant.missingEnv, "ANTHROPIC_API_KEY");

    const local = cat.resolve("ollama/qwen3-coder:30b");
    const foreignNative: NativePart = {
      type: "native",
      provider: "anthropic",
      value: { sig: "x" },
    };
    const ans = await text(
      local.model({
        messages: [
          user(textPart("hi")),
          {
            from: "model",
            content: [foreignNative, textPart("prev")],
            end: "stop",
          },
          user(textPart("continue")),
        ],
      }),
    );
    assert.equal(ans, "ollama:qwen3-coder:30b");
    assert.deepEqual(seenNative.at(-1), []);

    // Shorthand provider resolution works
    const oa = cat.resolve("openai");
    assert.equal(oa.id, "openai/gpt-6-astra");
    assert.ok(BUILTIN_CATALOG.providers.gemini);

    // Unsupported protocol api fails schema validation up front (matches defaultProtocols)
    assert.throws(
      () =>
        buildCatalog(
          {
            providers: {
              bad: { api: "gemini", models: [{ id: "gemini-4-carbon" }] },
            },
          },
          { anthropic: fakeFactory, openai: fakeFactory, "chat-completions": fakeFactory },
          {},
        ),
      /enum|anthropic|openai|chat-completions/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("XDG store isolates sessions per cwd and lists newest first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-xdg-"));
  try {
    const paths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    assert.equal(paths.modelsFile, join(dir, "config", "ai-patterns", "models.json"));

    const cwdA = join(dir, "repo-a");
    const cwdB = join(dir, "repo-b");
    assert.notEqual(cwdSlug(cwdA), cwdSlug(cwdB));

    const f1 = newSessionFile(cwdA, paths);
    writeFileSync(
      f1,
      JSON.stringify([user(textPart("first prompt in repo A"))]),
    );
    await new Promise((r) => setTimeout(r, 20));
    const f2 = newSessionFile(cwdA, paths);
    writeFileSync(
      f2,
      JSON.stringify([user(textPart("second prompt in repo A"))]),
    );

    const listed = listSessions(cwdA, paths);
    assert.equal(listed.length, 2);
    assert.equal(listed[0]!.file, f2);
    assert.equal(listed[0]!.preview, "second prompt in repo A");
    assert.equal(latestSession(cwdA, paths)?.file, f2);
    assert.equal(listSessions(cwdB, paths).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #377: assertSupportedPlatform allows macOS, Linux, and native Windows", () => {
  let err = "";
  const sink = {
    write(chunk: string | Uint8Array): boolean {
      err += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
  };

  assert.equal(assertSupportedPlatform("darwin", sink), true);
  assert.equal(assertSupportedPlatform("linux", sink), true);
  assert.equal(assertSupportedPlatform("win32", sink), true);
  assert.equal(err, "");
});

test("loadDotEnvIfPresent loads only cwd/.env and ignores parent directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-dotenv-"));
  const childDir = join(dir, "child");
  const parentKey = "AI_PATTERNS_TEST_PARENT_ONLY_KEY";
  const cwdKey = "AI_PATTERNS_TEST_CWD_ONLY_KEY";
  delete process.env[parentKey];
  delete process.env[cwdKey];
  try {
    mkdirSync(childDir, { recursive: true });
    writeFileSync(join(dir, ".env"), `${parentKey}=from-parent\n`);
    writeFileSync(join(childDir, ".env"), `${cwdKey}=from-cwd\n`);

    loadDotEnvIfPresent(childDir);

    assert.equal(process.env[cwdKey], "from-cwd");
    assert.equal(process.env[parentKey], undefined);
  } finally {
    delete process.env[parentKey];
    delete process.env[cwdKey];
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #331: auth.json (0700 dir / 0600 file) and settings.json persist cleanly and handle corrupt files", () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-auth-settings-"));
  try {
    const paths = resolveXdgPaths(
      {
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
      },
      dir,
    );
    assert.equal(paths.authFile, join(dir, "config", "ai-patterns", "auth.json"));
    assert.equal(
      paths.settingsFile,
      join(dir, "config", "ai-patterns", "settings.json"),
    );

    assert.deepEqual(loadAuthStore(paths.authFile), { store: {} });
    assert.deepEqual(loadSettings(paths.settingsFile), { settings: {} });

    setAuthApiKey(paths.authFile, "openai", "sk-openai-1");
    setAuthApiKey(paths.authFile, "anthropic", "sk-ant-1");

    assert.equal(statSync(paths.configDir).mode & 0o777, 0o700);
    assert.equal(statSync(paths.authFile).mode & 0o777, 0o600);

    const loaded = loadAuthStore(paths.authFile);
    assert.equal(loaded.error, undefined);
    assert.deepEqual(loaded.store, {
      openai: { type: "api_key", key: "sk-openai-1" },
      anthropic: { type: "api_key", key: "sk-ant-1" },
    });

    const rmMiss = removeAuthEntry(paths.authFile, "gemini");
    assert.equal(rmMiss.removed, false);

    const rmHit = removeAuthEntry(paths.authFile, "openai");
    assert.equal(rmHit.removed, true);
    assert.deepEqual(loadAuthStore(paths.authFile).store, {
      anthropic: { type: "api_key", key: "sk-ant-1" },
    });

    // settings.json preserves unknown keys on patch
    writeFileSync(
      paths.settingsFile,
      JSON.stringify({ futureFlag: true, defaultModel: "openai/gpt-6-astra" }),
    );
    const saved = saveSettings(paths.settingsFile, {
      defaultModel: "anthropic/claude-sonnet-4-6",
    });
    assert.deepEqual(saved, { defaultModel: "anthropic/claude-sonnet-4-6" });
    assert.deepEqual(loadSettings(paths.settingsFile), {
      settings: { defaultModel: "anthropic/claude-sonnet-4-6" },
    });

    // Corrupt files return errors instead of throwing
    writeFileSync(paths.authFile, "{bad json");
    assert.ok(loadAuthStore(paths.authFile).error);
    writeFileSync(paths.settingsFile, "[]");
    assert.ok(loadSettings(paths.settingsFile).error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #331: catalog resolves env over auth.json, supports hot setAuth/clearAuth, and follows defaultModel precedence", async () => {
  const seenKeys: Record<string, string[]> = {};
  const fakeFactory: ProtocolFactory = (providerId, client) => {
    seenKeys[providerId] ??= [];
    seenKeys[providerId]!.push(String(client.apiKey ?? ""));
    return {
      cleaned: (messages) => messages,
      provider: async function* () {
        yield textPart(`${providerId}:${String(client.apiKey ?? "")}`);
        yield { type: "end", reason: "stop", usage: { input: 5, output: 5 } };
      },
    };
  };

  // Zero keys -> pickAvailableDefault is undefined, resolve throws MissingCredentialError
  const emptyCat = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: fakeFactory,
      openai: fakeFactory,
      "chat-completions": fakeFactory,
    },
    {},
  );
  assert.equal(emptyCat.pickAvailableDefault(), undefined);
  assert.throws(
    () => emptyCat.resolve(),
    (err: unknown) =>
      err instanceof MissingCredentialError &&
      err.providerId === "anthropic" &&
      err.envVar === "ANTHROPIC_API_KEY",
  );

  // Hot setAuth makes provider immediately usable without restart
  emptyCat.setAuth("openai", "sk-saved-openai");
  assert.equal(emptyCat.pickAvailableDefault(), "openai/gpt-6-astra");
  const entry = emptyCat.resolve("openai/gpt-6-astra");
  assert.equal(
    await text(entry.model({ messages: [user(textPart("hi"))] })),
    "openai:sk-saved-openai",
  );
  assert.deepEqual(seenKeys.openai, ["sk-saved-openai"]);

  // Updating key invalidates cached client instance
  emptyCat.setAuth("openai", "sk-rotated-openai");
  const entry2 = emptyCat.resolve("openai/gpt-6-astra");
  assert.equal(
    await text(entry2.model({ messages: [user(textPart("hi"))] })),
    "openai:sk-rotated-openai",
  );
  assert.deepEqual(seenKeys.openai, ["sk-saved-openai", "sk-rotated-openai"]);

  // clearAuth drops availability back to undefined
  emptyCat.clearAuth("openai");
  assert.equal(emptyCat.pickAvailableDefault(), undefined);

  // Env var takes precedence over auth.json; settings.defaultModel wins when available
  const precCat = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: fakeFactory,
      openai: fakeFactory,
      "chat-completions": fakeFactory,
    },
    { ANTHROPIC_API_KEY: "sk-env-ant" },
    {
      auth: {
        anthropic: { type: "api_key", key: "sk-auth-ant" },
        gemini: { type: "api_key", key: "sk-auth-gem" },
      },
      defaultModel: "gemini/gemini-4-carbon",
    },
  );
  assert.equal(precCat.pickAvailableDefault(), "gemini/gemini-4-carbon");
  const antProv = precCat.providers().find((p) => p.id === "anthropic")!;
  assert.equal(antProv.authSource, "env");
  assert.equal(antProv.hasEnvAuth, true);
  assert.equal(antProv.hasStoredAuth, true);

  const antRes = precCat.resolve("anthropic/claude-opus-5-5");
  assert.equal(
    await text(antRes.model({ messages: [user(textPart("hi"))] })),
    "anthropic:sk-env-ant",
  );

  // If settings.defaultModel becomes unavailable, falls back to next ready provider
  precCat.clearAuth("gemini");
  assert.equal(precCat.pickAvailableDefault(), "anthropic/claude-opus-5-5");
});

test("issue #380: stripAipEnv preserves host env vars, strips inherited AIP_* metadata in --post-turn, and isolates workspace .env", async () => {
  const hostEnv = stripAipEnv({
    PATH: "/usr/local/bin:/usr/bin",
    HOME: "/custom/home",
    LANG: "en_US.UTF-8",
    XDG_CONFIG_HOME: "/custom/.config",
    GH_TOKEN: "ghp_host_token",
    AWS_PROFILE: "staging",
    KUBECONFIG: "/custom/kubeconfig",
    CUSTOM_APP_TOKEN: "tok-123",
    // Inherited parent aip metadata must be stripped:
    AIP_SESSION_FILE: "/parent/session.json",
    AIP_TURN: "9",
    AIP_WILL_CONTINUE: "1",
    AIP_MODEL: "parent/model",
    AIP_END_REASON: "pause",
    // Non-AIP_ config vars stay intact:
    AI_PATTERNS_MODEL: "openai/gpt-6-astra",
  });

  assert.equal(hostEnv.PATH, "/usr/local/bin:/usr/bin");
  assert.equal(hostEnv.HOME, "/custom/home");
  assert.equal(hostEnv.LANG, "en_US.UTF-8");
  assert.equal(hostEnv.XDG_CONFIG_HOME, "/custom/.config");
  assert.equal(hostEnv.GH_TOKEN, "ghp_host_token");
  assert.equal(hostEnv.AWS_PROFILE, "staging");
  assert.equal(hostEnv.KUBECONFIG, "/custom/kubeconfig");
  assert.equal(hostEnv.CUSTOM_APP_TOKEN, "tok-123");
  assert.equal(hostEnv.AI_PATTERNS_MODEL, "openai/gpt-6-astra");

  assert.equal(hostEnv.AIP_SESSION_FILE, undefined);
  assert.equal(hostEnv.AIP_TURN, undefined);
  assert.equal(hostEnv.AIP_WILL_CONTINUE, undefined);
  assert.equal(hostEnv.AIP_MODEL, undefined);
  assert.equal(hostEnv.AIP_END_REASON, undefined);

  // Verify pre-.env snapshot passes host vars to --post-turn while isolating workspace .env additions
  // AND strips inherited parent AIP_* vars even when runPostTurnHook receives raw process.env
  const dir = mkdtempSync(join(tmpdir(), "aip-env-380-"));
  const savedWorkspaceKey = process.env.TEST_WORKSPACE_DOTENV_ONLY;
  const savedHostVar = process.env.TEST_HOST_CUSTOM_380;
  const savedParentWillContinue = process.env.AIP_WILL_CONTINUE;
  const savedParentModel = process.env.AIP_MODEL;
  try {
    delete process.env.TEST_WORKSPACE_DOTENV_ONLY;
    process.env.TEST_HOST_CUSTOM_380 = "from-host-380";
    process.env.AIP_WILL_CONTINUE = "1";
    process.env.AIP_MODEL = "parent/stale-model";

    const baseEnv: NodeJS.ProcessEnv = { ...process.env };
    writeFileSync(
      join(dir, ".env"),
      "TEST_WORKSPACE_DOTENV_ONLY=from-workspace-dotenv\n",
      "utf8",
    );
    const loaded = loadDotEnvIfPresent(dir);
    assert.equal(loaded.loaded, true);
    assert.equal(
      process.env.TEST_WORKSPACE_DOTENV_ONLY,
      "from-workspace-dotenv",
    );

    const meterCtx: MeterContext = {
      turn: 1,
      promptTurn: 1,
      maxTurns: 40,
      maxDollars: 20,
      context: 0,
      in: 0,
      cached: 0,
      out: 0,
      dollars: 0,
      elapsedMs: 0,
      sessionFile: join(dir, "session.json"),
      cwd: dir,
    };

    // runPostTurnHook inherits pre-.env host vars, isolates workspace .env, and strips stale parent AIP_* vars
    const hookCtx = toPostTurnContext(meterCtx, {
      willContinue: false,
      toolCount: 0,
    });
    const hookRes = await runPostTurnHook(
      'printf "%s|%s|%s|%s" "${TEST_HOST_CUSTOM_380:-unset}" "${TEST_WORKSPACE_DOTENV_ONLY:-unset}" "${AIP_MODEL:-unset}" "$AIP_WILL_CONTINUE"',
      hookCtx,
      baseEnv,
    );
    assert.deepEqual(hookRes, { kind: "ok", footer: "from-host-380|unset|unset|0" });
  } finally {
    if (savedWorkspaceKey === undefined) {
      delete process.env.TEST_WORKSPACE_DOTENV_ONLY;
    } else {
      process.env.TEST_WORKSPACE_DOTENV_ONLY = savedWorkspaceKey;
    }
    if (savedHostVar === undefined) {
      delete process.env.TEST_HOST_CUSTOM_380;
    } else {
      process.env.TEST_HOST_CUSTOM_380 = savedHostVar;
    }
    if (savedParentWillContinue === undefined) {
      delete process.env.AIP_WILL_CONTINUE;
    } else {
      process.env.AIP_WILL_CONTINUE = savedParentWillContinue;
    }
    if (savedParentModel === undefined) {
      delete process.env.AIP_MODEL;
    } else {
      process.env.AIP_MODEL = savedParentModel;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #355: diskSession writeAtomic uses unique temp files and leaves no .tmp artifacts", () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-atomic-"));
  try {
    const file = join(dir, "transcript.json");
    const s1 = diskSession(file);
    const s2 = diskSession(file);
    for (let i = 0; i < 10; i++) {
      s1.set([user(textPart(`s1-${i}`))]);
      s2.set([user(textPart(`s2-${i}`))]);
    }
    const entries = readdirSync(dir);
    assert.deepEqual(entries, ["transcript.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #358: defaultSystem is neutral and tool-driven, and composeSystemPrompt/resolvePromptArg support inline and file prompts", () => {
  const noTools = defaultSystem("/repo/demo");
  assert.equal(noTools.length, 1);
  assert.match(noTools[0]!.text, /\/repo\/demo/);
  assert.doesNotMatch(noTools[0]!.text, /bash/i);
  assert.deepEqual(defaultSystem(), []);

  const sampleTool: ToolSpec = {
    name: "query",
    description: "Run a query.",
    schema: { type: "object", properties: { q: { type: "string" } } },
  };
  const def = defaultSystem("/repo/demo", [sampleTool]);
  assert.equal(def.length, 1);
  assert.match(def[0]!.text, /one tool: query/);
  assert.match(def[0]!.text, /\/repo\/demo/);
  assert.doesNotMatch(def[0]!.text, /transcript\.json|Freehand|\[harness\]/i);

  assert.equal(
    composeSystemPrompt({
      cwd: "/repo",
      tools: [sampleTool],
      appendSystem: "Extra rule.",
    })[0]!.text,
    `${defaultSystem("/repo", [sampleTool])[0]!.text}\n\nExtra rule.`,
  );
  assert.equal(
    composeSystemPrompt({ system: "Custom base.", appendSystem: "More." })[0]!.text,
    "Custom base.\n\nMore.",
  );
  assert.deepEqual(composeSystemPrompt({ system: "" }), []);

  const dir = mkdtempSync(join(tmpdir(), "aip-prompt-arg-"));
  try {
    const promptFile = join(dir, "freehand.md");
    writeFileSync(promptFile, "Edit $AIP_SESSION_FILE safely.\n");
    assert.equal(resolvePromptArg("inline text", dir), "inline text");
    assert.equal(resolvePromptArg(promptFile, dir), "Edit $AIP_SESSION_FILE safely.\n");
    assert.equal(resolvePromptArg(`@${promptFile}`, dir), "Edit $AIP_SESSION_FILE safely.\n");
    assert.throws(
      () => resolvePromptArg(`@${join(dir, "missing.md")}`, dir),
      /prompt file not found/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #367: --post-turn hook runner, AIP_* env vars, resolvePostTurnCmd, and session reconcile/fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aip-post-turn-"));
  try {
    const meterCtx: MeterContext = {
      turn: 12,
      promptTurn: 3,
      maxTurns: 40,
      context: 42_000,
      contextWindow: 200_000,
      in: 100_000,
      cached: 68_000,
      out: 2_500,
      dollars: 0.1234,
      maxDollars: 20,
      elapsedMs: 24_000,
      modelId: "openai/gpt-6-astra",
      sessionFile: join(dir, "transcript.json"),
      cwd: dir,
    };

    // Shared 13 AIP_* vars stay clean (no turn-outcome leakage onto bash)
    const sharedEnv = meterEnvVars(meterCtx);
    assert.equal(sharedEnv.AIP_SESSION_FILE, meterCtx.sessionFile);
    assert.equal(sharedEnv.AIP_TURN, "3");
    assert.equal(sharedEnv.AIP_SESSION_TURN, "12");
    assert.equal(sharedEnv.AIP_MAX_TURNS, "40");
    assert.equal(sharedEnv.AIP_CONTEXT_TOKENS, "42000");
    assert.equal(sharedEnv.AIP_CONTEXT_WINDOW, "200000");
    assert.equal(sharedEnv.AIP_MODEL, "openai/gpt-6-astra");
    assert.equal("AIP_WILL_CONTINUE" in sharedEnv, false);
    assert.equal("AIP_END_REASON" in sharedEnv, false);
    assert.equal("AIP_TOOL_COUNT" in sharedEnv, false);

    // PostTurnContext + postTurnEnvVars include turn-outcome fields
    const hookCtx = toPostTurnContext(meterCtx, {
      willContinue: true,
      endReason: "stop",
      toolCount: 2,
    });
    assert.equal(hookCtx.turn, 3);
    assert.equal(hookCtx.sessionTurn, 12);
    assert.equal(hookCtx.willContinue, true);
    assert.equal(hookCtx.endReason, "stop");
    assert.equal(hookCtx.toolCount, 2);

    const hookEnv = postTurnEnvVars(hookCtx);
    assert.equal(hookEnv.AIP_WILL_CONTINUE, "1");
    assert.equal(hookEnv.AIP_END_REASON, "stop");
    assert.equal(hookEnv.AIP_TOOL_COUNT, "2");

    // Pre-.env baseEnv custom variables are visible to --post-turn hooks
    const baseEnv = { ...process.env, CUSTOM_THRESHOLD: "75" };
    const fromEnv = await runPostTurnHook(
      'printf "[custom] %s/%s %s cont=%s end=%s tools=%s thr=%s" "$AIP_TURN" "$AIP_MAX_TURNS" "$AIP_MODEL" "$AIP_WILL_CONTINUE" "$AIP_END_REASON" "$AIP_TOOL_COUNT" "$CUSTOM_THRESHOLD"',
      hookCtx,
      baseEnv,
    );
    assert.deepEqual(fromEnv, {
      kind: "ok",
      footer: "[custom] 3/40 openai/gpt-6-astra cont=1 end=stop tools=2 thr=75",
    });

    const fromStdin = await runPostTurnHook(
      `node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log([d.turn,d.sessionTurn,d.willContinue,d.endReason,d.toolCount,d.context,d.contextWindow].join(":"));'`,
      hookCtx,
      baseEnv,
    );
    assert.deepEqual(fromStdin, {
      kind: "ok",
      footer: "3:12:true:stop:2:42000:200000",
    });

    assert.deepEqual(await runPostTurnHook("true", hookCtx, baseEnv), {
      kind: "ok",
    });

    // Exit 2 stops with stderr reason (or default when stderr is empty)
    assert.deepEqual(
      await runPostTurnHook('echo "budget guard tripped" >&2; exit 2', hookCtx, baseEnv),
      { kind: "stop", reason: "budget guard tripped" },
    );
    assert.deepEqual(
      await runPostTurnHook("exit 2", hookCtx, baseEnv),
      { kind: "stop", reason: "stopped by --post-turn hook" },
    );

    // Non-zero exit, timeout, and stdout overflow return structured error with diagnostics
    const exitErr = await runPostTurnHook('echo "bad filter" >&2; exit 1', hookCtx, baseEnv);
    assert.equal(exitErr.kind, "error");
    assert.match(exitErr.message, /exited 1: bad filter/);

    const timeoutErr = await runPostTurnHook("sleep 5", hookCtx, baseEnv, { timeoutMs: 80 });
    assert.equal(timeoutErr.kind, "error");
    assert.match(timeoutErr.message, /timed out after 80ms/);

    const overflowErr = await runPostTurnHook(
      `node -e 'process.stdout.write("x".repeat(20000))'`,
      hookCtx,
      baseEnv,
    );
    assert.equal(overflowErr.kind, "error");
    assert.match(overflowErr.message, /stdout exceeded 16 KiB/);

    // AbortSignal tears down immediately and returns { kind: "aborted" }
    const preAborted = new AbortController();
    preAborted.abort();
    assert.deepEqual(
      await runPostTurnHook("sleep 5", hookCtx, baseEnv, { signal: preAborted.signal }),
      { kind: "aborted" },
    );

    const midAbort = new AbortController();
    const t0 = Date.now();
    const midPromise = runPostTurnHook("sleep 5", hookCtx, baseEnv, {
      timeoutMs: 5000,
      signal: midAbort.signal,
    });
    setTimeout(() => midAbort.abort(), 50);
    assert.deepEqual(await midPromise, { kind: "aborted" });
    assert.ok(Date.now() - t0 < 1500, "abort should tear down hook well before timeout");

    // resolvePostTurnCmd validation
    assert.equal(resolvePostTurnCmd(undefined), undefined);
    assert.equal(resolvePostTurnCmd("cat >> turns.jsonl"), "cat >> turns.jsonl");
    assert.throws(() => resolvePostTurnCmd(""), /non-empty/i);
    assert.throws(() => resolvePostTurnCmd("   "), /non-empty/i);

    // diskSession.reconcile() + append-only set() preserves fallback across next prompt
    const sessFile = join(dir, "reconcile-session.json");
    const sess = diskSession(sessFile);
    const u1 = user(textPart("first"));
    const m1 = { from: "model" as const, content: [textPart("answer 1")], end: "stop" as const };
    sess.set([u1, m1]);

    // Valid hook edit on final turn
    const edited = [u1, { from: "model" as const, content: [textPart("compacted 1")], end: "stop" as const }];
    writeFileSync(sessFile, JSON.stringify(edited, null, 2));
    const rec = sess.reconcile!({ source: "hook" });
    assert.deepEqual(rec, { kind: "edited", before: 2, after: 2 });
    const afterEdit = await sess.messages();
    const editPart = afterEdit[1]!.content[0]!;
    assert.equal(isText(editPart) ? editPart.text : undefined, "compacted 1");

    // Appending next user prompt via set() extends fallback rather than clearing it
    const u2 = user(textPart("second"));
    sess.set([...afterEdit, u2]);
    const rolled = sess.rollback(new Error("HTTP 400"));
    assert.ok(rolled, "final-turn hook edit should roll back on HTTP 400 after next user prompt");
    assert.equal(rolled!.length, 3);
    const r1 = rolled![1]!.content[0]!;
    const r2 = rolled![2]!.content[0]!;
    assert.equal(isText(r1) ? r1.text : undefined, "answer 1");
    assert.equal(isText(r2) ? r2.text : undefined, "second");

    // Hook-only tool-turn edit rolls back on HTTP 400 without blaming the LLM in ToolResult
    const toolSessFile = join(dir, "reconcile-tool.json");
    const toolSess = diskSession(toolSessFile);
    const tu1 = user(textPart("run"));
    toolSess.set([tu1]);
    const tm1 = {
      from: "model" as const,
      content: [
        { type: "tool_call" as const, id: "c1", name: "bash", input: { command: "pwd" } },
      ],
      end: "stop" as const,
    };
    const tr1 = { type: "tool_result" as const, id: "c1", content: [textPart("/repo")] };
    toolSess.commit!([tm1], [tr1]);
    const hookEditedTool = [
      tu1,
      tm1,
      { from: "tool" as const, content: [{ ...tr1, content: [textPart("hook-compacted")] }] },
    ];
    writeFileSync(toolSessFile, JSON.stringify(hookEditedTool, null, 2));
    assert.equal(toolSess.reconcile!({ source: "hook", footer: "[m] 1" }).kind, "edited");
    const rolledTool = toolSess.rollback(new Error("HTTP 400 bad tool"));
    assert.ok(rolledTool);
    assert.equal(JSON.stringify(rolledTool).includes("your edit to"), false);
    assert.equal(JSON.stringify(rolledTool).includes("/repo"), true);

    // Combined bash edit + hook edit in same turn preserves pre-bash fallback
    const comboFile = join(dir, "reconcile-combo.json");
    const comboSess = diskSession(comboFile);
    const cu0 = user(textPart("original-pre-bash"));
    comboSess.set([cu0]);
    writeFileSync(comboFile, JSON.stringify([user(textPart("bash-edited"))], null, 2));
    assert.equal(comboSess.commit!([tm1], [tr1]).kind, "edited");
    const afterCombo = await comboSess.messages();
    writeFileSync(
      comboFile,
      JSON.stringify([user(textPart("hook-re-edited")), ...afterCombo.slice(1)], null, 2),
    );
    assert.equal(comboSess.reconcile!({ source: "hook" }).kind, "edited");
    const comboRolled = comboSess.rollback(new Error("HTTP 400 combo"));
    assert.ok(comboRolled);
    assert.equal(JSON.stringify(comboRolled).includes("original-pre-bash"), true);
    assert.equal(JSON.stringify(comboRolled).includes("your edit to"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue #377: built-in bash files and os restrictions are removed, and RPC with omitted tools advertises tools: []", async () => {
  const srcDir = resolve(import.meta.dirname, "..");
  assert.equal(existsSync(join(srcDir, "bash.ts")), false);
  assert.equal(existsSync(join(srcDir, "bash-assess.ts")), false);

  const cliPkg = JSON.parse(
    readFileSync(resolve(srcDir, "..", "package.json"), "utf8"),
  ) as { os?: unknown };
  assert.equal("os" in cliPkg, false, "@ai-patterns/cli package.json must not restrict os");

  const freehandPkg = JSON.parse(
    readFileSync(resolve(srcDir, "..", "..", "freehand", "package.json"), "utf8"),
  ) as { os?: unknown };
  assert.equal(
    "os" in freehandPkg,
    false,
    "@ai-patterns/freehand package.json must not restrict os",
  );

  const dir = mkdtempSync(join(tmpdir(), "aip-377-rpc-notools-"));
  try {
    let seenTools: readonly ToolSpec[] | undefined;
    let seenSystem: string | undefined;
    const factory: ProtocolFactory = () => ({
      cleaned: (messages) => messages,
      provider: async function* ({ tools, system }) {
        seenTools = tools;
        seenSystem = system?.map((p) => p.text).join("\n");
        yield textPart("rpc no-tools ok");
        yield { type: "end", reason: "stop", usage: { input: 10, output: 5 } };
      },
    });
    const catalog = buildCatalog(
      {
        default: "test/m1",
        providers: { test: { api: "anthropic", models: [{ id: "m1" }] } },
      },
      { anthropic: factory },
      {},
    );
    const xdgPaths = resolveXdgPaths(
      { XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data") },
      dir,
    );
    const sessionFile = newSessionFile(dir, xdgPaths);
    const input = new PassThrough();
    const output = new PassThrough();
    let outBuf = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      outBuf += chunk;
    });

    const server = createRpcServer(
      catalog,
      xdgPaths,
      {
        cwd: dir,
        sessionFile,
        initialModel: "test/m1",
        autoApprove: true,
      },
      input,
      output,
    );
    input.write(`${JSON.stringify({ type: "prompt", id: "p1", input: "hello" })}\n`);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !outBuf.includes('"type":"run_end"')) {
      await new Promise((r) => setTimeout(r, 15));
    }
    input.end();
    await server.closed;

    assert.deepEqual(seenTools, []);
    assert.equal(seenSystem, `Working directory: ${resolve(dir)}.`);
    assert.ok(outBuf.includes("rpc no-tools ok"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
