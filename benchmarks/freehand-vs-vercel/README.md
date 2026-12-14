# Freehand Benchmark: `@ai-patterns` vs. Vercel AI SDK vs. Verbatim `microsoft/FreeHand`

Head-to-head terminal and desktop benchmark comparing `@ai-patterns/agent-loop` (`agentLoop` and `agentWith` + `Session`) against Vercel AI SDK v7 (`ai@7.1.1`) and the verbatim Python runtime from `microsoft/FreeHand` (`v0.1.3`) on automated pass/fail score, token spend, prompt cache hit rate, wall-clock time, and editable-transcript recovery. See [RESULTS.md](RESULTS.md) for the recorded 2026-12-14 5-way and 2026-12-08 4-way results and forensic analysis.

## Harnesses Compared
1. `ai-patterns` — Original Freehand harness (`bash` + editable `/session/transcript.json` + `[harness]` meter) built on `agentLoop()` with a stateful `Provider` override (`hit`).
2. `ai-patterns-session` — Composition-root Freehand harness built on `agentWith()` + `Session` (`freehandSession`, `parseMessages`, `restoreNative`, `strictSequential`, `withRollback`, `capped`) matching the tutorial in `site/docs/patterns/freehand/main.ts`.
3. `vercel-freehand` — Equivalent Freehand harness built with Vercel AI SDK v7 (`generateText` + `prepareStep` + `onStepFinish` + `tool`).
4. `microsoft-freehand` — Verbatim `github.com/microsoft/FreeHand` (`v0.1.3`) Python runtime executed inside the task container via `bash /session/src/run.sh` (using `anthropic`, `openai-responses`, or `openai-chat` against `generativelanguage.googleapis.com/v1beta/openai` for Gemini), with metrics parsed from `.state/meta.json` and `log/journal.jsonl`.
5. `vercel-idiomatic` — Idiomatic Vercel AI SDK v7 agent (`ToolLoopAgent` + dedicated `bash`, `read_file`, `write_file`, `screenshot`, `desktop_action` tools + `pruneMessages`).

All five harnesses are configured with `reasoning_effort: "high"` (Anthropic `thinking: { type: "adaptive" }` + `output_config: { effort: "high" }`, `max_tokens: 32768`; OpenAI `reasoning: { effort: "high" }`, `max_output_tokens: 32768`) and priced against Microsoft FreeHand's official `PRICING` table in [src/config.ts](src/config.ts).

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

# Full 5-way 12-task suite on frontier models (reasoning_effort: "high"):
npm run bench -- --suite all --harnesses ai-patterns,ai-patterns-session,vercel-freehand,microsoft-freehand,vercel-idiomatic --provider anthropic --model claude-opus-5-5
npm run bench -- --suite all --harnesses ai-patterns,ai-patterns-session,vercel-freehand,microsoft-freehand,vercel-idiomatic --provider openai --model gpt-6-astra
npm run bench -- --suite all --harnesses ai-patterns,ai-patterns-session,vercel-freehand,microsoft-freehand,vercel-idiomatic --provider gemini --model gemini-4-carbon

# Watch desktop runs live via SSH tunnel (run bench with --vnc):
# Local: ssh -L 6080:127.0.0.1:6080 root@<DROPLET_IP>  -> http://localhost:6080/vnc.html
```

## Run Outputs
Every run writes to `runs/<run-id>/`:
- `report.md` — Markdown comparison table (Score, Total In, Cache Hit %, Total Out, Spend USD, Avg Turns, Transcript Edits ok/reverted, Avg Time)
- `summary.json` — Full structured per-task and per-turn metrics (including `durationMs` and `turnLog`)
- `<task>/<harness>/session/transcript.json` — Final transcript (git-ignored)
- `<task>/<harness>/wire/` — Sanitized HTTP request/response JSON dumps (git-ignored)

## Teardown
Destroy the droplet when finished so it stops billing:
```bash
bash benchmarks/freehand-vs-vercel/deploy/destroy-do.sh
```
