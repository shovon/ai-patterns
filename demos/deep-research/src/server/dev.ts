// Convenience dev launcher: starts the Deep Research API server (port 4200)
// and Vite dev server (port 5174) together with clean shutdown on Ctrl+C.

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const demoRoot = resolve(__dirname, "../..");

const serverProc = spawn(
  process.execPath,
  ["-C", "@ai-patterns/source", "src/server/server.ts"],
  { cwd: demoRoot, stdio: "inherit" },
);

const viteBin = resolve(demoRoot, "../../node_modules/.bin/vite");
const host = process.env.DEEP_RESEARCH_HOST ?? "127.0.0.1";
const viteProc = spawn(viteBin, ["--port", "5174", "--host", host], {
  cwd: demoRoot,
  stdio: "inherit",
});

const shutdown = () => {
  serverProc.kill("SIGTERM");
  viteProc.kill("SIGTERM");
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

serverProc.on("exit", (code) => {
  if (code && code !== 0) {
    viteProc.kill("SIGTERM");
    process.exit(code);
  }
});
viteProc.on("exit", (code) => {
  if (code && code !== 0) {
    serverProc.kill("SIGTERM");
    process.exit(code);
  }
});
