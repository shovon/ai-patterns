#!/usr/bin/env node

process.stderr.write(
  "[@ai-patterns/freehand] Renamed to @ai-patterns/cli — run `npx @ai-patterns/cli` (or `aip`) instead.\n",
);

await import("@ai-patterns/cli/bin");
