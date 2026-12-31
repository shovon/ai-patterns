import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isText,
  text,
  textPart,
  user,
  type NativePart,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BUILTIN_CATALOG,
  MissingCredentialError,
  buildCatalog,
  type ProtocolFactory,
} from "@ai-patterns/catalog";
import { loadCatalogConfig } from "@ai-patterns/catalog/defaults";
import { createTriage, sessionScopeKey } from "../approval.ts";
import { BASH_TOOL_SPEC, createBashTool, localExec } from "../bash.ts";
import { assessBashCall } from "../bash-assess.ts";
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
import { composeSystemPrompt, defaultSystem } from "../prompt.ts";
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

const bashCall = (id: string, command: string): ToolCall => ({
  type: "tool_call",
  id,
  name: "bash",
  input: { command },
});

test("assessBashCall and createTriage separate tool concerns from harness triage", () => {
  const triage = createTriage();
  const evalBash = (id: string, cmd: string) => {
    const call = bashCall(id, cmd);
    const assessment = assessBashCall(call);
    return { call, assessment, verdict: triage.decide(call, assessment) };
  };

  const r1 = evalBash("1", "pwd");
  assert.equal(r1.assessment.concern?.level, "none");
  assert.equal(r1.verdict, "allow");

  const r2 = evalBash("2", "git status");
  assert.equal(r2.assessment.concern?.level, "none");
  assert.equal(r2.verdict, "allow");

  const r3 = evalBash("3", "git status && rm -rf /tmp/x");
  assert.equal(r3.assessment.concern?.level, "confirm");
  assert.ok(r3.assessment.concern?.reason);
  assert.equal(r3.verdict, "ask");

  const r4 = evalBash("4", "ls > out.txt");
  assert.equal(r4.assessment.concern?.level, "confirm");
  assert.equal(r4.verdict, "ask");

  const r5 = evalBash("5", "npm test");
  assert.equal(r5.assessment.concern?.level, "confirm");
  assert.equal(r5.assessment.scope?.key, "bash:npm test");
  assert.equal(r5.verdict, "ask");

  triage.allowForSession(sessionScopeKey(r5.call, r5.assessment));
  assert.equal(evalBash("6", "npm test").verdict, "allow");
  assert.equal(evalBash("6b", "npm run build").verdict, "ask");
  assert.equal(triage.isAutoApprove(), false);

  // Unassessed tool (no assessment or missing concern) fails safe to "ask"
  const opaqueCall: ToolCall = {
    type: "tool_call",
    id: "u1",
    name: "deploy",
    input: { env: "prod" },
  };
  assert.equal(triage.decide(opaqueCall), "ask");
  triage.allowForSession(sessionScopeKey(opaqueCall));
  assert.equal(triage.decide(opaqueCall), "allow");

  // autoApprove ignores both confirm and danger concerns
  triage.setAutoApprove(true);
  assert.equal(triage.isAutoApprove(), true);
  assert.equal(evalBash("7", "rm -rf dist && echo ok").verdict, "allow");
  assert.equal(evalBash("8", "cat .env").assessment.concern?.level, "danger");
  assert.equal(evalBash("8", "cat .env").verdict, "allow");
});

test("localExec streams stdout/stderr incrementally and kills process group immediately on abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freehand-tui-bash-"));
  try {
    const exec = localExec(dir);
    const chunks: { stream: string; text: string; at: number }[] = [];
    const out = await exec(
      'printf "a\\n"; sleep 0.08; printf "b\\n" >&2; printf "c\\n"',
      {
        timeoutSec: 10,
        onOutput: (c) => chunks.push({ ...c, at: Date.now() }),
      },
    );
    assert.match(out, /a/);
    assert.match(out, /b/);
    assert.match(out, /c/);
    assert.ok(chunks.at(-1)!.at - chunks[0]!.at >= 40);

    // Abort kills child PGID promptly (well under the 10s sleep)
    const ac = new AbortController();
    const started = Date.now();
    setTimeout(() => ac.abort(), 80);
    await assert.rejects(
      () => exec("sleep 10", { timeoutSec: 30, signal: ac.signal }),
      /AbortError|aborted/i,
    );
    assert.ok(Date.now() - started < 3000, "aborted bash exited promptly");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test("assertSupportedPlatform rejects native Windows with a WSL message and allows macOS/Linux", () => {
  let err = "";
  const sink = {
    write(chunk: string | Uint8Array): boolean {
      err += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
  };

  assert.equal(assertSupportedPlatform("darwin", sink), true);
  assert.equal(assertSupportedPlatform("linux", sink), true);
  assert.equal(err, "");

  assert.equal(assertSupportedPlatform("win32", sink), false);
  assert.match(err, /WSL/i);
  assert.match(err, /Windows/i);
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

test("issue #380: stripAipEnv preserves host env vars, strips inherited AIP_* metadata in bash and --post-turn, and isolates workspace .env", async () => {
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

  // Verify pre-.env snapshot passes host vars to bash while isolating workspace .env additions
  // AND strips inherited parent AIP_* vars even when createBashTool/runPostTurnHook receive raw process.env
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

    // 1. Explicit pre-.env baseEnv with stale parent AIP_* vars
    const bashTool = createBashTool({ cwd: dir, env: baseEnv });
    const built = bashTool.build({
      emitOutput: () => {},
      meterContext: () => meterCtx,
    });
    assert.ok("run" in built);
    const out = await built.run(
      {
        command:
          'printf "%s|%s|%s|%s|%s" "${TEST_HOST_CUSTOM_380:-unset}" "${TEST_WORKSPACE_DOTENV_ONLY:-unset}" "$AIP_SESSION_FILE" "${AIP_WILL_CONTINUE:-unset}" "${AIP_MODEL:-unset}"',
      } as never,
      {},
    );
    assert.equal(
      out.filter(isText).map((p) => p.text).join(""),
      `from-host-380|unset|${join(dir, "session.json")}|unset|unset`,
    );

    // 2. Programmatic createBashTool({ cwd }) with omitted env still strips stale AIP_* from process.env
    const defaultEnvBash = createBashTool({ cwd: dir }).build({
      emitOutput: () => {},
      meterContext: () => meterCtx,
    });
    assert.ok("run" in defaultEnvBash);
    const defaultOut = await defaultEnvBash.run(
      {
        command:
          'printf "%s|%s|%s" "${TEST_HOST_CUSTOM_380:-unset}" "${AIP_WILL_CONTINUE:-unset}" "${AIP_MODEL:-unset}"',
      } as never,
      {},
    );
    assert.equal(
      defaultOut.filter(isText).map((p) => p.text).join(""),
      "from-host-380|unset|unset",
    );

    // 3. runPostTurnHook strips stale optional parent AIP_* vars while keeping host vars
    const hookCtx = toPostTurnContext(meterCtx, {
      willContinue: false,
      toolCount: 0,
    });
    const hookRes = await runPostTurnHook(
      'printf "%s|%s|%s" "${TEST_HOST_CUSTOM_380:-unset}" "${AIP_MODEL:-unset}" "$AIP_WILL_CONTINUE"',
      hookCtx,
      baseEnv,
    );
    assert.deepEqual(hookRes, { kind: "ok", footer: "from-host-380|unset|0" });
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

test("issue #355: SAFE_READONLY guards cwd boundary, symlinks, sensitive files, and mutating/exec flags", () => {
  const root = mkdtempSync(join(tmpdir(), "freehand-policy-"));
  const repo = join(root, "repo");
  const outside = join(root, "outside.txt");
  try {
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "index.ts"), "export const x = 1;\n");
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    writeFileSync(outside, "outside secret\n");
    symlinkSync(outside, join(repo, "src", "link-out.txt"));

    const triage = createTriage(false);

    // Safe read-only commands inside cwd -> concern.level === "none" -> allow
    for (const cmd of [
      "pwd",
      "whoami",
      "uname -a",
      "date -u",
      "node -v",
      "npm --version",
      "which git",
      "git status",
      "git diff",
      "git diff HEAD~1..HEAD",
      "git log -n 5",
      "git branch",
      "git branch -a",
      "git branch -vv",
      "git branch --show-current",
      "ls -la",
      "ls src",
      "cat src/index.ts",
      "cat .gitignore",
      "head -n 20 src/index.ts",
      "tail -n 5 src/index.ts",
      "wc -l src/index.ts",
      'rg "const x" src',
      "rg -in export",
      "rg -n -C 2 export src",
    ]) {
      const call = bashCall("ok", cmd);
      const assessment = assessBashCall(call, repo);
      assert.equal(assessment.concern?.level, "none", `expected none: ${cmd}`);
      assert.equal(triage.decide(call, assessment), "allow", `expected allow: ${cmd}`);
    }

    // Unsafe / escaping / mutating / secret-targeting commands -> ask (with reason)
    for (const cmd of [
      // Mutating git branch & dangerous git flags
      "git branch -D main",
      "git branch new-branch",
      "git branch -m old new",
      "git diff --output=leak.txt",
      "git log --output=/tmp/leak.txt",
      "git diff --ext-diff",
      "git diff --no-index /dev/null src/index.ts",
      "git diff -O/etc/passwd",
      "git show HEAD:.env",
      // Dangerous / non-allowlisted rg flags
      "rg --pre sh foo",
      "rg --pre=sh foo",
      "rg --hostname-bin /bin/sh foo",
      "rg --type-add 'foo:*.env' -t foo SECRET .",
      "rg -t sh SECRET .",
      "rg -t all SECRET .",
      "rg .*",
      "rg -e .*",
      "rg --files .env",
      "rg --files /etc/passwd",
      "head -n {5,.env}",
      "rg --hidden foo",
      "rg -. foo",
      "rg --no-ignore foo",
      "rg --no-ignore-vcs foo",
      "rg -u foo",
      "rg -un foo",
      "rg -L foo",
      "rg -f patterns.txt",
      "rg -g '*.env' foo",
      "rg -g '.*' API_KEY",
      "rg --glob '*' API_KEY",
      "rg --iglob '*.ts' foo",
      "rg --ignore-file custom.ignore foo",
      // Sensitive paths inside cwd & glob escapes
      "cat .env",
      "cat .env.local",
      "cat .git/config",
      "rg token .git",
      "cat auth.json",
      "cat certs/server.key",
      "cat certs/ca.pem",
      "cat .en*",
      "rg foo .env",
      "rg -e foo .env",
      // Outside cwd & symlink escape
      "cat /etc/passwd",
      "cat ../outside.txt",
      "cat ~/.config/ai-patterns/auth.json",
      "ls ..",
      "rg foo ../",
      "cat src/link-out.txt",
      // Dangerous flags on other commands
      "wc --files0-from=/etc/passwd",
      "ls -laL src",
      "tail -f src/index.ts",
      "date -s 2020-01-01",
    ]) {
      const call = bashCall("no", cmd);
      const assessment = assessBashCall(call, repo);
      assert.notEqual(assessment.concern?.level, "none", `expected concern: ${cmd}`);
      assert.ok(assessment.concern?.reason, `expected reason: ${cmd}`);
      assert.equal(triage.decide(call, assessment), "ask", `expected ask: ${cmd}`);
    }

    // Sensitive paths, symlink escapes, and exec flags specifically elevate to "danger"
    for (const cmd of [
      "cat .env",
      "cat src/link-out.txt",
      "cat /etc/passwd",
      "git show HEAD:.env",
      "rg --pre sh foo",
    ]) {
      assert.equal(
        assessBashCall(bashCall("danger", cmd), repo).concern?.level,
        "danger",
        `expected danger: ${cmd}`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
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

  const def = defaultSystem("/repo/demo", [BASH_TOOL_SPEC]);
  assert.equal(def.length, 1);
  assert.match(def[0]!.text, /one tool: bash/);
  assert.match(def[0]!.text, /\/repo\/demo/);
  assert.doesNotMatch(def[0]!.text, /transcript\.json|Freehand|\[harness\]/i);

  assert.equal(
    composeSystemPrompt({
      cwd: "/repo",
      tools: [BASH_TOOL_SPEC],
      appendSystem: "Extra rule.",
    })[0]!.text,
    `${defaultSystem("/repo", [BASH_TOOL_SPEC])[0]!.text}\n\nExtra rule.`,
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
    const tm1 = { from: "model" as const, content: [bashCall("c1", "pwd")], end: "stop" as const };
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
