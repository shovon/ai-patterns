// Interactive `@earendil-works/pi-tui` frontend.
// Pure presentation + UX shell over a per-conversation `(DiskSession, Runner)`
// dyad (`Frontend --> Runner --> Session`) and side-by-side `Catalog` / `Store` helpers.

import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import chalk from "chalk";
import {
  CombinedAutocompleteProvider,
  Container,
  Editor,
  Loader,
  Markdown,
  ProcessTerminal,
  Spacer,
  Text,
  TuiMainScreen,
  matchesKey,
  type Component,
  type SelectItem,
  type SlashCommand,
  type Terminal,
} from "@earendil-works/pi-tui";
import {
  isReasoning,
  isText,
  isToolCall,
  type AnyMessage,
  type TextPart,
  type ToolCall,
  type ToolResult,
} from "@ai-patterns/conversation";
import {
  MissingCredentialError,
  type ModelEntry,
  type ProviderListItem,
  type ResolvedCatalog,
} from "@ai-patterns/catalog";
import type { ApprovalReply } from "./approval.ts";
import {
  createRunner,
  type Runner,
  type RunnerEvent,
  type RunnerTools,
} from "./runner.ts";
import { diskSession, isInjectedFooterPart } from "./session.ts";
import {
  appendPromptHistory,
  listSessions,
  loadPromptHistory,
  newSessionFile,
  removeAuthEntry,
  saveSettings,
  setAuthApiKey,
  type XdgPaths,
} from "./store.ts";
import {
  resolvePresentation,
  type HarnessTool,
  type ToolAssessment,
} from "./tools.ts";
import {
  SearchablePicker,
  StatusBar,
  ThinkingBlock,
  ToolCard,
  createApiKeyWidget,
  createApprovalWidget,
  createPickerWidget,
  editorTheme,
  markdownTheme,
  type SearchablePickerItem,
  type StatusSnapshot,
} from "./tui-components.ts";

const detectGitBranch = (cwd: string): string | undefined => {
  try {
    const out = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1500,
    })
      .toString("utf8")
      .trim();
    return out || undefined;
  } catch {
    return undefined;
  }
};

const SLASH_COMMANDS: SlashCommand[] = [
  { name: "model", description: "Switch model or set up an API key (/model [ref], Ctrl+L)" },
  { name: "login", description: "Save a provider API key to auth.json (/login [provider])" },
  { name: "logout", description: "Remove a saved provider API key (/logout [provider])" },
  { name: "resume", description: "Resume a previous session for this folder" },
  { name: "new", description: "Start a fresh session" },
  { name: "auto-approve", description: "Toggle auto-approve mode for mutating tools (alias: /yolo)" },
  { name: "yolo", description: "Alias for /auto-approve" },
  { name: "help", description: "Show commands and keybindings" },
  { name: "quit", description: "Exit aip TUI" },
];

export type StartTuiOptions = {
  readonly tools?: RunnerTools;
  readonly createSessionFile?: () => string;
  readonly system?: string;
  readonly appendSystem?: string;
  readonly postTurnCmd?: string;
  readonly postTurnTimeoutMs?: number;
  readonly maxTurns?: number;
  readonly maxDollars?: number;
  readonly env?: NodeJS.ProcessEnv;
};

export const extractToolResultOutput = (result: ToolResult): string => {
  const parts = result.content.filter(
    (part): part is TextPart => isText(part) && !isInjectedFooterPart(part),
  );
  return parts.map((p) => p.text).join("\n").trim();
};

export async function startTui(
  cwd: string,
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  sessionFile: string,
  initialModel?: string,
  initialAutoApprove = false,
  initialPrompt?: string,
  startupNotices: readonly string[] = [],
  terminal: Terminal = new ProcessTerminal(),
  options: StartTuiOptions = {},
): Promise<NodeJS.Signals | undefined> {
  const tui = new TuiMainScreen(terminal);

  const historyContainer = new Container();
  const liveTurnContainer = new Container();
  const statusLoaderSlot = new Container();
  const queueSlot = new Container();
  const inputSlot = new Container();

  const editor = new Editor(tui, editorTheme, { paddingX: 1 });
  editor.setAutocompleteProvider(
    new CombinedAutocompleteProvider(SLASH_COMMANDS, cwd),
  );
  for (const entry of loadPromptHistory(xdgPaths.historyFile)) {
    editor.addToHistory(entry);
  }
  inputSlot.addChild(editor);

  let activeModal: { cancel: () => void } | undefined;
  let lastCtrlCAt = 0;
  let shuttingDown = false;

  let renderTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRender = (immediate = false) => {
    if (shuttingDown) return;
    if (immediate) {
      if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = undefined;
      }
      tui.requestRender();
      return;
    }
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = undefined;
      tui.requestRender();
    }, 40);
  };

  const restoreEditor = () => {
    if (shuttingDown) return;
    activeModal = undefined;
    inputSlot.clear();
    inputSlot.addChild(editor);
    tui.setFocus(editor);
    scheduleRender(true);
  };

  // ── Per-conversation dyad (Session + Runner) & TUI-local prompt queue ────
  const bootNotices: string[] = [...startupNotices];
  let activeEntry: ModelEntry | undefined;
  if (initialModel !== undefined) {
    try {
      activeEntry = catalog.resolve(initialModel);
    } catch (err) {
      if (err instanceof MissingCredentialError) {
        const varHint = err.envVar ? ` ($${err.envVar})` : "";
        bootNotices.push(
          `Model "${initialModel}" needs an API key${varHint}. Run /model (or Ctrl+L) to configure it.`,
        );
      } else {
        bootNotices.push(
          `Warning: ${err instanceof Error ? err.message : String(err)}`,
        );
        const fallback = catalog.pickAvailableDefault();
        if (fallback) activeEntry = catalog.resolve(fallback);
      }
    }
  } else {
    const ready = catalog.pickAvailableDefault();
    if (ready) activeEntry = catalog.resolve(ready);
  }

  let activeFile = sessionFile;

  const openRunner = (file: string, autoApprove: boolean): Runner =>
    createRunner({
      cwd,
      session: diskSession(file),
      ...(options.tools !== undefined && { tools: options.tools }),
      ...(activeEntry !== undefined && { model: activeEntry }),
      ...(options.system !== undefined && { system: options.system }),
      ...(options.appendSystem !== undefined && {
        appendSystem: options.appendSystem,
      }),
      ...(options.postTurnCmd !== undefined && {
        postTurnCmd: options.postTurnCmd,
      }),
      ...(options.postTurnTimeoutMs !== undefined && {
        postTurnTimeoutMs: options.postTurnTimeoutMs,
      }),
      autoApprove,
      ...(options.maxTurns !== undefined && { maxTurns: options.maxTurns }),
      ...(options.maxDollars !== undefined && {
        maxDollars: options.maxDollars,
      }),
      ...(options.env !== undefined && { env: options.env }),
    });

  let runner: Runner = openRunner(activeFile, initialAutoApprove);

  const queued: string[] = [];
  let activeAc: AbortController | undefined;
  let activeRunPromise: Promise<void> | undefined;
  let activePromptText: string | undefined;
  let activeBeforeLen = 0;
  let pendingApproval: ToolCall | undefined;

  const isBusy = () => activeAc !== undefined || pendingApproval !== undefined;

  let currentThinking: ThinkingBlock | undefined;
  let currentMarkdown: Markdown | undefined;
  let currentText = "";
  let currentCard: ToolCard | undefined;
  let currentCardStreamed = "";
  let currentCardHasStdout = false;
  let toolsExpanded = false;
  let thinkingExpanded = false;
  const toolCards: ToolCard[] = [];
  const thinkingBlocks: ThinkingBlock[] = [];
  const registerToolCard = (card: ToolCard): ToolCard => {
    card.setExpanded(toolsExpanded);
    toolCards.push(card);
    return card;
  };
  const registerThinkingBlock = (tb: ThinkingBlock): ThinkingBlock => {
    tb.setExpanded(thinkingExpanded);
    thinkingBlocks.push(tb);
    return tb;
  };

  let loader: Loader | undefined;
  let loaderStartedAt = 0;
  let loaderBaseLabel = "";
  let loaderClock: ReturnType<typeof setInterval> | undefined;

  const showLoader = (label: string) => {
    if (shuttingDown) return;
    loaderBaseLabel = label;
    if (!loader) {
      loaderStartedAt = Date.now();
      loader = new Loader(
        tui,
        (s) => chalk.cyan(s),
        (s) => chalk.dim(s),
        label,
      );
      statusLoaderSlot.clear();
      statusLoaderSlot.addChild(loader);
      loader.start();
      loaderClock = setInterval(() => {
        if (!loader) return;
        const sec = ((Date.now() - loaderStartedAt) / 1000).toFixed(1);
        loader.setMessage(`${loaderBaseLabel} (${sec}s)`);
      }, 250);
    } else {
      const sec = ((Date.now() - loaderStartedAt) / 1000).toFixed(1);
      loader.setMessage(`${label} (${sec}s)`);
    }
    scheduleRender(true);
  };

  const hideLoader = () => {
    if (loaderClock) {
      clearInterval(loaderClock);
      loaderClock = undefined;
    }
    if (loader) {
      loader.stop();
      loader = undefined;
      statusLoaderSlot.clear();
      scheduleRender(true);
    }
  };

  const appendNotice = (text: string) => {
    historyContainer.addChild(new Text(text, 1, 0));
    scheduleRender(true);
  };

  const flushLiveTurnToHistory = () => {
    for (const child of liveTurnContainer.children) {
      historyContainer.addChild(child);
    }
    liveTurnContainer.clear();
    currentThinking = undefined;
    currentMarkdown = undefined;
    currentText = "";
    currentCard = undefined;
    scheduleRender(true);
  };

  const snapshot = (): StatusSnapshot => {
    const snap = runner.snapshot();
    return {
      ...(snap.modelId !== undefined && { modelId: snap.modelId }),
      ...(snap.contextWindow !== undefined && {
        contextWindow: snap.contextWindow,
      }),
      stats: snap.stats,
      autoApprove: snap.autoApprove,
      queuedCount: queued.length,
      busy: isBusy(),
    };
  };

  const statusBar = new StatusBar(
    snapshot(),
    basename(cwd) || cwd,
    detectGitBranch(cwd),
  );
  const refreshStatus = () => {
    statusBar.update(snapshot());
  };

  const renderQueueSlot = () => {
    queueSlot.clear();
    if (queued.length > 0) {
      const preview = queued[0]!.replace(/\s+/g, " ").slice(0, 60);
      queueSlot.addChild(
        new Text(
          chalk.magenta(
            `Queued (${queued.length}): ${preview}${queued[0]!.length > 60 ? "…" : ""}`,
          ),
          1,
          0,
        ),
      );
    }
    refreshStatus();
    scheduleRender(true);
  };

  tui.addChild(historyContainer);
  tui.addChild(liveTurnContainer);
  tui.addChild(statusLoaderSlot);
  tui.addChild(queueSlot);
  tui.addChild(inputSlot);
  tui.addChild(statusBar);

  const renderSavedTranscript = (messages: readonly AnyMessage[]) => {
    historyContainer.clear();
    liveTurnContainer.clear();
    toolCards.length = 0;
    thinkingBlocks.length = 0;
    currentThinking = undefined;
    currentMarkdown = undefined;
    currentText = "";
    currentCard = undefined;
    const modelLabel = activeEntry
      ? chalk.white(activeEntry.id)
      : chalk.yellow("no model configured");
    historyContainer.addChild(
      new Text(
        `${chalk.cyan.bold("aip")} ${chalk.dim("·")} ${modelLabel} ${chalk.dim("·")} ${chalk.dim(activeFile)}\n` +
          chalk.dim(
            "Built on @ai-patterns/* · https://shovon.github.io/ai-patterns/",
          ),
        1,
        0,
      ),
    );
    historyContainer.addChild(new Spacer(1));
    if (!activeEntry) {
      historyContainer.addChild(
        new Text(
          `${chalk.yellow.bold("No model configured yet.")} Run ${chalk.cyan("/model")} (or press ${chalk.cyan("Ctrl+L")}) to pick a model and enter an API key.\n` +
            chalk.dim(
              `Keys are saved to ${xdgPaths.authFile} (mode 0600), or you can export provider env vars.`,
            ),
          1,
          0,
        ),
      );
      historyContainer.addChild(new Spacer(1));
    }
    for (const n of bootNotices) {
      historyContainer.addChild(new Text(chalk.yellow(n), 1, 0));
    }
    const toolResultsById = new Map<string, ToolResult>();
    for (const msg of messages) {
      if (msg.from === "tool") {
        for (const res of msg.content) {
          toolResultsById.set(res.id, res);
        }
      }
    }
    for (const msg of messages) {
      if (msg.from === "user") {
        const txt = msg.content
          .filter(isText)
          .map((p) => p.text)
          .join("");
        if (txt) {
          historyContainer.addChild(
            new Text(`${chalk.bold.cyan("›")} ${chalk.white(txt)}`, 1, 0),
          );
        }
      } else if (msg.from === "model") {
        const thought = msg.content
          .filter(isReasoning)
          .map((p) => p.text)
          .join("");
        if (thought) {
          const tb = registerThinkingBlock(new ThinkingBlock());
          tb.append(thought);
          historyContainer.addChild(tb);
        }
        const txt = msg.content
          .filter(isText)
          .map((p) => p.text)
          .join("");
        if (txt) {
          historyContainer.addChild(new Markdown(txt, 1, 0, markdownTheme));
        }
        for (const c of msg.content.filter(isToolCall)) {
          const result = toolResultsById.get(c.id);
          if (!result) continue;
          const assessment = runner.describeCall(c);
          const fmt = resolvePresentation(c, assessment);
          const card = new ToolCard(
            c.id,
            fmt.detail,
            fmt.prefix,
            assessment.concern,
          );
          const output = extractToolResultOutput(result);
          if (
            result.error &&
            /^(?:user denied command|blocked by policy)/i.test(output)
          ) {
            card.deny(output);
          } else {
            if (output && output !== "(no output)") {
              card.append(output);
            }
            card.finish(!result.error);
          }
          historyContainer.addChild(registerToolCard(card));
        }
      }
    }
    scheduleRender(true);
  };

  renderSavedTranscript(await runner.messages());

  // ── Single-stream RunnerEvent consumer & stop-and-resume approval modal ──
  const openApprovalModal = (call: ToolCall, assessment?: ToolAssessment) => {
    hideLoader();
    pendingApproval = call;
    refreshStatus();

    let settled = false;
    const decide = (reply: ApprovalReply) => {
      if (settled) return;
      settled = true;
      pendingApproval = undefined;
      restoreEditor();
      if (shuttingDown) return;
      startStream((signal) => runner.resume(call.id, reply, signal));
    };

    const resolvedAssessment = assessment ?? runner.describeCall(call);
    const fmt = resolvePresentation(call, resolvedAssessment);
    const isDanger = resolvedAssessment.concern?.level === "danger";
    const { root, initialFocus } = createApprovalWidget(
      fmt.label,
      decide,
      (target: Component) => {
        tui.setFocus(target);
        scheduleRender(true);
      },
      {
        heading: isDanger
          ? `High-risk ${call.name} call — allow?`
          : `Allow ${call.name}?`,
        assessment: resolvedAssessment,
      },
    );
    activeModal = { cancel: () => decide({ kind: "deny" }) };
    inputSlot.clear();
    inputSlot.addChild(root);
    tui.setFocus(initialFocus);
    scheduleRender(true);
  };

  const applyEvent = (ev: RunnerEvent) => {
    refreshStatus();
    switch (ev.type) {
      case "turn_start":
        showLoader(`Waiting (turn ${ev.turn})…`);
        break;
      case "notice":
        switch (ev.notice.type) {
          case "retry_transient": {
            const why =
              ev.notice.error instanceof Error
                ? ev.notice.error.message
                : String(ev.notice.error);
            appendNotice(
              chalk.yellow(
                `[harness] transient error (${why.slice(0, 100)}), retrying (${ev.notice.attempt}/${ev.notice.max})…`,
              ),
            );
            break;
          }
          case "retry_empty":
            currentThinking = undefined;
            appendNotice(
              chalk.yellow(
                `[harness] empty reply, retrying (${ev.notice.attempt}/${ev.notice.max})…`,
              ),
            );
            break;
          case "transcript_edited":
            appendNotice(
              chalk.dim(
                `[harness] transcript edited on disk (${ev.notice.before} → ${ev.notice.after} messages)`,
              ),
            );
            break;
          case "transcript_reverted": {
            const why =
              ev.notice.error instanceof Error
                ? ev.notice.error.message
                : String(ev.notice.error);
            appendNotice(
              chalk.yellow(
                `[harness] transcript edit reverted: ${why.slice(0, 160)}`,
              ),
            );
            break;
          }
          case "post_turn_error":
            appendNotice(chalk.yellow(`[harness] ${ev.notice.message}`));
            break;
        }
        break;
      case "reasoning_delta":
        showLoader("Thinking…");
        if (!currentThinking) {
          currentThinking = registerThinkingBlock(new ThinkingBlock());
          liveTurnContainer.addChild(currentThinking);
        }
        currentThinking.append(ev.text);
        scheduleRender();
        break;
      case "text_delta":
        hideLoader();
        if (!currentMarkdown) {
          currentText = ev.text;
          currentMarkdown = new Markdown(currentText, 1, 0, markdownTheme);
          liveTurnContainer.addChild(currentMarkdown);
        } else {
          currentText += ev.text;
          currentMarkdown.setText(currentText);
        }
        scheduleRender();
        break;
      case "tool_start": {
        const assessment = ev.assessment ?? runner.describeCall(ev.call);
        const fmt = resolvePresentation(ev.call, assessment);
        currentCard = registerToolCard(
          new ToolCard(
            ev.call.id,
            fmt.detail,
            fmt.prefix,
            assessment.concern,
          ),
        );
        currentCardStreamed = "";
        currentCardHasStdout = false;
        liveTurnContainer.addChild(currentCard);
        showLoader(`Running: ${fmt.label.split("\n")[0]?.slice(0, 48) ?? ""}`);
        break;
      }
      case "tool_output":
        if (currentCard) {
          currentCardStreamed += ev.text;
          if (ev.stream === "stdout") currentCardHasStdout = true;
          currentCard.append(ev.text);
          scheduleRender();
        }
        break;
      case "tool_done":
        if (ev.denied) {
          if (!currentCard) {
            const assessment = runner.describeCall(ev.call);
            const fmt = resolvePresentation(ev.call, assessment);
            currentCard = registerToolCard(
              new ToolCard(
                ev.call.id,
                fmt.detail,
                fmt.prefix,
                assessment.concern,
              ),
            );
            liveTurnContainer.addChild(currentCard);
          }
          currentCard.deny(ev.output);
          currentCard = undefined;
          currentCardStreamed = "";
          currentCardHasStdout = false;
          scheduleRender(true);
        } else {
          const hadCard = currentCard !== undefined;
          if (!currentCard) {
            const assessment = runner.describeCall(ev.call);
            const fmt = resolvePresentation(ev.call, assessment);
            currentCard = registerToolCard(
              new ToolCard(
                ev.call.id,
                fmt.detail,
                fmt.prefix,
                assessment.concern,
              ),
            );
            liveTurnContainer.addChild(currentCard);
          }
          if (ev.output && ev.output !== "(no output)") {
            const streamedTrimmed = currentCardStreamed.trim();
            if (!hadCard || streamedTrimmed.length === 0) {
              currentCard.append(ev.output);
            } else if (
              !currentCardHasStdout &&
              !ev.output.startsWith(streamedTrimmed)
            ) {
              currentCard.append(
                currentCardStreamed.endsWith("\n")
                  ? ev.output
                  : `\n${ev.output}`,
              );
            }
          }
          currentCard.finish(ev.ok, ev.elapsedMs);
          currentCard = undefined;
          currentCardStreamed = "";
          currentCardHasStdout = false;
          scheduleRender(true);
        }
        break;
      case "turn_end":
        flushLiveTurnToHistory();
        break;
      case "tool_call":
      case "approval_needed":
        break;
    }
  };

  const kickQueue = () => {
    if (shuttingDown || isBusy() || queued.length === 0) return;
    const nextPrompt = queued.shift()!;
    renderQueueSlot();
    void startPrompt(nextPrompt);
  };

  const startStream = (
    open: (signal: AbortSignal) => AsyncIterable<RunnerEvent>,
  ) => {
    const ac = new AbortController();
    activeAc = ac;
    refreshStatus();

    const p = (async () => {
      let pausedCall: ToolCall | undefined;
      let pausedAssessment: ToolAssessment | undefined;
      try {
        for await (const ev of open(ac.signal)) {
          if (shuttingDown) break;
          applyEvent(ev);
          if (ev.type === "approval_needed") {
            pausedCall = ev.call;
            pausedAssessment = ev.assessment;
          }
        }
        activeAc = undefined;
        hideLoader();
        flushLiveTurnToHistory();

        if (pausedCall && !shuttingDown) {
          openApprovalModal(pausedCall, pausedAssessment);
          return;
        }
        activePromptText = undefined;
        refreshStatus();
        kickQueue();
      } catch (err) {
        activeAc = undefined;
        hideLoader();
        if (currentCard) {
          currentCard.finish(false, 0);
          currentCard = undefined;
        }
        flushLiveTurnToHistory();

        if (!shuttingDown) {
          const rolledBack =
            (await runner.messages()).length <= activeBeforeLen;
          if (ac.signal.aborted) {
            appendNotice(chalk.yellow("[harness] cancelled."));
          } else {
            appendNotice(
              chalk.red(
                `[harness] error: ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
          if (rolledBack && activePromptText && !editor.getText().trim()) {
            editor.setText(activePromptText);
            scheduleRender(true);
          }
        }
        activePromptText = undefined;
        refreshStatus();
        if (!shuttingDown) kickQueue();
      }
    })();

    activeRunPromise = p.finally(() => {
      if (activeRunPromise === p) activeRunPromise = undefined;
    });
  };

  const startPrompt = async (prompt: string) => {
    activePromptText = prompt;
    activeBeforeLen = (await runner.messages()).length;
    historyContainer.addChild(new Spacer(1));
    historyContainer.addChild(
      new Text(`${chalk.bold.cyan("›")} ${chalk.white(prompt)}`, 1, 0),
    );
    scheduleRender(true);
    startStream((signal) => runner.run(prompt, signal));
  };

  const enqueuePrompt = (raw: string) => {
    const prompt = raw.trim();
    if (!prompt || shuttingDown) return;
    if (isBusy()) {
      queued.push(prompt);
      renderQueueSlot();
      return;
    }
    void startPrompt(prompt);
  };

  const cancelActive = (): string | undefined => {
    let restored: string | undefined;
    if (queued.length > 0) {
      restored = queued.splice(0, queued.length).join("\n\n");
      renderQueueSlot();
    }
    if (activeAc && !activeAc.signal.aborted) {
      const currentPrompt = activePromptText;
      activeAc.abort(new DOMException("Cancelled by user", "AbortError"));
      return restored ?? currentPrompt;
    }
    if (pendingApproval) {
      const currentPrompt = activePromptText;
      pendingApproval = undefined;
      restoreEditor();
      void runner.cancelPending().finally(() => {
        activePromptText = undefined;
        refreshStatus();
      });
      return restored ?? currentPrompt;
    }
    return restored;
  };

  // ── App-level actions (/model, /login, /logout, Shift+Tab, /resume, /new, /auto-approve) ──
  const activateModel = (ref: string, options: { persist?: boolean } = {}) => {
    activeEntry = catalog.resolve(ref);
    runner.setModel(activeEntry);
    if (options.persist) {
      try {
        saveSettings(xdgPaths.settingsFile, { defaultModel: activeEntry.id });
        catalog.setDefaultModel(activeEntry.id);
      } catch (err) {
        appendNotice(
          chalk.yellow(
            `[settings] failed saving default model: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    }
    refreshStatus();
    appendNotice(
      chalk.cyan(
        `[model] switched to ${activeEntry.id}${options.persist ? " (saved as default)" : ""}`,
      ),
    );
  };

  const switchSession = async (nextFile: string) => {
    if (isBusy() || queued.length > 0) {
      throw new Error("Cancel the active run before swapping sessions.");
    }
    activeFile = nextFile;
    runner = openRunner(nextFile, runner.snapshot().autoApprove);
    refreshStatus();
    renderSavedTranscript(await runner.messages());
    appendNotice(chalk.dim(`[session] ${nextFile}`));
    const existingPending = await runner.pendingApproval();
    if (existingPending && !shuttingDown) {
      openApprovalModal(existingPending);
    }
  };

  const describeProviderAuth = (p: ProviderListItem): string => {
    if (p.authSource === "env") {
      return p.hasStoredAuth
        ? `✓ $${p.envVar} (also saved in auth.json)`
        : `✓ $${p.envVar}`;
    }
    if (p.authSource === "auth") return "✓ saved in auth.json";
    if (p.authSource === "config") return "✓ configured";
    return p.missingEnv ? `missing $${p.missingEnv}` : "not configured";
  };

  const openApiKeyPrompt = (
    providerId: string,
    onSaved?: () => void,
  ) => {
    const prov = catalog.providers().find((p) => p.id === providerId);
    if (!prov) {
      appendNotice(chalk.red(`[auth] unknown provider "${providerId}".`));
      return;
    }
    const subtitle =
      prov.hasEnvAuth && prov.envVar
        ? `Saves to ${xdgPaths.authFile} (0600). Note: $${prov.envVar} is set in env and currently takes precedence.`
        : `Saves to ${xdgPaths.authFile} (0600)${prov.envVar ? ` · or export $${prov.envVar}` : ""}`;

    const { root, input } = createApiKeyWidget({
      title: `API key for ${prov.name} (${prov.id})`,
      subtitle,
      onSubmit: (apiKey) => {
        try {
          setAuthApiKey(xdgPaths.authFile, prov.id, apiKey);
          catalog.setAuth(prov.id, apiKey);
        } catch (err) {
          restoreEditor();
          appendNotice(
            chalk.red(
              `[auth] failed saving key: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
          return;
        }
        restoreEditor();
        const envNote =
          prov.hasEnvAuth && prov.envVar
            ? ` (note: $${prov.envVar} is set in your environment and takes precedence)`
            : "";
        appendNotice(
          chalk.green(`[auth] saved API key for ${prov.id}${envNote}`),
        );
        onSaved?.();
      },
      onCancel: restoreEditor,
    });
    activeModal = { cancel: restoreEditor };
    inputSlot.clear();
    inputSlot.addChild(root);
    tui.setFocus(input);
    scheduleRender(true);
  };

  const openModelPicker = () => {
    const models = catalog.list();
    const sorted = [...models].sort(
      (a, b) => Number(b.available) - Number(a.available),
    );
    const items: SearchablePickerItem[] = sorted.map((m) => {
      const isActive = activeEntry?.baseId === m.id;
      const badge =
        m.authSource === "env"
          ? chalk.green("✓ env")
          : m.authSource === "auth"
            ? chalk.green("✓ saved")
            : m.authSource === "config"
              ? chalk.green("✓ ready")
              : chalk.yellow(`needs $${m.missingEnv ?? "key"}`);
      const ctx = m.meta?.contextWindow
        ? `${Math.round(m.meta.contextWindow / 1000)}k ctx`
        : "";
      return {
        value: m.id,
        label: `${m.id}${isActive ? " (active)" : ""}`,
        description: [m.name, ctx, badge].filter(Boolean).join(" · "),
        searchText: `${m.id} ${m.name} ${m.providerName}`,
        penalty: m.available ? 0 : 100,
      };
    });

    const picker = new SearchablePicker(
      "Select model (type to filter · Enter to switch · Shift+Tab cycles effort)",
      items,
      (item) => {
        const chosen = models.find((m) => m.id === item.value);
        if (chosen && !chosen.available) {
          if (chosen.envVar && chosen.missingEnv === chosen.envVar) {
            openApiKeyPrompt(chosen.providerId, () => {
              try {
                activateModel(chosen.id, { persist: true });
              } catch (err) {
                appendNotice(
                  chalk.red(
                    `[model] ${err instanceof Error ? err.message : String(err)}`,
                  ),
                );
              }
            });
            return;
          }
          restoreEditor();
          appendNotice(
            chalk.red(
              `[model] Missing environment variable "${chosen.missingEnv ?? "unknown"}" for ${chosen.id}.`,
            ),
          );
          return;
        }
        restoreEditor();
        try {
          activateModel(item.value, { persist: true });
        } catch (err) {
          appendNotice(
            chalk.red(
              `[model] ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      },
      restoreEditor,
      {
        ...(activeEntry !== undefined && { initialValue: activeEntry.baseId }),
        emptyLabel: "No matching models",
      },
    );
    activeModal = { cancel: restoreEditor };
    inputSlot.clear();
    inputSlot.addChild(picker);
    tui.setFocus(picker);
    scheduleRender(true);
  };

  const openLoginPicker = (providerArg?: string) => {
    const provs = catalog.providers();
    const afterLogin = (prov: ProviderListItem) => {
      if (!activeEntry && prov.models[0]) {
        try {
          activateModel(prov.models[0], { persist: true });
        } catch (err) {
          appendNotice(
            chalk.red(
              `[model] ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      }
    };

    if (providerArg) {
      const target = provs.find(
        (p) => p.id.toLowerCase() === providerArg.toLowerCase(),
      );
      if (!target) {
        appendNotice(
          chalk.red(
            `[auth] unknown provider "${providerArg}". Available: ${provs.map((p) => p.id).join(", ")}`,
          ),
        );
        return;
      }
      openApiKeyPrompt(target.id, () => afterLogin(target));
      return;
    }

    const items: SearchablePickerItem[] = provs.map((p) => ({
      value: p.id,
      label: `${p.id} (${p.name})`,
      description: describeProviderAuth(p),
      searchText: `${p.id} ${p.name} ${p.envVar ?? ""}`,
    }));
    const picker = new SearchablePicker(
      "Log in to provider (save API key to auth.json)",
      items,
      (item) => {
        const target = provs.find((p) => p.id === item.value);
        if (!target) {
          restoreEditor();
          return;
        }
        openApiKeyPrompt(target.id, () => afterLogin(target));
      },
      restoreEditor,
      { emptyLabel: "No matching providers" },
    );
    activeModal = { cancel: restoreEditor };
    inputSlot.clear();
    inputSlot.addChild(picker);
    tui.setFocus(picker);
    scheduleRender(true);
  };

  const logoutProvider = (providerId: string) => {
    const prov = catalog
      .providers()
      .find((p) => p.id.toLowerCase() === providerId.toLowerCase());
    const targetId = prov?.id ?? providerId;
    const { removed } = removeAuthEntry(xdgPaths.authFile, targetId);
    catalog.clearAuth(targetId);

    if (!removed) {
      const envNote =
        prov?.hasEnvAuth && prov.envVar
          ? ` ($${prov.envVar} is set in your environment)`
          : "";
      appendNotice(
        chalk.dim(`[auth] no saved key for ${targetId} in auth.json${envNote}.`),
      );
      return;
    }

    const envNote =
      prov?.hasEnvAuth && prov.envVar
        ? ` (note: $${prov.envVar} is still set in your environment)`
        : "";
    appendNotice(
      chalk.yellow(
        `[auth] removed saved key for ${targetId} from auth.json${envNote}.`,
      ),
    );

    if (activeEntry && activeEntry.baseId.startsWith(`${targetId}/`)) {
      const stillReady = catalog
        .list()
        .find((m) => m.id === activeEntry!.baseId)?.available;
      if (!stillReady) {
        const fallback = catalog.pickAvailableDefault();
        if (fallback) {
          activateModel(fallback);
        } else {
          activeEntry = undefined;
          runner.setModel(undefined);
          refreshStatus();
          appendNotice(
            chalk.yellow(
              "[model] no active model remaining. Run /model (or Ctrl+L) to configure one.",
            ),
          );
        }
      }
    }
  };

  const openLogoutPicker = (providerArg?: string) => {
    if (providerArg) {
      logoutProvider(providerArg);
      return;
    }
    const stored = catalog.providers().filter((p) => p.hasStoredAuth);
    if (stored.length === 0) {
      appendNotice(
        chalk.dim(
          `[auth] no saved API keys in ${xdgPaths.authFile}. (Environment variables are managed by your shell or .env.)`,
        ),
      );
      return;
    }
    const items: SelectItem[] = stored.map((p) => ({
      value: p.id,
      label: `${p.id} (${p.name})`,
      description: describeProviderAuth(p),
    }));
    const { root, list } = createPickerWidget(
      "Remove saved API key from auth.json (Enter to remove, Esc to cancel)",
      items,
      (item) => {
        restoreEditor();
        logoutProvider(item.value);
      },
      restoreEditor,
    );
    activeModal = { cancel: restoreEditor };
    inputSlot.clear();
    inputSlot.addChild(root);
    tui.setFocus(list);
    scheduleRender(true);
  };

  const openResumePicker = () => {
    const sessions = listSessions(cwd, xdgPaths);
    if (sessions.length === 0) {
      appendNotice(chalk.dim("[session] No saved sessions for this directory."));
      return;
    }
    const items: SelectItem[] = sessions.map((s) => ({
      value: s.file,
      label: s.preview,
      description: `${s.messageCount} msgs · ${s.updatedAt.toLocaleString()}`,
    }));
    const { root, list } = createPickerWidget(
      "Resume session (Enter to load, Esc to cancel)",
      items,
      (item) => {
        restoreEditor();
        void switchSession(item.value).catch((err) =>
          appendNotice(
            chalk.red(
              `[session] ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
        );
      },
      restoreEditor,
    );
    activeModal = { cancel: restoreEditor };
    inputSlot.clear();
    inputSlot.addChild(root);
    tui.setFocus(list);
    scheduleRender(true);
  };

  let exitResolve: (() => void) | undefined;
  const exitPromise = new Promise<void>((r) => {
    exitResolve = r;
  });

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    queued.length = 0;
    pendingApproval = undefined;
    hideLoader();
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = undefined;
    }
    try {
      tui.stop();
    } catch {
      // Terminal may already be closed (e.g. SIGHUP / broken PTY).
    }
    if (activeAc && !activeAc.signal.aborted) {
      activeAc.abort(new DOMException("TUI shutdown", "AbortError"));
    }
    exitResolve?.();
  };

  const handleSlashCommand = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("/")) return false;
    const [cmd, ...rest] = trimmed.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();

    switch (cmd?.toLowerCase()) {
      case "model":
        if (arg) {
          try {
            activateModel(arg, { persist: true });
          } catch (err) {
            if (err instanceof MissingCredentialError) {
              openApiKeyPrompt(err.providerId, () => {
                try {
                  activateModel(arg, { persist: true });
                } catch (retryErr) {
                  appendNotice(
                    chalk.red(
                      `[model] ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
                    ),
                  );
                }
              });
            } else {
              appendNotice(
                chalk.red(
                  `[model] ${err instanceof Error ? err.message : String(err)}`,
                ),
              );
            }
          }
        } else {
          openModelPicker();
        }
        return true;
      case "login":
        openLoginPicker(arg || undefined);
        return true;
      case "logout":
        openLogoutPicker(arg || undefined);
        return true;
      case "resume":
        openResumePicker();
        return true;
      case "new": {
        const nextFile = options.createSessionFile
          ? options.createSessionFile()
          : newSessionFile(cwd, xdgPaths);
        void switchSession(nextFile).catch((err) =>
          appendNotice(
            chalk.red(
              `[session] ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
        );
        return true;
      }
      case "auto-approve":
      case "yolo": {
        const next = !runner.snapshot().autoApprove;
        runner.setAutoApprove(next);
        refreshStatus();
        appendNotice(
          chalk.yellow(
            next
              ? "[mode] Auto-approve enabled — mutating tool calls auto-approved."
              : "[mode] Approval prompts enabled.",
          ),
        );
        return true;
      }
      case "help":
        appendNotice(
          [
            chalk.cyan.bold("Commands:"),
            "  /model [provider/model[:variant]]  Switch model, set up key, or open picker",
            "  /login [provider]                  Save a provider API key to auth.json",
            "  /logout [provider]                 Remove a saved provider API key",
            "  /resume                            Resume a saved session",
            "  /new                               Start a new session",
            "  /auto-approve (alias: /yolo)       Toggle tool approval gating",
            "  /quit                              Exit aip TUI",
            chalk.cyan.bold("Keys:"),
            "  Enter / Shift+Enter                Submit / newline",
            "  Esc                                Cancel active run or close dialog",
            "  Ctrl+L                             Open searchable /model picker",
            "  Shift+Tab                          Cycle model effort variant",
            "  Ctrl+O                             Expand/collapse all tool outputs",
            "  Ctrl+T                             Expand/collapse all thinking blocks",
            "  Ctrl+C (twice when idle)           Exit",
            chalk.dim(
              "Built on @ai-patterns/* · https://shovon.github.io/ai-patterns/",
            ),
          ].join("\n"),
        );
        return true;
      case "quit":
      case "exit":
        shutdown();
        return true;
      default:
        appendNotice(
          chalk.yellow(`[harness] Unknown command "/${cmd}". Try /help.`),
        );
        return true;
    }
  };

  editor.onSubmit = (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    editor.addToHistory(trimmed);
    try {
      appendPromptHistory(xdgPaths.historyFile, trimmed);
    } catch {
      // Non-fatal if history file is not writable.
    }
    editor.setText("");
    if (handleSlashCommand(trimmed)) return;
    if (!activeEntry) {
      appendNotice(
        chalk.yellow(
          "No model configured yet. Run /model (or press Ctrl+L) to pick a model and enter an API key.",
        ),
      );
      return;
    }
    enqueuePrompt(trimmed);
  };

  tui.addInputListener((data) => {
    if (matchesKey(data, "ctrl+c")) {
      if (activeModal) {
        activeModal.cancel();
        return { consume: true };
      }
      if (isBusy()) {
        const restored = cancelActive();
        if (restored && !editor.getText().trim()) editor.setText(restored);
        return { consume: true };
      }
      if (editor.getText().length > 0) {
        editor.setText("");
        scheduleRender(true);
        return { consume: true };
      }
      const now = Date.now();
      if (now - lastCtrlCAt < 1500) {
        shutdown();
        return { consume: true };
      }
      lastCtrlCAt = now;
      appendNotice(chalk.dim("Press Ctrl+C again to exit."));
      return { consume: true };
    }

    if (
      matchesKey(data, "ctrl+d") &&
      !activeModal &&
      editor.getText().length === 0
    ) {
      shutdown();
      return { consume: true };
    }

    if (matchesKey(data, "escape")) {
      if (activeModal) return undefined;
      if (editor.isShowingAutocomplete()) return undefined;
      if (isBusy()) {
        const restored = cancelActive();
        if (restored && !editor.getText().trim()) editor.setText(restored);
        return { consume: true };
      }
      return undefined;
    }

    if (matchesKey(data, "ctrl+o")) {
      toolsExpanded = !toolsExpanded;
      for (const card of toolCards) {
        card.setExpanded(toolsExpanded);
      }
      scheduleRender(true);
      return { consume: true };
    }

    if (matchesKey(data, "ctrl+t")) {
      thinkingExpanded = !thinkingExpanded;
      for (const tb of thinkingBlocks) {
        tb.setExpanded(thinkingExpanded);
      }
      scheduleRender(true);
      return { consume: true };
    }

    if (matchesKey(data, "ctrl+l") && !activeModal) {
      openModelPicker();
      return { consume: true };
    }

    if (matchesKey(data, "shift+tab") && !activeModal) {
      if (!activeEntry) {
        appendNotice(
          chalk.yellow(
            "[model] No model configured yet. Run /model (or Ctrl+L) first.",
          ),
        );
        return { consume: true };
      }
      const variants = activeEntry.variants;
      if (variants.length === 0) {
        appendNotice(
          chalk.dim(`[model] ${activeEntry.id} has no configured variants.`),
        );
      } else {
        const idx = activeEntry.variant
          ? variants.indexOf(activeEntry.variant)
          : -1;
        const nextVariant = variants[(idx + 1) % variants.length]!;
        try {
          activateModel(`${activeEntry.baseId}:${nextVariant}`);
        } catch (err) {
          appendNotice(
            chalk.red(
              `[model] ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      }
      return { consume: true };
    }

    return undefined;
  });

  const onFatal = (err: unknown) => {
    try {
      tui.stop();
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.stack ?? err.message : String(err);
    process.stderr.write(`\n[@ai-patterns/cli] fatal error:\n${msg}\n`);
    process.exit(1);
  };
  let exitSignal: NodeJS.Signals | undefined;
  const onSignal = (sig: NodeJS.Signals) => {
    if (!shuttingDown) exitSignal ??= sig;
    shutdown();
  };
  const onSigterm = () => onSignal("SIGTERM");
  const onSighup = () => onSignal("SIGHUP");
  process.once("uncaughtException", onFatal);
  process.once("unhandledRejection", onFatal);
  process.on("SIGTERM", onSigterm);
  process.on("SIGHUP", onSighup);

  try {
    tui.setFocus(editor);
    tui.start();

    const existingPending = await runner.pendingApproval();
    if (existingPending && !shuttingDown) {
      openApprovalModal(existingPending);
    }
    if (initialPrompt?.trim() && !shuttingDown) {
      if (activeEntry) {
        enqueuePrompt(initialPrompt.trim());
      } else {
        editor.setText(initialPrompt.trim());
        scheduleRender(true);
      }
    }

    await exitPromise;
    return exitSignal;
  } finally {
    shutdown();
    if (activeRunPromise) {
      await activeRunPromise.catch(() => {});
    }
    await runner.cancelPending().catch(() => {});
    process.removeListener("uncaughtException", onFatal);
    process.removeListener("unhandledRejection", onFatal);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGHUP", onSighup);
  }
}
