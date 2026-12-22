#!/usr/bin/env node
// Interactive & headless CLI for Deep Research Studio on `@ai-patterns/*`.
// Streams live `@ai-patterns/spans` Rose Tree progress to stderr, prompts on `AskChannel`
// for plan approval/editing, and writes the verified Markdown report to stdout (and optional --out file).

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  isEnd,
  isReasoning,
  isSource,
  isText,
  textPart,
  user,
  type SourcePart,
} from "@ai-patterns/conversation";
import {
  createAskChannel,
  createSpans,
  foldSpan,
  type SpanEvent,
  type SpanForest,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
import { createDeepResearchProvider } from "./core/deep-research.ts";
import {
  createVendorClients,
  inspectEnv,
  resolveRoleModels,
} from "./core/models.ts";
import {
  createSafePageFetcher,
  resolveSearchBackend,
} from "./core/search.ts";
import type {
  DepthMode,
  ModelRoleSelection,
  ResearchAskMap,
  ResearchPlan,
  ResearchSpanDetail,
  SearchBackendKind,
} from "./shared/protocol.ts";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const demoRoot = resolve(__dirname, "..");
const repoRoot = resolve(demoRoot, "../..");

for (const envPath of [join(repoRoot, ".env"), join(demoRoot, ".env")]) {
  if (existsSync(envPath)) {
    try {
      process.loadEnvFile(envPath);
    } catch {
      // Ignore malformed lines
    }
  }
}

const isTty = process.stderr.isTTY;
const c = {
  dim: (s: string) => (isTty ? `\x1b[2m${s}\x1b[0m` : s),
  bold: (s: string) => (isTty ? `\x1b[1m${s}\x1b[0m` : s),
  cyan: (s: string) => (isTty ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s: string) => (isTty ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (isTty ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (isTty ? `\x1b[31m${s}\x1b[0m` : s),
  magenta: (s: string) => (isTty ? `\x1b[35m${s}\x1b[0m` : s),
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mode: { type: "string", default: "auto" },
    search: { type: "string", default: "auto" },
    classifier: { type: "string" },
    planner: { type: "string" },
    researcher: { type: "string" },
    synthesizer: { type: "string" },
    "max-rounds": { type: "string" },
    "max-calls": { type: "string" },
    "max-cost": { type: "string" },
    auto: { type: "boolean", default: false },
    out: { type: "string" },
    "list-models": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`
Deep Research CLI (ai-patterns)

Usage:
  npm run cli -- [options] "<research question>"

Options:
  --mode <auto|direct|quick|deep>   Routing mode (default: auto via depth classifier)
  --search <auto|native|tavily|exa|brave>  Search backend (default: auto)
  --classifier <vendor:model>       Override classifier model
  --planner <vendor:model>          Override planner / gap-check model
  --researcher <vendor:model>       Override parallel researcher model
  --synthesizer <vendor:model>      Override final synthesis model
  --max-rounds <1-3>                Max research rounds for deep mode
  --max-calls <n>                   Global model call budget (default: 40)
  --max-cost <usd>                  Global estimated cost cap in USD (default: 2.5)
  --auto                            Auto-approve generated research plan
  --out <path.md>                   Save final Markdown report + references to file
  --list-models                     Show detected API keys, models, and search backends
  -h, --help                        Show this help
`);
  process.exit(0);
}

const envStatus = inspectEnv(process.env);

if (values["list-models"]) {
  console.log("Vendors:", envStatus.vendors);
  console.log("Default Tiered Roles:", envStatus.defaultRoles);
  console.log("Search Backends:");
  for (const b of envStatus.searchBackends) {
    console.log(`  - ${b.id}: ${b.available ? "READY" : "unavailable"} (${b.detail})`);
  }
  console.log("Catalog Models:");
  for (const m of envStatus.models) {
    console.log(
      `  - ${m.id} [${m.tier}] ${m.available ? "READY" : "missing key"} ($${m.costPerMillion.input}/$${m.costPerMillion.output} per 1M)`,
    );
  }
  process.exit(0);
}

const rl = createInterface({ input: process.stdin, output: process.stderr });

let query = positionals.join(" ").trim();
if (!query) {
  query = (await rl.question(c.bold("Research query> "))).trim();
  if (!query) {
    rl.close();
    process.exit(0);
  }
}

const mode = (values.mode ?? "auto") as DepthMode;
const searchKind = (values.search ?? "auto") as SearchBackendKind;
const roleOverrides: ModelRoleSelection = {
  ...(values.classifier ? { classifier: values.classifier } : {}),
  ...(values.planner ? { planner: values.planner } : {}),
  ...(values.researcher ? { researcher: values.researcher } : {}),
  ...(values.synthesizer ? { synthesizer: values.synthesizer } : {}),
};

const clients = createVendorClients(process.env);
const models = resolveRoleModels(roleOverrides, process.env, clients);
const search = resolveSearchBackend(searchKind, process.env, clients);
const fetcher = createSafePageFetcher();

console.error(
  c.dim(
    `[models] classifier=${models.classifier.id} | planner=${models.planner.id} | researcher=${models.researcher.id} | synthesizer=${models.synthesizer.id}`,
  ),
);
console.error(c.dim(`[search] ${search.name} | mode=${mode}`));

let forest: SpanForest<ResearchSpanDetail> = new Map();
const depthOf = (id?: string): number => {
  let d = 0;
  let cur = id;
  while (cur) {
    const node = forest.get(cur);
    if (!node?.parentId) break;
    d += 1;
    cur = node.parentId;
  }
  return d;
};

const logSpanEvent = (ev: SpanEvent<ResearchSpanDetail>) => {
  forest = foldSpan(forest, ev);
  const indent = "  ".repeat(depthOf(ev.id));
  if (ev.type === "span_open") {
    const icon =
      ev.kind === "scope" ? c.cyan("▸") : ev.kind === "tool" ? c.yellow("⚙") : c.magenta("◆");
    const extra =
      ev.kind === "tool" && ev.input
        ? ` ${c.dim(JSON.stringify(ev.input).slice(0, 90))}`
        : "";
    console.error(`${indent}${icon} ${ev.name}${extra}`);
  } else if (ev.type === "span_detail") {
    const d = ev.detail;
    if (d.kind === "classification") {
      console.error(
        `${indent}  ${c.green("→ route:")} ${c.bold(d.classification.route)} (${Math.round(d.classification.confidence * 100)}%) — ${c.dim(d.classification.rationale)}`,
      );
    } else if (d.kind === "gap_check") {
      console.error(
        `${indent}  ${c.cyan("→ gap check:")} ${d.sufficient ? "sufficient" : `${d.followUpCount} follow-up track(s)`} — ${c.dim(d.rationale)}`,
      );
    } else if (d.kind === "citation_audit") {
      console.error(
        `${indent}  ${c.green("→ citations:")} ${d.audit.verifiedIds.length} verified (${d.audit.totalSourceParts} SourceParts), ${d.audit.droppedIds.length} dropped`,
      );
    }
  } else if (ev.type === "span_close" && ev.status === "error") {
    const node = forest.get(ev.id);
    console.error(`${indent}  ${c.red("✖")} ${node?.name ?? ev.id}: ${ev.error ?? "error"}`);
  }
};

const ac = new AbortController();
process.on("SIGINT", () => {
  console.error(c.red("\nCancelling Deep Research run..."));
  ac.abort(new DOMException("Interrupted by user", "AbortError"));
});

const spans = createSpans<ResearchSpanDetail>(
  nodeAmbient(),
  logSpanEvent,
  (spanId) => asks.cancelBySpan(spanId),
);

const asks = createAskChannel<ResearchAskMap>(
  () => spans.currentId(),
  (ev) => {
    if (ev.type !== "ask_open" || ev.kind !== "approve_plan") return;
    void (async () => {
      const plan: ResearchPlan = ev.req.plan;
      console.error("\n" + c.bold("══ Proposed Research Plan ══"));
      console.error(`${c.bold("Objective:")} ${plan.objective}`);
      console.error(`${c.bold("Max Rounds:")} ${plan.maxRounds}`);
      console.error(c.bold("Tracks:"));
      plan.tracks.forEach((t, i) => {
        console.error(`  ${i + 1}. ${c.cyan(t.title)} — ${t.question}`);
      });
      console.error(
        c.bold("Outline: ") + plan.reportOutline.join(" → "),
      );

      const choice = (
        await rl.question(
          c.yellow("\n[Enter] Approve  |  [a] Add track  |  [r] Change rounds  |  [c] Cancel > "),
        )
      )
        .trim()
        .toLowerCase();

      if (choice === "c") {
        asks.respond(ev.askId, { action: "cancel", reason: "Cancelled at CLI prompt." });
        return;
      }

      let updated: ResearchPlan = plan;
      if (choice === "a") {
        const title = (await rl.question("New track title: ")).trim();
        const question = (await rl.question("New track question: ")).trim();
        if (title && question) {
          updated = {
            ...updated,
            tracks: [
              ...updated.tracks,
              {
                id: `t${updated.tracks.length + 1}`,
                title,
                question,
                searchHints: [question],
              },
            ],
          };
        }
      } else if (choice === "r") {
        const n = Number.parseInt(await rl.question("Max rounds (1-3): "), 10);
        if (Number.isFinite(n) && n >= 1 && n <= 3) {
          updated = { ...updated, maxRounds: n };
        }
      }

      asks.respond(ev.askId, { action: "approve", plan: updated });
    })();
  },
);

const dr = createDeepResearchProvider({
  models,
  search,
  fetcher,
  spans,
  asks,
  mode,
  autoApprovePlan: values.auto || !process.stdin.isTTY,
  ...(values["max-rounds"]
    ? { maxRounds: Number.parseInt(values["max-rounds"], 10) }
    : {}),
  budget: {
    ...(values["max-calls"]
      ? { maxCalls: Number.parseInt(values["max-calls"], 10) }
      : {}),
    ...(values["max-cost"]
      ? { maxCostUsd: Number.parseFloat(values["max-cost"]) }
      : {}),
  },
});

const collectedSources = new Map<string, SourcePart>();
let reportText = "";
let startedOutput = false;

try {
  for await (const chunk of dr({
    messages: [user(textPart(query))],
    signal: ac.signal,
  })) {
    if (isText(chunk)) {
      if (!startedOutput) {
        startedOutput = true;
        console.error("\n" + c.green("══ Final Report ══\n"));
      }
      process.stdout.write(chunk.text);
      reportText += chunk.text;
    } else if (isSource(chunk)) {
      const key = chunk.url ?? chunk.title ?? String(collectedSources.size + 1);
      if (!collectedSources.has(key)) collectedSources.set(key, chunk);
    } else if (isReasoning(chunk)) {
      // Optionally keep stdout clean for piping Markdown.
    } else if (isEnd(chunk)) {
      process.stdout.write("\n");
      const sourcesList = [...collectedSources.values()];
      let refsMarkdown = "";
      if (sourcesList.length > 0) {
        refsMarkdown =
          "\n## Verified Sources\n\n" +
          sourcesList
            .map((s) => {
              const sid = (
                s.details?.["deep-research"] as { sourceId?: number } | undefined
              )?.sourceId;
              const prefix = sid ? `[${sid}]` : "-";
              return `${prefix} **${s.title ?? s.url}** — ${s.url ?? ""}`;
            })
            .join("\n") +
          "\n";
        process.stdout.write(refsMarkdown);
      }

      const drMeta = chunk.details?.["deep-research"] as
        | { budget?: { calls: number; totalTokens: number; estimatedCostUsd: number } }
        | undefined;
      if (drMeta?.budget) {
        console.error(
          c.dim(
            `\n[done] calls=${drMeta.budget.calls} tokens=${drMeta.budget.totalTokens} est_cost=$${drMeta.budget.estimatedCostUsd.toFixed(4)}`,
          ),
        );
      }

      if (values.out) {
        writeFileSync(values.out, `${reportText.trim()}\n${refsMarkdown}`, "utf8");
        console.error(c.green(`Saved report to ${values.out}`));
      }
    }
  }
} catch (error) {
  console.error(c.red(`\nRun failed: ${error instanceof Error ? error.message : String(error)}`));
  process.exitCode = 1;
} finally {
  rl.close();
}
