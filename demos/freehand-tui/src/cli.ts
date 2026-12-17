// CLI entry point for `freehand-tui`:
// - `freehand acp` / `--acp` starts the ACP v1 stdio server (`src/acp.ts`, zero TUI imports)
// - Interactive TTY mode lazily launches `startTui(...)` (`src/tui.ts`)
// - `-p` / `--print` (or piped stdin) drives the shared imperative `runTurn()` runner

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createBashPolicy } from "./approval.ts";
import { BASH_TOOL_SPEC, commandOf } from "./bash.ts";
import {
  buildCatalog,
  defaultProtocols,
  loadCatalogConfig,
} from "./catalog.ts";
import { createMeter } from "./meter.ts";
import { freehandSystem } from "./prompt.ts";
import { runTurn } from "./runner.ts";
import { freehandSession } from "./session.ts";
import {
  latestSession,
  newSessionFile,
  resolveXdgPaths,
} from "./store.ts";

export type CliArgs = {
  acp: boolean;
  print: boolean;
  model?: string;
  continueLast: boolean;
  resumeFile?: string;
  yolo: boolean;
  modelsFile?: string;
  help: boolean;
  prompt: string;
};

export function parseCliArgs(argv: readonly string[]): CliArgs {
  let acp = false;
  let print = false;
  let model: string | undefined;
  let continueLast = false;
  let resumeFile: string | undefined;
  let yolo = false;
  let modelsFile: string | undefined;
  let help = false;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--acp" || (arg === "acp" && !print && rest.length === 0)) {
      acp = true;
    } else if (arg === "-p" || arg === "--print") {
      print = true;
    } else if ((arg === "-m" || arg === "--model") && i + 1 < argv.length) {
      model = argv[++i];
    } else if (arg === "-c" || arg === "--continue") {
      continueLast = true;
    } else if (arg === "--resume" && i + 1 < argv.length) {
      resumeFile = argv[++i];
    } else if (arg === "--yolo") {
      yolo = true;
    } else if (arg === "--models-file" && i + 1 < argv.length) {
      modelsFile = argv[++i];
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    } else {
      rest.push(arg);
    }
  }
  return {
    acp,
    print,
    ...(model !== undefined && { model }),
    continueLast,
    ...(resumeFile !== undefined && { resumeFile }),
    yolo,
    ...(modelsFile !== undefined && { modelsFile }),
    help,
    prompt: rest.join(" ").trim(),
  };
}

const USAGE = `Usage: freehand [acp | options] [prompt]

Modes:
  acp, --acp                 Run as an ACP (Agent Client Protocol) v1 server over stdio
  -p, --print                Headless single-shot print mode (also auto-enabled on piped stdin)

Options:
  -m, --model <ref>          Model ref (<provider>[/<model>[:variant]]), e.g. openai/gpt-6-astra:high
  -c, --continue             Resume the most recent session for the current directory
      --resume <path>        Resume a specific transcript.json file
      --yolo                 Auto-approve all bash commands without prompting
      --models-file <path>   Override models.json path (default: ~/.config/freehand/models.json)
  -h, --help                 Show this help message
`;

const loadDotEnvIfPresent = () => {
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(import.meta.dirname, "../../../.env"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      process.loadEnvFile(file);
    } catch {
      // ignore malformed .env
    }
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

if (import.meta.main) {
  loadDotEnvIfPresent();
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const cwd = process.cwd();
  const xdgPaths = resolveXdgPaths();
  const modelsFile = args.modelsFile
    ? resolve(args.modelsFile)
    : xdgPaths.modelsFile;
  const { config, overlayError } = loadCatalogConfig(modelsFile);
  const catalog = buildCatalog(config, defaultProtocols(), process.env);

  const initialModel = args.model ?? process.env.FREEHAND_MODEL;

  // Branch into ACP mode BEFORE touching `stdin` — ACP clients always spawn with a piped non-TTY stdin.
  if (args.acp) {
    if (overlayError) {
      process.stderr.write(
        `[catalog] warning: failed loading ${modelsFile}: ${overlayError}\n`,
      );
    }
    const { startAcp } = await import("./acp.ts");
    await startAcp(catalog, xdgPaths, {
      defaultCwd: cwd,
      ...(initialModel !== undefined && { defaultModel: initialModel }),
      defaultYolo: args.yolo,
    });
    process.exit(0);
  }

  const sessionFile = args.resumeFile
    ? resolve(args.resumeFile)
    : args.continueLast
      ? (latestSession(cwd, xdgPaths)?.file ?? newSessionFile(cwd, xdgPaths))
      : newSessionFile(cwd, xdgPaths);

  const piped = readPipedStdin();
  const fullPrompt = [piped, args.prompt].filter(Boolean).join("\n\n");
  const headless = args.print || !process.stdin.isTTY;

  if (!headless) {
    const notices = overlayError
      ? [`Warning: failed loading ${modelsFile}: ${overlayError}`]
      : [];
    const { startTui } = await import("./tui.ts");
    await startTui(
      cwd,
      catalog,
      xdgPaths,
      sessionFile,
      initialModel,
      args.yolo,
      fullPrompt || undefined,
      notices,
    );
    process.exit(0);
  }

  if (!fullPrompt) {
    process.stderr.write(
      "Error: print mode requires a prompt argument or piped stdin.\n\n" + USAGE,
    );
    process.exit(1);
  }
  if (overlayError) {
    process.stderr.write(
      `[catalog] warning: failed loading ${modelsFile}: ${overlayError}\n`,
    );
  }

  // Headless -p mode: thin adapter over the shared imperative `runTurn()` runner.
  const entry = catalog.resolve(initialModel);
  const meter = createMeter(entry.price);
  const system = freehandSystem(sessionFile, cwd);
  const policy = createBashPolicy(args.yolo);
  const session = freehandSession(sessionFile, {
    check: () => entry.makeCheck?.(system, [BASH_TOOL_SPEC]),
    footer: meter.line,
    onEdit: (b, a) =>
      process.stderr.write(`[harness] transcript edited (${b} → ${a} msgs)\n`),
    onRevert: (e) =>
      process.stderr.write(
        `[harness] transcript edit reverted: ${e instanceof Error ? e.message : String(e)}\n`,
      ),
  });

  const ac = new AbortController();
  process.once("SIGINT", () => {
    process.stderr.write("\n[harness] interrupting…\n");
    ac.abort();
  });

  process.stderr.write(`[harness] model: ${entry.id}\n`);
  let inReasoning = false;
  let wroteText = false;

  try {
    await runTurn({
      prompt: fullPrompt,
      getModel: () => entry.model,
      session,
      system,
      cwd,
      meter,
      policy,
      askUser: async () => ({
        kind: "deny",
        reason:
          "headless print mode; pass --yolo to auto-approve mutating bash commands",
      }),
      signal: ac.signal,
      onEvent: (ev) => {
        switch (ev.type) {
          case "turn_start":
            process.stderr.write(`\n[turn ${ev.turn} · waiting…]\n`);
            break;
          case "retry_transient":
            process.stderr.write(
              `[harness] transient error, retrying (${ev.attempt}/${ev.max})…\n`,
            );
            break;
          case "retry_empty":
            process.stderr.write(
              `[harness] empty reply, retrying (${ev.attempt}/${ev.max})…\n`,
            );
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
            process.stderr.write(`\n$ ${commandOf(ev.call)}\n`);
            break;
          case "tool_output":
            process.stderr.write(ev.text);
            break;
          case "tool_end":
            if (!ev.denied) {
              process.stderr.write(
                `[bash ${ev.result?.error ? "error" : "ok"} · ${(ev.elapsedMs / 1000).toFixed(1)}s]\n`,
              );
            }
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
            process.stderr.write(`${meter.line()}\n`);
            break;
          case "tool_pending":
            break;
        }
      },
    });
    process.stderr.write(`[harness] transcript: ${sessionFile}\n`);
  } catch (err) {
    if (ac.signal.aborted) {
      process.stderr.write("[harness] aborted.\n");
      process.exit(130);
    }
    process.stderr.write(
      `[harness] error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}
