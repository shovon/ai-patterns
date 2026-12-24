// Secret-isolated, non-interactive shell executor plus read-only triage tools
// and bounded coding tools for headless CI execution.

import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { textPart } from "@ai-patterns/conversation";
import { resultTool, tool } from "@ai-patterns/agent-loop";

const execFileAsync = promisify(execFile);

const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const DEFAULT_CMD_TIMEOUT_SEC = 120;
const MAX_CMD_TIMEOUT_SEC = 300;
const MAX_READ_LINES = 400;

/**
 * Minimal, secret-free, non-interactive environment for tool subprocesses.
 * Strips all API keys and GitHub tokens and disables pagers / auth prompts / color codes.
 */
export const cleanCiEnv = (
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => ({
  PATH: env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  HOME: env.HOME ?? homedir(),
  TMPDIR: env.TMPDIR ?? tmpdir(),
  CI: "true",
  GIT_TERMINAL_PROMPT: "0",
  PAGER: "cat",
  NO_COLOR: "1",
  TERM: "dumb",
});

const killProcessGroup = (pid: number | undefined, sig: NodeJS.Signals) => {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Already exited.
    }
  }
};

export type ExecOutcome = {
  readonly exitCode: number;
  readonly output: string;
  readonly timedOut: boolean;
  readonly overflowed: boolean;
};

/** Runs `command` via `bash -c` inside `cwd` with PGID cleanup and strict buffer/timeout bounds. */
export const execCommand = (
  cwd: string,
  command: string,
  opts: {
    readonly timeoutSec?: number;
    readonly signal?: AbortSignal;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ExecOutcome> =>
  new Promise((resolveExec, reject) => {
    const { signal } = opts;
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }

    const timeoutSec = Math.min(
      MAX_CMD_TIMEOUT_SEC,
      Math.max(1, opts.timeoutSec ?? DEFAULT_CMD_TIMEOUT_SEC),
    );

    const child = spawn("bash", ["-c", command], {
      cwd,
      env: opts.env ?? cleanCiEnv(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let bytes = 0;
    const chunks: string[] = [];
    let timedOut = false;
    let overflowed = false;
    let killEscalation: ReturnType<typeof setTimeout> | undefined;
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");

    const terminate = () => {
      killProcessGroup(child.pid, "SIGTERM");
      killEscalation ??= setTimeout(
        () => killProcessGroup(child.pid, "SIGKILL"),
        1_000,
      );
      killEscalation.unref();
    };

    const handleData = (dec: StringDecoder, buf: Buffer) => {
      if (overflowed) return;
      bytes += buf.length;
      if (bytes > MAX_BUFFER_BYTES) {
        overflowed = true;
        terminate();
        return;
      }
      const s = dec.write(buf);
      if (s) chunks.push(s);
    };

    child.stdout.on("data", (buf: Buffer) => handleData(outDec, buf));
    child.stderr.on("data", (buf: Buffer) => handleData(errDec, buf));

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutSec * 1_000);
    timer.unref();

    const onAbort = () => terminate();
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      signal?.removeEventListener("abort", onAbort);
    };

    child.on("error", (err) => {
      cleanup();
      reject(err);
    });

    child.on("close", (code, sig) => {
      cleanup();
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const tail = outDec.end() + errDec.end();
      if (tail) chunks.push(tail);
      let output = chunks.join("");
      if (timedOut) output += `\n[timed out after ${timeoutSec}s]`;
      if (overflowed) output += `\n[output exceeded ${MAX_BUFFER_BYTES} bytes]`;
      const exitCode = code ?? (sig ? 128 : 1);
      resolveExec({ exitCode, output, timedOut, overflowed });
    });
  });

// ── Safe path helper for read-only repo inspection ───────────────────────────

export const resolveInsideRepo = (repoDir: string, relPath: string): string => {
  const root = resolve(repoDir);
  const full = resolve(root, relPath);
  const rel = relative(root, full);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || rel === "") {
    throw new Error(`path escapes repository root: ${relPath}`);
  }
  return full;
};

// ── Read-only tools (used in triage mode; zero shell execution) ──────────────

export const createReadOnlyTools = (repoDir: string) => {
  const listFiles = tool(
    {
      name: "list_files",
      description:
        "Lists git-tracked files in the repository, optionally filtered by a path prefix (e.g. 'packages/spans').",
      schema: {
        type: "object",
        properties: {
          prefix: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 500 },
        },
      },
    },
    async ({ prefix, limit = 200 }, ctx) => {
      const args = ["ls-files"];
      if (prefix) args.push("--", prefix);
      const { stdout } = await execFileAsync("git", args, {
        cwd: repoDir,
        env: cleanCiEnv(),
        signal: ctx.signal,
        maxBuffer: 4 * 1024 * 1024,
      });
      const lines = stdout.split("\n").filter(Boolean);
      const shown = lines.slice(0, limit);
      const suffix =
        lines.length > limit
          ? `\n... (${lines.length - limit} more files omitted)`
          : "";
      return [textPart(shown.join("\n") + suffix || "(no matching files)")];
    },
  );

  const searchCode = tool(
    {
      name: "search_code",
      description:
        "Searches git-tracked files for a literal string or pattern using `git grep -n -I`.",
      schema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1 },
          path: { type: "string" },
          fixed: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
        required: ["query"],
      },
    },
    async ({ query, path, fixed = true, limit = 80 }, ctx) => {
      const args = ["grep", "-n", "-I"];
      if (fixed) args.push("-F");
      args.push("-e", query);
      if (path) args.push("--", path);
      try {
        const { stdout } = await execFileAsync("git", args, {
          cwd: repoDir,
          env: cleanCiEnv(),
          signal: ctx.signal,
          maxBuffer: 4 * 1024 * 1024,
        });
        const lines = stdout.split("\n").filter(Boolean);
        const shown = lines.slice(0, limit);
        const suffix =
          lines.length > limit
            ? `\n... (${lines.length - limit} more matches omitted)`
            : "";
        return [textPart(shown.join("\n") + suffix)];
      } catch (err) {
        const e = err as { code?: number };
        if (e.code === 1) return [textPart("(no matches)")];
        throw err;
      }
    },
  );

  const readFile = tool(
    {
      name: "read_file",
      description:
        "Reads a bounded line range from a repository file (1-indexed, inclusive, up to 400 lines per call).",
      schema: {
        type: "object",
        properties: {
          path: { type: "string", minLength: 1 },
          startLine: { type: "integer", minimum: 1 },
          endLine: { type: "integer", minimum: 1 },
        },
        required: ["path"],
      },
    },
    async ({ path, startLine = 1, endLine }) => {
      const full = resolveInsideRepo(repoDir, path);
      if (!existsSync(full) || !statSync(full).isFile()) {
        throw new Error(`file not found: ${path}`);
      }
      const lines = readFileSync(full, "utf8").split("\n");
      const start = Math.max(1, startLine);
      const end = Math.min(
        lines.length,
        endLine ?? start + MAX_READ_LINES - 1,
        start + MAX_READ_LINES - 1,
      );
      const body = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      return [
        textPart(
          `[${path} lines ${start}-${end} of ${lines.length}]\n${body}`,
        ),
      ];
    },
  );

  return [listFiles, searchCode, readFile] as const;
};

// ── Coding tool (used in implement mode inside isolated worktree) ────────────

export const createBashTool = (cwd: string) =>
  resultTool(
    {
      name: "bash",
      description:
        "Executes a non-interactive bash command inside the repository workspace. Secrets are stripped from the environment. Non-zero exit codes are flagged as tool errors.",
      schema: {
        type: "object",
        properties: {
          command: { type: "string", minLength: 1 },
          timeoutSec: { type: "integer", minimum: 1, maximum: 300 },
        },
        required: ["command"],
      },
    },
    async ({ command, timeoutSec }, ctx) => {
      const outcome = await execCommand(cwd, command, {
        timeoutSec,
        signal: ctx.signal,
      });
      const body = outcome.output.trimEnd() || "(no output)";
      if (outcome.exitCode !== 0 || outcome.timedOut || outcome.overflowed) {
        return {
          error: true,
          content: [textPart(`exit ${outcome.exitCode}\n${body}`)],
        };
      }
      return {
        content: [textPart(body)],
      };
    },
  );
