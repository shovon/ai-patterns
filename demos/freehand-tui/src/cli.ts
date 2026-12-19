// CLI entry point for `freehand-tui`:
// - `freehand acp` / `--acp` starts the ACP v1 stdio server (`src/acp.ts`, zero TUI imports)
// - Interactive TTY mode lazily launches `startTui(...)` (`src/tui.ts`)
// - `-p` / `--print` (or piped stdin) composes `agentWith()` directly as a canonical `Provider`

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isEnd,
  isReasoning,
  isText,
  isToolCall,
  textPart,
  user,
} from "@ai-patterns/conversation";
import { agentWith, type Answer } from "@ai-patterns/agent-loop";
import {
  createBashPolicy,
  strictSequential,
  withApproval,
} from "./approval.ts";
import { BASH_TOOL_SPEC, bashIn, commandOf } from "./bash.ts";
import {
  buildCatalog,
  defaultProtocols,
  loadCatalogConfig,
} from "./catalog.ts";
import {
  capped,
  pipe,
  resilient,
  withPromptGuard,
} from "./decorators.ts";
import { createCallProcesses } from "./handles.ts";
import { createMeter } from "./meter.ts";
import { createNoticeChannel } from "./notices.ts";
import { freehandSystem } from "./prompt.ts";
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

  // ── Flat headless composition root (~10 lines, zero options-bag factory) ──
  const entry = catalog.resolve(initialModel);
  const processes = createCallProcesses();
  const notices = createNoticeChannel();
  const meter = createMeter(entry.price);
  const system = freehandSystem(sessionFile, cwd);
  const tools = [bashIn(cwd, processes)];
  const policy = createBashPolicy(args.yolo);
  const session = freehandSession(sessionFile, {
    check: () => entry.makeCheck?.(system, [BASH_TOOL_SPEC]),
    footer: meter.line,
    notices,
  });

  const model = resilient(entry.model, session, meter, notices);
  const dispatch = args.yolo
    ? (answer: Answer) => strictSequential(answer, processes)
    : withApproval(policy, processes);
  const agent = pipe(
    agentWith(model, tools, session, dispatch),
    capped(meter),
    withPromptGuard(session),
  );

  const unsubNotices = notices.subscribe((n) => {
    switch (n.type) {
      case "turn_start":
        process.stderr.write(`\n[turn ${n.turn} · waiting…]\n`);
        break;
      case "retry_transient":
        process.stderr.write(
          `[harness] transient error, retrying (${n.attempt}/${n.max})…\n`,
        );
        break;
      case "retry_empty":
        process.stderr.write(
          `[harness] empty reply, retrying (${n.attempt}/${n.max})…\n`,
        );
        break;
      case "transcript_edited":
        process.stderr.write(
          `[harness] transcript edited (${n.before} → ${n.after} msgs)\n`,
        );
        break;
      case "transcript_reverted":
        process.stderr.write(
          `[harness] transcript edit reverted: ${n.error instanceof Error ? n.error.message : String(n.error)}\n`,
        );
        break;
    }
  });

  const ac = new AbortController();
  process.once("SIGINT", () => {
    process.stderr.write("\n[harness] interrupting…\n");
    ac.abort();
  });

  process.stderr.write(`[harness] model: ${entry.id}\n`);
  const activeUnsubs = new Set<() => void>();
  let inReasoning = false;
  let wroteText = false;

  try {
    const messages = [...(await session.messages()), user(textPart(fullPrompt))];
    for await (const chunk of agent({ system, messages, signal: ac.signal })) {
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
      } else if (isToolCall(chunk)) {
        // Latch onto the process handle for this call.id
        const handle = processes.of(chunk.id);
        let announcedStart = false;
        let finished = false;
        let unsub: (() => void) | undefined;
        unsub = handle.subscribe((snap, delta) => {
          if (snap.status === "awaiting_approval") {
            handle.respond({
              kind: "deny",
              reason:
                "headless print mode; pass --yolo to auto-approve mutating bash commands",
            });
          } else if (snap.status === "running" && !announcedStart) {
            announcedStart = true;
            process.stderr.write(`\n$ ${commandOf(snap.call)}\n`);
          }
          if (delta) {
            process.stderr.write(delta.text);
          }
          if (snap.status === "done" || snap.status === "cancelled") {
            finished = true;
            if (snap.status === "done") {
              if (snap.denied) {
                process.stderr.write(
                  `\n$ ${commandOf(snap.call) || snap.call.name}\n[bash denied] ${snap.output}\n`,
                );
              } else {
                process.stderr.write(
                  `[bash ${snap.ok ? "ok" : "error"} · ${(snap.elapsedMs / 1000).toFixed(1)}s]\n`,
                );
              }
            }
            if (unsub) {
              unsub();
              activeUnsubs.delete(unsub);
            }
            processes.delete(chunk.id);
          }
        });
        if (finished) {
          unsub();
        } else {
          activeUnsubs.add(unsub);
        }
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
  } finally {
    for (const unsub of activeUnsubs) unsub();
    activeUnsubs.clear();
    unsubNotices();
    processes.clear();
  }
}
