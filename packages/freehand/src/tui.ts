// Interactive `@earendil-works/pi-tui` frontend.
// Composes `agentWith()` directly as a canonical `Provider<AnyMessage, Part>`
// behind an agent-agnostic `createThread(agent, session, system)`, latching onto
// `processes.of(call.id)` handles when `ToolCall` arrives on the stream.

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
  type ToolCall,
} from "@ai-patterns/conversation";
import { agentWith } from "@ai-patterns/agent-loop";
import {
  createBashPolicy,
  withApproval,
  type ApprovalReply,
} from "./approval.ts";
import { BASH_TOOL_SPEC, bashIn, commandOf } from "./bash.ts";
import {
  MissingCredentialError,
  type ModelEntry,
  type ProviderListItem,
  type ResolvedCatalog,
} from "./catalog.ts";
import {
  capped,
  pipe,
  resilient,
  withPromptGuard,
  type NoticeSink,
} from "./decorators.ts";
import {
  createCallProcesses,
  type CallProcessHandle,
  type CallProcessRegistry,
  type CallProcessScope,
} from "./handles.ts";
import { createMeter } from "./meter.ts";
import { freehandSystem } from "./prompt.ts";
import { freehandSession } from "./session.ts";
import {
  listSessions,
  newSessionFile,
  removeAuthEntry,
  saveSettings,
  setAuthApiKey,
  type XdgPaths,
} from "./store.ts";
import {
  createThread,
  type ThreadEvent,
  type ThreadTarget,
} from "./thread.ts";
import {
  BashCard,
  SearchablePicker,
  StatusBar,
  ThinkingBlock,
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
  { name: "yolo", description: "Toggle auto-approve mode for bash commands" },
  { name: "help", description: "Show commands and keybindings" },
  { name: "quit", description: "Exit Freehand TUI" },
];

const ZERO_PRICE = { input: 0, cached: 0, caching: 0, output: 0 } as const;

export async function startTui(
  cwd: string,
  catalog: ResolvedCatalog,
  xdgPaths: XdgPaths,
  sessionFile: string,
  initialModel?: string,
  initialYolo = false,
  initialPrompt?: string,
  startupNotices: readonly string[] = [],
  terminal: Terminal = new ProcessTerminal(),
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

  // Live UI state driven by the canonical thread stream + process handles + notices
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
  const meter = createMeter(activeEntry?.price ?? ZERO_PRICE);
  const policyState = createBashPolicy(initialYolo);

  let currentThinking: ThinkingBlock | undefined;
  let currentMarkdown: Markdown | undefined;
  let currentText = "";
  let lastExpandable: BashCard | ThinkingBlock | undefined;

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
    scheduleRender(true);
  };

  const openApprovalModal = (call: ToolCall, handle: CallProcessHandle) => {
    hideLoader();
    let settled = false;
    const done = (reply: ApprovalReply) => {
      if (settled) return;
      settled = true;
      restoreEditor();
      handle.respond(reply);
    };
    const { root, initialFocus } = createApprovalWidget(
      commandOf(call),
      done,
      (target: Component) => {
        tui.setFocus(target);
        scheduleRender(true);
      },
    );
    activeModal = { cancel: () => done({ kind: "deny" }) };
    inputSlot.clear();
    inputSlot.addChild(root);
    tui.setFocus(initialFocus);
    scheduleRender(true);
    return () => {
      if (settled) return;
      settled = true;
      restoreEditor();
    };
  };

  // ── Flat per-session combinator composition root (~10 lines, zero UI closures) ──
  let activeProcesses!: CallProcessRegistry;
  let activeScope!: CallProcessScope;

  const onNotice: NoticeSink = (n) => {
    if (shuttingDown) return;
    refreshStatus();
    switch (n.type) {
      case "turn_start":
        showLoader(`Waiting (turn ${n.turn})…`);
        break;
      case "retry_transient": {
        const why =
          n.error instanceof Error ? n.error.message : String(n.error);
        appendNotice(
          chalk.yellow(
            `[harness] transient error (${why.slice(0, 100)}), retrying (${n.attempt}/${n.max})…`,
          ),
        );
        break;
      }
      case "retry_empty":
        currentThinking = undefined;
        appendNotice(
          chalk.yellow(
            `[harness] empty reply, retrying (${n.attempt}/${n.max})…`,
          ),
        );
        break;
      case "transcript_edited":
        appendNotice(
          chalk.dim(
            `[harness] transcript edited on disk (${n.before} → ${n.after} messages)`,
          ),
        );
        break;
      case "transcript_reverted": {
        const why =
          n.error instanceof Error ? n.error.message : String(n.error);
        appendNotice(
          chalk.yellow(`[harness] transcript edit reverted: ${why.slice(0, 160)}`),
        );
        break;
      }
    }
  };

  const composeForFile = (file: string): ThreadTarget => {
    const processes = createCallProcesses();
    const system = freehandSystem(file, cwd);
    const tools = [bashIn(cwd, processes)];
    const session = freehandSession(file, {
      check: () => activeEntry?.makeCheck?.(system, [BASH_TOOL_SPEC]),
      footer: meter.line,
      onNotice,
    });

    const model = resilient(
      (req) => {
        if (!activeEntry) {
          throw new Error(
            "No model configured. Run /model (or Ctrl+L) to pick a model and enter an API key.",
          );
        }
        return activeEntry.model(req);
      },
      session,
      meter,
      onNotice,
    );
    const agent = pipe(
      agentWith(model, tools, session, withApproval(policyState, processes)),
      capped(meter),
      withPromptGuard(session),
    );

    activeProcesses = processes;
    activeScope = processes.scope();
    return { agent, session, system };
  };

  await using thread = createThread(composeForFile(activeFile));

  const snapshot = (): StatusSnapshot => ({
    ...(activeEntry !== undefined && { modelId: activeEntry.id }),
    contextWindow: activeEntry?.meta?.contextWindow,
    stats: meter.stats(),
    yolo: policyState.isYolo(),
    queuedCount: thread.queued().length,
    busy: thread.isBusy(),
  });

  const statusBar = new StatusBar(
    snapshot(),
    basename(cwd) || cwd,
    detectGitBranch(cwd),
  );
  const refreshStatus = () => {
    statusBar.update(snapshot());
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
    const modelLabel = activeEntry
      ? chalk.white(activeEntry.id)
      : chalk.yellow("no model configured");
    historyContainer.addChild(
      new Text(
        `${chalk.cyan.bold("Freehand")} ${chalk.dim("·")} ${modelLabel} ${chalk.dim("·")} ${chalk.dim(activeFile)}\n` +
          chalk.dim(
            "Built on @ai-patterns/* · build your own harness: https://shovon.github.io/ai-patterns/patterns/freehand/",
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
          const tb = new ThinkingBlock();
          tb.append(thought);
          historyContainer.addChild(tb);
          lastExpandable = tb;
        }
        const txt = msg.content
          .filter(isText)
          .map((p) => p.text)
          .join("");
        if (txt) {
          historyContainer.addChild(new Markdown(txt, 1, 0, markdownTheme));
        }
        for (const c of msg.content.filter(isToolCall)) {
          const card = new BashCard(c.id, commandOf(c));
          card.finish(true, 0);
          historyContainer.addChild(card);
          lastExpandable = card;
        }
      }
    }
    scheduleRender(true);
  };

  renderSavedTranscript(await thread.messages());

  // ── Canonical thread subscription (latches onto process handles by call.id) ──
  const unsubscribeThread = thread.subscribe((ev: ThreadEvent) => {
    refreshStatus();
    switch (ev.type) {
      case "busy":
        if (!ev.busy) {
          activeScope.close();
          hideLoader();
          flushLiveTurnToHistory();
        }
        break;
      case "user_message":
        historyContainer.addChild(new Spacer(1));
        historyContainer.addChild(
          new Text(`${chalk.bold.cyan("›")} ${chalk.white(ev.text)}`, 1, 0),
        );
        scheduleRender(true);
        break;
      case "reasoning_delta":
        showLoader("Thinking…");
        if (!currentThinking) {
          currentThinking = new ThinkingBlock();
          liveTurnContainer.addChild(currentThinking);
          lastExpandable = currentThinking;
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
      case "tool_call": {
        let card: BashCard | undefined;
        let dismissModal: (() => void) | undefined;

        activeScope.watch(ev.call.id, (snap, delta, handle) => {
          if (snap.status === "awaiting_approval" && !dismissModal) {
            dismissModal = openApprovalModal(snap.call, handle);
          } else if (snap.status === "running" && !card) {
            const cmd = commandOf(snap.call);
            card = new BashCard(ev.call.id, cmd);
            lastExpandable = card;
            liveTurnContainer.addChild(card);
            showLoader(`Running: $ ${cmd.split("\n")[0]?.slice(0, 48) ?? ""}`);
          }
          if (delta && card) {
            card.append(delta.text);
            scheduleRender();
          }
          if (snap.status === "done") {
            dismissModal?.();
            dismissModal = undefined;
            if (snap.denied) {
              if (!card) {
                const cmd = commandOf(snap.call) || snap.call.name;
                card = new BashCard(ev.call.id, cmd);
                lastExpandable = card;
                liveTurnContainer.addChild(card);
              }
              card.deny(snap.output);
              scheduleRender(true);
            } else {
              if (!card) {
                const cmd = commandOf(snap.call) || snap.call.name;
                card = new BashCard(ev.call.id, cmd);
                if (snap.output) card.append(snap.output);
                lastExpandable = card;
                liveTurnContainer.addChild(card);
              }
              card.finish(snap.ok, snap.elapsedMs);
              scheduleRender(true);
            }
          } else if (snap.status === "cancelled") {
            dismissModal?.();
            dismissModal = undefined;
            if (card) {
              card.finish(false, 0);
              scheduleRender(true);
            }
          }
        });
        break;
      }
      case "tool_result":
        break;
      case "turn_end":
        flushLiveTurnToHistory();
        break;
      case "aborted":
        appendNotice(chalk.yellow("[harness] cancelled."));
        break;
      case "error":
        appendNotice(chalk.red(`[harness] error: ${ev.message}`));
        break;
      case "restore_prompt":
        if (!editor.getText().trim()) {
          editor.setText(ev.text);
          scheduleRender(true);
        }
        break;
      case "queue_changed":
        queueSlot.clear();
        if (ev.queued.length > 0) {
          const preview = ev.queued[0]!.replace(/\s+/g, " ").slice(0, 60);
          queueSlot.addChild(
            new Text(
              chalk.magenta(
                `Queued (${ev.queued.length}): ${preview}${ev.queued[0]!.length > 60 ? "…" : ""}`,
              ),
              1,
              0,
            ),
          );
        }
        scheduleRender(true);
        break;
    }
  });

  // ── App-level actions (/model, /login, /logout, Shift+Tab, /resume, /new, /yolo) ──
  const activateModel = (ref: string, options: { persist?: boolean } = {}) => {
    activeEntry = catalog.resolve(ref);
    meter.setPrice(activeEntry.price);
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
    activeScope.close();
    activeProcesses.clear();
    thread.swap(composeForFile(nextFile));
    activeFile = nextFile;
    meter.reset();
    refreshStatus();
    renderSavedTranscript(await thread.messages());
    appendNotice(chalk.dim(`[session] ${nextFile}`));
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
          meter.setPrice(ZERO_PRICE);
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
    unsubscribeThread();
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
    void thread[Symbol.asyncDispose]();
    activeScope.close();
    activeProcesses.clear();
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
      case "new":
        void switchSession(newSessionFile(cwd, xdgPaths)).catch((err) =>
          appendNotice(
            chalk.red(
              `[session] ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
        );
        return true;
      case "yolo": {
        const next = !policyState.isYolo();
        policyState.setYolo(next);
        refreshStatus();
        appendNotice(
          chalk.yellow(
            next
              ? "[mode] YOLO enabled — bash commands auto-approved."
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
            "  /yolo                              Toggle bash approval gating",
            "  /quit                              Exit Freehand TUI",
            chalk.cyan.bold("Keys:"),
            "  Enter / Shift+Enter                Submit / newline",
            "  Esc                                Cancel active run or close dialog",
            "  Ctrl+L                             Open searchable /model picker",
            "  Shift+Tab                          Cycle model effort variant",
            "  Ctrl+O                             Expand/collapse last tool or thinking block",
            "  Ctrl+C (twice when idle)           Exit",
            chalk.dim(
              "Built on @ai-patterns/* · build your own harness: https://shovon.github.io/ai-patterns/patterns/freehand/",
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
    void thread.send(trimmed).catch(() => {});
  };

  tui.addInputListener((data) => {
    if (matchesKey(data, "ctrl+c")) {
      if (activeModal) {
        activeModal.cancel();
        return { consume: true };
      }
      if (thread.isBusy()) {
        const restored = thread.cancel();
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
      if (thread.isBusy()) {
        const restored = thread.cancel();
        if (restored && !editor.getText().trim()) editor.setText(restored);
        return { consume: true };
      }
      return undefined;
    }

    if (matchesKey(data, "ctrl+o")) {
      if (lastExpandable) {
        lastExpandable.toggleExpanded();
        scheduleRender(true);
      }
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
    process.stderr.write(`\n[@ai-patterns/freehand] fatal error:\n${msg}\n`);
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

    if (initialPrompt?.trim()) {
      if (activeEntry) {
        void thread.send(initialPrompt.trim()).catch(() => {});
      } else {
        editor.setText(initialPrompt.trim());
        scheduleRender(true);
      }
    }

    await exitPromise;
    return exitSignal;
  } finally {
    shutdown();
    await thread[Symbol.asyncDispose]();
    activeScope.close();
    activeProcesses.clear();
    process.removeListener("uncaughtException", onFatal);
    process.removeListener("unhandledRejection", onFatal);
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGHUP", onSighup);
  }
}
