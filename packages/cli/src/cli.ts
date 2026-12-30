// CLI entry point for `@ai-patterns/cli`:
// - `--mode rpc` starts the Pi-style JSONL stdio RPC server (`src/rpc.ts`, zero TUI imports)
// - Interactive TTY mode lazily launches `startTui(...)` (`src/tui.ts`)
// - `-p` / `--print` (or piped stdin) drives `createRunner()` directly

import { existsSync, readFileSync, statSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ToolCall } from "@ai-patterns/conversation";
import { buildCatalog, type ResolvedCatalog } from "@ai-patterns/catalog";
import { defaultProtocols, loadCatalogConfig } from "@ai-patterns/catalog/defaults";
import { cleanEnv, createBashTool } from "./bash.ts";
import { defaultLine, type MeterFooterConfig } from "./meter.ts";
import {
  createRunner,
  type RunnerEvent,
} from "./runner.ts";
import { diskSession } from "./session.ts";
import {
  latestSession,
  loadAuthStore,
  loadSettings,
  newSessionFile,
  resolveXdgPaths,
} from "./store.ts";
import { resolvePresentation, type HarnessTool } from "./tools.ts";

export type {
  RpcCommand,
  RpcEvent,
  RpcModelData,
  RpcNotice,
  RpcOutgoing,
  RpcResponse,
  RpcRunEndEvent,
  RpcSessionListItem,
  RpcStateData,
} from "./rpc.ts";

const readPackageVersion = (): string => {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
};

export const CLI_VERSION = readPackageVersion();

export type CliArgs = {
  mode?: string;
  print: boolean;
  model?: string;
  system?: string;
  appendSystem?: string;
  meter: boolean;
  meterFormat?: string;
  meterCmd?: string;
  continueLast: boolean;
  resumeFile?: string;
  cwd?: string;
  maxTurns?: number;
  maxDollars?: number;
  quiet: boolean;
  autoApprove: boolean;
  modelsFile?: string;
  version: boolean;
  help: boolean;
  prompt: string;
};

const parsePositiveIntFlag = (name: string, raw: string): number => {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive integer.`,
    );
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive integer.`,
    );
  }
  return n;
};

const parsePositiveNumberFlag = (name: string, raw: string): number => {
  const trimmed = raw.trim();
  const n = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(n) || n <= 0) {
    throw new Error(
      `Invalid ${name} value "${raw}": expected a positive number.`,
    );
  }
  return n;
};

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      print: { type: "boolean", short: "p", default: false },
      model: { type: "string", short: "m" },
      system: { type: "string" },
      "append-system": { type: "string" },
      meter: { type: "boolean", default: false },
      "meter-format": { type: "string" },
      "meter-cmd": { type: "string" },
      continue: { type: "boolean", short: "c", default: false },
      resume: { type: "string" },
      cwd: { type: "string", short: "C" },
      "max-turns": { type: "string" },
      "max-dollars": { type: "string" },
      quiet: { type: "boolean", short: "q", default: false },
      "auto-approve": { type: "boolean", default: false },
      yolo: { type: "boolean", default: false },
      "models-file": { type: "string" },
      version: { type: "boolean", short: "V", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const maxTurns =
    values["max-turns"] !== undefined
      ? parsePositiveIntFlag("--max-turns", values["max-turns"])
      : undefined;
  const maxDollars =
    values["max-dollars"] !== undefined
      ? parsePositiveNumberFlag("--max-dollars", values["max-dollars"])
      : undefined;

  return {
    ...(values.mode !== undefined && { mode: values.mode }),
    print: values.print,
    ...(values.model !== undefined && { model: values.model }),
    ...(values.system !== undefined && { system: values.system }),
    ...(values["append-system"] !== undefined && {
      appendSystem: values["append-system"],
    }),
    meter: values.meter,
    ...(values["meter-format"] !== undefined && {
      meterFormat: values["meter-format"],
    }),
    ...(values["meter-cmd"] !== undefined && {
      meterCmd: values["meter-cmd"],
    }),
    continueLast: values.continue,
    ...(values.resume !== undefined && { resumeFile: values.resume }),
    ...(values.cwd !== undefined && { cwd: values.cwd }),
    ...(maxTurns !== undefined && { maxTurns }),
    ...(maxDollars !== undefined && { maxDollars }),
    quiet: values.quiet,
    autoApprove: values["auto-approve"] || values.yolo,
    ...(values["models-file"] !== undefined && {
      modelsFile: values["models-file"],
    }),
    version: values.version,
    help: values.help,
    prompt: positionals.join(" ").trim(),
  };
}

const expandHome = (p: string): string =>
  p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;

/**
 * Resolves a `--system` / `--append-system` argument:
 * - `@<path>`: strict file read (throws if missing or not a file)
 * - existing regular file path: reads file contents
 * - otherwise: treated verbatim as inline prompt text
 */
export const resolvePromptArg = (raw: string, baseDir = process.cwd()): string => {
  if (raw.startsWith("@")) {
    const file = resolve(baseDir, expandHome(raw.slice(1)));
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`prompt file not found: ${file}`);
    }
    return readFileSync(file, "utf8");
  }
  if (raw.length > 0) {
    const candidate = resolve(baseDir, expandHome(raw));
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return readFileSync(candidate, "utf8");
    }
  }
  return raw;
};

export const resolveMeterFooterConfig = (
  args: Pick<CliArgs, "meter" | "meterFormat" | "meterCmd">,
): MeterFooterConfig => {
  const count =
    Number(args.meter) +
    Number(args.meterFormat !== undefined) +
    Number(args.meterCmd !== undefined);
  if (count > 1) {
    throw new Error(
      "--meter, --meter-format, and --meter-cmd cannot be combined.",
    );
  }
  if (args.meterFormat !== undefined) {
    if (args.meterFormat.trim().length === 0) {
      throw new Error("--meter-format must be a non-empty template string.");
    }
    return { mode: "format", template: args.meterFormat };
  }
  if (args.meterCmd !== undefined) {
    if (args.meterCmd.trim().length === 0) {
      throw new Error("--meter-cmd must be a non-empty shell command.");
    }
    return { mode: "cmd", command: args.meterCmd };
  }
  return args.meter ? { mode: "default" } : { mode: "off" };
};

const USAGE = `Usage: aip [options] [--] [prompt]
       npx @ai-patterns/cli [options] [--] [prompt]

Modes:
      --mode rpc             Run as a bidirectional JSONL RPC server over stdin/stdout
  -p, --print                Headless single-shot print mode (also auto-enabled on piped stdin)

Options:
  -m, --model <ref>          Model ref (<provider>[/<model>[:variant]]), e.g. openai/gpt-6-astra:high
      --system <text|@file>  Replace the default system prompt (inline text or file path)
      --append-system <text|@file>
                             Append to the system prompt (inline text or file path)
      --meter                Append built-in per-turn usage/budget meter to tool results
      --meter-format <tpl>   Append custom formatted meter ({turn}, {maxTurns}, {context}, {contextWindow}, {contextPct}, {cachePct}, {dollars}, {maxDollars}, ...)
      --meter-cmd <cmd>      Run external formatter command per tool turn (JSON on stdin + AIP_* env)
  -C, --cwd <dir>            Working directory for commands, .env, and session scoping
  -c, --continue             Resume the most recent session for the working directory
      --resume <path>        Resume a specific transcript.json file
      --max-turns <n>        Maximum model turns per prompt (default: 40)
      --max-dollars <usd>    Maximum cumulative session spend in USD (default: 20)
  -q, --quiet                Suppress non-error status/tool output on stderr in -p mode
      --auto-approve, --yolo Auto-approve all tool calls without prompting
      --models-file <path>   Override models.json path (default: ~/.config/ai-patterns/models.json)
  -V, --version              Show CLI version
  -h, --help                 Show this help message

Built on @ai-patterns/* — https://shovon.github.io/ai-patterns/
`;

export const assertSupportedPlatform = (
  platform: NodeJS.Platform = process.platform,
  stderr: Pick<NodeJS.WriteStream, "write"> = process.stderr,
): boolean => {
  if (platform === "win32") {
    stderr.write(
      "Error: @ai-patterns/cli requires a POSIX shell (bash) and is not supported on native Windows.\n" +
        "Run it inside WSL (Windows Subsystem for Linux) instead.\n",
    );
    return false;
  }
  return true;
};

export const loadDotEnvIfPresent = (cwd = process.cwd()) => {
  const file = resolve(cwd, ".env");
  if (!existsSync(file)) return;
  try {
    process.loadEnvFile(file);
  } catch {
    // ignore malformed .env
  }
};

const readPipedStdin = (): string => {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8").trim();
  } catch {
    return "";
  }
};

const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> =
  osConstants.signals;

export const signalExitCode = (sig: NodeJS.Signals): number => {
  const num = SIGNAL_NUMBERS[sig];
  return num !== undefined ? 128 + num : 1;
};

export type RunPrintOptions = {
  readonly tools?: readonly HarnessTool[];
  readonly system?: string;
  readonly appendSystem?: string;
  readonly meterFooter?: MeterFooterConfig;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly quiet?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdout?: Pick<NodeJS.WriteStream, "write">;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
};

export async function runPrint(
  cwd: string,
  catalog: ResolvedCatalog,
  sessionFile: string,
  fullPrompt: string,
  initialModel?: string,
  autoApprove = false,
  options: RunPrintOptions = {},
): Promise<number> {
  const quiet = options.quiet ?? false;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const log = (text: string) => {
    if (!quiet) stderr.write(text);
  };

  let entry;
  try {
    entry = catalog.resolve(initialModel);
  } catch (err) {
    stderr.write(
      `[harness] error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }
  const session = diskSession(sessionFile);
  const tools =
    options.tools ?? [
      createBashTool({
        cwd,
        ...(options.env !== undefined && { env: options.env }),
      }),
    ];
  const runner = createRunner({
    cwd,
    session,
    tools,
    model: entry,
    ...(options.system !== undefined && { system: options.system }),
    ...(options.appendSystem !== undefined && {
      appendSystem: options.appendSystem,
    }),
    ...(options.meterFooter !== undefined && {
      meterFooter: options.meterFooter,
    }),
    autoApprove,
    ...(options.maxTurns !== undefined && { maxTurns: options.maxTurns }),
    ...(options.maxDollars !== undefined && { maxDollars: options.maxDollars }),
    ...(options.env !== undefined && { env: options.env }),
  });

  const ac = new AbortController();
  let exitSignal: NodeJS.Signals | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    if (exitSignal) return;
    exitSignal = sig;
    log(
      sig === "SIGINT"
        ? "\n[harness] interrupting…\n"
        : `\n[harness] received ${sig}, shutting down…\n`,
    );
    ac.abort(new DOMException(`Received ${sig}`, "AbortError"));
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  const onSighup = () => onSignal("SIGHUP");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("SIGHUP", onSighup);

  log(`[harness] model: ${entry.id}\n`);
  let inReasoning = false;
  let wroteText = false;

  const printDenyReply = {
    kind: "deny" as const,
    reason:
      "headless print mode; pass --auto-approve (or --yolo) to auto-approve mutating tool calls",
  };

  const drainStream = async (initial: AsyncIterable<RunnerEvent>) => {
    let stream = initial;
    for (;;) {
      let pending: ToolCall | undefined;
      for await (const ev of stream) {
        switch (ev.type) {
          case "turn_start":
            log(`\n[turn ${ev.turn} · waiting…]\n`);
            break;
          case "notice":
            switch (ev.notice.type) {
              case "retry_transient":
                log(
                  `[harness] transient error, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "retry_empty":
                log(
                  `[harness] empty reply, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "transcript_edited":
                log(
                  `[harness] transcript edited (${ev.notice.before} → ${ev.notice.after} msgs)\n`,
                );
                break;
              case "transcript_reverted":
                log(
                  `[harness] transcript edit reverted: ${ev.notice.error instanceof Error ? ev.notice.error.message : String(ev.notice.error)}\n`,
                );
                break;
            }
            break;
          case "reasoning_delta":
            if (!inReasoning) {
              inReasoning = true;
              log("[thinking] ");
            }
            log(ev.text);
            break;
          case "text_delta":
            if (inReasoning) {
              inReasoning = false;
              log("\n");
            }
            wroteText = true;
            stdout.write(ev.text);
            break;
          case "tool_start": {
            const label = resolvePresentation(
              ev.call,
              ev.assessment ?? runner.describeCall(ev.call),
            ).label;
            log(`\n${label}\n`);
            break;
          }
          case "tool_output":
            log(ev.text);
            break;
          case "tool_done":
            if (ev.denied) {
              const label = resolvePresentation(
                ev.call,
                runner.describeCall(ev.call),
              ).label;
              stderr.write(
                `\n${label}\n[${ev.call.name} denied] ${ev.output}\n`,
              );
            } else if (!ev.ok) {
              if (quiet) {
                const label = resolvePresentation(
                  ev.call,
                  runner.describeCall(ev.call),
                ).label;
                stderr.write(
                  `${label}\n${ev.output ? `${ev.output}\n` : ""}[${ev.call.name} error · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
                );
              } else {
                stderr.write(
                  `[${ev.call.name} error · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
                );
              }
            } else {
              log(
                `[${ev.call.name} ok · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
              );
            }
            break;
          case "approval_needed":
            pending = ev.call;
            break;
          case "turn_end":
            if (inReasoning) {
              inReasoning = false;
              log("\n");
            }
            if (wroteText) {
              stdout.write("\n");
              wroteText = false;
            }
            log(`${defaultLine(runner.snapshot().stats)}\n`);
            break;
          case "tool_call":
            break;
        }
      }
      if (!pending) break;
      stream = runner.resume(
        pending.id,
        autoApprove ? { kind: "allow" } : printDenyReply,
        ac.signal,
      );
    }
  };

  try {
    const persisted = await runner.pendingApproval();
    if (persisted) {
      await drainStream(
        runner.resume(
          persisted.id,
          autoApprove ? { kind: "allow" } : printDenyReply,
          ac.signal,
        ),
      );
    }
    if (!ac.signal.aborted) {
      await drainStream(runner.run(fullPrompt, ac.signal));
    }
    if (ac.signal.aborted) {
      log("[harness] aborted.\n");
      return exitSignal ? signalExitCode(exitSignal) : 130;
    }
    log(`[harness] transcript: ${sessionFile}\n`);
    return 0;
  } catch (err) {
    if (ac.signal.aborted) {
      log("[harness] aborted.\n");
      return exitSignal ? signalExitCode(exitSignal) : 130;
    }
    stderr.write(
      `[harness] error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGHUP", onSighup);
  }
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n` + USAGE,
    );
    process.exit(1);
  }

  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  if (args.version) {
    process.stdout.write(`${CLI_VERSION}\n`);
    process.exit(0);
  }

  if (args.mode !== undefined && args.mode !== "rpc") {
    process.stderr.write(
      `Error: unsupported --mode "${args.mode}". Supported modes: rpc.\n\n` +
        USAGE,
    );
    process.exit(1);
  }
  if (args.mode === "rpc" && (args.print || args.prompt.length > 0)) {
    process.stderr.write(
      "Error: --mode rpc cannot be combined with -p/--print or a positional prompt.\n\n" +
        USAGE,
    );
    process.exit(1);
  }
  if (args.continueLast && args.resumeFile !== undefined) {
    process.stderr.write(
      "Error: --continue (-c) and --resume cannot be combined.\n\n" + USAGE,
    );
    process.exit(1);
  }

  const cwd = args.cwd ? resolve(args.cwd) : process.cwd();
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    process.stderr.write(
      `Error: --cwd path is not an existing directory: ${cwd}\n`,
    );
    process.exit(1);
  }

  let resolvedResumeFile: string | undefined;
  if (args.resumeFile !== undefined) {
    resolvedResumeFile = resolve(args.resumeFile);
    if (
      !existsSync(resolvedResumeFile) ||
      !statSync(resolvedResumeFile).isFile()
    ) {
      process.stderr.write(
        `Error: session file not found: ${resolvedResumeFile}\n`,
      );
      process.exit(1);
    }
  }

  let meterFooter: MeterFooterConfig;
  let resolvedSystem: string | undefined;
  let resolvedAppendSystem: string | undefined;
  try {
    meterFooter = resolveMeterFooterConfig(args);
    if (args.system !== undefined) {
      resolvedSystem = resolvePromptArg(args.system);
    }
    if (args.appendSystem !== undefined) {
      resolvedAppendSystem = resolvePromptArg(args.appendSystem);
    }
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n` + USAGE,
    );
    process.exit(1);
  }

  // Snapshot the host environment BEFORE loading workspace `.env` so project
  // `.env` files can supply provider credentials without poisoning XDG paths
  // or subprocess shell variables (`PAGER`, `PYTHONPATH`, `HTTP_PROXY`, etc.).
  const baseEnv: NodeJS.ProcessEnv = { ...process.env };
  const shellEnv = cleanEnv(undefined, undefined, baseEnv);
  loadDotEnvIfPresent(cwd);
  const xdgPaths = resolveXdgPaths(baseEnv);
  const modelsFile = args.modelsFile
    ? resolve(args.modelsFile)
    : xdgPaths.modelsFile;
  const { config, overlayError } = loadCatalogConfig(modelsFile);
  const { store: authStore, error: authError } = loadAuthStore(xdgPaths.authFile);
  const { settings, error: settingsError } = loadSettings(xdgPaths.settingsFile);
  const catalog = buildCatalog(config, await defaultProtocols(), process.env, {
    auth: authStore,
    ...(settings.defaultModel !== undefined && {
      defaultModel: settings.defaultModel,
    }),
  });

  const configWarnings: string[] = [];
  if (overlayError) {
    configWarnings.push(`failed loading ${modelsFile}: ${overlayError}`);
  }
  if (authError) {
    configWarnings.push(`failed loading ${xdgPaths.authFile}: ${authError}`);
  }
  if (settingsError) {
    configWarnings.push(
      `failed loading ${xdgPaths.settingsFile}: ${settingsError}`,
    );
  }

  const initialModel = args.model ?? process.env.AI_PATTERNS_MODEL;

  const sessionFile = resolvedResumeFile
    ? resolvedResumeFile
    : args.continueLast
      ? (latestSession(cwd, xdgPaths)?.file ?? newSessionFile(cwd, xdgPaths))
      : newSessionFile(cwd, xdgPaths);

  const defaultTools: readonly HarnessTool[] = [
    createBashTool({ cwd, env: shellEnv }),
  ];

  // Branch into RPC mode BEFORE touching `stdin` — RPC clients always spawn with a piped non-TTY stdin.
  if (args.mode === "rpc") {
    for (const w of configWarnings) {
      process.stderr.write(`[catalog] warning: ${w}\n`);
    }
    const { startRpc } = await import("./rpc.ts");
    const exitSignal = await startRpc(catalog, xdgPaths, {
      cwd,
      sessionFile,
      tools: defaultTools,
      ...(initialModel !== undefined && { initialModel }),
      ...(resolvedSystem !== undefined && { system: resolvedSystem }),
      ...(resolvedAppendSystem !== undefined && {
        appendSystem: resolvedAppendSystem,
      }),
      meterFooter,
      autoApprove: args.autoApprove,
      ...(args.maxTurns !== undefined && { maxTurns: args.maxTurns }),
      ...(args.maxDollars !== undefined && { maxDollars: args.maxDollars }),
      env: shellEnv,
    });
    process.exit(exitSignal ? signalExitCode(exitSignal) : 0);
  }

  const piped = readPipedStdin();
  const fullPrompt = [piped, args.prompt].filter(Boolean).join("\n\n");
  const headless = args.print || !process.stdin.isTTY;

  if (!headless) {
    const notices = configWarnings.map((w) => `Warning: ${w}`);
    const { startTui } = await import("./tui.ts");
    const exitSignal = await startTui(
      cwd,
      catalog,
      xdgPaths,
      sessionFile,
      initialModel,
      args.autoApprove,
      fullPrompt || undefined,
      notices,
      undefined,
      {
        tools: defaultTools,
        ...(resolvedSystem !== undefined && { system: resolvedSystem }),
        ...(resolvedAppendSystem !== undefined && {
          appendSystem: resolvedAppendSystem,
        }),
        meterFooter,
        ...(args.maxTurns !== undefined && { maxTurns: args.maxTurns }),
        ...(args.maxDollars !== undefined && { maxDollars: args.maxDollars }),
        env: shellEnv,
      },
    );
    process.exit(exitSignal ? signalExitCode(exitSignal) : 0);
  }

  if (!fullPrompt) {
    process.stderr.write(
      "Error: print mode requires a prompt argument or piped stdin.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (!args.quiet) {
    for (const w of configWarnings) {
      process.stderr.write(`[catalog] warning: ${w}\n`);
    }
  }

  process.exit(
    await runPrint(
      cwd,
      catalog,
      sessionFile,
      fullPrompt,
      initialModel,
      args.autoApprove,
      {
        tools: defaultTools,
        ...(resolvedSystem !== undefined && { system: resolvedSystem }),
        ...(resolvedAppendSystem !== undefined && {
          appendSystem: resolvedAppendSystem,
        }),
        meterFooter,
        quiet: args.quiet,
        ...(args.maxTurns !== undefined && { maxTurns: args.maxTurns }),
        ...(args.maxDollars !== undefined && { maxDollars: args.maxDollars }),
        env: shellEnv,
      },
    ),
  );
}
