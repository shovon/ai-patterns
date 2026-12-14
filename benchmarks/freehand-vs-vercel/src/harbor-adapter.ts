import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadDotEnv, resolveModel, type HarnessId, type ProviderId } from "./config.ts";
import { LocalCommandExecutor } from "./container.ts";
import { runAiPatternsHarness } from "./harnesses/ai-patterns.ts";
import { runAiPatternsSessionHarness } from "./harnesses/ai-patterns-session.ts";
import { runVercelFreehandHarness } from "./harnesses/vercel-freehand.ts";
import { runVercelIdiomaticHarness } from "./harnesses/vercel-idiomatic.ts";

loadDotEnv();

/**
 * Single-task CLI adapter for Harbor / Terminal-Bench (or standalone local runs inside a container).
 *
 * Usage:
 *   node src/harbor-adapter.ts \
 *     --harness ai-patterns|vercel-freehand|vercel-idiomatic \
 *     --provider openai|anthropic|gemini \
 *     --model gpt-6-astra \
 *     --workdir /app \
 *     --session /tmp/sdk-bench-session \
 *     --prompt "..."
 */
async function main() {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };

  const harness = (get("--harness") ?? "ai-patterns") as HarnessId;
  const provider = (get("--provider") ?? "openai") as ProviderId;
  const modelName = get("--model");
  const workDir = resolve(get("--workdir") ?? process.cwd());
  const sessionDir = resolve(get("--session") ?? "/tmp/sdk-bench-session");
  const wireDir = resolve(get("--wire-dir") ?? join(sessionDir, "wire"));
  const prompt = get("--prompt") ?? "";
  const isDesktop = argv.includes("--desktop");
  const maxTurns = Number(get("--max-turns") ?? "40");
  const maxDollars = Number(get("--max-dollars") ?? "5.0");

  if (!prompt) {
    throw new Error("Missing --prompt");
  }

  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(wireDir, { recursive: true });

  const model = resolveModel(provider, modelName);
  const executor = new LocalCommandExecutor(workDir, sessionDir);
  const input = {
    taskPrompt: prompt,
    isDesktop,
    model,
    executor,
    wireDir,
    maxTurns,
    maxDollars,
    verbose: true,
  };

  const out =
    harness === "ai-patterns"
      ? await runAiPatternsHarness(input)
      : harness === "ai-patterns-session"
        ? await runAiPatternsSessionHarness(input)
        : harness === "vercel-freehand"
          ? await runVercelFreehandHarness(input)
          : await runVercelIdiomaticHarness(input);

  writeFileSync(join(sessionDir, "harbor-metrics.json"), JSON.stringify(out, null, 2));
  console.log(out.finalAnswer);
  if (out.error) {
    console.error(`[harbor-adapter] ended with warning/error: ${out.error}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
