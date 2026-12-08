import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ExecResult {
  output: string;
  exitCode: number;
  timedOut: boolean;
}

export interface CommandExecutor {
  /** Working directory as seen by commands run by the agent. */
  workDir: string;
  /** Transcript folder path on the host filesystem (read/written by the harness). */
  sessionDirHost: string;
  /** Transcript folder path as seen by commands inside the agent's shell. */
  sessionDirAgent: string;
  /** Execute a shell command with timeout in seconds. */
  execBash(command: string, timeoutSec: number, signal?: AbortSignal): Promise<ExecResult>;
  /** Capture a PNG screenshot of DISPLAY=:99 (used by idiomatic desktop tool). */
  takeScreenshot(signal?: AbortSignal): Promise<Buffer>;
}

const MAX_OUTPUT_CHARS = 250_000;

function clipOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const head = text.slice(0, MAX_OUTPUT_CHARS / 2);
  const tail = text.slice(-MAX_OUTPUT_CHARS / 2);
  return `${head}\n... [truncated ${text.length - MAX_OUTPUT_CHARS} chars] ...\n${tail}`;
}

export interface DockerContainerOptions {
  image: string;
  containerName: string;
  sessionDirHost: string;
  exposeVncPort?: number;
}

export class DockerTaskContainer implements CommandExecutor {
  readonly workDir = "/workspace";
  readonly sessionDirHost: string;
  readonly sessionDirAgent = "/session";
  readonly containerName: string;
  private readonly image: string;
  private readonly exposeVncPort?: number;
  private started = false;

  constructor(opts: DockerContainerOptions) {
    this.image = opts.image;
    this.containerName = opts.containerName;
    this.sessionDirHost = opts.sessionDirHost;
    this.exposeVncPort = opts.exposeVncPort;
  }

  async start(): Promise<void> {
    mkdirSync(this.sessionDirHost, { recursive: true });
    // Ensure any stale container with the same name is gone.
    await execFileAsync("docker", ["rm", "-f", this.containerName]).catch(() => {});

    const args = [
      "run",
      "-d",
      "--name",
      this.containerName,
      "--shm-size=1g",
      "-v",
      `${this.sessionDirHost}:/session`,
      "-w",
      this.workDir,
    ];
    if (this.exposeVncPort) {
      args.push("-p", `127.0.0.1:${this.exposeVncPort}:6080`);
    }
    args.push(this.image);

    await execFileAsync("docker", args, { maxBuffer: 4_000_000 });
    this.started = true;

    // Wait briefly for Xvfb :99 to be ready inside the container.
    await this.runInternalScript(
      `for i in $(seq 1 30); do xdpyinfo -display :99 >/dev/null 2>&1 && exit 0; sleep 0.2; done; exit 0`,
      15,
    );
  }

  /** Run a setup or verification script inside the container (not logged as an agent tool call). */
  async runInternalScript(
    script: string,
    timeoutSec = 120,
    extraEnv: Record<string, string> = {},
  ): Promise<ExecResult> {
    return this.execInContainer(script, timeoutSec, undefined, extraEnv);
  }

  async execBash(command: string, timeoutSec: number, signal?: AbortSignal): Promise<ExecResult> {
    const clamped = Math.min(86_400, Math.max(1, Math.round(timeoutSec)));
    return this.execInContainer(command, clamped, signal);
  }

  private async execInContainer(
    command: string,
    timeoutSec: number,
    signal?: AbortSignal,
    extraEnv: Record<string, string> = {},
  ): Promise<ExecResult> {
    const envArgs: string[] = [];
    for (const [k, v] of Object.entries(extraEnv)) {
      envArgs.push("-e", `${k}=${v}`);
    }
    const args = [
      "exec",
      "-e",
      "DISPLAY=:99",
      "-e",
      "HOME=/workspace",
      ...envArgs,
      "-w",
      this.workDir,
      this.containerName,
      "timeout",
      "-k",
      "5",
      String(timeoutSec),
      "bash",
      "-c",
      command,
    ];
    try {
      const { stdout, stderr } = await execFileAsync("docker", args, {
        signal,
        timeout: (timeoutSec + 10) * 1000,
        maxBuffer: 16_000_000,
      });
      return { output: clipOutput(stdout + stderr), exitCode: 0, timedOut: false };
    } catch (err) {
      const e = err as {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        killed?: boolean;
        signal?: string;
      };
      const exitCode = typeof e.code === "number" ? e.code : 1;
      const timedOut = exitCode === 124 || Boolean(e.killed);
      const raw = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      const suffix = timedOut ? `(stopped after ${timeoutSec}s)` : `(exit ${exitCode})`;
      return { output: clipOutput(`${raw}${raw && !raw.endsWith("\n") ? "\n" : ""}${suffix}`), exitCode, timedOut };
    }
  }

  async takeScreenshot(signal?: AbortSignal): Promise<Buffer> {
    const { stdout } = await execFileAsync(
      "docker",
      [
        "exec",
        "-e",
        "DISPLAY=:99",
        this.containerName,
        "bash",
        "-c",
        "scrot -o /tmp/_harness_shot.png && base64 -w0 /tmp/_harness_shot.png",
      ],
      { signal, timeout: 15_000, maxBuffer: 16_000_000 },
    );
    return Buffer.from(stdout.trim(), "base64");
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    await execFileAsync("docker", ["rm", "-f", this.containerName]).catch(() => {});
    this.started = false;
  }
}

export class LocalCommandExecutor implements CommandExecutor {
  readonly workDir: string;
  readonly sessionDirHost: string;
  readonly sessionDirAgent: string;

  constructor(workDir: string, sessionDir: string) {
    this.workDir = workDir;
    this.sessionDirHost = sessionDir;
    this.sessionDirAgent = sessionDir;
    mkdirSync(sessionDir, { recursive: true });
  }

  async execBash(command: string, timeoutSec: number, signal?: AbortSignal): Promise<ExecResult> {
    const clamped = Math.min(86_400, Math.max(1, Math.round(timeoutSec)));
    try {
      const { stdout, stderr } = await execFileAsync("bash", ["-c", command], {
        cwd: this.workDir,
        env: { ...process.env, DISPLAY: process.env.DISPLAY ?? ":99" },
        signal,
        timeout: clamped * 1000,
        maxBuffer: 16_000_000,
      });
      return { output: clipOutput(stdout + stderr), exitCode: 0, timedOut: false };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; code?: number; killed?: boolean };
      const exitCode = typeof e.code === "number" ? e.code : 1;
      const timedOut = Boolean(e.killed);
      const raw = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      const suffix = timedOut ? `(stopped after ${clamped}s)` : `(exit ${exitCode})`;
      return { output: clipOutput(`${raw}${raw && !raw.endsWith("\n") ? "\n" : ""}${suffix}`), exitCode, timedOut };
    }
  }

  async takeScreenshot(signal?: AbortSignal): Promise<Buffer> {
    const { stdout } = await execFileAsync(
      "bash",
      ["-c", "scrot -o /tmp/_harness_shot.png && base64 -w0 /tmp/_harness_shot.png"],
      {
        env: { ...process.env, DISPLAY: process.env.DISPLAY ?? ":99" },
        signal,
        timeout: 15_000,
        maxBuffer: 16_000_000,
      },
    );
    return Buffer.from(stdout.trim(), "base64");
  }
}
