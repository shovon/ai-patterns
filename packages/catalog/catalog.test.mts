import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  text,
  textPart,
  user,
  type NativePart,
} from "@ai-patterns/conversation";
import {
  addUsage,
  buildCatalog,
  BUILTIN_CATALOG,
  createMeter,
  EMPTY_SPENT,
  MissingCredentialError,
  type ProtocolFactory,
} from "./catalog.ts";
import { defaultProtocols, loadCatalogConfig } from "./defaults.ts";

test("catalog resolves models, variants, hot auth rotation, and cross-vendor cleaned()", async () => {
  const seenNative: string[][] = [];
  const fakeFactory: ProtocolFactory = (providerId, client) => ({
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
      yield textPart(`${providerId}:${String(client.apiKey)}:${String(settings.model)}`);
      yield { type: "end", reason: "stop", usage: { input: 100, output: 20 } };
    },
  });

  const cat = buildCatalog(
    BUILTIN_CATALOG,
    {
      anthropic: fakeFactory,
      openai: fakeFactory,
      "chat-completions": fakeFactory,
    },
    {},
  );
  assert.equal(cat.pickAvailableDefault(), undefined);
  assert.throws(() => cat.resolve("openai"), MissingCredentialError);

  cat.setAuth("openai", "sk-1");
  assert.equal(cat.pickAvailableDefault(), "openai/gpt-6-astra");
  const entry = cat.resolve("openai/gpt-6-astra:low");
  assert.equal(entry.id, "openai/gpt-6-astra:low");
  assert.equal(entry.price.input, 10);

  const foreignNative: NativePart = {
    type: "native",
    provider: "anthropic",
    value: { sig: "x" },
  };
  const out = await text(
    entry.model({
      messages: [
        user(textPart("hi")),
        { from: "model", content: [foreignNative, textPart("ok")], end: "stop" },
        user(textPart("next")),
      ],
    }),
  );
  assert.equal(out, "openai:sk-1:gpt-6-astra");
  assert.deepEqual(seenNative.at(-1), []);
});

test("loadCatalogConfig merges disk overlay over BUILTIN_CATALOG and expands ~", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-overlay-"));
  const prevHome = process.env.HOME;
  try {
    const file = join(dir, "models.json");
    writeFileSync(
      file,
      JSON.stringify({
        providers: {
          local: {
            api: "chat-completions",
            client: { baseURL: "http://localhost:11434/v1", apiKey: "local" },
            models: [{ id: "qwen3" }],
          },
        },
      }),
    );
    const { config, overlayLoaded, overlayError } = loadCatalogConfig(file);
    assert.equal(overlayLoaded, true);
    assert.equal(overlayError, undefined);
    assert.ok(config.providers.local);
    assert.ok(config.providers.anthropic);

    process.env.HOME = dir;
    const viaTilde = loadCatalogConfig("~/models.json");
    assert.equal(viaTilde.overlayLoaded, true);
    assert.ok(viaTilde.config.providers.local);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("defaults subpath defers optional provider SDK imports and defaultProtocols loads installed peers", async () => {
  const defaultsSrc = readFileSync(new URL("./defaults.ts", import.meta.url), "utf8");
  assert.doesNotMatch(
    defaultsSrc,
    /^import\s+(?!type\b)[^;\n]*from\s+["'](?:@anthropic-ai\/sdk|openai|@ai-patterns\/provider-)/m,
    "defaults.ts must not statically import optional provider peers at runtime",
  );
  const protocols = await defaultProtocols();
  assert.equal(typeof protocols.anthropic, "function");
  assert.equal(typeof protocols.openai, "function");
  assert.equal(typeof protocols["chat-completions"], "function");
});

test("addUsage and createMeter compute net fresh input tokens, cache pricing, and dynamic setPrice", () => {
  const price = { input: 4, cached: 0.2, caching: 5, output: 20 };
  const spent = addUsage(
    EMPTY_SPENT,
    { input: 100_000, cacheRead: 50_000, cacheWrite: 10_000, output: 5_000 },
    price,
  );
  // fresh = 40k * 4 + 50k * 0.2 + 10k * 5 + 5k * 20 = 160k + 10k + 50k + 100k = 320k / 1e6 = $0.32
  assert.equal(spent.turn, 1);
  assert.equal(spent.context, 100_000);
  assert.ok(Math.abs(spent.dollars - 0.32) < 1e-9);

  let clock = 1_000;
  const meter = createMeter(price, { now: () => clock });
  meter.record({ input: 100_000, cacheRead: 50_000, cacheWrite: 10_000, output: 5_000 });
  clock += 30_000;
  assert.equal(meter.stats().elapsedMs, 30_000);
  assert.ok(Math.abs(meter.stats().dollars - 0.32) < 1e-9);

  // Discarded turn bills cost without advancing turn count
  meter.setPrice({ input: 10, cached: 1, caching: 10, output: 50 });
  meter.record({ input: 10_000, output: 1_000 }, false);
  assert.equal(meter.stats().turn, 1);
  assert.ok(Math.abs(meter.stats().dollars - 0.47) < 1e-9);
});
