// CLI entry point for `@ai-patterns/freehand`:
// - `--mode rpc` starts the Pi-style JSONL stdio RPC server (`src/rpc.ts`, zero TUI imports)
// - Interactive TTY mode lazily launches `startTui(...)` (`src/tui.ts`)
// - `-p` / `--print` (or piped stdin) drives `createFreehandRunner()` directly

import { existsSync, readFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { resolve } from "node:path";
import type { ToolCall } from "@ai-patterns/conversation";
import {
  buildCatalog,
  defaultProtocols,
  loadCatalogConfig,
  type ResolvedCatalog,
} from "./catalog.ts";
import { defaultLine } from "./meter.ts";
import {
  createFreehandRunner,
  formatToolCall,
  type RunnerEvent,
} from "./runner.ts";
import { freehandSession } from "./session.ts";
import {
  latestSession,
  loadAuthStore,
  loadSettings,
  newSessionFile,
  resolveXdgPaths,
} from "./store.ts";

export type {
  Runner,
  RunnerEvent,
  RunnerModel,
  RunnerSnapshot,
} from "./runner.ts";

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

export type CliArgs = {
  mode?: string;
  print: boolean;
  model?: string;
  continueLast: boolean;
  resumeFile?: string;
  autoApprove: boolean;
  modelsFile?: string;
  help: boolean;
  prompt: string;
};

export function parseCliArgs(argv: readonly string[]): CliArgs {
  let mode: string | undefined;
  let print = false;
  let model: string | undefined;
  let continueLast = false;
  let resumeFile: string | undefined;
  let autoApprove = false;
  let modelsFile: string | undefined;
  let help = false;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--mode" && i + 1 < argv.length) {
      mode = argv[++i];
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "-p" || arg === "--print") {
      print = true;
    } else if ((arg === "-m" || arg === "--model") && i + 1 < argv.length) {
      model = argv[++i];
    } else if (arg === "-c" || arg === "--continue") {
      continueLast = true;
    } else if (arg === "--resume" && i + 1 < argv.length) {
      resumeFile = argv[++i];
    } else if (arg === "--auto-approve" || arg === "--yolo") {
      autoApprove = true;
    } else if (arg === "--models-file" && i + 1 < argv.length) {
      modelsFile = argv[++i];
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    } else {
      rest.push(arg);
    }
  }
  return {
    ...(mode !== undefined && { mode }),
    print,
    ...(model !== undefined && { model }),
    continueLast,
    ...(resumeFile !== undefined && { resumeFile }),
    autoApprove,
    ...(modelsFile !== undefined && { modelsFile }),
    help,
    prompt: rest.join(" ").trim(),
  };
}

const USAGE = `Usage: freehand [options] [prompt]
       npx @ai-patterns/freehand [options] [prompt]

Modes:
      --mode rpc             Run as a bidirectional JSONL RPC server over stdin/stdout
  -p, --print                Headless single-shot print mode (also auto-enabled on piped stdin)

Options:
  -m, --model <ref>          Model ref (<provider>[/<model>[:variant]]), e.g. openai/gpt-6-astra:high
  -c, --continue             Resume the most recent session for the current directory
      --resume <path>        Resume a specific transcript.json file
      --auto-approve, --yolo Auto-approve all tool calls without prompting
      --models-file <path>   Override models.json path (default: ~/.config/freehand/models.json)
  -h, --help                 Show this help message

Built on @ai-patterns/* — build your own harness: https://shovon.github.io/ai-patterns/patterns/freehand/
`;

export const assertSupportedPlatform = (
  platform: NodeJS.Platform = process.platform,
  stderr: Pick<NodeJS.WriteStream, "write"> = process.stderr,
): boolean => {
  if (platform === "win32") {
    stderr.write(
      "Error: @ai-patterns/freehand requires a POSIX shell (bash) and is not supported on native Windows.\n" +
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

export async function runPrint(
  cwd: string,
  catalog: ResolvedCatalog,
  sessionFile: string,
  fullPrompt: string,
  initialModel?: string,
  autoApprove = false,
): Promise<number> {
  let entry;
  try {
    entry = catalog.resolve(initialModel);
  } catch (err) {
    process.stderr.write(
      `[harness] error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }
  const session = freehandSession(sessionFile);
  const runner = createFreehandRunner({
    cwd,
    session,
    model: entry,
    autoApprove,
  });

  const ac = new AbortController();
  let exitSignal: NodeJS.Signals | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    if (exitSignal) return;
    exitSignal = sig;
    process.stderr.write(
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

  process.stderr.write(`[harness] model: ${entry.id}\n`);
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
            process.stderr.write(`\n[turn ${ev.turn} · waiting…]\n`);
            break;
          case "notice":
            switch (ev.notice.type) {
              case "retry_transient":
                process.stderr.write(
                  `[harness] transient error, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "retry_empty":
                process.stderr.write(
                  `[harness] empty reply, retrying (${ev.notice.attempt}/${ev.notice.max})…\n`,
                );
                break;
              case "transcript_edited":
                process.stderr.write(
                  `[harness] transcript edited (${ev.notice.before} → ${ev.notice.after} msgs)\n`,
                );
                break;
              case "transcript_reverted":
                process.stderr.write(
                  `[harness] transcript edit reverted: ${ev.notice.error instanceof Error ? ev.notice.error.message : String(ev.notice.error)}\n`,
                );
                break;
            }
            break;
          case "reasoning_delta":
            if (!inReasoning) {
              inReasoning = true;
              process.stderr.write("[thinking] ");
            }
            process.stderr.write(ev.text);
            break;
          case "text_delta":
            if (inReasoning) {
              inReasoning = false;
              process.stderr.write("\n");
            }
            wroteText = true;
            process.stdout.write(ev.text);
            break;
          case "tool_start":
            process.stderr.write(`\n${formatToolCall(ev.call).label}\n`);
            break;
          case "tool_output":
            process.stderr.write(ev.text);
            break;
          case "tool_done":
            if (ev.denied) {
              process.stderr.write(
                `\n${formatToolCall(ev.call).label}\n[${ev.call.name} denied] ${ev.output}\n`,
              );
            } else {
              process.stderr.write(
                `[${ev.call.name} ${ev.ok ? "ok" : "error"} · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
              );
            }
            break;
          case "approval_needed":
            pending = ev.call;
            break;
          case "turn_end":
            if (inReasoning) {
              inReasoning = false;
              process.stderr.write("\n");
            }
            if (wroteText) {
              process.stdout.write("\n");
              wroteText = false;
            }
            process.stderr.write(`${defaultLine(runner.snapshot().stats)}\n`);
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
      process.stderr.write("[harness] aborted.\n");
      return exitSignal ? signalExitCode(exitSignal) : 130;
    }
    process.stderr.write(`[harness] transcript: ${sessionFile}\n`);
    return 0;
  } catch (err) {
    if (ac.signal.aborted) {
      process.stderr.write("[harness] aborted.\n");
      return exitSignal ? signalExitCode(exitSignal) : 130;
    }
    process.stderr.write(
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
  loadDotEnvIfPresent();
  const args = parseCliArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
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

  const cwd = process.cwd();
  const xdgPaths = resolveXdgPaths();
  const modelsFile = args.modelsFile
    ? resolve(args.modelsFile)
    : xdgPaths.modelsFile;
  const { config, overlayError } = loadCatalogConfig(modelsFile);
  const { store: authStore, error: authError } = loadAuthStore(xdgPaths.authFile);
  const { settings, error: settingsError } = loadSettings(xdgPaths.settingsFile);
  const catalog = buildCatalog(config, defaultProtocols(), process.env, {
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

  const initialModel = args.model ?? process.env.FREEHAND_MODEL;

  const sessionFile = args.resumeFile
    ? resolve(args.resumeFile)
    : args.continueLast
      ? (latestSession(cwd, xdgPaths)?.file ?? newSessionFile(cwd, xdgPaths))
      : newSessionFile(cwd, xdgPaths);

  // Branch into RPC mode BEFORE touching `stdin` — RPC clients always spawn with a piped non-TTY stdin.
  if (args.mode === "rpc") {
    for (const w of configWarnings) {
      process.stderr.write(`[catalog] warning: ${w}\n`);
    }
    const { startRpc } = await import("./rpc.ts");
    const exitSignal = await startRpc(catalog, xdgPaths, {
      cwd,
      sessionFile,
      ...(initialModel !== undefined && { initialModel }),
      autoApprove: args.autoApprove,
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
    );
    process.exit(exitSignal ? signalExitCode(exitSignal) : 0);
  }

  if (!fullPrompt) {
    process.stderr.write(
      "Error: print mode requires a prompt argument or piped stdin.\n\n" + USAGE,
    );
    process.exit(1);
  }
  for (const w of configWarnings) {
    process.stderr.write(`[catalog] warning: ${w}\n`);
  }

  process.exit(
    await runPrint(
      cwd,
      catalog,
      sessionFile,
      fullPrompt,
      initialModel,
      args.autoApprove,
    ),
  );
}
