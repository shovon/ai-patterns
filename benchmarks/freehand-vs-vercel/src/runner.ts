import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadDotEnv, resolveModel, type HarnessId, type ProviderId } from "./config.ts";
import { DockerTaskContainer } from "./container.ts";
import { runAiPatternsHarness } from "./harnesses/ai-patterns.ts";
import { runAiPatternsSessionHarness } from "./harnesses/ai-patterns-session.ts";
import { runMicrosoftFreehandHarness } from "./harnesses/microsoft-freehand.ts";
import { runVercelFreehandHarness } from "./harnesses/vercel-freehand.ts";
import { runVercelIdiomaticHarness } from "./harnesses/vercel-idiomatic.ts";
import type { HarnessRunInput, HarnessRunOutput } from "./harnesses/types.ts";
import { renderMarkdownReport, type RunResult } from "./metrics.ts";
import { DESKTOP_TASKS } from "./tasks/desktop.ts";
import { TERMINAL_TASKS } from "./tasks/terminal.ts";
import type { BenchTask } from "./tasks/types.ts";

loadDotEnv();

const ALL_TASKS: BenchTask[] = [...TERMINAL_TASKS, ...DESKTOP_TASKS];

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const has = (flag: string) => argv.includes(flag);

  const suite = get("--suite") ?? "all"; // all | terminal | desktop | smoke
  const taskFilter = get("--tasks")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const harnesses = (get("--harnesses") ?? "ai-patterns,vercel-freehand,microsoft-freehand")
    .split(",")
    .map((s) => s.trim()) as HarnessId[];
  const provider = (get("--provider") ?? "openai") as ProviderId;
  const modelName = get("--model");
  const image = get("--image") ?? "sdk-bench-env:latest";
  const maxTurnsOverride = get("--max-turns") ? Number(get("--max-turns")) : undefined;
  const maxDollarsOverride = get("--max-dollars") ? Number(get("--max-dollars")) : undefined;
  const vncPort = has("--vnc") ? Number(get("--vnc-port") ?? "6080") : undefined;
  const verbose = has("--verbose");
  const runId = get("--run-id") ?? new Date().toISOString().replaceAll(":", "-").replace(/\..+$/, "");
  const outDir = resolve(get("--out") ?? join("runs", runId));

  return {
    suite,
    taskFilter,
    harnesses,
    provider,
    modelName,
    image,
    maxTurnsOverride,
    maxDollarsOverride,
    vncPort,
    verbose,
    runId,
    outDir,
  };
}

function selectTasks(suite: string, taskFilter?: string[]): BenchTask[] {
  if (taskFilter && taskFilter.length > 0) {
    const matched = ALL_TASKS.filter((t) => taskFilter.includes(t.id));
    if (matched.length === 0) {
      throw new Error(`No tasks matched --tasks=${taskFilter.join(",")}. Available: ${ALL_TASKS.map((t) => t.id).join(", ")}`);
    }
    return matched;
  }
  if (suite === "terminal") return TERMINAL_TASKS;
  if (suite === "desktop") return DESKTOP_TASKS;
  if (suite === "smoke") return [TERMINAL_TASKS[0]!, DESKTOP_TASKS[0]!];
  return ALL_TASKS;
}

async function runHarness(harness: HarnessId, input: HarnessRunInput): Promise<HarnessRunOutput> {
  switch (harness) {
    case "ai-patterns":
      return runAiPatternsHarness(input);
    case "ai-patterns-session":
      return runAiPatternsSessionHarness(input);
    case "vercel-freehand":
      return runVercelFreehandHarness(input);
    case "vercel-idiomatic":
      return runVercelIdiomaticHarness(input);
    case "microsoft-freehand":
      return runMicrosoftFreehandHarness(input);
    default:
      throw new Error(`Unknown harness: ${harness}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const model = resolveModel(opts.provider, opts.modelName);
  const tasks = selectTasks(opts.suite, opts.taskFilter);

  mkdirSync(opts.outDir, { recursive: true });
  const createdAt = new Date().toISOString();

  console.log(`\n=== SDK Benchmark Run: ${opts.runId} ===`);
  console.log(`Model:     ${model.provider}/${model.model} (${model.label})`);
  console.log(`Harnesses: ${opts.harnesses.join(", ")}`);
  console.log(`Tasks:     ${tasks.map((t) => t.id).join(", ")}`);
  console.log(`Output:    ${opts.outDir}\n`);

  const results: RunResult[] = [];

  for (const task of tasks) {
    for (const harness of opts.harnesses) {
      const label = `${task.id} :: ${harness}`;
      console.log(`--> Running ${label} ...`);
      const cellDir = join(opts.outDir, task.id, harness);
      const sessionDirHost = join(cellDir, "session");
      const wireDir = join(cellDir, "wire");
      mkdirSync(sessionDirHost, { recursive: true });
      mkdirSync(wireDir, { recursive: true });

      const containerName = `sdkbench-${task.id}-${harness}-${Date.now()}`.replace(/[^a-zA-Z0-9_.-]/g, "-");
      const container = new DockerTaskContainer({
        image: opts.image,
        containerName,
        sessionDirHost,
        exposeVncPort: opts.vncPort,
      });

      let harnessOut: HarnessRunOutput | undefined;
      let passed = false;
      let verifyOutput = "";

      try {
        await container.start();
        const setupRes = await container.runInternalScript(task.setupScript, 120);
        if (setupRes.exitCode !== 0) {
          throw new Error(`Task setup failed (exit ${setupRes.exitCode}): ${setupRes.output}`);
        }

        harnessOut = await runHarness(harness, {
          taskPrompt: task.prompt,
          isDesktop: task.category === "desktop",
          model,
          executor: container,
          wireDir,
          maxTurns: opts.maxTurnsOverride ?? task.defaultMaxTurns,
          maxDollars: opts.maxDollarsOverride ?? task.defaultMaxDollars,
          verbose: opts.verbose,
        });

        const verifyRes = await container.runInternalScript(task.verifyScript, 60);
        passed = verifyRes.exitCode === 0;
        verifyOutput = verifyRes.output.trim();
      } catch (err) {
        verifyOutput = `RUNNER ERROR: ${String((err as Error)?.message ?? err)}`;
        passed = false;
      } finally {
        await container.stop();
      }

      const tokens = harnessOut?.tokens ?? {
        inputUncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        inputTotal: 0,
        output: 0,
        reasoning: 0,
      };
      const result: RunResult = {
        taskId: task.id,
        category: task.category,
        harness,
        provider: model.provider,
        model: model.model,
        passed,
        verifyOutput,
        turns: harnessOut?.turns ?? 0,
        toolCalls: harnessOut?.toolCalls ?? 0,
        tokens,
        cacheHitRate: tokens.inputTotal > 0 ? tokens.cacheRead / tokens.inputTotal : 0,
        peakContextTokens: harnessOut?.peakContextTokens ?? 0,
        dollars: harnessOut?.dollars ?? 0,
        durationMs: harnessOut?.durationMs ?? 0,
        edits: harnessOut?.edits ?? {
          attempts: 0,
          adopted: 0,
          parseReverts: 0,
          schemaReverts: 0,
          api400Reverts: 0,
        },
        httpRequests: harnessOut?.httpRequests ?? 0,
        http4xxErrors: harnessOut?.http4xxErrors ?? 0,
        error: harnessOut?.error,
        finalAnswer: harnessOut?.finalAnswer ?? "",
        turnLog: harnessOut?.turnLog ?? [],
      };

      results.push(result);
      writeFileSync(join(cellDir, "result.json"), JSON.stringify(result, null, 2));

      // Save incremental report after every cell so progress is never lost.
      writeFileSync(join(opts.outDir, "summary.json"), JSON.stringify({ runId: opts.runId, createdAt, results }, null, 2));
      writeFileSync(join(opts.outDir, "report.md"), renderMarkdownReport(results, { runId: opts.runId, createdAt }));

      const cachePct = (result.cacheHitRate * 100).toFixed(0);
      console.log(
        `    ${result.passed ? "PASS" : "FAIL"} | turns=${result.turns} | in=${result.tokens.inputTotal} (cache ${cachePct}%) | out=${result.tokens.output} | $${result.dollars.toFixed(4)} | edits=${result.edits.adopted}ok/${result.edits.parseReverts + result.edits.schemaReverts + result.edits.api400Reverts}rev | ${(result.durationMs / 1000).toFixed(1)}s`,
      );
      if (!result.passed) {
        console.log(`    verify: ${result.verifyOutput.split("\n").slice(-3).join(" | ")}`);
      }
      if (result.error) {
        console.log(`    error:  ${result.error.slice(0, 180)}`);
      }
    }
  }

  console.log("\n" + renderMarkdownReport(results, { runId: opts.runId, createdAt }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
