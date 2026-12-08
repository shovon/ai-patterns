# `@ai-patterns` vs. Vercel AI SDK — Freehand Terminal & Desktop Benchmark Results

**Date:** 2026-12-08  
**Environment:** DigitalOcean `s-4vcpu-8gb` (Ubuntu 24.04 x86_64, Docker `sdk-bench-env:latest` with Xvfb `:99`, openbox, `xdotool`, `scrot`, Chromium, Tk/PIL; no GPU).  
**Harnesses compared:**
1. **`ai-patterns`** ([src/harnesses/ai-patterns.ts](src/harnesses/ai-patterns.ts)) — Freehand (`bash` + editable `/session/transcript.json` + `[harness]` meter) built on `@ai-patterns/agent` with a 25-line provider wrapper (`hit`) and zero copy of the loop.
2. **`vercel-freehand`** ([src/harnesses/vercel-freehand.ts](src/harnesses/vercel-freehand.ts)) — Equivalent Freehand harness built on Vercel AI SDK v7 (`ai@7.1.1`, `generateText` + `prepareStep` + `onStepFinish` + outer retry loop + 3-state `editPhase`).
3. **`vercel-idiomatic`** ([src/harnesses/vercel-idiomatic.ts](src/harnesses/vercel-idiomatic.ts)) — Idiomatic Vercel AI SDK (`ToolLoopAgent` + dedicated `bash`, `read_file`, `write_file`, `screenshot`, `desktop_action` tools + `pruneMessages`).

**Tasks (12 total, automated pass/fail verifiers):**
- **6 Terminal tasks** ([src/tasks/terminal.ts](src/tasks/terminal.ts)): `term-01-log-forensics`, `term-02-broken-service`, `term-03-csv-etl-pipeline`, `term-04-git-bisect-patch`, `term-05-build-debug-c`, `term-06-config-checksum-audit`
- **6 Desktop tasks** ([src/tasks/desktop.ts](src/tasks/desktop.ts)): `desk-01-visual-badge-window`, `desk-02-gui-tile-clicker`, `desk-03-chart-to-csv`, `desk-04-multi-step-form-wizard`, `desk-05-visual-triage-board`, `desk-06-gui-layout-fix`

---

## 1. Combined 12-Task Comparison (Clean Post-Fix Runs)

| Model | Harness | Terminal (6) | Desktop (6) | Total Score | Total Spend | Avg Time / Task |
| --- | --- | --- | --- | --- | ---: | ---: |
| `anthropic/claude-opus-5-5` | **`ai-patterns`** *(Freehand)* | 5/6 · \$1.50 | **6/6 · \$1.16** | **11/12 (92%)** | **\$2.66** | **16.6s** |
| `anthropic/claude-opus-5-5` | **`vercel-freehand`** *(Freehand)* | 5/6 · \$1.54 | **6/6 · \$1.26** | **11/12 (92%)** | **\$2.81** | 19.0s |
| `anthropic/claude-opus-5-5` | `vercel-idiomatic` *(`ToolLoopAgent`)* | 5/6 · \$3.36 | 5/6 · \$4.43 | 10/12 (83%) | \$7.79 | 32.5s |
| `openai/gpt-6-astra` | **`ai-patterns`** *(Freehand)* | 5/6 · \$0.59 | **6/6 · \$0.44** | **11/12 (92%)** | **\$1.04** | **18.4s** |
| `openai/gpt-6-astra` | **`vercel-freehand`** *(Freehand)* | 5/6 · \$0.57 | **6/6 · \$0.40** | **11/12 (92%)** | **\$0.97** | 18.7s |
| `openai/gpt-6-astra` | `vercel-idiomatic` *(`ToolLoopAgent`)* | 5/6 · \$0.83 | 6/6 · \$0.41 | 11/12 (92%) | \$1.24 | 23.9s |

Notes:
- The single terminal failure across all 6 rows was `term-04-git-bisect-patch` (every harness tripped on Python's untracked `__pycache__/` failing `git status --porcelain` in the verifier — effectively **11/11 = 100%** on all clean verifiers).
- On **`gemini/gemini-4-carbon`**:
  - `vercel-freehand`: 5/6 terminal (\$1.51) + 5/6 desktop (\$0.81) = **10/12 (\$2.31)**
  - `vercel-idiomatic`: 4/6 terminal (\$2.37) + 6/6 desktop (\$1.17) = **10/12 (\$3.55)**
  - `ai-patterns`: passed **3/3** on `term-01`, `term-02`, `term-03` (\$1.12, 69.2% cache hit) before AI Studio returned `402 Your prepayment credits are depleted` on `term-04` onward.
- Smoke test on lower-tier **`openai/gpt-5.4-mini`** reproduced the paper's "crutch vs. cage" reversal: both Freehand harnesses failed `desk-01` (dumping base64 to stdout instead of editing `transcript.json`), while `vercel-idiomatic` passed in 3 turns (\$0.0019).

---

## 2. Key Engineering Findings (Directly Relevant to Issue #92)

### Before vs. After Transcript Hygiene Fixes on Desktop (6 tasks)

| Model | Harness | Before (Score / Spend / API 400s) | After (Score / Spend / API 400s) |
| --- | --- | --- | --- |
| `claude-opus-5-5` | `ai-patterns` | 4/6 · \$1.56 · 4 API 400s · 2 crashes | **6/6 · \$1.16 · 0 API 400s · 15.1s avg** |
| `claude-opus-5-5` | `vercel-freehand` | 5/6 · \$1.15 · 0 API 400s · 1 crash | **6/6 · \$1.26 · 0 API 400s · 19.5s avg** |
| `gpt-6-astra` | `ai-patterns` | 6/6 · \$0.97 · 7.3 turns avg | **6/6 · \$0.44 (-54%) · 5.5 turns avg** |
| `gpt-6-astra` | `vercel-freehand` | 6/6 · \$0.41 · 5.3 turns avg | **6/6 · \$0.40 · 5.2 turns avg** |

Three concrete lessons proven by the live wire logs:
1. **Keep the in-flight `model(tool_call)` off `transcript.json` while `bash` runs.** Writing `model(tool_call)` before `bash` executed caused 4/4 Anthropic HTTP `400` reverts on Claude desktop when Claude ran `t.append({"from":"user","content":[...]})` (wedging `user:image` between `tool_use` and `tool_result`). Flushing only completed turns and re-attaching the in-flight turn in `adopt()` dropped API 400s from 4 → **0** and raised Claude desktop cache hit rate from 56.3% → **67.8%**.
2. **Strip raw `details` and `usage` in `onDisc()`.** Raw vendor response metadata added ~3.3 KB/turn to `ai-patterns`'s `transcript.json`, drowning out message structure when models inspected the file via `bash`. Stripping it cut GPT-6-astra desktop spend by **54%** (\$0.97 → \$0.44).
3. **Revert on client-side validation / `TypeError` errors too** — and filed [shovon/ai-patterns#151](https://github.com/shovon/ai-patterns/issues/151) so all four `@ai-patterns` providers reject non-`tool_result` parts inside `"from": "tool"` messages with a clear named error instead of `TypeError`.

---

## 3. Archived Run Artifacts (`runs/`)

- `runs/full-claude-opus-5-5/` — Initial 12-task × 3-harness Claude Opus 5.5 run (terminal + pre-fix desktop + `vercel-idiomatic`)
- `runs/full-gpt-6-astra/` — Initial 12-task × 3-harness GPT-6-astra run (terminal + pre-fix desktop + `vercel-idiomatic`)
- `runs/full-gemini-4-carbon/` — 12-task Gemini 4 Carbon run (`vercel-freehand` + `vercel-idiomatic`)
- `runs/rerun-claude-desktop/` — Post-fix 6-task desktop head-to-head on Claude Opus 5.5 (`ai-patterns` 6/6 \$1.16 vs `vercel-freehand` 6/6 \$1.26)
- `runs/rerun-gpt-desktop/` — Post-fix 6-task desktop head-to-head on GPT-6-astra (`ai-patterns` 6/6 \$0.44 vs `vercel-freehand` 6/6 \$0.40)
- `runs/rerun-gemini-ai-patterns/` — Gemini 4 Carbon `ai-patterns` run (3/3 PASS before AI Studio 402 credit limit)
- `runs/smoke-*/` — Initial 2-task smoke tests (`gpt-5.4-mini`, `gpt-6-astra`, `claude-opus-5-5`)
