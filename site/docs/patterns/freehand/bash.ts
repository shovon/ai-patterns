// Shell tools for the Freehand harness tutorial.

// #region bash-simple
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { textPart } from "@ai-patterns/conversation";
import { tool } from "@ai-patterns/agent";

const exec = promisify(execFile);

export const bashSimpleIn = (cwd: string) =>
  tool(
    {
      name: "bash",
      description: "Run a bash command and return its output.",
      schema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
    async ({ command }, signal) => {
      const { stdout, stderr } = await exec("bash", ["-c", command], {
        cwd,
        signal,
      });
      return [textPart(`${stdout}${stderr}`.trim() || "(no output)")];
    },
  );
// #endregion bash-simple

// #region bash
import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";

export const MAX_OUTPUT_CHARS = 250_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const clipOutput = (
  text: string,
  maxChars = MAX_OUTPUT_CHARS,
): string => {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n... [truncated ${text.length - half * 2} chars] ...\n${text.slice(-half)}`;
};

export const cleanEnv = (
  home: string = homedir(),
  tmp: string = tmpdir(),
): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  TMPDIR: tmp,
});

const killProcessGroup = (pid: number | undefined, sig: NodeJS.Signals) => {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Process already exited.
    }
  }
};

const runBash = (
  command: string,
  opts: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    wait: number;
    signal?: AbortSignal;
  },
): Promise<string> =>
  new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(opts.signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    // `detached: true` puts bash in its own process group so timeouts kill child processes too.
    // For untrusted workloads, isolate via a container or OS sandbox (e.g. `sandbox-exec`).
    const child = spawn("bash", ["-c", command], {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let bytes = 0;
    const chunks: Buffer[] = [];
    let timedOut = false;
    let overflowed = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      killProcessGroup(child.pid, "SIGTERM");
      killEscalation ??= setTimeout(
        () => killProcessGroup(child.pid, "SIGKILL"),
        1000,
      );
      killEscalation.unref();
    };

    const onChunk = (chunk: Buffer) => {
      if (overflowed) return;
      bytes += chunk.length;
      if (bytes > MAX_BUFFER_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, opts.wait * 1000);
    const onAbort = () => terminate();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      opts.signal?.removeEventListener("abort", onAbort);
    };

    child.on("error", (err) => {
      cleanup();
      reject(err);
    });
    child.on("close", (code) => {
      cleanup();
      if (opts.signal?.aborted) {
        reject(opts.signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const out = clipOutput(Buffer.concat(chunks).toString("utf8"));
      if (code === 0 && !timedOut && !overflowed) {
        resolve(out.trim() || "(no output)");
        return;
      }
      const status = timedOut
        ? `stopped after ${opts.wait}s`
        : overflowed
          ? "output exceeded 16 MiB"
          : `exit ${code ?? "unknown"}`;
      reject(new Error(`${out}\n(${status})`.trim()));
    });
  });

export const bashIn = (
  cwd: string,
  env: NodeJS.ProcessEnv = cleanEnv(),
) =>
  tool(
    {
      name: "bash",
      description:
        "Run a bash command and return its output. `timeout_s` is 1–86400 seconds (default 120).",
      schema: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout_s: { type: "number" },
        },
        required: ["command"],
      },
    },
    async ({ command, timeout_s = 120 }, signal) => {
      const wait = Math.min(86_400, Math.max(1, timeout_s));
      const out = await runBash(command, { cwd, env, wait, signal });
      return [textPart(out)];
    },
  );
// #endregion bash
