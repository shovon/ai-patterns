# `@ai-patterns` vs. Vercel AI SDK vs. Verbatim `microsoft/FreeHand` — Benchmark Results

**Dates:** 2026-12-14 (5-way, 180 cells) & 2026-12-08 (4-way, 96 cells)  
**Environment:** DigitalOcean `s-4vcpu-8gb` (Ubuntu 24.04 x86_64, Docker `sdk-bench-env:latest` with Xvfb `:99`, openbox, `xdotool`, `scrot`, Chromium, Tk/PIL, Python + `microsoft/FreeHand` `v0.1.3`; no GPU).  
**Harnesses compared:**
1. **`ai-patterns-session`** ([src/harnesses/ai-patterns-session.ts](src/harnesses/ai-patterns-session.ts)) — Composition-root Freehand built on `agentWith` + `Session` (`freehandSession`, `parseMessages`, `restoreNative`, `strictSequential`, `withRollback`, `capped`, atomic writes, Channel 2/3 footer separation), matching `site/docs/patterns/freehand/main.ts`.
2. **`ai-patterns`** ([src/harnesses/ai-patterns.ts](src/harnesses/ai-patterns.ts)) — Original Freehand built on `agentLoop` with a stateful `Provider` override (`hit`) and zero copy of the loop.
3. **`vercel-freehand`** ([src/harnesses/vercel-freehand.ts](src/harnesses/vercel-freehand.ts)) — Equivalent Freehand harness built on Vercel AI SDK v7 (`ai@7.1.1`, `generateText` + `prepareStep` + `onStepFinish` + outer retry loop + 3-state `editPhase`).
4. **`microsoft-freehand`** ([src/harnesses/microsoft-freehand.ts](src/harnesses/microsoft-freehand.ts)) — Verbatim `github.com/microsoft/FreeHand` (`v0.1.3`) Python runtime executed inside the task container via `bash /session/src/run.sh` (`anthropic`, `openai-responses`, and `openai-chat` via `generativelanguage.googleapis.com/v1beta/openai` for Gemini), metrics parsed from `.state/meta.json` and `log/journal.jsonl`.
5. **`vercel-idiomatic`** ([src/harnesses/vercel-idiomatic.ts](src/harnesses/vercel-idiomatic.ts)) — Idiomatic Vercel AI SDK (`ToolLoopAgent` + dedicated `bash`, `read_file`, `write_file`, `screenshot`, `desktop_action` tools + `pruneMessages`).

**Tasks (12 total, automated pass/fail verifiers):**
- **6 Terminal tasks** ([src/tasks/terminal.ts](src/tasks/terminal.ts)): `term-01-log-forensics`, `term-02-broken-service`, `term-03-csv-etl-pipeline`, `term-04-git-bisect-patch`, `term-05-build-debug-c`, `term-06-config-checksum-audit`
- **6 Desktop tasks** ([src/tasks/desktop.ts](src/tasks/desktop.ts)): `desk-01-visual-badge-window`, `desk-02-gui-tile-clicker`, `desk-03-chart-to-csv`, `desk-04-multi-step-form-wizard`, `desk-05-visual-triage-board`, `desk-06-gui-layout-fix`

---

## 1. Latest 5-Way Same-Machine Benchmark (2026-12-14, `reasoning_effort: "high"`, 180 cells)

All 180 cells (5 harnesses × 12 tasks × 3 frontier models) ran sequentially on the same DigitalOcean droplet (`sdk-bench-5way`) to verify the new `agentWith` + `Session` composition-root architecture (`ai-patterns-session`) head-to-head against the original `agentLoop` harness (`ai-patterns`), Vercel AI SDK, and verbatim `microsoft/FreeHand`. Full per-task table: [runs/fiveway-high-combined-report.md](runs/fiveway-high-combined-report.md).

### By Model (12 tasks each — 6 terminal + 6 desktop)

| Model | Harness | Score | Terminal (6) | Desktop (6) | Total In (Cache Hit) | Total Out | Total Spend | Avg Turns | Avg Time / Task |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `anthropic/claude-opus-5-5` | **`ai-patterns-session`** | **12/12 (100%)** | 6/6 · $0.462 | 6/6 · $0.350 | 213,548 (71.6%) | 23,900 | **$0.812** | 5.8 | **23.2s** |
| `anthropic/claude-opus-5-5` | `microsoft-freehand` | **12/12 (100%)** | 6/6 · $0.496 | 6/6 · $0.427 | 254,058 (68.0%) | 24,131 | $0.923 | 5.8 | 26.9s |
| `anthropic/claude-opus-5-5` | `vercel-freehand` | **12/12 (100%)** | 6/6 · $0.432 | 6/6 · $0.493 | 229,959 (60.2%) | 22,025 | $0.925 | 5.6 | 23.2s |
| `anthropic/claude-opus-5-5` | `ai-patterns` | **12/12 (100%)** | 6/6 · $0.497 | 6/6 · $0.474 | 264,992 (67.0%) | 24,903 | $0.971 | 6.1 | 24.3s |
| `anthropic/claude-opus-5-5` | `vercel-idiomatic` | **12/12 (100%)** | 6/6 · $0.806 | 6/6 · $0.828 | 576,104 (70.2%) | 34,771 | $1.635 | 7.8 | 39.0s |
| `openai/gpt-6-astra` | `ai-patterns` | **12/12 (100%)** | 6/6 · $1.062 | 6/6 · $0.528 | 117,421 (50.8%) | 16,707 | **$1.590** | 4.8 | 22.2s |
| `openai/gpt-6-astra` | **`ai-patterns-session`** | **12/12 (100%)** | 6/6 · $1.045 | 6/6 · $0.555 | 123,362 (51.8%) | 16,407 | **$1.600** | 4.9 | **21.4s** |
| `openai/gpt-6-astra` | `vercel-freehand` | **12/12 (100%)** | 6/6 · $1.079 | 6/6 · $0.588 | 140,161 (53.8%) | 16,227 | $1.667 | 5.3 | 23.1s |
| `openai/gpt-6-astra` | `microsoft-freehand` | **12/12 (100%)** | 6/6 · $1.261 | 6/6 · $0.712 | 174,312 (56.7%) | 19,569 | $1.973 | 5.7 | 27.5s |
| `openai/gpt-6-astra` | `vercel-idiomatic` | **12/12 (100%)** | 6/6 · $1.616 | 6/6 · $0.599 | 216,483 (65.5%) | 23,225 | $2.214 | 7.0 | 31.0s |
| `gemini/gemini-4-carbon` | `vercel-idiomatic` | **12/12 (100%)** | 6/6 · $0.820 | **6/6** · $0.515 | 602,466 (39.6%) | 58,328 | $1.335 | 9.8 | 89.9s |
| `gemini/gemini-4-carbon` | `microsoft-freehand` | **12/12 (100%)** | 6/6 · $0.783 | **6/6** · $0.613 | 1,091,065 (55.3%) | 35,962 | $1.396 | 8.6 | 136.8s |
| `gemini/gemini-4-carbon` | `vercel-freehand` | 10/12 (83%) | 6/6 · $0.634 | 4/6 · $0.262 | 379,675 (42.5%) | 44,228 | $0.895 | 5.9 | 65.6s |
| `gemini/gemini-4-carbon` | **`ai-patterns-session`** | 9/12* (75%) | **6/6 · $0.495** | 3/6* · $0.199 | 372,356 (56.7%) | 35,053 | $0.694 | 5.3 | 55.5s |
| `gemini/gemini-4-carbon` | `ai-patterns` | 7/12* (58%) | 6/6 · $0.678 | 1/6* · $0.066 | 343,337 (52.4%) | 39,880 | $0.744 | 4.9 | 59.9s |

### Combined 24-Task Totals (`claude-opus-5-5` + `gpt-6-astra`, 120 cells)

| Harness | Score | Total Spend | vs. `ai-patterns-session` | Total In | Total Out | Avg Time / Task |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **`ai-patterns-session`** | 24/24 (100%) | **$2.412** | baseline | 336,910 | 40,307 | **22.3s** |
| **`ai-patterns`** | 24/24 (100%) | $2.561 | +6.2% | 382,413 | 41,610 | 23.3s |
| **`vercel-freehand`** | 24/24 (100%) | $2.592 | +7.5% | 370,120 | 38,252 | 23.2s |
| **`microsoft-freehand`** | 24/24 (100%) | $2.897 | +20.1% | 428,370 | 43,700 | 27.2s |
| `vercel-idiomatic` | 24/24 (100%) | $3.849 | +59.6% | 792,587 | 57,996 | 35.0s |

### Key 5-Way Findings
1. **Zero runtime penalty from the `agentWith` + `Session` composition root:** `ai-patterns-session` finished #1 overall on both spend (`$2.412`) and wall time (`22.3s`) across the 24 Claude + GPT tasks, and #1 on Gemini Terminal (`6/6`, `$0.495`, `70.2s` avg — 22–40% cheaper than every other harness), while adding `parseMessages()`, `restoreNative()`, `strictSequential`, atomic writes, and Channel 2/3 footer separation.
2. **Gemini Desktop AI Studio `/v1beta/interactions` `prohibited_content` quirk (`*`):** Every failure on `ai-patterns` (5/5) and `ai-patterns-session` (3/3) on Gemini Desktop was a Google AI Studio `code: "prohibited_content"` block on `/v1beta/interactions` (both Turn-1 SSE stream errors and Turn-2 HTTP `400`s when `bash` ran `scrot` + `cat /session/transcript.json` before any edit had occurred, `edits.attempts === 0`). All 12 Gemini Terminal cells on `/v1beta/interactions` had **0 blocks**, and `vercel-*` (`generateContent`) and `microsoft-freehand` (`/v1beta/openai/chat/completions`) had **0 blocks** on desktop. Follow-up local reproduction confirmed that running `@ai-patterns/provider-gemini` against **Vertex AI** (`vertexai: true`) passes the exact same failing desktop Turn-1 + Turn-2 `scrot` + `transcript.json` payload cleanly without tripping `prohibited_content`.

---

## 2. Prior 4-Way Same-Machine Benchmark (2026-12-08, `reasoning_effort: "high"`, 96 cells)

All 96 cells ran sequentially on the same DigitalOcean droplet (`sdk-bench-3way`), with all four harnesses configured to `reasoning_effort: "high"` (Anthropic `thinking: { type: "adaptive" }` + `output_config: { effort: "high" }`, `max_tokens: 32768`; OpenAI `reasoning: { effort: "high" }`, `max_output_tokens: 32768`) and priced identically against Microsoft FreeHand's official `PRICING` table (`claude-opus-5-5`: `$4 / $0.20 / $5 / $20`; `gpt-6-astra`: `$10 / $1.00 / $12.50 / $50` per 1M tokens). Full per-task table: [runs/fourway-high-combined-report.md](runs/fourway-high-combined-report.md).

### By Model (12 tasks each — 6 terminal + 6 desktop)

| Model | Harness | Score | Terminal (6) | Desktop (6) | Total In (Cache Hit) | Total Out | Total Spend | Avg Turns | Avg Time / Task |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `anthropic/claude-opus-5-5` | **`ai-patterns`** | **12/12 (100%)** | 6/6 · \$0.466 | 6/6 · \$0.355 | 200,713 (63.7%) | 21,568 | **\$0.821** | 5.6 | **19.3s** |
| `anthropic/claude-opus-5-5` | **`vercel-freehand`** | **12/12 (100%)** | 6/6 · \$0.502 | 6/6 · \$0.347 | 225,424 (68.8%) | 23,296 | **\$0.849** | 5.8 | 21.8s |
| `anthropic/claude-opus-5-5` | **`microsoft-freehand`** | **12/12 (100%)** | 6/6 · \$0.522 | 6/6 · \$0.439 | 250,728 (64.5%) | 24,190 | \$0.962 | 5.5 | 26.2s |
| `anthropic/claude-opus-5-5` | `vercel-idiomatic` | **12/12 (100%)** | 6/6 · \$0.864 | 6/6 · \$0.681 | 623,584 (76.0%) | 35,110 | \$1.545 | 7.5 | 36.1s |
| `openai/gpt-6-astra` | **`ai-patterns`** | **12/12 (100%)** | 6/6 · \$1.049 | 6/6 · \$0.547 | 121,964 (51.3%) | 16,357 | **\$1.595** | 4.9 | **24.2s** |
| `openai/gpt-6-astra` | **`vercel-freehand`** | **12/12 (100%)** | 6/6 · \$1.102 | 6/6 · \$0.559 | 130,410 (53.9%) | 17,317 | **\$1.661** | 5.1 | 28.7s |
| `openai/gpt-6-astra` | **`microsoft-freehand`** | **12/12 (100%)** | 6/6 · \$1.223 | 6/6 · \$0.678 | 164,298 (57.3%) | 19,436 | \$1.901 | 5.3 | 31.7s |
| `openai/gpt-6-astra` | `vercel-idiomatic` | **12/12 (100%)** | 6/6 · \$1.508 | 6/6 · \$0.619 | 212,374 (65.1%) | 21,751 | \$2.127 | 7.3 | 35.5s |

### Combined 24-Task Totals (`claude-opus-5-5` + `gpt-6-astra`)

| Harness | Score | Total Spend | vs. `ai-patterns` | Total In | Total Out | Avg Time / Task |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **`ai-patterns`** | 24/24 (100%) | **\$2.417** | baseline | 322,677 | 37,925 | **21.7s** |
| **`vercel-freehand`** | 24/24 (100%) | **\$2.510** | +3.8% | 355,834 | 40,613 | 25.3s |
| **`microsoft-freehand`** | 24/24 (100%) | \$2.863 | +18.5% | 415,026 | 43,626 | 29.0s |
| `vercel-idiomatic` | 24/24 (100%) | \$3.672 | +51.9% | 835,958 | 56,861 | 35.8s |

---

## 3. Forensic Audit & Caveats (Read Before Interpreting the Deltas)

Token and cost accounting were cross-checked directly against the raw wire payloads and Microsoft FreeHand's `.state/meta.json` (matching `cost_usd` to `$0.000001` across all 24 runs). There is no accounting bug — **and** the raw numbers should not be over-interpreted as "`@ai-patterns` beats Vercel or Microsoft on spend." Wire-level inspection explains every delta:

1. **`ai-patterns` vs. `vercel-freehand` is a statistical tie (+3.8% on `N=1` runs):**
   - Head-to-head per task on **GPT-6-astra**, `vercel-freehand` was actually cheaper than `ai-patterns` on **7 of 12 tasks** (`desk-01`, `desk-02`, `desk-05`, `desk-06`, `term-03`, `term-04`, `term-05`); `ai-patterns` won the total only because `vercel-freehand` took 1–2 extra turns on three tasks (`desk-04`, `term-02`, `term-06`).
   - Head-to-head on **Claude Opus 5.5**, `ai-patterns` won 6, `vercel-freehand` won 5, and `term-01` tied (`$0.0867` vs `$0.0871`). Almost the entire `$0.028` Claude gap came from one extra turn on `term-02`.
   - Two small wire differences did slightly favor `ai-patterns` on latency and GPT reasoning tokens:
     - `@ai-sdk/openai` automatically attaches `reasoning: { effort: "high", summary: "detailed" }` when `reasoningEffort: "high"` is set, whereas `ai-patterns` sends `{ effort: "high" }` with no summary (matching Microsoft's default `reasoning_summary: None`). Generating detailed reasoning summaries added reasoning tokens (`2,612` vs `2,152`) and ~0.7s/turn (`5.65s` vs `4.93s` per turn).
     - `ai-patterns` streams (`stream: true`), while `vercel-freehand` used non-streaming `generateText` and a slightly wordier tool schema (`290` vs `205` chars, ~31 extra input tokens on Turn 1).

2. **Why `microsoft-freehand` spent +18.5% more and ran ~7s slower per task:**
   - **Mandatory `bash.description` parameter (primary driver):** Verbatim `microsoft/FreeHand` requires a human-readable `description` argument on every `bash` call to drive its TUI/web UI. That increases Turn-1 input from `1,011 → 1,462` tokens on Claude (`+450` tokens on every turn) and `482 → 773` on GPT (`+290` tokens on every turn), and forces extra output tokens on every tool call (`367` vs `322` out/turn on Claude; `304` vs `277` on GPT).
   - **`keep_reasoning_items: true` + slightly longer `prompt.md` (`1,152` vs `969` chars):** Microsoft persists thinking/encrypted reasoning items in `transcript.json` across turns for long-horizon continuity, which adds cache-write/transcript size on short 5-turn tasks.
   - **In-container Python startup:** Staging `/session/src/` and launching `bash /session/src/run.sh` inside Docker per task adds **1.7–2.7s/task** of pure non-LLM overhead (`26.2s` wall vs `23.5s` summed LLM latency on Claude; `31.7s` vs `30.0s` on GPT), whereas the Node harnesses run persistently on the host.

3. **Why `vercel-idiomatic` lost overall (+51.9% spend) — and where it actually won:**
   - `vercel-idiomatic` was the **cheapest harness on 6 of 24 cells**, including **4 of 6 GPT desktop tasks** (`desk-01`, `desk-02`, `desk-04`, `desk-05`) and **2 of 6 Claude desktop tasks** (`desk-01`, `desk-05`), where dedicated `screenshot` + `desktop_action` tools avoid Freehand's JSON-editing ceremony for a 1–2 screenshot task.
   - It lost heavily on multi-step terminal and complex GUI tasks because splitting `bash`/`read_file`/`write_file`/`screenshot`/`desktop_action` fragmented work into 35–47% more turns (`90` vs `67` on Claude; `87` vs `59` on GPT), compounded by `pruneMessages` triggering aggressively at `messages.length > 14` (breaking prompt-cache prefixes) and an unguarded `read_file`.

4. **Task saturation (`96/96` = 100% pass rate):**
   - These 12 custom 3–10 turn tasks do not fail frontier models at `effort: "high"`. They validate **runtime parity and ergonomics** on `@ai-patterns/agent-loop` (zero overhead vs. Vercel AI SDK or Microsoft's Python reference), but do not stress-test 30–100+ turn context compaction, long-horizon `keep_reasoning_items` payoff, or crash recovery.

---

## 4. Earlier 3-Way Runs, Gemini, Smoke Test, and Transcript-Hygiene Lessons (Issue #92)

Before aligning all four harnesses to `effort: "high"` and fixing the `term-04-git-bisect-patch` `.gitignore` (`__pycache__/`) verifier bug, an earlier 3-way run (`ai-patterns`, `vercel-freehand`, `vercel-idiomatic`) covered `claude-opus-5-5`, `gpt-6-astra`, `gemini-4-carbon`, and `gpt-5.4-mini`:

- **`gemini/gemini-4-carbon`** (`runs/full-gemini-4-carbon/`, `runs/rerun-gemini-ai-patterns/`):
  - `vercel-freehand`: 5/6 terminal + 5/6 desktop = **10/12**
  - `vercel-idiomatic`: 4/6 terminal + 6/6 desktop = **10/12**
  - `ai-patterns`: passed **3/3** on `term-01`, `term-02`, `term-03` (69.2% cache hit) before AI Studio returned `402 Your prepayment credits are depleted` on `term-04` onward. (`microsoft/FreeHand` does not natively support Gemini.)
- **`openai/gpt-5.4-mini`** (`runs/smoke-openai-mini/`): reproduced the paper's "crutch vs. cage" reversal — both Freehand harnesses failed `desk-01` (dumping base64 to stdout instead of editing `transcript.json`), while `vercel-idiomatic` passed in 3 turns.

### Before vs. After Transcript Hygiene Fixes on Desktop (6 tasks, initial 3-way runs)

| Model | Harness | Before (Score / Spend / API 400s) | After (Score / Spend / API 400s) |
| --- | --- | --- | --- |
| `claude-opus-5-5` | `ai-patterns` | 4/6 · \$1.56 · 4 API 400s · 2 crashes | **6/6 · \$1.16 · 0 API 400s · 15.1s avg** |
| `claude-opus-5-5` | `vercel-freehand` | 5/6 · \$1.15 · 0 API 400s · 1 crash | **6/6 · \$1.26 · 0 API 400s · 19.5s avg** |
| `gpt-6-astra` | `ai-patterns` | 6/6 · \$0.97 · 7.3 turns avg | **6/6 · \$0.44 (-54%) · 5.5 turns avg** |
| `gpt-6-astra` | `vercel-freehand` | 6/6 · \$0.41 · 5.3 turns avg | **6/6 · \$0.40 · 5.2 turns avg** |

Three concrete lessons directly relevant to issue #92:
1. **Keep the in-flight `model(tool_call)` off `transcript.json` while `bash` runs.** Writing `model(tool_call)` before `bash` executed caused 4/4 Anthropic HTTP `400` reverts on Claude desktop when Claude ran `t.append({"from":"user","content":[...]})` (wedging `user:image` between `tool_use` and `tool_result`). Flushing only completed turns and re-attaching the in-flight turn in `adopt()` dropped API 400s from 4 → **0** and raised Claude desktop cache hit rate from 56.3% → **67.8%**.
2. **Strip raw `details` and `usage` in `stripForDisc()`.** Raw vendor response metadata added ~3.3 KB/turn to `ai-patterns`'s `transcript.json`, drowning out message structure when models inspected the file via `bash`. Stripping it cut GPT-6-astra desktop spend by **54%** (`$0.97 → $0.44`).
3. **Revert on client-side validation / `TypeError` errors too** — and filed [shovon/ai-patterns#151](https://github.com/shovon/ai-patterns/issues/151) so all four `@ai-patterns` providers reject non-`tool_result` parts inside `"from": "tool"` messages with a clear named error instead of `TypeError`.

---

## 5. Archived Run Artifacts (`runs/`)

- `runs/fiveway-high-combined-report.md` — Combined 180-cell 5-way `effort: "high"` report (`claude-opus-5-5` + `gpt-6-astra` + `gemini-4-carbon`)
- `runs/fiveway-high-claude-opus-5-5/` — 60-cell 5-way `effort: "high"` Claude Opus 5.5 run (`report.md`, `summary.json`)
- `runs/fiveway-high-gpt-6-astra/` — 60-cell 5-way `effort: "high"` GPT-6-astra run (`report.md`, `summary.json`)
- `runs/fiveway-high-gemini-4-carbon/` — 60-cell 5-way `effort: "high"` Gemini 4 Carbon run (`report.md`, `summary.json`)
- `runs/fourway-high-combined-report.md` — Combined 96-cell 4-way `effort: "high"` report (`claude-opus-5-5` + `gpt-6-astra`)
- `runs/fourway-high-claude-opus-5-5/` — 48-cell 4-way `effort: "high"` Claude Opus 5.5 run (`report.md`, `summary.json`)
- `runs/fourway-high-gpt-6-astra/` — 48-cell 4-way `effort: "high"` GPT-6-astra run (`report.md`, `summary.json`)
- `runs/full-claude-opus-5-5/`, `runs/full-gpt-6-astra/`, `runs/full-gemini-4-carbon/` — Earlier 3-way runs (pre-`effort: "high"` alignment)
- `runs/rerun-claude-desktop/`, `runs/rerun-gpt-desktop/`, `runs/rerun-gemini-ai-patterns/` — Post-fix 3-way desktop & Gemini reruns
- `runs/smoke-*/` — Initial 2-task smoke tests (`gpt-5.4-mini`, `gpt-6-astra`, `claude-opus-5-5`)
