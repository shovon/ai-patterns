// Convenience dev launcher: starts the live Flow Studio backend (port 4100)
// and Vite dev server (port 5173) together with clean shutdown on Ctrl+C.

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
const host = process.env.FLOW_STUDIO_HOST ?? "0.0.0.0";
const viteProc = spawn(viteBin, ["--port", "5173", "--host", host], {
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
