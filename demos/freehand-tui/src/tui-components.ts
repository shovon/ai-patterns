// Reusable `@earendil-works/pi-tui` components and themes for Freehand TUI.
// Zero coupling to any controller or agent implementation; every component renders
// deterministically from plain values so it can be unit-tested without a PTY.

import chalk from "chalk";
import {
  Container,
  Input,
  SelectList,
  Text,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type EditorTheme,
  type MarkdownTheme,
  type SelectItem,
  type SelectListTheme,
} from "@earendil-works/pi-tui";
import type { ApprovalReply } from "./approval.ts";
import type { MeterStats } from "./meter.ts";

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

// ── BashCard: live streaming tail + collapsed/expanded summary ──────────────

const MAX_STORED_LINES = 500;
const RUNNING_TAIL_LINES = 10;
const COLLAPSED_TAIL_LINES = 4;

export class BashCard implements Component {
  readonly callId: string;
  readonly command: string;
  private lines: string[] = [];
  private partial = "";
  private totalLines = 0;
  private status: "running" | "ok" | "error" | "denied" = "running";
  private elapsedMs = 0;
  private startedAt = Date.now();
  private expanded = false;

  constructor(callId: string, command: string) {
    this.callId = callId;
    this.command = command;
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

  finish(ok: boolean, elapsedMs: number): void {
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
    const firstCmd = this.command.split("\n")[0] ?? "";
    const multiLineNote = this.command.includes("\n") ? " …" : "";
    const sec = (
      (this.status === "running" ? Date.now() - this.startedAt : this.elapsedMs) /
      1000
    ).toFixed(1);

    const badge =
      this.status === "running"
        ? chalk.yellow("●")
        : this.status === "ok"
          ? chalk.green("✓")
          : this.status === "denied"
            ? chalk.yellow("⊘")
            : chalk.red("✗");
    const suffix =
      this.status === "denied"
        ? chalk.yellow("(denied)")
        : chalk.dim(`(${sec}s)`);
    out.push(
      truncateToWidth(
        `${badge} ${chalk.bold("$")} ${chalk.white(firstCmd + multiLineNote)} ${suffix}`,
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
  readonly modelId: string;
  readonly contextWindow?: number;
  readonly stats: MeterStats;
  readonly yolo: boolean;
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
    const { modelId, contextWindow, stats, yolo, queuedCount, busy } = this.snap;

    const ctxText =
      contextWindow && contextWindow > 0
        ? `ctx ${fmtTokens(stats.context)}/${fmtTokens(contextWindow)} (${Math.min(100, Math.round((stats.context / contextWindow) * 100))}%)`
        : `ctx ${fmtTokens(stats.context)}`;
    const cachePct =
      stats.in > 0 ? Math.round((stats.cached / stats.in) * 100) : 0;

    const parts: string[] = [
      chalk.cyan.bold(modelId),
      chalk.dim(ctxText),
      chalk.dim(`cache ${cachePct}%`),
      chalk.green(`$${stats.dollars.toFixed(3)}`),
    ];
    if (yolo) parts.push(chalk.yellow.bold("YOLO"));
    if (queuedCount > 0) parts.push(chalk.magenta(`queued:${queuedCount}`));

    const right = this.gitBranch
      ? chalk.dim(`${this.cwdLabel} (${this.gitBranch})`)
      : chalk.dim(this.cwdLabel);

    const leftStr = parts.join(chalk.dim(" · "));
    const leftW = visibleWidth(leftStr);
    const rightW = visibleWidth(right);
    const sep = leftW + rightW + 2 <= w ? " ".repeat(w - leftW - rightW) : "  ";
    const line1 = truncateToWidth(`${leftStr}${sep}${right}`, w);

    const hint = busy
      ? "Esc cancel · Enter queues next prompt · Ctrl+O toggle details"
      : "Enter send · Shift+Enter newline · Shift+Tab effort · Ctrl+O details · /model /resume /new /yolo";
    return [line1, truncateToWidth(chalk.dim(hint), w)];
  }
}

// ── Inline Approval & Picker Widgets ────────────────────────────────────────

export function createApprovalWidget(
  command: string,
  onDecide: (reply: ApprovalReply) => void,
  onFocusChange: (target: Component) => void,
): { root: Container; initialFocus: Component } {
  const root = new Container();
  const cmdDisplay =
    command.length > 240 ? `${command.slice(0, 239)}…` : command;
  root.addChild(
    new Text(
      `${chalk.yellow.bold("Allow bash command?")}\n  ${chalk.white("$ " + cmdDisplay)}`,
      1,
      0,
    ),
  );

  const items: SelectItem[] = [
    { value: "allow", label: "Allow once", description: "Run this command" },
    {
      value: "allow_session",
      label: "Always allow (this session)",
      description: "Remember exact command",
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
