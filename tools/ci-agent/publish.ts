#!/usr/bin/env -S node -C @ai-patterns/source
// Deterministic outer publish step for GitHub Actions.
// Runs OUTSIDE the LLM with scoped GITHUB_TOKEN: upserts issue comments, writes
// step summaries/outputs, and (only when `status === "ready_for_pr"` and diff policy
// re-verification passes) pushes `agent/issue-<N>` and opens/updates a PR.

import { execFile } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  DEFAULT_MAX_CHANGED_FILES,
  checkDiffPolicy,
  countChangedDiffLines,
  parsePorcelainZ,
} from "./gate.ts";

const execFileAsync = promisify(execFile);

export type PublishResultManifest =
  | {
      readonly mode: "triage";
      readonly status: string;
      readonly exitReason: string;
      readonly lowHangingFruit: boolean;
      readonly suggestedLabels: readonly string[];
      readonly error?: string;
    }
  | {
      readonly mode: "implement";
      readonly status: string;
      readonly exitReason: string;
      readonly prTitle?: string;
      readonly prBody?: string;
      readonly changedFiles: readonly string[];
      readonly error?: string;
    };

export type ExistingComment = {
  readonly id: number;
  readonly body?: string | null;
};

export const branchNameForIssue = (issueNumber: number): string =>
  `agent/issue-${issueNumber}`;

export const commentMarkerForMode = (mode: "triage" | "implement"): string =>
  mode === "triage"
    ? "<!-- ai-patterns-ci:triage -->"
    : "<!-- ai-patterns-ci:implement -->";

/** Returns the ID of the most recent comment containing `marker`, if any. */
export const findExistingBotCommentId = (
  comments: readonly ExistingComment[],
  marker: string,
): number | undefined => {
  for (let i = comments.length - 1; i >= 0; i--) {
    if (comments[i].body?.includes(marker)) {
      return comments[i].id;
    }
  }
  return undefined;
};

/** Appends a PR link and/or Actions workflow run link cleanly to a comment. */
export const decorateComment = (
  markdown: string,
  links: { readonly prUrl?: string; readonly runUrl?: string },
): string => {
  const extras: string[] = [];
  if (links.prUrl) extras.push(`**PR:** ${links.prUrl}`);
  if (links.runUrl) extras.push(`[Workflow run & artifacts](${links.runUrl})`);
  if (extras.length === 0) return markdown;
  return `${markdown.trimEnd()}\n\n${extras.join(" · ")}\n`;
};

/** Formats single-line `key=value` entries for `$GITHUB_OUTPUT`. */
export const formatGitHubOutputs = (
  manifest: PublishResultManifest,
  prUrl?: string,
): string => {
  const lines = [
    `mode=${manifest.mode}`,
    `status=${manifest.status}`,
    `exit_reason=${manifest.exitReason}`,
  ];
  if (manifest.mode === "triage") {
    lines.push(`low_hanging_fruit=${manifest.lowHangingFruit ? "true" : "false"}`);
  }
  if (prUrl) {
    lines.push(`pr_url=${prUrl}`);
  }
  return `${lines.join("\n")}\n`;
};

// ── GitHub & git shell helpers (deterministic, zero LLM) ─────────────────────

const runBin = async (
  bin: string,
  args: readonly string[],
  cwd: string,
): Promise<string> => {
  const { stdout } = await execFileAsync(bin, [...args], {
    cwd,
    env: process.env,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
};

const upsertIssueComment = async (
  cwd: string,
  repoSlug: string,
  issueNumber: number,
  marker: string,
  body: string,
): Promise<void> => {
  const raw = await runBin(
    "gh",
    [
      "api",
      `repos/${repoSlug}/issues/${issueNumber}/comments?per_page=100`,
    ],
    cwd,
  );
  const comments = JSON.parse(raw) as ExistingComment[];
  const existingId = findExistingBotCommentId(comments, marker);

  if (existingId !== undefined) {
    await runBin(
      "gh",
      [
        "api",
        "--method",
        "PATCH",
        `repos/${repoSlug}/issues/comments/${existingId}`,
        "-f",
        `body=${body}`,
      ],
      cwd,
    );
  } else {
    await runBin(
      "gh",
      [
        "api",
        "--method",
        "POST",
        `repos/${repoSlug}/issues/${issueNumber}/comments`,
        "-f",
        `body=${body}`,
      ],
      cwd,
    );
  }
};

const pushAndOpenPr = async (opts: {
  readonly cwd: string;
  readonly issueNumber: number;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  readonly maxFiles: number;
  readonly draft: boolean;
}): Promise<string> => {
  const { cwd, issueNumber, baseBranch, title, body, maxFiles, draft } = opts;

  // Defense-in-depth: re-verify diff policy directly before staging/pushing.
  const porcelain = await runBin("git", ["status", "--porcelain", "-z"], cwd);
  const changedFiles = parsePorcelainZ(porcelain);
  const diff = await runBin("git", ["diff", "HEAD"], cwd);
  const violation = checkDiffPolicy(
    changedFiles,
    countChangedDiffLines(diff),
    { maxFiles },
  );
  if (violation) {
    throw new Error(`publish aborted by diff policy: ${violation.message}`);
  }

  const branch = branchNameForIssue(issueNumber);
  await runBin("gh", ["auth", "setup-git"], cwd);
  await runBin("git", ["config", "user.name", "github-actions[bot]"], cwd);
  await runBin(
    "git",
    [
      "config",
      "user.email",
      "41898282+github-actions[bot]@users.noreply.github.com",
    ],
    cwd,
  );
  await runBin("git", ["checkout", "-B", branch], cwd);
  await runBin("git", ["add", "-A"], cwd);
  await runBin("git", ["commit", "-m", title], cwd);
  await runBin("git", ["push", "--force", "origin", `HEAD:refs/heads/${branch}`], cwd);

  // Reuse an existing open PR for this deterministic branch, or open a new Draft PR.
  const existingRaw = await runBin(
    "gh",
    [
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "open",
      "--json",
      "number,url",
    ],
    cwd,
  );
  const existing = JSON.parse(existingRaw) as { number: number; url: string }[];

  if (existing.length > 0) {
    await runBin(
      "gh",
      [
        "pr",
        "edit",
        String(existing[0].number),
        "--title",
        title,
        "--body",
        body,
      ],
      cwd,
    );
    return existing[0].url;
  }

  const createArgs = [
    "pr",
    "create",
    ...(draft ? ["--draft"] : []),
    "--base",
    baseBranch,
    "--head",
    branch,
    "--title",
    title,
    "--body",
    body,
  ];
  const created = await runBin("gh", createArgs, cwd);
  return created.trim();
};

async function main() {
  const { values } = parseArgs({
    options: {
      "out-dir": { type: "string" },
      issue: { type: "string" },
      repo: { type: "string" },
      "repo-slug": { type: "string" },
      "base-branch": { type: "string", default: "main" },
      "run-url": { type: "string" },
      "max-files": { type: "string" },
      draft: { type: "boolean", default: false },
    },
  });

  if (!values["out-dir"] || !values.issue) {
    throw new Error("require --out-dir <dir> and --issue <N>");
  }

  const outDir = resolve(values["out-dir"]);
  const cwd = resolve(values.repo ?? process.cwd());
  const issueNumber = Number(values.issue);
  const repoSlug = values["repo-slug"] ?? process.env.GITHUB_REPOSITORY;
  if (!repoSlug) {
    throw new Error("require --repo-slug or GITHUB_REPOSITORY");
  }
  const baseBranch = values["base-branch"] ?? "main";
  const runUrl = values["run-url"];
  const maxFiles = values["max-files"]
    ? Number(values["max-files"])
    : DEFAULT_MAX_CHANGED_FILES;

  const manifestPath = join(outDir, "result.json");
  const summaryPath = join(outDir, "summary.md");
  if (!existsSync(manifestPath) || !existsSync(summaryPath)) {
    throw new Error(`missing result.json or summary.md in ${outDir}`);
  }

  const manifest = JSON.parse(
    readFileSync(manifestPath, "utf8"),
  ) as PublishResultManifest;
  const rawSummary = readFileSync(summaryPath, "utf8");

  let prUrl: string | undefined;
  if (
    manifest.mode === "implement" &&
    manifest.status === "ready_for_pr" &&
    manifest.prTitle &&
    manifest.prBody
  ) {
    const prBody = runUrl
      ? `${manifest.prBody.trimEnd()}\n\n[Workflow run & artifacts](${runUrl})\n`
      : manifest.prBody;
    prUrl = await pushAndOpenPr({
      cwd,
      issueNumber,
      baseBranch,
      title: manifest.prTitle,
      body: prBody,
      maxFiles,
      draft: Boolean(values.draft),
    });
  }

  const commentBody = decorateComment(rawSummary, { prUrl, runUrl });
  await upsertIssueComment(
    cwd,
    repoSlug,
    issueNumber,
    commentMarkerForMode(manifest.mode),
    commentBody,
  );

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${commentBody}\n`, "utf8");
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      formatGitHubOutputs(manifest, prUrl),
      "utf8",
    );
  }

  process.stdout.write(
    `[ci-agent:publish] mode=${manifest.mode} issue=#${issueNumber} status=${manifest.status}${prUrl ? ` pr=${prUrl}` : ""}\n`,
  );
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    process.stderr.write(
      `[ci-agent:publish] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
