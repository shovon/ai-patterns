import { readFileSync } from "node:fs";
import { renderMarkdownReport, type RunResult } from "./metrics.ts";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node src/report.ts <summary.json> [more-summary.json...]");
  process.exit(1);
}

const all: RunResult[] = [];
for (const file of files) {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { results: RunResult[] };
  all.push(...parsed.results);
}

console.log(
  renderMarkdownReport(all, {
    runId: files.join(" + "),
    createdAt: new Date().toISOString(),
  }),
);
