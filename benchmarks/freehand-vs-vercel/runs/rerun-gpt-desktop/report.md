# SDK Benchmark Report — rerun-gpt-desktop

Generated: 2026-12-08T07:41:51.200Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 57,495 | 48.6% | 3,025 | $0.4442 | 5.5 | 8/0 | 16.3 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 48,461 | 45.1% | 2,749 | $0.3981 | 5.2 | 5/0 | 16.8 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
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
