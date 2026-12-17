// CLI entry point for `freehand-tui`:
// - `freehand acp` / `--acp` starts the ACP v1 stdio server (`src/acp.ts`, zero TUI imports)
// - Interactive TTY mode lazily launches `startTui(...)` (`src/tui.ts`)
// - `-p` / `--print` (or piped stdin) composes the Freehand `Provider` directly in ~15 flat lines
//   and streams `for await (const chunk of agent(...))` with zero options-bag controller.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isEnd,
  isReasoning,
  isText,
  textPart,
  user,
} from "@ai-patterns/conversation";
import { agentWith } from "@ai-patterns/agent-loop";
import {
  createBashPolicy,
  strictSequential,
  withApproval,
  withToolLifecycle,
} from "./approval.ts";
import { bashIn, commandOf } from "./bash.ts";
import {
  buildCatalog,
  defaultProtocols,
  loadCatalogConfig,
} from "./catalog.ts";
import { retryEmpty, retryTransient, withTurnNotice } from "./decorators.ts";
import { capped, createMeter } from "./meter.ts";
import { freehandSystem } from "./prompt.ts";
import { freehandSession, isRevertable, withRollback } from "./session.ts";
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

  // Headless -p composition root: stack only the combinators needed for a 1-hit print run.
  const entry = catalog.resolve(initialModel);
  const meter = createMeter(entry.price);
  const system = freehandSystem(sessionFile, cwd);
  const tools = [bashIn(cwd, ({ text }) => process.stderr.write(text))];
  const session = freehandSession(sessionFile, {
    check: () => entry.makeCheck?.(system, tools.map((t) => t.spec)),
    footer: meter.line,
    onEdit: (b, a) =>
      process.stderr.write(`[harness] transcript edited (${b} → ${a} msgs)\n`),
    onRevert: (e) =>
      process.stderr.write(
        `[harness] transcript edit reverted: ${e instanceof Error ? e.message : String(e)}\n`,
      ),
  });

  // In --yolo mode, omit `withApproval` altogether; otherwise fail-closed on mutating commands.
  const baseDispatch = args.yolo
    ? strictSequential
    : withApproval(strictSequential, createBashPolicy(false).policy, async () => ({
        kind: "deny",
        reason: "headless print mode; pass --yolo to auto-approve mutating bash commands",
      }));
  const dispatch = withToolLifecycle(
    baseDispatch,
    (call) => process.stderr.write(`\n$ ${commandOf(call)}\n`),
    (_call, res, ms) =>
      process.stderr.write(
        `[bash ${res?.error ? "error" : "ok"} · ${(ms / 1000).toFixed(1)}s]\n`,
      ),
  );

  const model = withTurnNotice(
    withRollback(
      retryEmpty(
        retryTransient(meter.counting(entry.model), 2, 1000, (n, max) =>
          process.stderr.write(`[harness] transient error, retrying (${n}/${max})…\n`),
        ),
        2,
        (n, max) =>
          process.stderr.write(`[harness] empty reply, retrying (${n}/${max})…\n`),
      ),
      session.accept,
      (err) => (isRevertable(err) ? session.rollback(err) : undefined),
    ),
    (turn) => process.stderr.write(`\n[turn ${turn} · waiting…]\n`),
  );

  const agent = capped(agentWith(model, tools, session, dispatch), () => {
    const s = meter.stats();
    if (s.turn >= 40) throw new Error("maxTurns (40) reached");
    if (s.dollars >= 20) throw new Error("maxDollars ($20) reached");
  });

  const ac = new AbortController();
  process.once("SIGINT", () => {
    process.stderr.write("\n[harness] interrupting…\n");
    ac.abort();
  });

  process.stderr.write(`[harness] model: ${entry.id}\n`);
  const history = [...(await session.messages()), user(textPart(fullPrompt))];
  let inReasoning = false;
  let wroteText = false;

  try {
    for await (const chunk of agent({ system, messages: history, signal: ac.signal })) {
      if (isReasoning(chunk)) {
        if (!inReasoning) {
          inReasoning = true;
          process.stderr.write("[thinking] ");
        }
        process.stderr.write(chunk.text);
      } else if (isText(chunk)) {
        if (inReasoning) {
          inReasoning = false;
          process.stderr.write("\n");
        }
        wroteText = true;
        process.stdout.write(chunk.text);
      } else if (isEnd(chunk)) {
        if (inReasoning) {
          inReasoning = false;
          process.stderr.write("\n");
        }
        if (wroteText) {
          process.stdout.write("\n");
          wroteText = false;
        }
        process.stderr.write(`${meter.line()}\n`);
      }
    }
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
