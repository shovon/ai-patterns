# SDK Benchmark Report — rerun-gemini-ai-patterns

Generated: 2026-12-08T07:21:54.528Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | gemini/gemini-4-carbon | terminal | 3/6 (50%) | 262,947 | 69.2% | 25,149 | $1.1241 | 4.2 | 0/0 | 156.8 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.1 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gemini-4-carbon | PASS | 6 | 45,679 (63%) | 5,662 | 14,393 | $0.2415 | 0/0/0/0 | 122.6 |  |
| term-02-broken-service | terminal | ai-patterns | gemini-4-carbon | PASS | 12 | 159,632 (76%) | 14,069 | 22,030 | $0.6006 | 0/0/0/0 | 267.9 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gemini-4-carbon | PASS | 7 | 57,636 (55%) | 5,418 | 14,251 | $0.2820 | 0/0/0/0 | 550.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| term-04-git-bisect-patch | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| term-05-build-debug-c | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| term-06-config-checksum-audit | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-01-visual-badge-window | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-03-chart-to-csv | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-05-visual-triage-board | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
| desk-06-gui-layout-fix | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.1 | 402 Your prepayment credits are depleted. Please go to AI Studio at https://ai.s |
