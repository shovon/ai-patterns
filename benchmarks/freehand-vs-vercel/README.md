# Freehand Benchmark: `@ai-patterns` vs. Vercel AI SDK

Head-to-head terminal and desktop benchmark comparing `@ai-patterns/agent` against Vercel AI SDK v7 (`ai@7.1.1`) on automated pass/fail score, token spend, prompt cache hit rate, and editable-transcript recovery. See [RESULTS.md](RESULTS.md) for the recorded 2026-12-08 results.

## Harnesses Compared
1. `ai-patterns` — Freehand harness (`bash` + editable `/session/transcript.json` + `[harness]` meter) built with `@ai-patterns/agent` + `@ai-patterns/{anthropic,openai,gemini}-provider`.
2. `vercel-freehand` — Equivalent Freehand harness built with Vercel AI SDK v7 (`generateText` + `prepareStep` + `onStepFinish` + `tool`).
3. `vercel-idiomatic` — Idiomatic Vercel AI SDK v7 agent (`ToolLoopAgent` + dedicated `bash`, `read_file`, `write_file`, `screenshot`, `desktop_action` tools + `pruneMessages`).

## Benchmark Tasks (12 tasks, automated verifiers, no GPU)
- **Terminal (6 tasks)**: `term-01-log-forensics`, `term-02-broken-service`, `term-03-csv-etl-pipeline`, `term-04-git-bisect-patch`, `term-05-build-debug-c`, `term-06-config-checksum-audit`
- **Desktop (6 tasks on Xvfb `:99`)**: `desk-01-visual-badge-window`, `desk-02-gui-tile-clicker`, `desk-03-chart-to-csv`, `desk-04-multi-step-form-wizard`, `desk-05-visual-triage-board`, `desk-06-gui-layout-fix`

## Provisioning & Execution

```bash
# 1. Provision a disposable Ubuntu 24.04 x86_64 droplet via doctl
DO_SSH_KEYS="<key-id-or-fingerprint>" bash benchmarks/freehand-vs-vercel/deploy/provision-do.sh

# 2. Build @ai-patterns packages, sync benchmark files, and build Docker image
bash benchmarks/freehand-vs-vercel/deploy/deploy-do.sh
```

```bash
cd /opt/sdk-bench/benchmarks/freehand-vs-vercel

# 2-task smoke test (1 terminal + 1 desktop)
npm run bench -- --suite smoke --provider openai --model gpt-5.4-mini

# Full 12-task suite on the Freehand paper's frontier models:
npm run bench -- --suite all --provider anthropic --model claude-opus-5-5
npm run bench -- --suite all --provider openai --model gpt-6-astra
npm run bench -- --suite all --provider gemini --model gemini-4-carbon

# Compare only Freehand vs. Freehand (2-way SDK isolation):
npm run bench -- --suite all --harnesses ai-patterns,vercel-freehand --provider anthropic --model claude-opus-5-5

# Watch desktop runs live via SSH tunnel (run bench with --vnc):
# Local: ssh -L 6080:127.0.0.1:6080 root@<DROPLET_IP>  -> http://localhost:6080/vnc.html
```

## Run Outputs
Every run writes to `runs/<run-id>/`:
- `report.md` — Markdown comparison table (Score, Total In, Cache Hit %, Total Out, Spend USD, Avg Turns, Transcript Edits ok/reverted)
- `summary.json` — Full structured per-task and per-turn metrics
- `<task>/<harness>/session/transcript.json` — Final transcript (git-ignored)
- `<task>/<harness>/wire/` — Sanitized HTTP request/response JSON dumps (git-ignored)

## Teardown
Destroy the droplet when finished so it stops billing:
```bash
bash benchmarks/freehand-vs-vercel/deploy/destroy-do.sh
```
