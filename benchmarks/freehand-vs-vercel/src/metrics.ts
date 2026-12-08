import type { HarnessId, ModelPrice, ProviderId } from "./config.ts";

export interface TokenTotals {
  /** Fresh (non-cached) input tokens billed at base input rate. */
  inputUncached: number;
  /** Cached input tokens read from prompt cache. */
  cacheRead: number;
  /** Input tokens written to prompt cache (Anthropic). */
  cacheWrite: number;
  /** Total prompt/context tokens across all turns (inputUncached + cacheRead + cacheWrite). */
  inputTotal: number;
  /** Output tokens across all turns (including reasoning where vendor counts it). */
  output: number;
  /** Reasoning/thinking tokens when separately reported by the SDK/vendor. */
  reasoning: number;
}

export interface EditStats {
  /** Number of times transcript.json changed on disk after a tool call. */
  attempts: number;
  /** Edits adopted and accepted by the next model call. */
  adopted: number;
  /** Edits reverted locally because JSON.parse or top-level array check failed. */
  parseReverts: number;
  /** Edits reverted because SDK schema validation (e.g. Zod) rejected them before HTTP. */
  schemaReverts: number;
  /** Edits reverted because the vendor API returned HTTP 400. */
  api400Reverts: number;
}

export interface TurnRecord {
  turn: number;
  contextTokens: number;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  dollars: number;
  durationMs: number;
  toolCalls: number;
  finishReason: string;
}

export interface RunResult {
  taskId: string;
  category: "terminal" | "desktop";
  harness: HarnessId;
  provider: ProviderId;
  model: string;
  passed: boolean;
  verifyOutput: string;
  turns: number;
  toolCalls: number;
  tokens: TokenTotals;
  /** Fraction of total input tokens served from prompt cache (0..1). */
  cacheHitRate: number;
  peakContextTokens: number;
  dollars: number;
  durationMs: number;
  edits: EditStats;
  httpRequests: number;
  http4xxErrors: number;
  error?: string;
  finalAnswer: string;
  turnLog: TurnRecord[];
}

export function emptyTokens(): TokenTotals {
  return {
    inputUncached: 0,
    cacheRead: 0,
    cacheWrite: 0,
    inputTotal: 0,
    output: 0,
    reasoning: 0,
  };
}

export function emptyEdits(): EditStats {
  return {
    attempts: 0,
    adopted: 0,
    parseReverts: 0,
    schemaReverts: 0,
    api400Reverts: 0,
  };
}

export function computeTurnDollars(
  price: ModelPrice,
  usage: { inputUncached: number; cacheRead: number; cacheWrite: number; output: number },
): number {
  return (
    (usage.inputUncached * price.input +
      usage.cacheRead * price.cached +
      usage.cacheWrite * price.caching +
      usage.output * price.output) /
    1_000_000
  );
}

export function formatMeter(params: {
  turn: number;
  contextTokens: number;
  tokens: TokenTotals;
  dollars: number;
  startedAt: number;
}): string {
  const mins = ((Date.now() - params.startedAt) / 60_000).toFixed(1);
  return (
    `[harness] turn ${params.turn} | context ${params.contextTokens} tokens | ` +
    `total in ${params.tokens.inputTotal} (cached ${params.tokens.cacheRead}) out ${params.tokens.output} | ` +
    `$${params.dollars.toFixed(3)} | ${mins} min elapsed`
  );
}

export function renderMarkdownReport(results: RunResult[], meta: { runId: string; createdAt: string }): string {
  const lines: string[] = [];
  lines.push(`# SDK Benchmark Report — ${meta.runId}`);
  lines.push("");
  lines.push(`Generated: ${meta.createdAt}`);
  lines.push("");

  // Aggregate by (harness, provider, model, category)
  type GroupKey = string;
  const groups = new Map<GroupKey, RunResult[]>();
  for (const r of results) {
    const key = `${r.harness} | ${r.provider}/${r.model} | ${r.category}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  lines.push("## Summary by Harness & Category");
  lines.push("");
  lines.push(
    "| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |",
  );
  lines.push("| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |");
  for (const [key, list] of groups.entries()) {
    const [harness, model, category] = key.split(" | ");
    const passed = list.filter((r) => r.passed).length;
    const totalIn = list.reduce((a, r) => a + r.tokens.inputTotal, 0);
    const totalCache = list.reduce((a, r) => a + r.tokens.cacheRead, 0);
    const totalOut = list.reduce((a, r) => a + r.tokens.output, 0);
    const totalUsd = list.reduce((a, r) => a + r.dollars, 0);
    const avgTurns = list.reduce((a, r) => a + r.turns, 0) / list.length;
    const editsOk = list.reduce((a, r) => a + r.edits.adopted, 0);
    const editsRev = list.reduce(
      (a, r) => a + r.edits.parseReverts + r.edits.schemaReverts + r.edits.api400Reverts,
      0,
    );
    const avgSec = list.reduce((a, r) => a + r.durationMs, 0) / list.length / 1000;
    const cachePct = totalIn > 0 ? ((totalCache / totalIn) * 100).toFixed(1) : "0.0";
    lines.push(
      `| ${harness} | ${model} | ${category} | ${passed}/${list.length} (${((passed / list.length) * 100).toFixed(0)}%) | ${totalIn.toLocaleString()} | ${cachePct}% | ${totalOut.toLocaleString()} | $${totalUsd.toFixed(4)} | ${avgTurns.toFixed(1)} | ${editsOk}/${editsRev} | ${avgSec.toFixed(1)} |`,
    );
  }

  lines.push("");
  lines.push("## Per-Task Breakdown");
  lines.push("");
  lines.push(
    "| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |",
  );
  lines.push("| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |");
  for (const r of results) {
    const cachePct = r.tokens.inputTotal > 0 ? `${((r.tokens.cacheRead / r.tokens.inputTotal) * 100).toFixed(0)}%` : "0%";
    const editsStr = `${r.edits.adopted}/${r.edits.parseReverts}/${r.edits.schemaReverts}/${r.edits.api400Reverts}`;
    const err = r.error ? r.error.replaceAll("\n", " ").slice(0, 80) : "";
    lines.push(
      `| ${r.taskId} | ${r.category} | ${r.harness} | ${r.model} | ${r.passed ? "PASS" : "FAIL"} | ${r.turns} | ${r.tokens.inputTotal.toLocaleString()} (${cachePct}) | ${r.tokens.output.toLocaleString()} | ${r.peakContextTokens.toLocaleString()} | $${r.dollars.toFixed(4)} | ${editsStr} | ${(r.durationMs / 1000).toFixed(1)} | ${err} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
