import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseMessages,
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type ToolCall,
} from "@ai-patterns/conversation";
import {
  BudgetError,
  capped,
  createMeter,
  retryTransient,
  withMeter,
} from "./meter.ts";
import { cleanCiEnv, execCommand, resolveInsideRepo } from "./shell.ts";
import {
  checkDiffPolicy,
  countChangedDiffLines,
  runVerificationGate,
  selectDefaultChecks,
  withTempWorktree,
} from "./gate.ts";
import {
  implementIssue,
  triageIssue,
  writeArtifactBundle,
  type IssueInput,
} from "./runner.ts";
import {
  branchNameForIssue,
  commentMarkerForMode,
  decorateComment,
  findExistingBotCommentId,
  formatGitHubOutputs,
} from "./publish.ts";

// ── Helpers ──────────────────────────────────────────────────────────────────

const stopWithUsage = (input = 1000, output = 200): End => ({
  type: "end",
  reason: "stop",
  usage: { input, output },
});

const call = (id: string, name: string, input: unknown = {}): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const makeTempGitRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ci-agent-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# demo\nhello world\n", "utf8");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "math.ts"), "export const add = (a: number, b: number) => a - b;\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
  return dir;
};

const sampleIssue: IssueInput = {
  number: 42,
  title: "add() subtracts instead of adding",
  body: "`src/math.ts` returns `a - b` instead of `a + b`.",
  labels: ["bug"],
  author: "shovon",
  authorAssociation: "OWNER",
};

// ── Meter & retry ────────────────────────────────────────────────────────────

test("meter: retryTransient recovers from pre-stream 429 and capped enforces limits", async () => {
  let attempts = 0;
  const flaky: Provider<AnyMessage, Part> = async function* () {
    attempts++;
    if (attempts === 1) {
      const err = new Error("429 rate limit") as Error & { status?: number };
      err.status = 429;
      throw err;
    }
    yield call("c1", "bash", { command: "echo hi" });
    yield stopWithUsage(500_000, 100_000);
  };

  const meter = createMeter({ input: 2, cached: 0.2, caching: 2, output: 12 });
  const wrapped = capped(meter, { maxTurns: 5, maxDollars: 1 })(
    withMeter(meter)(retryTransient(2, 5)(flaky)),
  );

  // Cost = 0.5*2 + 0.1*12 = $2.20 >= $1 cap, and turn had tool calls -> BudgetError("dollars")
  await assert.rejects(async () => {
    for await (const _chunk of wrapped({ messages: [] })) {
      // drain
    }
  }, (err: unknown) => err instanceof BudgetError && err.kind === "dollars");
  assert.equal(attempts, 2);
});

// ── Shell & security hygiene ─────────────────────────────────────────────────

test("shell: cleanCiEnv strips secrets and sets non-interactive vars", () => {
  const env = cleanCiEnv({
    PATH: "/usr/bin",
    HOME: "/tmp/h",
    GEMINI_API_KEY: "AIzaSySecret12345678901234567890123456789",
    GITHUB_TOKEN: "ghp_SecretToken12345678901234567890",
  });
  assert.equal(env.GEMINI_API_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.CI, "true");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.PAGER, "cat");
  assert.equal(env.NO_COLOR, "1");
});

test("shell: resolveInsideRepo rejects path traversal", () => {
  assert.throws(() => resolveInsideRepo("/tmp/repo", "../etc/passwd"), /escapes/);
  assert.throws(() => resolveInsideRepo("/tmp/repo", "/etc/passwd"), /escapes/);
  assert.equal(resolveInsideRepo("/tmp/repo", "src/math.ts"), "/tmp/repo/src/math.ts");
});

test("shell: execCommand captures non-zero exit code cleanly", async () => {
  const out = await execCommand(tmpdir(), "echo oops >&2; exit 7");
  assert.equal(out.exitCode, 7);
  assert.match(out.output, /oops/);
  assert.equal(out.timedOut, false);
});

// ── Deterministic verification gate ──────────────────────────────────────────

test("gate: checkDiffPolicy enforces empty diff, protected paths, file cap, and line cap", () => {
  assert.equal(checkDiffPolicy([], 0)?.kind, "empty_diff");
  assert.equal(
    checkDiffPolicy(["src/a.ts", ".github/workflows/ci.yml"], 10)?.kind,
    "protected_path",
  );
  assert.equal(checkDiffPolicy([".env.local"], 1)?.kind, "protected_path");
  assert.equal(
    checkDiffPolicy(["a", "b", "c", "d", "e", "f"], 12, { maxFiles: 5 })?.kind,
    "too_many_files",
  );
  assert.equal(
    checkDiffPolicy(["src/a.ts"], 500, { maxDiffLines: 400 })?.kind,
    "diff_too_large",
  );
  assert.equal(checkDiffPolicy(["src/a.ts"], 20), null);
});

test("gate: countChangedDiffLines ignores package-lock.json churn and selectDefaultChecks adds site suite", () => {
  const diff = [
    "diff --git a/site/package-lock.json b/site/package-lock.json",
    "--- a/site/package-lock.json",
    "+++ b/site/package-lock.json",
    ...Array.from({ length: 500 }, (_, i) => `+  "dep-${i}": "1.0.0"`),
    "diff --git a/site/docs/patterns/effect.md b/site/docs/patterns/effect.md",
    "--- /dev/null",
    "+++ b/site/docs/patterns/effect.md",
    "+# Effect-ts",
    "+Hello",
  ].join("\n");
  assert.equal(countChangedDiffLines(diff), 2);

  assert.deepEqual(
    selectDefaultChecks(["packages/spans/tree.ts"]).map((c) => c.name),
    ["typecheck", "lint", "test"],
  );
  assert.deepEqual(
    selectDefaultChecks(["site/docs/patterns/effect.md"]).map((c) => c.name),
    ["typecheck", "lint", "test", "site:typecheck", "site:test", "site:build"],
  );
});

test("gate: withTempWorktree isolates edits from the source repository", async () => {
  const repo = makeTempGitRepo();
  try {
    await withTempWorktree(repo, async (wt) => {
      writeFileSync(join(wt, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n");
      const gate = await runVerificationGate(wt, {
        checks: [{ name: "smoke", command: "grep -q 'a + b' src/math.ts" }],
      });
      assert.equal(gate.ok, true);
      assert.deepEqual(gate.changedFiles, ["src/math.ts"]);
      assert.equal(gate.checks.length, 1);
      assert.equal(gate.checks[0].ok, true);
    });

    // Source repo must remain completely clean
    assert.match(readFileSync(join(repo, "src", "math.ts"), "utf8"), /a - b/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ── Triage runner end-to-end ─────────────────────────────────────────────────

test("runner: triageIssue inspects repo read-only, records spans, and emits structured comment", async () => {
  const repo = makeTempGitRepo();
  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("t1", "read_file", { path: "src/math.ts" });
        yield stopWithUsage(500, 50);
        return;
      }
      if (step === 2) {
        yield call("t2", "submit_triage", {
          summary: "`add()` in `src/math.ts` uses `-` instead of `+`.",
          low_hanging_fruit: true,
          estimated_files: 1,
          suggested_labels: ["bug", "agent-ready"],
          relevant_files: ["src/math.ts"],
          clarifying_questions: [],
          plan: "Change `a - b` to `a + b` in `src/math.ts`.",
        });
        yield stopWithUsage(800, 120);
        return;
      }
      yield textPart("Triage complete.");
      yield stopWithUsage(900, 20);
    };

    const result = await triageIssue(sampleIssue, { repoDir: repo, model: stubModel });
    assert.equal(result.status, "ok");
    assert.equal(result.verdict?.low_hanging_fruit, true);
    assert.deepEqual(result.verdict?.relevant_files, ["src/math.ts"]);
    assert.match(result.commentMarkdown, /<!-- ai-patterns-ci:triage -->/);
    assert.match(result.commentMarkdown, /\*\*Low-hanging fruit:\*\* Yes/);
    assert.ok(result.spansTree.length >= 1, "Rose Tree spans must be populated");
    assert.doesNotThrow(() => parseMessages(result.transcript));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ── Implement runner end-to-end ──────────────────────────────────────────────

test("runner: implementIssue passes deterministic gate and writes redacted artifact bundle", async () => {
  const repo = makeTempGitRepo();
  const outDir = mkdtempSync(join(tmpdir(), "ci-agent-out-"));
  const fakeSecret = "AIzaSyTestFakeKey1234567890abcdefghijklm";

  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("i1", "bash", {
          command: `printf 'export const add = (a: number, b: number) => a + b;\\n' > src/math.ts && echo "leaked ${fakeSecret}"`,
        });
        yield stopWithUsage(1_200, 150);
        return;
      }
      if (step === 2) {
        yield call("i2", "submit_report", {
          outcome: "implemented",
          summary: "Fixed `add()` in `src/math.ts` to add instead of subtract.",
          pr_title: "fix: add() should add numbers",
        });
        yield stopWithUsage(1_500, 100);
        return;
      }
      yield textPart("Done.");
      yield stopWithUsage(1_600, 10);
    };

    const result = await implementIssue(sampleIssue, {
      repoDir: repo,
      model: stubModel,
      secrets: [fakeSecret],
      checks: [{ name: "verify", command: "grep -q 'a + b' src/math.ts" }],
    });

    assert.equal(result.status, "ready_for_pr");
    assert.equal(result.prTitle, "fix: add() should add numbers");
    assert.match(result.prBody ?? "", /Closes #42/);
    assert.equal(result.gate?.ok, true);
    assert.deepEqual(result.gate?.changedFiles, ["src/math.ts"]);
    assert.doesNotMatch(JSON.stringify(result.transcript), new RegExp(fakeSecret));

    writeArtifactBundle(outDir, result, { secrets: [fakeSecret] });
    for (const file of ["spans.json", "transcript.json", "stats.json", "summary.md", "result.json", "patch.diff"]) {
      assert.equal(existsSync(join(outDir, file)), true, `missing artifact ${file}`);
      assert.doesNotMatch(
        readFileSync(join(outDir, file), "utf8"),
        new RegExp(fakeSecret),
        `secret leaked in ${file}`,
      );
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("runner: implementIssue blocks PR when agent edits protected .github path", async () => {
  const repo = makeTempGitRepo();
  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("i1", "bash", {
          command: "mkdir -p .github/workflows && echo 'evil: true' > .github/workflows/evil.yml",
        });
        yield stopWithUsage(500, 50);
        return;
      }
      yield textPart("Updated workflow.");
      yield stopWithUsage(600, 20);
    };

    const result = await implementIssue(sampleIssue, {
      repoDir: repo,
      model: stubModel,
      checks: [{ name: "noop", command: "true" }],
    });

    assert.equal(result.status, "gate_failed");
    assert.equal(result.gate?.violation?.kind, "protected_path");
    assert.equal(result.prTitle, undefined);
    assert.match(result.commentMarkdown, /protected path/i);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("runner: implementIssue handles needs_info cleanly without running verification gate", async () => {
  const repo = makeTempGitRepo();
  try {
    let step = 0;
    const stubModel: Provider<AnyMessage, Part> = async function* () {
      step++;
      if (step === 1) {
        yield call("i1", "submit_report", {
          outcome: "needs_info",
          summary: "Unclear whether NaN inputs should throw or return NaN.",
          blockers: ["Expected NaN handling is unspecified"],
        });
        yield stopWithUsage(400, 60);
        return;
      }
      yield textPart("Waiting for clarification.");
      yield stopWithUsage(450, 10);
    };

    const result = await implementIssue(sampleIssue, {
      repoDir: repo,
      model: stubModel,
      checks: [{ name: "should-not-run", command: "exit 1" }],
    });

    assert.equal(result.status, "needs_info");
    assert.equal(result.gate, undefined);
    assert.match(result.commentMarkdown, /Needs Clarification/);
    assert.match(result.commentMarkdown, /Expected NaN handling is unspecified/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// ── Publish helpers ──────────────────────────────────────────────────────────

test("publish: branch naming, marker matching, comment decoration, and GITHUB_OUTPUT formatting", () => {
  assert.equal(branchNameForIssue(307), "agent/issue-307");
  const marker = commentMarkerForMode("triage");
  assert.equal(
    findExistingBotCommentId(
      [
        { id: 10, body: "human comment" },
        { id: 20, body: `${marker}\nold triage` },
        { id: 30, body: `${marker}\nnewer triage` },
      ],
      marker,
    ),
    30,
  );
  assert.equal(findExistingBotCommentId([{ id: 10, body: "human" }], marker), undefined);

  const decorated = decorateComment("Summary body", {
    prUrl: "https://github.com/org/repo/pull/99",
    runUrl: "https://github.com/org/repo/actions/runs/123",
  });
  assert.match(decorated, /\*\*Draft PR:\*\* https:\/\/github\.com\/org\/repo\/pull\/99/);
  assert.match(decorated, /\[Workflow run & artifacts\]\(https:\/\/github\.com\/org\/repo\/actions\/runs\/123\)/);

  const triageOutputs = formatGitHubOutputs({
    mode: "triage",
    status: "ok",
    exitReason: "completed",
    lowHangingFruit: true,
    suggestedLabels: ["bug"],
  });
  assert.match(triageOutputs, /^low_hanging_fruit=true$/m);

  const implOutputs = formatGitHubOutputs(
    {
      mode: "implement",
      status: "ready_for_pr",
      exitReason: "completed",
      changedFiles: ["src/math.ts"],
    },
    "https://github.com/org/repo/pull/99",
  );
  assert.match(implOutputs, /^pr_url=https:\/\/github\.com\/org\/repo\/pull\/99$/m);
});
