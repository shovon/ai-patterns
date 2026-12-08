
> report
> node src/report.ts runs/rerun-claude-desktop/summary.json runs/rerun-gemini-ai-patterns/summary.json runs/rerun-gpt-desktop/summary.json

# SDK Benchmark Report — runs/rerun-claude-desktop/summary.json + runs/rerun-gemini-ai-patterns/summary.json + runs/rerun-gpt-desktop/summary.json

Generated: 2026-12-08T07:45:37.200Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 85,126 | 67.8% | 7,468 | $1.1607 | 6.3 | 12/2 | 15.1 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 105,623 | 71.2% | 7,753 | $1.2638 | 7.0 | 10/1 | 19.5 |
| ai-patterns | gemini/gemini-4-carbon | terminal | 3/6 (50%) | 262,947 | 69.2% | 25,149 | $1.1241 | 4.2 | 0/0 | 156.8 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.1 |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 57,495 | 48.6% | 3,025 | $0.4442 | 5.5 | 8/0 | 16.3 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 48,461 | 45.1% | 2,749 | $0.3981 | 5.2 | 5/0 | 16.8 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 12,625 (74%) | 1,117 | 3,316 | $0.1601 | 1/0/1/0 | 12.4 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 10,291 (60%) | 857 | 3,032 | $0.1500 | 1/0/0/0 | 11.2 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | claude-opus-5-5 | PASS | 7 | 14,193 (73%) | 1,453 | 2,826 | $0.1958 | 3/0/0/0 | 18.6 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | claude-opus-5-5 | PASS | 8 | 16,866 (80%) | 1,321 | 3,088 | $0.1838 | 3/0/0/0 | 24.9 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 12,018 (73%) | 1,093 | 3,256 | $0.1563 | 2/0/0/0 | 11.5 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 13,485 (67%) | 1,449 | 3,473 | $0.2053 | 2/0/0/0 | 16.5 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | claude-opus-5-5 | PASS | 8 | 23,200 (55%) | 1,524 | 4,590 | $0.3274 | 5/0/0/0 | 21.5 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | claude-opus-5-5 | PASS | 11 | 37,836 (71%) | 1,532 | 4,771 | $0.3617 | 3/0/0/0 | 35.4 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 12,490 (69%) | 1,248 | 3,462 | $0.1789 | 1/0/1/0 | 13.5 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | claude-opus-5-5 | PASS | 7 | 16,354 (72%) | 1,534 | 4,089 | $0.2176 | 1/0/1/0 | 16.3 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 10,600 (73%) | 1,033 | 2,826 | $0.1423 | 0/0/0/0 | 12.9 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 10,791 (73%) | 1,060 | 2,869 | $0.1453 | 0/0/0/0 | 12.5 |  |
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
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,758 (49%) | 367 | 2,780 | $0.0582 | 1/0/0/0 | 13.6 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,510 (48%) | 386 | 2,729 | $0.0579 | 1/0/0/0 | 16.2 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,522 (49%) | 367 | 2,688 | $0.0568 | 1/0/0/0 | 13.8 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,258 (49%) | 344 | 2,595 | $0.0545 | 1/0/0/0 | 15.6 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 6,933 (48%) | 512 | 2,388 | $0.0599 | 1/0/0/0 | 13.5 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 6,589 (48%) | 480 | 2,262 | $0.0568 | 1/0/0/0 | 14.7 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gpt-6-astra | PASS | 9 | 22,106 (48%) | 883 | 4,852 | $0.1609 | 4/0/0/0 | 29.2 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gpt-6-astra | PASS | 7 | 14,842 (43%) | 674 | 4,076 | $0.1174 | 1/0/0/0 | 26.0 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 6,689 (48%) | 411 | 2,246 | $0.0543 | 1/0/0/0 | 12.7 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 6,031 (31%) | 394 | 2,072 | $0.0593 | 1/0/0/0 | 13.0 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gpt-6-astra | PASS | 4 | 6,487 (52%) | 485 | 2,582 | $0.0541 | 0/0/0/0 | 15.1 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gpt-6-astra | PASS | 4 | 6,231 (52%) | 471 | 2,452 | $0.0520 | 0/0/0/0 | 15.4 |  |

