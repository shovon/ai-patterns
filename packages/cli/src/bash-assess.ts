// Bash tool self-assessment: read-only cwd allowlists, sensitive-path & symlink
// boundary checks, human-readable presentation, and opaque session-allow scope.
// Lives with the bash tool rather than inside the generic harness triage layer.

import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { ToolCall } from "@ai-patterns/conversation";
import type { ToolAssessment, ToolConcern, ToolPresentation } from "./tools.ts";

type Token = {
  readonly value: string;
  readonly hasUnquotedWildcard: boolean;
};

type PathCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly concern: ToolConcern };

const HAS_SHELL_META = /[;&|`$<>()\n\r]/;
const UNQUOTED_WILDCARD = /[*?[\]{}\\]/;
const SENSITIVE_SEGMENT =
  /^(?:\.env(?:\..+)?|\.envrc|auth\.json|credentials\.json|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)|\.git|\.ssh|\.aws|\.gnupg|\.kube)$|\.(?:pem|key|p12|pfx|jks|keystore)$/i;

/**
 * Splits a simple metacharacter-free command into tokens while tracking whether
 * any token contained unquoted shell expansion characters (`*`, `?`, `[`, `{`, `~`, `\`).
 * Returns `undefined` on unterminated quotes or backslash escapes inside double quotes.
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

const checkSafeCwdPath = (token: Token, cwd: string): PathCheck => {
  const raw = token.value;
  if (!raw || raw === "-") {
    return { ok: false, concern: { level: "confirm", reason: "reads from stdin or empty path" } };
  }
  if (token.hasUnquotedWildcard) {
    return { ok: false, concern: { level: "confirm", reason: "uses shell expansion or globbing" } };
  }
  if (raw.startsWith("~")) {
    return { ok: false, concern: { level: "danger", reason: "accesses path outside workspace" } };
  }
  if (isSensitivePathText(raw)) {
    return { ok: false, concern: { level: "danger", reason: "references sensitive path" } };
  }

  const base = resolve(cwd);
  const abs = resolve(base, raw);
  if (!isWithinDir(base, abs)) {
    return { ok: false, concern: { level: "danger", reason: "accesses path outside workspace" } };
  }
  if (isSensitivePathText(abs)) {
    return { ok: false, concern: { level: "danger", reason: "references sensitive path" } };
  }

  // Verify symlinks do not escape cwd or point to sensitive files.
  if (existsSync(abs)) {
    try {
      const realBase = existsSync(base) ? realpathSync(base) : base;
      const realAbs = realpathSync(abs);
      if (!isWithinDir(realBase, realAbs)) {
        return {
          ok: false,
          concern: { level: "danger", reason: "symlink escapes workspace" },
        };
      }
      if (isSensitivePathText(realAbs)) {
        return {
          ok: false,
          concern: { level: "danger", reason: "symlink targets sensitive path" },
        };
      }
    } catch {
      return {
        ok: false,
        concern: { level: "danger", reason: "cannot verify path within workspace" },
      };
    }
  }
  return { ok: true };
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

const classifyGitCommand = (tokens: readonly Token[], cwd: string): ToolConcern => {
  const sub = tokens[1]?.value;
  if (!sub || !GIT_READONLY_SUBCOMMANDS.has(sub)) {
    return {
      level: "confirm",
      reason: sub ? `mutating or non-read-only git subcommand (${sub})` : "non-read-only git command",
    };
  }
  const rest = tokens.slice(2);

  if (sub === "branch") {
    const safe = rest.every(
      (t) =>
        !t.hasUnquotedWildcard &&
        (GIT_BRANCH_SAFE_FLAGS.has(t.value) ||
          GIT_BRANCH_SAFE_PREFIXES.some((p) => t.value.startsWith(p))),
    );
    return safe
      ? { level: "none" }
      : { level: "confirm", reason: "mutating or non-read-only git branch arguments" };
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
        return { level: "danger", reason: `uses unsafe git flag (${v})` };
      }
      continue;
    }
    if (isSensitivePathText(v)) {
      return { level: "danger", reason: "references sensitive path" };
    }
    if (afterDoubleDash) {
      const check = checkSafeCwdPath(t, cwd);
      if (!check.ok) return check.concern;
    } else if (
      v.startsWith("/") ||
      v.startsWith("~") ||
      v.startsWith("../") ||
      v.includes("/../") ||
      v === ".."
    ) {
      // Allow commit ranges like `HEAD~1..HEAD` or `main..feature`, flag filesystem traversal paths.
      return { level: "danger", reason: "accesses path outside workspace" };
    }
  }
  return { level: "none" };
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

const classifyFileReaderCommand = (
  cmdName: string,
  tokens: readonly Token[],
  cwd: string,
): ToolConcern => {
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
      if (kind === "reject") {
        return {
          level: "confirm",
          reason: `uses non-allowlisted ${cmdName} flag (${v})`,
        };
      }
      if (kind === "value") {
        if (i + 1 >= tokens.length) {
          return {
            level: "confirm",
            reason: `missing value for ${cmdName} flag (${v})`,
          };
        }
        i++;
      }
      continue;
    }
    const check = checkSafeCwdPath(t, cwd);
    if (!check.ok) return check.concern;
  }
  return { level: "none" };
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

const classifyRgCommand = (tokens: readonly Token[], cwd: string): ToolConcern => {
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
      if (
        v === "--pre" ||
        v.startsWith("--pre=") ||
        v === "--hostname-bin" ||
        v.startsWith("--hostname-bin=")
      ) {
        return { level: "danger", reason: `uses command-executing rg flag (${v})` };
      }
      if (RG_SAFE_VALUE_FLAGS.has(v)) {
        if (i + 1 >= tokens.length) {
          return { level: "confirm", reason: `missing value for rg flag (${v})` };
        }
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
      return { level: "confirm", reason: `uses non-allowlisted rg flag (${v})` };
    }
    positionals.push(t);
  }

  // First positional is the search pattern unless `-e`/`--regexp`/`--files` was passed.
  const pathArgs = hasExplicitPattern ? positionals : positionals.slice(1);
  for (const p of pathArgs) {
    const check = checkSafeCwdPath(p, cwd);
    if (!check.ok) return check.concern;
  }
  return { level: "none" };
};

const classifyBashCommand = (cmd: string, cwd: string): ToolConcern => {
  if (HAS_SHELL_META.test(cmd)) {
    const roughTokens = cmd.split(/[\s;&|`$<>()]+/).filter(Boolean);
    if (roughTokens.some((tok) => isSensitivePathText(tok))) {
      return {
        level: "danger",
        reason: "references sensitive path with shell metacharacters",
      };
    }
    return { level: "confirm", reason: "contains shell metacharacters" };
  }

  const tokens = tokenizeSimple(cmd);
  if (!tokens || tokens.length === 0) {
    return { level: "confirm", reason: "contains complex shell quoting" };
  }

  // Reject any token with unquoted shell glob/brace/tilde/escape expansions
  // so bash cannot expand a pattern or flag argument into extra path args.
  if (tokens.some((t) => t.hasUnquotedWildcard)) {
    if (
      tokens.some((t) => t.value.startsWith("~") || isSensitivePathText(t.value))
    ) {
      return {
        level: "danger",
        reason: "uses shell expansion on home or sensitive path",
      };
    }
    return { level: "confirm", reason: "uses shell expansion or globbing" };
  }

  const name = tokens[0]!.value;

  switch (name) {
    case "pwd":
    case "whoami":
      return tokens.length === 1
        ? { level: "none" }
        : { level: "confirm", reason: `unexpected arguments for ${name}` };
    case "uname":
      return tokens.slice(1).every((t) => /^-[asnrvmpio]+$/.test(t.value))
        ? { level: "none" }
        : { level: "confirm", reason: "uses non-allowlisted uname flags" };
    case "which":
      return tokens.length >= 2 &&
        tokens
          .slice(1)
          .every(
            (t) =>
              !t.hasUnquotedWildcard &&
              (t.value === "-a" || /^[A-Za-z0-9._+-]+$/.test(t.value)),
          )
        ? { level: "none" }
        : { level: "confirm", reason: "uses non-allowlisted which arguments" };
    case "date":
      return tokens
        .slice(1)
        .every(
          (t) =>
            !t.hasUnquotedWildcard &&
            (t.value === "-u" || t.value === "--utc" || t.value.startsWith("+")),
        )
        ? { level: "none" }
        : { level: "confirm", reason: "uses non-allowlisted date arguments" };
    case "node":
    case "npm":
      return tokens.length === 2 &&
        (tokens[1]!.value === "-v" || tokens[1]!.value === "--version")
        ? { level: "none" }
        : { level: "confirm", reason: `runs ${name} command` };
    case "git":
      return classifyGitCommand(tokens, cwd);
    case "cat":
    case "head":
    case "tail":
    case "wc":
    case "ls":
      return classifyFileReaderCommand(name, tokens, cwd);
    case "rg":
      return classifyRgCommand(tokens, cwd);
    default:
      if (tokens.slice(1).some((t) => isSensitivePathText(t.value))) {
        return { level: "danger", reason: "references sensitive path" };
      }
      return {
        level: "confirm",
        reason: `runs external or mutating command (${name})`,
      };
  }
};

const rawCommand = (call: ToolCall): string =>
  String((call.input as { command?: string } | null)?.command ?? "");

export function assessBashCall(
  call: ToolCall,
  cwd: string = process.cwd(),
): ToolAssessment {
  const raw = rawCommand(call);
  const trimmed = raw.trim();
  const presentation: ToolPresentation = trimmed
    ? { prefix: "$", detail: raw, label: `$ ${raw}` }
    : { prefix: "$", detail: "bash", label: "bash" };

  if (!trimmed) {
    return {
      presentation,
      concern: { level: "none" },
    };
  }

  const concern = classifyBashCommand(trimmed, cwd);
  const scopePreview =
    trimmed.length > 60 ? `${trimmed.slice(0, 59)}…` : trimmed;
  return {
    presentation,
    concern,
    scope: {
      key: `bash:${trimmed}`,
      label: `Allow \`${scopePreview}\` (this session)`,
    },
  };
}
