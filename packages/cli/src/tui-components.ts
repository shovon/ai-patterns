// Reusable `@earendil-works/pi-tui` components and themes for `@ai-patterns/cli`.
// Zero coupling to any controller or agent implementation; every component renders
// deterministically from plain values so it can be unit-tested without a PTY.

import chalk from "chalk";
import {
  CURSOR_MARKER,
  Container,
  Input,
  SelectList,
  Text,
  fuzzyFilter,
  getKeybindings,
  getSelectPageIndex,
  renderFakeCursor,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type EditorTheme,
  type Focusable,
  type MarkdownTheme,
  type SelectItem,
  type SelectListTheme,
} from "@earendil-works/pi-tui";
import type { MeterStats } from "@ai-patterns/catalog";
import type { ApprovalReply } from "./approval.ts";
import type { ToolAssessment, ToolConcern } from "./tools.ts";

// ── Themes ──────────────────────────────────────────────────────────────────

export const selectListTheme: SelectListTheme = {
  selectedPrefix: (s) => chalk.cyan(s),
  selectedText: (s) => chalk.cyan.bold(s),
  description: (s) => chalk.dim(s),
  scrollInfo: (s) => chalk.dim(s),
  noMatch: (s) => chalk.dim(s),
};

export const editorTheme: EditorTheme = {
  borderColor: (s) => chalk.dim(s),
  selectList: selectListTheme,
};

export const markdownTheme: MarkdownTheme = {
  heading: (s) => chalk.bold.cyan(s),
  link: (s) => chalk.cyan.underline(s),
  linkUrl: (s) => chalk.dim(s),
  code: (s) => chalk.yellow(s),
  codeBlock: (s) => chalk.white(s),
  codeBlockBorder: (s) => chalk.dim(s),
  quote: (s) => chalk.italic.gray(s),
  quoteBorder: (s) => chalk.dim(s),
  hr: (s) => chalk.dim(s),
  listBullet: (s) => chalk.cyan(s),
  bold: (s) => chalk.bold(s),
  italic: (s) => chalk.italic(s),
  strikethrough: (s) => chalk.strikethrough(s),
  underline: (s) => chalk.underline(s),
};

// ── Subprocess output sanitization ──────────────────────────────────────────

export function sanitizeBashText(raw: string): string {
  const noAnsi = stripTerminalSequences(raw);
  return noAnsi
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const lastCr = line.lastIndexOf("\r");
      return lastCr >= 0 ? line.slice(lastCr + 1) : line;
    })
    .join("\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

// ── ToolCard: live streaming tail + collapsed/expanded summary ──────────────

const MAX_STORED_LINES = 500;
const RUNNING_TAIL_LINES = 10;
const COLLAPSED_TAIL_LINES = 4;

export class ToolCard implements Component {
  readonly callId: string;
  readonly detail: string;
  readonly prefix: string;
  readonly concern?: ToolConcern;
  private lines: string[] = [];
  private partial = "";
  private totalLines = 0;
  private status: "running" | "ok" | "error" | "denied" = "running";
  private elapsedMs: number | undefined = 0;
  private startedAt = Date.now();
  private expanded = false;

  constructor(
    callId: string,
    detail: string,
    prefix = "$",
    concern?: ToolConcern,
  ) {
    this.callId = callId;
    this.detail = detail;
    this.prefix = prefix;
    this.concern = concern;
  }

  append(chunk: string): void {
    const clean = sanitizeBashText(chunk);
    if (!clean) return;
    const combined = this.partial + clean;
    const parts = combined.split("\n");
    this.partial = parts.pop() ?? "";
    for (const line of parts) this.pushLine(line);
  }

  private pushLine(line: string): void {
    this.totalLines++;
    this.lines.push(line);
    if (this.lines.length > MAX_STORED_LINES) this.lines.shift();
  }

  finish(ok: boolean, elapsedMs?: number): void {
    if (this.partial) {
      this.pushLine(this.partial);
      this.partial = "";
    }
    this.status = ok ? "ok" : "error";
    this.elapsedMs = elapsedMs;
  }

  deny(reason?: string): void {
    if (this.partial) {
      this.pushLine(this.partial);
      this.partial = "";
    }
    if (reason && this.lines.length === 0) {
      this.append(reason);
      if (this.partial) {
        this.pushLine(this.partial);
        this.partial = "";
      }
    }
    this.status = "denied";
    this.elapsedMs = 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  toggleExpanded(): boolean {
    this.expanded = !this.expanded;
    return this.expanded;
  }

  invalidate(): void {
    // Stateless per-frame render.
  }

  render(width: number): readonly string[] {
    const w = Math.max(20, width);
    const out: string[] = [];
    const firstCmd = this.detail.split("\n")[0] ?? "";
    const multiLineNote = this.detail.includes("\n") ? " …" : "";
    const badge =
      this.status === "running"
        ? chalk.yellow("●")
        : this.status === "ok"
          ? chalk.green("✓")
          : this.status === "denied"
            ? chalk.yellow("⊘")
            : chalk.red("✗");
    const dangerBadge =
      this.concern?.level === "danger" ? ` ${chalk.red.bold("⚠")}` : "";
    const suffix =
      this.status === "denied"
        ? ` ${chalk.yellow("(denied)")}`
        : this.status === "running"
          ? ` ${chalk.dim(`(${((Date.now() - this.startedAt) / 1000).toFixed(1)}s)`)}`
          : this.elapsedMs !== undefined
            ? ` ${chalk.dim(`(${(this.elapsedMs / 1000).toFixed(1)}s)`)}`
            : "";
    const detail = firstCmd ? ` ${chalk.white(firstCmd + multiLineNote)}` : "";
    out.push(
      truncateToWidth(
        `${badge}${dangerBadge} ${chalk.bold(this.prefix)}${detail}${suffix}`,
        w,
      ),
    );

    const allVisible = this.partial ? [...this.lines, this.partial] : this.lines;
    if (allVisible.length === 0) {
      if (this.status !== "running") {
        out.push(
          truncateToWidth(
            chalk.dim(
              this.status === "denied" ? "  │ (denied)" : "  │ (no output)",
            ),
            w,
          ),
        );
      }
      return out;
    }

    const limit = this.expanded
      ? allVisible.length
      : this.status === "running"
        ? RUNNING_TAIL_LINES
        : COLLAPSED_TAIL_LINES;
    const hidden = Math.max(0, this.totalLines - limit);
    const slice = allVisible.slice(-limit);

    if (hidden > 0 && !this.expanded) {
      out.push(
        truncateToWidth(
          chalk.dim(
            `  │ … ${hidden} earlier line${hidden === 1 ? "" : "s"} (Ctrl+O to expand)`,
          ),
          w,
        ),
      );
    }
    for (const line of slice) {
      out.push(truncateToWidth(`${chalk.dim("  │ ")}${chalk.gray(line)}`, w));
    }
    return out;
  }
}

// ── ThinkingBlock: dimmed, collapsible reasoning deltas ─────────────────────

export class ThinkingBlock implements Component {
  private text = "";
  private expanded = false;

  append(delta: string): void {
    this.text += delta;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  toggleExpanded(): boolean {
    this.expanded = !this.expanded;
    return this.expanded;
  }

  invalidate(): void {
    // Dynamic render.
  }

  render(width: number): readonly string[] {
    if (!this.text) return [];
    const w = Math.max(20, width);
    if (!this.expanded) {
      const preview = this.text.replace(/\s+/g, " ").trim();
      const snippet = preview.length > 64 ? `${preview.slice(0, 63)}…` : preview;
      return [
        truncateToWidth(
          chalk.dim(`▸ Thinking (${this.text.length} chars): ${snippet}`),
          w,
        ),
      ];
    }
    const header = chalk.dim(`▾ Thinking (${this.text.length} chars)`);
    const wrapped = wrapTextWithAnsi(
      chalk.dim(this.text.trim()),
      Math.max(10, w - 4),
    );
    return [
      header,
      ...wrapped.map((l) => truncateToWidth(`  ${chalk.dim("│")} ${l}`, w)),
    ];
  }
}

// ── StatusBar: plain data snapshot → 2-line truth bar ───────────────────────

export type StatusSnapshot = {
  readonly modelId?: string;
  readonly contextWindow?: number;
  readonly stats: MeterStats;
  readonly autoApprove: boolean;
  readonly queuedCount: number;
  readonly busy: boolean;
};

const fmtTokens = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n);

export class StatusBar implements Component {
  private snap: StatusSnapshot;
  private cwdLabel: string;
  private gitBranch: string | undefined;

  constructor(snap: StatusSnapshot, cwdLabel: string, gitBranch?: string) {
    this.snap = snap;
    this.cwdLabel = cwdLabel;
    this.gitBranch = gitBranch;
  }

  update(snap: StatusSnapshot): void {
    this.snap = snap;
  }

  invalidate(): void {
    // Dynamic render.
  }

  render(width: number): readonly string[] {
    const w = Math.max(20, width);
    const { modelId, contextWindow, stats, autoApprove, queuedCount, busy } =
      this.snap;

    const parts: string[] = [];
    if (modelId) {
      const ctxText =
        contextWindow && contextWindow > 0
          ? `ctx ${fmtTokens(stats.context)}/${fmtTokens(contextWindow)} (${Math.min(100, Math.round((stats.context / contextWindow) * 100))}%)`
          : `ctx ${fmtTokens(stats.context)}`;
      const cachePct =
        stats.in > 0 ? Math.round((stats.cached / stats.in) * 100) : 0;
      parts.push(
        chalk.cyan.bold(modelId),
        chalk.dim(ctxText),
        chalk.dim(`cache ${cachePct}%`),
        chalk.green(`$${stats.dollars.toFixed(3)}`),
      );
    } else {
      parts.push(
        chalk.yellow.bold("no model"),
        chalk.dim("run /model to configure"),
      );
    }
    if (autoApprove) parts.push(chalk.yellow.bold("AUTO"));
    if (queuedCount > 0) parts.push(chalk.magenta(`queued:${queuedCount}`));

    const right = this.gitBranch
      ? chalk.dim(`${this.cwdLabel} (${this.gitBranch})`)
      : chalk.dim(this.cwdLabel);

    const leftStr = parts.join(chalk.dim(" · "));
    const leftW = visibleWidth(leftStr);
    const rightW = visibleWidth(right);
    const sep = leftW + rightW + 2 <= w ? " ".repeat(w - leftW - rightW) : "  ";
    const line1 = truncateToWidth(`${leftStr}${sep}${right}`, w);

    const hint = !modelId
      ? "Run /model (or Ctrl+L) to pick a model and set up an API key · /login · /help"
      : busy
        ? "Esc cancel · Enter queues next prompt · Ctrl+O tools · Ctrl+T thinking"
        : "Enter send · Shift+Enter newline · Ctrl+L /model · Shift+Tab effort · Ctrl+O tools · Ctrl+T thinking · /help";
    return [line1, truncateToWidth(chalk.dim(hint), w)];
  }
}

// ── Inline Approval & Picker Widgets ────────────────────────────────────────

export type ApprovalWidgetOptions = {
  readonly heading?: string;
  readonly assessment?: ToolAssessment;
};

export function createApprovalWidget(
  label: string,
  onDecide: (reply: ApprovalReply) => void,
  onFocusChange: (target: Component) => void,
  headingOrOptions: string | ApprovalWidgetOptions = "Allow tool call?",
): { root: Container; initialFocus: Component } {
  const opts: ApprovalWidgetOptions =
    typeof headingOrOptions === "string"
      ? { heading: headingOrOptions }
      : headingOrOptions;
  const assessment = opts.assessment;
  const isDanger = assessment?.concern?.level === "danger";
  const heading = opts.heading ?? "Allow tool call?";
  const styledHeading = isDanger
    ? chalk.red.bold(`⚠ ${heading}`)
    : chalk.yellow.bold(heading);

  const root = new Container();
  const display = label.length > 240 ? `${label.slice(0, 239)}…` : label;
  const lines = [`${styledHeading}`, `  ${chalk.white(display)}`];
  if (assessment?.concern?.reason) {
    lines.push(
      isDanger
        ? chalk.red(`  Reason: ${assessment.concern.reason}`)
        : chalk.dim(`  Reason: ${assessment.concern.reason}`),
    );
  }
  if (assessment?.presentation?.preview) {
    const previewLines = assessment.presentation.preview.split("\n").slice(0, 6);
    for (const pl of previewLines) {
      lines.push(chalk.dim(`  │ ${pl}`));
    }
  }
  root.addChild(new Text(lines.join("\n"), 1, 0));

  const items: SelectItem[] = [
    { value: "allow", label: "Allow once", description: "Run this tool call" },
    {
      value: "allow_session",
      label: "Always allow (this session)",
      description: assessment?.scope?.label ?? "Remember for this session",
    },
    { value: "deny", label: "Deny", description: "Tell model it was declined (Esc)" },
    {
      value: "deny_feedback",
      label: "Deny with feedback…",
      description: "Tell the model why",
    },
  ];
  const list = new SelectList(items, 4, selectListTheme);
  root.addChild(list);

  list.onCancel = () => onDecide({ kind: "deny" });
  list.onSelect = (item) => {
    if (item.value === "deny_feedback") {
      root.removeChild(list);
      const reasonInput = new Input({
        prompt: chalk.yellow("Reason: "),
        placeholder: "Tell the model what to do instead (Esc to cancel)",
        placeholderStyle: (s) => chalk.dim(s),
      });
      reasonInput.onSubmit = (val) =>
        onDecide({ kind: "deny", reason: val.trim() || undefined });
      reasonInput.onEscape = () => onDecide({ kind: "deny" });
      root.addChild(reasonInput);
      onFocusChange(reasonInput);
      return;
    }
    onDecide({ kind: item.value as ApprovalReply["kind"] });
  };

  return { root, initialFocus: list };
}

export function createPickerWidget(
  title: string,
  items: SelectItem[],
  onSelect: (item: SelectItem) => void,
  onCancel: () => void,
  maxVisible = 10,
): { root: Container; list: SelectList } {
  const root = new Container();
  root.addChild(new Text(chalk.cyan.bold(title), 1, 0));
  const list = new SelectList(
    items,
    Math.min(maxVisible, Math.max(1, items.length)),
    selectListTheme,
  );
  list.onSelect = onSelect;
  list.onCancel = onCancel;
  root.addChild(list);
  return { root, list };
}

// ── SearchablePicker: fuzzy-filtered SelectList with live query input ───────

export type SearchablePickerItem = SelectItem & {
  readonly searchText?: string;
  readonly penalty?: number;
};

export type SearchablePickerOptions = {
  readonly maxVisible?: number;
  readonly placeholder?: string;
  readonly emptyLabel?: string;
  readonly initialValue?: string;
};

export class SearchablePicker implements Component, Focusable {
  private readonly title: string;
  private readonly allItems: readonly SearchablePickerItem[];
  private readonly maxVisible: number;
  private readonly emptyLabel: string;
  private readonly initialValue?: string;
  private readonly onSelect: (item: SearchablePickerItem) => void;
  private readonly onCancel: () => void;
  private readonly input: Input;
  private filtered: SearchablePickerItem[] = [];
  private list!: SelectList;

  constructor(
    title: string,
    items: readonly SearchablePickerItem[],
    onSelect: (item: SearchablePickerItem) => void,
    onCancel: () => void,
    options: SearchablePickerOptions = {},
  ) {
    this.title = title;
    this.allItems = items;
    this.maxVisible = options.maxVisible ?? 10;
    this.emptyLabel = options.emptyLabel ?? "No matching items";
    this.initialValue = options.initialValue;
    this.onSelect = onSelect;
    this.onCancel = onCancel;
    this.input = new Input({
      prompt: chalk.cyan("  / "),
      placeholder:
        options.placeholder ?? "Type to filter · ↑/↓ navigate · Enter select · Esc cancel",
      placeholderStyle: (s) => chalk.dim(s),
    });
    this.rebuildList(true);
  }

  get focused(): boolean {
    return this.input.focused;
  }

  set focused(value: boolean) {
    this.input.focused = value;
  }

  getQuery(): string {
    return this.input.getValue();
  }

  getFilteredItems(): readonly SearchablePickerItem[] {
    return this.filtered;
  }

  private rebuildList(applyInitial = false): void {
    const query = this.input.getValue().trim();
    this.filtered = query
      ? fuzzyFilter(
          [...this.allItems],
          query,
          (item) =>
            item.searchText ??
            `${item.value} ${item.label} ${item.description ?? ""}`,
          (item) => item.penalty ?? 0,
        )
      : [...this.allItems];
    this.list = new SelectList(
      this.filtered,
      Math.min(this.maxVisible, Math.max(1, this.filtered.length)),
      selectListTheme,
    );
    if (applyInitial && !query && this.initialValue) {
      const idx = this.filtered.findIndex((i) => i.value === this.initialValue);
      if (idx >= 0) this.list.setSelectedIndex(idx);
    }
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (kb.matches(data, "tui.select.cancel")) {
      this.onCancel();
      return;
    }
    if (kb.matches(data, "tui.select.confirm") || data === "\r" || data === "\n") {
      const selected = this.list.getSelectedItem();
      if (selected) {
        const match = this.filtered.find((i) => i.value === selected.value);
        if (match) this.onSelect(match);
      }
      return;
    }
    if (
      kb.matches(data, "tui.select.up") ||
      kb.matches(data, "tui.select.down") ||
      getSelectPageIndex(
        kb,
        data,
        0,
        this.filtered.length,
        Math.min(this.maxVisible, Math.max(1, this.filtered.length)),
      ) !== undefined
    ) {
      if (this.filtered.length > 0) this.list.handleInput(data);
      return;
    }

    const before = this.input.getValue();
    this.input.handleInput(data);
    if (this.input.getValue() !== before) {
      this.rebuildList(false);
    }
  }

  invalidate(): void {
    this.input.invalidate();
    this.list.invalidate();
  }

  render(width: number): readonly string[] {
    const w = Math.max(20, width);
    const out: string[] = [
      truncateToWidth(` ${chalk.cyan.bold(this.title)}`, w),
      ...this.input.render(w),
    ];
    if (this.filtered.length === 0) {
      out.push(truncateToWidth(chalk.dim(`  ${this.emptyLabel}`), w));
    } else {
      out.push(...this.list.render(w));
    }
    return out;
  }
}

// ── SecretInput & API Key Prompt Widget (masked rendering, safe paste) ──────

export type SecretInputOptions = {
  readonly prompt?: string;
  readonly placeholder?: string;
};

export class SecretInput implements Component, Focusable {
  private readonly prompt: string;
  private readonly inner: Input;
  onSubmit?: (value: string) => void;
  onEscape?: () => void;

  constructor(options: SecretInputOptions = {}) {
    this.prompt = options.prompt ?? chalk.cyan("  API key: ");
    this.inner = new Input({
      prompt: this.prompt,
      placeholder:
        options.placeholder ?? "Paste API key and press Enter (Esc to cancel)",
      placeholderStyle: (s) => chalk.dim(s),
    });
    this.inner.onSubmit = (val) => this.onSubmit?.(val.trim());
    this.inner.onEscape = () => this.onEscape?.();
  }

  get focused(): boolean {
    return this.inner.focused;
  }

  set focused(value: boolean) {
    this.inner.focused = value;
  }

  getValue(): string {
    return this.inner.getValue();
  }

  handleInput(data: string): void {
    this.inner.handleInput(data);
  }

  invalidate(): void {
    this.inner.invalidate();
  }

  render(width: number): readonly string[] {
    const value = this.inner.getValue();
    if (value.length === 0) {
      return this.inner.render(width);
    }
    const w = Math.max(20, width);
    const promptW = visibleWidth(this.prompt);
    const suffix = chalk.dim(` (${value.length})`);
    const suffixW = visibleWidth(suffix);
    const avail = Math.max(1, w - promptW - suffixW - 1);
    const dots = "•".repeat(Math.min(value.length, avail));
    const marker = this.focused ? CURSOR_MARKER : "";
    const cursor = renderFakeCursor(" ");
    const line = `${this.prompt}${dots}${marker}${cursor}${suffix}`;
    return [truncateToWidth(line, w, "")];
  }
}

export function createApiKeyWidget(options: {
  readonly title: string;
  readonly subtitle?: string;
  readonly placeholder?: string;
  readonly onSubmit: (apiKey: string) => void;
  readonly onCancel: () => void;
}): { root: Container; input: SecretInput } {
  const root = new Container();
  root.addChild(new Text(chalk.cyan.bold(options.title), 1, 0));
  if (options.subtitle) {
    root.addChild(new Text(chalk.dim(options.subtitle), 1, 0));
  }
  let errorText: Text | undefined;
  const input = new SecretInput({
    ...(options.placeholder !== undefined && {
      placeholder: options.placeholder,
    }),
  });
  input.onSubmit = (val) => {
    const trimmed = val.trim();
    if (!trimmed) {
      if (!errorText) {
        errorText = new Text(
          chalk.yellow(
            "API key cannot be empty. Paste a key or press Esc to cancel.",
          ),
          1,
          0,
        );
        root.addChild(errorText);
      }
      return;
    }
    options.onSubmit(trimmed);
  };
  input.onEscape = options.onCancel;
  root.addChild(input);
  return { root, input };
}
