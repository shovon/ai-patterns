import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  newSessionFile,
  resolveXdgPaths,
} from "../store.ts";

const bashCall = (id: string, command: string): ToolCall => ({
  type: "tool_call",
  id,
  name: "bash",
  input: { command },
});

test("createBashPolicy distinguishes safe read-only commands, metacharacters, session rules, and yolo toggle", () => {
  const p = createBashPolicy();
  assert.equal(p.policy(bashCall("1", "pwd")), "allow");
  assert.equal(p.policy(bashCall("2", "git status")), "allow");
  assert.equal(p.policy(bashCall("3", "git status && rm -rf /tmp/x")), "ask");
  assert.equal(p.policy(bashCall("4", "ls > out.txt")), "ask");
  assert.equal(p.policy(bashCall("5", "npm test")), "ask");

  p.allowForSession("npm test");
  assert.equal(p.policy(bashCall("6", "npm test")), "allow");
  assert.equal(p.isYolo(), false);

  p.setYolo(true);
  assert.equal(p.isYolo(), true);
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

test("catalog merges ~/.config/freehand/models.json overlay, detects available env keys, and cleans cross-vendor history", async () => {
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
    assert.equal(paths.modelsFile, join(dir, "config", "freehand", "models.json"));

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
  const parentKey = "FREEHAND_TEST_PARENT_ONLY_KEY";
  const cwdKey = "FREEHAND_TEST_CWD_ONLY_KEY";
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
