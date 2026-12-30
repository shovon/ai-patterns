import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { assertSupportedPlatform, main, parseCliArgs } from "./index.ts";

test("forwarding shim bin writes deprecation notice to stderr and delegates to @ai-patterns/cli", async () => {
  const bin = resolve(import.meta.dirname, "./bin.ts");
  const child = spawn(
    process.execPath,
    ["-C", "@ai-patterns/source", bin, "--help"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  child.stdout.on("data", (buf: Buffer) => stdoutChunks.push(buf.toString("utf8")));
  child.stderr.on("data", (buf: Buffer) => stderrChunks.push(buf.toString("utf8")));

  const exitCode = await new Promise<number | null>((resolveExit) => {
    if (child.exitCode !== null) resolveExit(child.exitCode);
    else child.once("close", (code) => resolveExit(code));
  });

  const stdout = stdoutChunks.join("");
  const stderr = stderrChunks.join("");

  assert.equal(exitCode, 0, `expected exit 0, stderr=${stderr}`);
  assert.match(stderr, /Renamed to @ai-patterns\/cli/);
  assert.match(stdout, /Usage: aip/);
  assert.match(stdout, /npx @ai-patterns\/cli/);
  assert.doesNotMatch(stdout, /Renamed to @ai-patterns\/cli/);
});

test("forwarding shim re-exports @ai-patterns/cli API", () => {
  assert.equal(typeof main, "function");
  assert.equal(typeof parseCliArgs, "function");
  assert.equal(typeof assertSupportedPlatform, "function");
  assert.deepEqual(parseCliArgs(["-p", "hello"]), {
    print: true,
    continueLast: false,
    noSession: false,
    quiet: false,
    autoApprove: false,
    listModels: false,
    listSessions: false,
    doctor: false,
    parts: false,
    messages: false,
    emitMessages: false,
    emitResult: false,
    emitEvents: false,
    version: false,
    help: false,
    prompt: "hello",
  });
});
