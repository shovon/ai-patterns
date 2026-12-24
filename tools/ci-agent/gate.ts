// Deterministic non-LLM verification gate and isolated git worktree helper.
// Runs outside the model loop before any branch push or Draft PR creation.

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cleanCiEnv, execCommand } from "./shell.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_CHANGED_FILES = 5;
export const DEFAULT_MAX_DIFF_LINES = 400;

/** Path prefixes/names the coding agent is never allowed to touch. */
export const DEFAULT_PROTECTED_PATTERNS: readonly RegExp[] = [
  /^\.github\//,
  /^\.git\//,
  /(?:^|\/)\.env(?:\..+)?$/,
];

export type DiffPolicyOptions = {
  readonly maxFiles?: number;
  readonly maxDiffLines?: number;
  readonly protectedPatterns?: readonly RegExp[];
};

export type DiffPolicyViolation =
  | { readonly kind: "empty_diff"; readonly message: string }
  | {
      readonly kind: "protected_path";
      readonly files: readonly string[];
      readonly message: string;
    }
  | {
      readonly kind: "too_many_files";
      readonly count: number;
      readonly maxFiles: number;
      readonly message: string;
    }
  | {
      readonly kind: "diff_too_large";
      readonly lines: number;
      readonly maxDiffLines: number;
      readonly message: string;
    };

/** Pure policy validator over changed file paths and diff line count. */
export const checkDiffPolicy = (
  changedFiles: readonly string[],
  diffLines: number,
  opts: DiffPolicyOptions = {},
): DiffPolicyViolation | null => {
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_CHANGED_FILES;
  const maxDiffLines = opts.maxDiffLines ?? DEFAULT_MAX_DIFF_LINES;
  const protectedPatterns =
    opts.protectedPatterns ?? DEFAULT_PROTECTED_PATTERNS;

  if (changedFiles.length === 0) {
    return {
      kind: "empty_diff",
      message: "no files were modified in the working tree",
    };
  }

  const forbidden = changedFiles.filter((file) =>
    protectedPatterns.some((pattern) => pattern.test(file)),
  );
  if (forbidden.length > 0) {
    return {
      kind: "protected_path",
      files: forbidden,
      message: `protected path(s) modified: ${forbidden.join(", ")}`,
    };
  }

  if (changedFiles.length > maxFiles) {
    return {
      kind: "too_many_files",
      count: changedFiles.length,
      maxFiles,
      message: `${changedFiles.length} files changed (cap is ${maxFiles} for low-hanging-fruit mode)`,
    };
  }

  if (diffLines > maxDiffLines) {
    return {
      kind: "diff_too_large",
      lines: diffLines,
      maxDiffLines,
      message: `diff has ${diffLines} changed lines (cap is ${maxDiffLines})`,
    };
  }

  return null;
};

export type CheckSpec = {
  readonly name: string;
  readonly command: string;
  readonly timeoutSec?: number;
};

export type CheckOutcome = {
  readonly name: string;
  readonly command: string;
  readonly ok: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly outputTail: string;
};

export const DEFAULT_REPO_CHECKS: readonly CheckSpec[] = [
  { name: "typecheck", command: "npm run typecheck", timeoutSec: 180 },
  { name: "lint", command: "npm run lint", timeoutSec: 180 },
  { name: "test", command: "npm test", timeoutSec: 240 },
];

export const SITE_REPO_CHECKS: readonly CheckSpec[] = [
  { name: "site:typecheck", command: "npm --prefix site run typecheck", timeoutSec: 180 },
  { name: "site:test", command: "npm --prefix site test", timeoutSec: 180 },
  { name: "site:build", command: "npm --prefix site run build", timeoutSec: 240 },
];

/** Selects default checks, adding the `site/` suite whenever any changed file lives under `site/`. */
export const selectDefaultChecks = (
  changedFiles: readonly string[],
): readonly CheckSpec[] =>
  changedFiles.some((f) => f.startsWith("site/"))
    ? [...DEFAULT_REPO_CHECKS, ...SITE_REPO_CHECKS]
    : DEFAULT_REPO_CHECKS;

export type GateResult = {
  readonly ok: boolean;
  readonly reason?: string;
  readonly violation?: DiffPolicyViolation;
  readonly changedFiles: readonly string[];
  readonly diffLines: number;
  readonly diffStat: string;
  readonly diff: string;
  readonly checks: readonly CheckOutcome[];
};

const git = async (cwd: string, args: readonly string[]): Promise<string> => {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: cleanCiEnv(),
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
};

/** Parses `git status --porcelain -z` into unique repo-relative file paths. */
export const parsePorcelainZ = (raw: string): string[] => {
  if (!raw) return [];
  const entries = raw.split("\0").filter(Boolean);
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (path) files.push(path);
    // Renames/copies emit a second NUL-delimited original path; skip it.
    if (status[0] === "R" || status[0] === "C") i++;
  }
  return [...new Set(files)];
};

const isLockfileDiffHeader = (line: string): boolean =>
  /^diff --git a\/(?:.*\/)?package-lock\.json /.test(line);

/** Counts changed +/- lines in a unified diff, ignoring `package-lock.json` sections. */
export const countChangedDiffLines = (diff: string): number => {
  let count = 0;
  let inLockfile = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      inLockfile = isLockfileDiffHeader(line);
      continue;
    }
    if (inLockfile) continue;
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      count++;
    }
  }
  return count;
};

/**
 * Deterministic exit gate: inspects git status/diff against policy caps, then
 * executes the repository's real verification commands outside the LLM.
 */
export async function runVerificationGate(
  cwd: string,
  opts: DiffPolicyOptions & {
    readonly checks?: readonly CheckSpec[];
    readonly signal?: AbortSignal;
  } = {},
): Promise<GateResult> {
  const porcelain = await git(cwd, ["status", "--porcelain", "-z"]);
  const changedFiles = parsePorcelainZ(porcelain);

  // Stage untracked files with intent-to-add (`-N`) only when capturing diff,
  // or compute diff cleanly against HEAD for tracked + untracked files.
  const trackedDiff = await git(cwd, ["diff", "HEAD"]);
  const untrackedRaw = await git(cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const untracked = untrackedRaw.split("\0").filter(Boolean);

  let untrackedDiff = "";
  for (const file of untracked) {
    try {
      await execFileAsync("git", ["diff", "--no-index", "--", "/dev/null", file], {
        cwd,
        env: cleanCiEnv(),
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      const e = err as { code?: number; stdout?: string };
      // `git diff --no-index` exits 1 when differences exist.
      if (e.code === 1 && e.stdout) {
        untrackedDiff += e.stdout;
      }
    }
  }

  const diff = `${trackedDiff}${untrackedDiff}`;
  const diffStat = (await git(cwd, ["diff", "HEAD", "--stat"])).trim();
  const diffLines = countChangedDiffLines(diff);

  const violation = checkDiffPolicy(changedFiles, diffLines, opts);
  if (violation) {
    return {
      ok: false,
      reason: violation.message,
      violation,
      changedFiles,
      diffLines,
      diffStat,
      diff,
      checks: [],
    };
  }

  const checks: CheckOutcome[] = [];
  const checkSpecs = opts.checks ?? selectDefaultChecks(changedFiles);
  for (const spec of checkSpecs) {
    const start = Date.now();
    const res = await execCommand(cwd, spec.command, {
      timeoutSec: spec.timeoutSec ?? 180,
      signal: opts.signal,
    });
    const ok = res.exitCode === 0 && !res.timedOut && !res.overflowed;
    const outputTail = res.output.trim().slice(-2_000);
    checks.push({
      name: spec.name,
      command: spec.command,
      ok,
      exitCode: res.exitCode,
      durationMs: Date.now() - start,
      outputTail,
    });
    if (!ok) {
      return {
        ok: false,
        reason: `verification check '${spec.name}' failed (exit ${res.exitCode})`,
        changedFiles,
        diffLines,
        diffStat,
        diff,
        checks,
      };
    }
  }

  return {
    ok: true,
    changedFiles,
    diffLines,
    diffStat,
    diff,
    checks,
  };
}

// ── Isolated detached git worktree for safe local dry-runs ───────────────────

const linkWorkspaceNodeModules = (repoDir: string, worktreeDir: string) => {
  for (const dir of ["node_modules", join("site", "node_modules")]) {
    const src = join(repoDir, dir);
    const dst = join(worktreeDir, dir);
    if (existsSync(src) && !existsSync(dst)) {
      symlinkSync(src, dst, "dir");
    }
  }
  for (const parent of ["packages", "demos"]) {
    const srcParent = join(repoDir, parent);
    const dstParent = join(worktreeDir, parent);
    if (!existsSync(srcParent) || !existsSync(dstParent)) continue;
    for (const entry of readdirSync(srcParent)) {
      const srcNm = join(srcParent, entry, "node_modules");
      const dstNm = join(dstParent, entry, "node_modules");
      if (existsSync(srcNm) && existsSync(join(dstParent, entry)) && !existsSync(dstNm)) {
        symlinkSync(srcNm, dstNm, "dir");
      }
    }
  }
};

/**
 * Runs `fn` inside a fresh detached `git worktree` at `HEAD` and always removes it on exit.
 * Keeps the user's real working tree completely untouched during local `--dry-run` testing.
 */
export async function withTempWorktree<T>(
  repoDir: string,
  fn: (worktreeDir: string) => Promise<T>,
): Promise<T> {
  const worktreeDir = mkdtempSync(join(tmpdir(), "ci-agent-wt-"));
  try {
    await git(repoDir, ["worktree", "add", "--detach", worktreeDir, "HEAD"]);
    linkWorkspaceNodeModules(repoDir, worktreeDir);
    return await fn(worktreeDir);
  } finally {
    try {
      await git(repoDir, ["worktree", "remove", "--force", worktreeDir]);
    } catch {
      rmSync(worktreeDir, { recursive: true, force: true });
    }
  }
}
