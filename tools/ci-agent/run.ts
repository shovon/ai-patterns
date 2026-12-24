#!/usr/bin/env -S node -C @ai-patterns/source
// Local dry-run & CI entrypoint for the `ai-patterns` GitHub issue agent.
// Defaults to `--dry-run` inside an isolated detached git worktree so it never mutates
// your working tree or posts to GitHub unless explicitly wired in CI.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { GoogleGenAI } from "@google/genai";
import type { AnyMessage, Part, Provider } from "@ai-patterns/conversation";
import { gemini, type GeminiSettings } from "@ai-patterns/provider-gemini";
import { withTempWorktree } from "./gate.ts";
import { priceForModel } from "./meter.ts";
import { startOtel } from "./otel.ts";
import {
  implementIssue,
  triageIssue,
  writeArtifactBundle,
  type IssueInput,
} from "./runner.ts";

const execFileAsync = promisify(execFile);

const DEFAULT_TRIAGE_MODEL = "gemini-4-hydrogen";
const DEFAULT_IMPLEMENT_MODEL = "gemini-4-carbon";

const USAGE = `Usage:
  node -C @ai-patterns/source tools/ci-agent/run.ts --mode <triage|implement> (--issue <N> | --issue-file <path>) [options]

Options:
  --mode <triage|implement>   Run read-only triage or isolated implementation
  --issue <N>                 Fetch GitHub issue #N via \`gh issue view\`
  --issue-file <path>         Read issue JSON fixture from disk
  --model <id>                Gemini model ID (defaults: ${DEFAULT_TRIAGE_MODEL} / ${DEFAULT_IMPLEMENT_MODEL})
  --thinking <level>          Gemini thinking_level (minimal|low|medium|high)
  --vertex                    Use Vertex AI ADC (GOOGLE_CLOUD_PROJECT / GOOGLE_CLOUD_LOCATION) instead of GEMINI_API_KEY
  --repo <dir>                Repository root (default: cwd)
  --out-dir <dir>             Directory for artifact bundle (default: tmpdir)
  --in-place                  Run implement directly in --repo instead of a temp worktree
  --max-turns <N>             Override turn cap (default: 8 triage / 25 implement)
  --max-dollars <N>           Override USD spend cap (default: 0.5 triage / 3 implement)
  --deadline-min <N>          Override wall-clock deadline in minutes (default: 3 / 12)
  --max-files <N>             Override max changed files cap (default: 5)
  --dry-run                   Print output and save artifacts only (default: true)
  --help                      Show this help
`;

type GhIssueJson = {
  number: number;
  title: string;
  body?: string;
  labels?: readonly { name: string }[];
  author?: { login?: string };
  authorAssociation?: string;
  url?: string;
};

const fetchIssueViaGh = async (
  repoDir: string,
  issueNumber: number,
): Promise<IssueInput> => {
  const { stdout } = await execFileAsync(
    "gh",
    [
      "issue",
      "view",
      String(issueNumber),
      "--json",
      "number,title,body,labels,author,url",
    ],
    { cwd: repoDir, maxBuffer: 4 * 1024 * 1024 },
  );
  const raw = JSON.parse(stdout) as GhIssueJson;
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    labels: (raw.labels ?? []).map((l) => l.name),
    author: raw.author?.login ?? "unknown",
    ...(raw.authorAssociation !== undefined && {
      authorAssociation: raw.authorAssociation,
    }),
    ...(raw.url !== undefined && { url: raw.url }),
  };
};

const loadIssueFile = (path: string): IssueInput => {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Omit<
    Partial<IssueInput>,
    "labels"
  > & {
    labels?: readonly (string | { name: string })[];
  };
  if (typeof raw.number !== "number" || typeof raw.title !== "string") {
    throw new Error(`invalid issue fixture in ${path}: require number and title`);
  }
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    labels: (raw.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
    author: raw.author ?? "owner",
    ...(raw.authorAssociation !== undefined && {
      authorAssociation: raw.authorAssociation,
    }),
    ...(raw.url !== undefined && { url: raw.url }),
  };
};

const bindGeminiModel = (opts: {
  readonly apiKey?: string;
  readonly vertex: boolean;
  readonly project?: string;
  readonly location?: string;
  readonly modelId: string;
  readonly thinkingLevel: "minimal" | "low" | "medium" | "high";
}): Provider<AnyMessage, Part> => {
  const client = opts.vertex
    ? new GoogleGenAI({
        vertexai: true,
        project: opts.project,
        location: opts.location ?? "global",
      })
    : new GoogleGenAI({
        apiKey: opts.apiKey,
        vertexai: false,
      });
  const base = gemini(client);
  const settings: GeminiSettings = {
    model: opts.modelId,
    store: false,
    generation_config: { thinking_level: opts.thinkingLevel },
  };
  return (request) =>
    base({
      ...(request.system !== undefined && { system: request.system }),
      messages: request.messages as never,
      ...(request.tools !== undefined && { tools: request.tools }),
      ...(request.shape !== undefined && { shape: request.shape }),
      ...(request.signal !== undefined && { signal: request.signal }),
      settings,
    });
};

const parseOptNumber = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`expected positive number, got '${raw}'`);
  }
  return n;
};

async function main() {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      issue: { type: "string" },
      "issue-file": { type: "string" },
      model: { type: "string" },
      thinking: { type: "string" },
      vertex: { type: "boolean", default: false },
      repo: { type: "string" },
      "out-dir": { type: "string" },
      "in-place": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: true },
      "max-turns": { type: "string" },
      "max-dollars": { type: "string" },
      "deadline-min": { type: "string" },
      "max-files": { type: "string" },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help || !values.mode) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 1);
  }

  if (values.mode !== "triage" && values.mode !== "implement") {
    throw new Error(`--mode must be 'triage' or 'implement', got '${values.mode}'`);
  }

  const useVertex = Boolean(values.vertex);
  const apiKey = process.env.GEMINI_API_KEY;
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  const location = process.env.GOOGLE_CLOUD_LOCATION ?? "global";

  if (useVertex && !project) {
    throw new Error("--vertex requires GOOGLE_CLOUD_PROJECT to be set");
  }
  if (!useVertex && !apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not set (hint: run with `node --env-file=.env -C @ai-patterns/source ...` or pass `--vertex`)",
    );
  }

  const repoDir = resolve(values.repo ?? process.cwd());
  const issue: IssueInput = values["issue-file"]
    ? loadIssueFile(resolve(values["issue-file"]))
    : values.issue
      ? await fetchIssueViaGh(repoDir, Number(values.issue))
      : (() => {
          throw new Error("pass either --issue <N> or --issue-file <path>");
        })();

  const modelId =
    values.model ??
    (values.mode === "triage" ? DEFAULT_TRIAGE_MODEL : DEFAULT_IMPLEMENT_MODEL);
  const thinking = (values.thinking ??
    (values.mode === "triage" ? "medium" : "high")) as
    | "minimal"
    | "low"
    | "medium"
    | "high";

  const outDir = resolve(
    values["out-dir"] ??
      join(tmpdir(), `ci-agent-issue-${issue.number}-${values.mode}`),
  );
  const spillDir = join(outDir, "spill");
  const model = bindGeminiModel({
    apiKey,
    vertex: useVertex,
    project,
    location,
    modelId,
    thinkingLevel: thinking,
  });
  const price = priceForModel(modelId);

  const maxTurns = parseOptNumber(values["max-turns"]);
  const maxDollars = parseOptNumber(values["max-dollars"]);
  const deadlineMin = parseOptNumber(values["deadline-min"]);
  const maxFiles = parseOptNumber(values["max-files"]);

  const otel = startOtel({
    resourceAttributes: {
      "ci_agent.mode": values.mode,
      ...(process.env.GITHUB_REPOSITORY
        ? { "github.repository": process.env.GITHUB_REPOSITORY }
        : {}),
    },
  });
  if (otel.enabled) {
    process.stdout.write(
      `[ci-agent] otel enabled: backend=${otel.backend} endpoint=${otel.endpoint}${otel.parent ? ` parent=${otel.parent}` : ""}\n`,
    );
  }

  const controller = new AbortController();
  const onSignal = (sig: NodeJS.Signals) => {
    controller.abort(new Error(`received ${sig}`));
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  try {
    const common = {
      model,
      modelId,
      price,
      spillDir,
      tracer: otel.tracer,
      signal: controller.signal,
      ...(maxTurns !== undefined && { maxTurns }),
      ...(maxDollars !== undefined && { maxDollars }),
      ...(deadlineMin !== undefined && { budgetMs: deadlineMin * 60_000 }),
    };

    const result =
      values.mode === "triage"
        ? await triageIssue(issue, { ...common, repoDir })
        : values["in-place"]
          ? await implementIssue(issue, {
              ...common,
              repoDir,
              ...(maxFiles !== undefined && { maxFiles }),
            })
          : await withTempWorktree(repoDir, (wtDir) =>
              implementIssue(issue, {
                ...common,
                repoDir: wtDir,
                ...(maxFiles !== undefined && { maxFiles }),
              }),
            );

    writeArtifactBundle(outDir, result, {
      secrets: [
        apiKey,
        process.env.GITHUB_TOKEN,
        process.env.BRAINTRUST_API_KEY,
        process.env.OTEL_EXPORTER_OTLP_HEADERS,
      ],
    });

    process.stdout.write(
      [
        `[ci-agent] mode=${result.mode} issue=#${issue.number} model=${modelId} status=${result.status} dryRun=${values["dry-run"]}`,
        `[ci-agent] artifacts: ${outDir}`,
        "",
        result.commentMarkdown,
        "",
      ].join("\n"),
    );

    if (result.mode === "implement" && result.status === "ready_for_pr") {
      process.stdout.write(
        `[ci-agent] PR ready: "${result.prTitle}" (${result.gate?.changedFiles.length ?? 0} files; diff saved to ${join(outDir, "patch.diff")})\n`,
      );
    }

    if (result.error) {
      process.stderr.write(`[ci-agent] error: ${result.error}\n`);
    }

    if (result.status === "error") {
      process.exitCode = 1;
    }
  } finally {
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    await otel.shutdown();
  }
}

main().catch((err) => {
  process.stderr.write(
    `[ci-agent] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
