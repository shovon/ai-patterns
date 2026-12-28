// Pure command approval policy & sequential unknown-tool guard.
// Zero UI or transport imports; `Runner` implementations inspect `policy.policy(call)`
// and pause via `agentWith()`'s native `pendingToolCalls` stop-and-resume.

import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { toolFailure, type ToolCall } from "@ai-patterns/conversation";
import { sequential, type Answer, type Execute } from "@ai-patterns/agent-loop";

export type Decision = "allow" | "ask" | "deny";
export type Policy = (call: ToolCall) => Decision;

export type ApprovalReply =
  | { kind: "allow" }
  | { kind: "allow_session" }
  | { kind: "deny"; reason?: string };

export type BashPolicyOptions = {
  readonly cwd?: string;
};

export type BashPolicy = {
  readonly policy: Policy;
  readonly isAutoApprove: () => boolean;
  readonly setAutoApprove: (next: boolean) => void;
  readonly allowForSession: (cmd: string) => void;
};

type Token = {
  readonly value: string;
  readonly hasUnquotedWildcard: boolean;
};

const HAS_SHELL_META = /[;&|`$<>()\n\r]/;
const UNQUOTED_WILDCARD = /[*?[\]{}\\]/;
const SENSITIVE_SEGMENT =
  /^(?:\.env(?:\..+)?|\.envrc|auth\.json|credentials\.json|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)|\.git|\.ssh|\.aws|\.gnupg|\.kube)$|\.(?:pem|key|p12|pfx|jks|keystore)$/i;

/**
 * Splits a simple metacharacter-free command into tokens while tracking whether
 * any token contained unquoted shell expansion characters (`*`, `?`, `[`, `{`, `~`, `\`).
 * Returns `undefined` on unterminated quotes.
 */
function tokenizeSimple(cmd: string): Token[] | undefined {
  const tokens: Token[] = [];
  let cur = "";
  let inToken = false;
  let hasUnquotedWildcard = false;
  let quote: "'" | '"' | undefined;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote) {
      if (ch === quote) {
        quote = undefined;
      } else if (quote === '"' && ch === "\\") {
        // Reject backslash escapes inside double quotes conservatively.
        return undefined;
      } else {
        cur += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push({ value: cur, hasUnquotedWildcard });
        cur = "";
        inToken = false;
        hasUnquotedWildcard = false;
      }
      continue;
    }

    inToken = true;
    if (
      UNQUOTED_WILDCARD.test(ch) ||
      (ch === "~" &&
        (cur.length === 0 || cur.endsWith("=") || cur.endsWith(":")))
    ) {
      hasUnquotedWildcard = true;
    }
    cur += ch;
  }

  if (quote) return undefined;
  if (inToken) tokens.push({ value: cur, hasUnquotedWildcard });
  return tokens;
}

const isSensitivePathText = (raw: string): boolean => {
  const normalized = raw.replaceAll("\\", "/");
  for (const part of normalized.split("/")) {
    if (!part) continue;
    if (SENSITIVE_SEGMENT.test(part)) return true;
    // Also catch git object specs like `HEAD:.env`
    const colonIdx = part.lastIndexOf(":");
    if (colonIdx >= 0 && SENSITIVE_SEGMENT.test(part.slice(colonIdx + 1))) {
      return true;
    }
  }
  return false;
};

const isWithinDir = (baseDir: string, targetPath: string): boolean => {
  const rel = relative(baseDir, targetPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const isSafeCwdPath = (token: Token, cwd: string): boolean => {
  const raw = token.value;
  if (!raw || raw === "-") return false;
  if (token.hasUnquotedWildcard || raw.startsWith("~")) return false;
  if (isSensitivePathText(raw)) return false;

  const base = resolve(cwd);
  const abs = resolve(base, raw);
  if (!isWithinDir(base, abs)) return false;
  if (isSensitivePathText(abs)) return false;

  // Verify symlinks do not escape cwd or point to sensitive files.
  if (existsSync(abs)) {
    try {
      const realBase = existsSync(base) ? realpathSync(base) : base;
      const realAbs = realpathSync(abs);
      if (!isWithinDir(realBase, realAbs)) return false;
      if (isSensitivePathText(realAbs)) return false;
    } catch {
      return false;
    }
  }
  return true;
};

const GIT_READONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "branch",
  "show",
  "rev-parse",
]);

const GIT_BRANCH_SAFE_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
  "--list",
  "--color",
  "--no-color",
  "--merged",
  "--no-merged",
  "--abbrev",
  "--no-abbrev",
]);

const GIT_BRANCH_SAFE_PREFIXES = [
  "--sort=",
  "--format=",
  "--color=",
  "--abbrev=",
] as const;

const isSafeGitCommand = (tokens: readonly Token[], cwd: string): boolean => {
  const sub = tokens[1]?.value;
  if (!sub || !GIT_READONLY_SUBCOMMANDS.has(sub)) return false;
  const rest = tokens.slice(2);

  if (sub === "branch") {
    return rest.every(
      (t) =>
        !t.hasUnquotedWildcard &&
        (GIT_BRANCH_SAFE_FLAGS.has(t.value) ||
          GIT_BRANCH_SAFE_PREFIXES.some((p) => t.value.startsWith(p))),
    );
  }

  let afterDoubleDash = false;
  for (const t of rest) {
    const v = t.value;
    if (!afterDoubleDash && v === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && v.startsWith("-")) {
      if (
        v === "--output" ||
        v.startsWith("--output=") ||
        v === "--ext-diff" ||
        v === "--textconv" ||
        v === "--no-index" ||
        v === "--exec" ||
        v.startsWith("--exec=") ||
        v === "--config" ||
        v.startsWith("--config=") ||
        v === "-O" ||
        v.startsWith("-O")
      ) {
        return false;
      }
      continue;
    }
    if (isSensitivePathText(v)) return false;
    if (afterDoubleDash && !isSafeCwdPath(t, cwd)) return false;
    if (!afterDoubleDash && (v.startsWith("/") || v.startsWith("~") || v.includes(".."))) {
      // Allow commit ranges like `HEAD~1..HEAD` or `main..feature`, reject filesystem traversal paths.
      if (v.startsWith("/") || v.startsWith("~") || v.startsWith("../") || v.includes("/../") || v === "..") {
        return false;
      }
    }
  }
  return true;
};

const CAT_SAFE_SHORT = /^-[benstuvAET]+$/;
const CAT_SAFE_LONG = new Set([
  "--number",
  "--number-nonblank",
  "--squeeze-blank",
  "--show-ends",
  "--show-tabs",
  "--show-nonprinting",
  "--show-all",
]);

const HEAD_TAIL_SAFE_SHORT = /^-(?:\d+|[qv]+|[nc]\d+)$/;
const HEAD_TAIL_SAFE_LONG = new Set(["--quiet", "--silent", "--verbose"]);
const HEAD_TAIL_VALUE_FLAGS = new Set(["-n", "--lines", "-c", "--bytes"]);
const HEAD_TAIL_VALUE_PREFIXES = ["--lines=", "--bytes="] as const;

const WC_SAFE_SHORT = /^-[lwcmL]+$/;
const WC_SAFE_LONG = new Set([
  "--lines",
  "--words",
  "--chars",
  "--bytes",
  "--max-line-length",
]);

const LS_SAFE_SHORT = /^-[aAdfFghHiklmnopqrsStuvx1C]+$/;
const LS_SAFE_LONG = new Set([
  "--all",
  "--almost-all",
  "--human-readable",
  "--reverse",
  "--recursive",
  "--classify",
  "--directory",
  "--color",
  "--group-directories-first",
  "--no-group",
]);
const LS_SAFE_VALUE_FLAGS = new Set([
  "-T",
  "--tabsize",
  "-w",
  "--width",
  "--color",
  "--sort",
  "--time",
  "--time-style",
  "--format",
]);
const LS_SAFE_VALUE_PREFIXES = [
  "--tabsize=",
  "--width=",
  "--color=",
  "--sort=",
  "--time=",
  "--time-style=",
  "--format=",
] as const;

const isSafeFileReaderFlag = (
  cmdName: string,
  v: string,
): "bool" | "value" | "reject" => {
  switch (cmdName) {
    case "cat":
      return CAT_SAFE_SHORT.test(v) || CAT_SAFE_LONG.has(v) ? "bool" : "reject";
    case "head":
    case "tail":
      if (HEAD_TAIL_VALUE_FLAGS.has(v)) return "value";
      if (
        HEAD_TAIL_SAFE_SHORT.test(v) ||
        HEAD_TAIL_SAFE_LONG.has(v) ||
        HEAD_TAIL_VALUE_PREFIXES.some((p) => v.startsWith(p))
      ) {
        return "bool";
      }
      return "reject";
    case "wc":
      return WC_SAFE_SHORT.test(v) || WC_SAFE_LONG.has(v) ? "bool" : "reject";
    case "ls":
      if (LS_SAFE_VALUE_FLAGS.has(v)) return "value";
      if (
        LS_SAFE_SHORT.test(v) ||
        LS_SAFE_LONG.has(v) ||
        LS_SAFE_VALUE_PREFIXES.some((p) => v.startsWith(p))
      ) {
        return "bool";
      }
      return "reject";
    default:
      return "reject";
  }
};

const isSafeFileReaderCommand = (
  cmdName: string,
  tokens: readonly Token[],
  cwd: string,
): boolean => {
  let afterDoubleDash = false;

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    const v = t.value;
    if (!afterDoubleDash && v === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && v.startsWith("-") && v.length > 1) {
      const kind = isSafeFileReaderFlag(cmdName, v);
      if (kind === "reject") return false;
      if (kind === "value") {
        if (i + 1 >= tokens.length) return false;
        i++;
      }
      continue;
    }
    if (!isSafeCwdPath(t, cwd)) return false;
  }
  return true;
};

// Strict allowlist for ripgrep flags: omits all ignore/hidden/type/glob/exec
// overrides (`-g`, `--glob`, `-t`/`--type`, `--type-add`, `--hidden`, `--no-ignore*`,
// `-u`, `-L`/`--follow`, `-f`/`--file`, `--pre`, `--hostname-bin`, etc.).
const RG_SAFE_SHORT_BOOL = /^-[isSnNHIlcvwxFoqU0]+$/;
const RG_SAFE_LONG_BOOL = new Set([
  "--ignore-case",
  "--case-sensitive",
  "--smart-case",
  "--line-number",
  "--no-line-number",
  "--with-filename",
  "--no-filename",
  "--files-with-matches",
  "--files-without-match",
  "--files",
  "--count",
  "--count-matches",
  "--invert-match",
  "--word-regexp",
  "--line-regexp",
  "--fixed-strings",
  "--only-matching",
  "--quiet",
  "--multiline",
  "--multiline-dotall",
  "--no-heading",
  "--heading",
  "--vimgrep",
  "--json",
  "--stats",
  "--column",
  "--no-messages",
  "--null",
]);
const RG_SAFE_VALUE_FLAGS = new Set([
  "-e",
  "--regexp",
  "-A",
  "--after-context",
  "-B",
  "--before-context",
  "-C",
  "--context",
  "-m",
  "--max-count",
  "--max-depth",
  "--color",
  "--sort",
  "--sortr",
]);
const RG_SAFE_VALUE_PREFIXES = [
  "--regexp=",
  "--after-context=",
  "--before-context=",
  "--context=",
  "--max-count=",
  "--max-depth=",
  "--color=",
  "--sort=",
  "--sortr=",
] as const;

const isSafeRgCommand = (tokens: readonly Token[], cwd: string): boolean => {
  let afterDoubleDash = false;
  let hasExplicitPattern = false;
  const positionals: Token[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    const v = t.value;
    if (!afterDoubleDash && v === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && v.startsWith("-") && v.length > 1) {
      if (RG_SAFE_VALUE_FLAGS.has(v)) {
        if (i + 1 >= tokens.length) return false;
        if (v === "-e" || v === "--regexp") hasExplicitPattern = true;
        i++;
        continue;
      }
      if (RG_SAFE_VALUE_PREFIXES.some((p) => v.startsWith(p))) {
        if (v.startsWith("--regexp=")) hasExplicitPattern = true;
        continue;
      }
      if (RG_SAFE_SHORT_BOOL.test(v) || RG_SAFE_LONG_BOOL.has(v)) {
        if (v === "--files") hasExplicitPattern = true;
        continue;
      }
      return false;
    }
    positionals.push(t);
  }

  // First positional is the search pattern unless `-e`/`--regexp` was passed.
  const pathArgs = hasExplicitPattern ? positionals : positionals.slice(1);
  return pathArgs.every((p) => isSafeCwdPath(p, cwd));
};

const isSafeReadOnlyCommand = (cmd: string, cwd: string): boolean => {
  if (HAS_SHELL_META.test(cmd)) return false;
  const tokens = tokenizeSimple(cmd);
  if (!tokens || tokens.length === 0) return false;
  // Reject any token with unquoted shell glob/brace/tilde/escape expansions
  // so bash cannot expand a pattern or flag argument into extra path args.
  if (tokens.some((t) => t.hasUnquotedWildcard)) return false;

  const name = tokens[0]!.value;

  switch (name) {
    case "pwd":
    case "whoami":
      return tokens.length === 1;
    case "uname":
      return tokens.slice(1).every((t) => /^-[asnrvmpio]+$/.test(t.value));
    case "which":
      return (
        tokens.length >= 2 &&
        tokens
          .slice(1)
          .every((t) => !t.hasUnquotedWildcard && (t.value === "-a" || /^[A-Za-z0-9._+-]+$/.test(t.value)))
      );
    case "date":
      return tokens
        .slice(1)
        .every(
          (t) =>
            !t.hasUnquotedWildcard &&
            (t.value === "-u" || t.value === "--utc" || t.value.startsWith("+")),
        );
    case "node":
    case "npm":
      return (
        tokens.length === 2 &&
        (tokens[1]!.value === "-v" || tokens[1]!.value === "--version")
      );
    case "git":
      return isSafeGitCommand(tokens, cwd);
    case "cat":
    case "head":
    case "tail":
    case "wc":
    case "ls":
      return isSafeFileReaderCommand(name, tokens, cwd);
    case "rg":
      return isSafeRgCommand(tokens, cwd);
    default:
      return false;
  }
};

const rawCommand = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");

export function createBashPolicy(
  initialAutoApprove = false,
  options: BashPolicyOptions = {},
): BashPolicy {
  let autoApprove = initialAutoApprove;
  const sessionAllowed = new Set<string>();
  const cwd = options.cwd ?? process.cwd();

  const policy: Policy = (call) => {
    if (autoApprove) return "allow";
    if (call.name !== "bash") return "ask";
    const cmd = rawCommand(call).trim();
    if (!cmd) return "allow";
    if (sessionAllowed.has(cmd)) return "allow";
    if (isSafeReadOnlyCommand(cmd, cwd)) return "allow";
    return "ask";
  };

  return {
    policy,
    isAutoApprove: () => autoApprove,
    setAutoApprove: (next: boolean) => {
      autoApprove = next;
    },
    allowForSession: (cmd: string) => {
      const trimmed = cmd.trim();
      if (trimmed) sessionAllowed.add(trimmed);
    },
  };
}

/**
 * Sequential `Execute` dispatcher that answers every call (returning `toolFailure`
 * for unknown tools so `loopWith` never exits with an orphaned `tool_call`).
 */
export const strictSequential = (answer: Answer): Execute =>
  sequential(async (call, signal) => {
    const res = await answer(call, signal);
    if (res !== null) return res;
    return toolFailure(call, new Error(`unknown tool: ${call.name}`));
  });
