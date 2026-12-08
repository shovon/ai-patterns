# SDK Benchmark Report — rerun-claude-desktop

Generated: 2026-12-08T07:37:56.938Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 85,126 | 67.8% | 7,468 | $1.1607 | 6.3 | 12/2 | 15.1 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 105,623 | 71.2% | 7,753 | $1.2638 | 7.0 | 10/1 | 19.5 |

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
