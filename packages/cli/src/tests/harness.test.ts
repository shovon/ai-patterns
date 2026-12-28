import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  text,
  textPart,
  user,
  type NativePart,
  type ToolCall,
} from "@ai-patterns/conversation";
import { createBashPolicy } from "../approval.ts";
import { localExec } from "../bash.ts";
import {
  BUILTIN_CATALOG,
  MissingCredentialError,
  buildCatalog,
  loadCatalogConfig,
  type ProtocolFactory,
} from "../catalog.ts";
import {
  assertSupportedPlatform,
  loadDotEnvIfPresent,
} from "../cli.ts";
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

test("createBashPolicy distinguishes safe read-only commands, metacharacters, session rules, and autoApprove toggle", () => {
  const p = createBashPolicy();
  assert.equal(p.policy(bashCall("1", "pwd")), "allow");
  assert.equal(p.policy(bashCall("2", "git status")), "allow");
  assert.equal(p.policy(bashCall("3", "git status && rm -rf /tmp/x")), "ask");
  assert.equal(p.policy(bashCall("4", "ls > out.txt")), "ask");
  assert.equal(p.policy(bashCall("5", "npm test")), "ask");

  p.allowForSession("npm test");
  assert.equal(p.policy(bashCall("6", "npm test")), "allow");
  assert.equal(p.isAutoApprove(), false);

  p.setAutoApprove(true);
  assert.equal(p.isAutoApprove(), true);
  assert.equal(p.policy(bashCall("7", "rm -rf dist && echo ok")), "allow");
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
