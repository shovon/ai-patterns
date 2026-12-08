# SDK Benchmark Report — full-gemini-4-carbon

Generated: 2026-12-08T06:11:17.465Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | gemini/gemini-4-carbon | terminal | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.3 |
| vercel-freehand | gemini/gemini-4-carbon | terminal | 5/6 (83%) | 303,160 | 62.0% | 33,510 | $1.5082 | 7.2 | 0/0 | 97.1 |
| vercel-idiomatic | gemini/gemini-4-carbon | terminal | 4/6 (67%) | 364,795 | 47.3% | 53,086 | $2.3746 | 12.8 | 0/0 | 218.7 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.3 |
| vercel-freehand | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 100,346 | 22.5% | 16,246 | $0.8061 | 5.5 | 5/0 | 55.1 |
| vercel-idiomatic | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 233,705 | 32.7% | 13,949 | $1.1736 | 11.5 | 0/0 | 112.3 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-01-log-forensics | terminal | vercel-freehand | gemini-4-carbon | PASS | 7 | 54,547 (61%) | 6,794 | 15,573 | $0.2939 | 0/0/0/0 | 104.5 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 13 | 96,797 (61%) | 10,109 | 13,036 | $0.4721 | 0/0/0/0 | 138.5 |  |
| term-02-broken-service | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-02-broken-service | terminal | vercel-freehand | gemini-4-carbon | PASS | 9 | 95,734 (73%) | 10,670 | 16,268 | $0.4290 | 0/0/0/0 | 120.9 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 21 | 112,968 (49%) | 23,350 | 14,524 | $0.8979 | 0/0/0/0 | 472.7 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gemini-4-carbon | PASS | 9 | 90,038 (71%) | 5,625 | 15,402 | $0.3034 | 0/0/0/0 | 122.9 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gemini-4-carbon | FAIL | 20 | 95,409 (46%) | 11,566 | 10,641 | $0.5688 | 0/0/0/0 | 399.6 | maxTurns (20) reached |
| term-04-git-bisect-patch | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.4 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-04-git-bisect-patch | terminal | vercel-freehand | gemini-4-carbon | FAIL | 6 | 21,277 (34%) | 1,915 | 6,112 | $0.1212 | 0/0/0/0 | 100.1 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gemini-4-carbon | FAIL | 6 | 17,199 (29%) | 1,319 | 4,498 | $0.0962 | 0/0/0/0 | 32.0 |  |
| term-05-build-debug-c | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-05-build-debug-c | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 19,291 (28%) | 4,331 | 6,265 | $0.1807 | 0/0/0/0 | 75.2 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 6 | 15,530 (21%) | 2,754 | 4,574 | $0.1320 | 0/0/0/0 | 153.1 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| term-06-config-checksum-audit | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 22,273 (36%) | 4,175 | 7,626 | $0.1800 | 0/0/0/0 | 58.9 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 11 | 26,892 (22%) | 3,988 | 5,369 | $0.2076 | 0/0/0/0 | 116.3 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.4 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-01-visual-badge-window | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 9,429 (0%) | 2,045 | 3,365 | $0.0983 | 1/0/0/0 | 33.4 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 5 | 10,027 (6%) | 992 | 2,807 | $0.0724 | 0/0/0/0 | 39.6 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.2 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gemini-4-carbon | PASS | 6 | 17,130 (33%) | 2,637 | 5,044 | $0.1260 | 0/0/0/0 | 65.9 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 38,075 (49%) | 1,252 | 8,797 | $0.1378 | 0/0/0/0 | 95.1 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.2 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-03-chart-to-csv | desktop | vercel-freehand | gemini-4-carbon | PASS | 6 | 31,678 (32%) | 4,212 | 9,970 | $0.2184 | 2/0/0/0 | 62.5 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 21,957 (28%) | 2,511 | 4,913 | $0.1451 | 0/0/0/0 | 69.8 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gemini-4-carbon | FAIL | 6 | 14,046 (5%) | 2,892 | 3,309 | $0.1395 | 1/0/0/0 | 79.4 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 25 | 97,806 (38%) | 4,705 | 10,873 | $0.4403 | 0/0/0/0 | 249.3 | maxTurns (25) reached |
| desk-05-visual-triage-board | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-05-visual-triage-board | desktop | vercel-freehand | gemini-4-carbon | PASS | 4 | 7,725 (0%) | 2,002 | 3,032 | $0.0887 | 1/0/0/0 | 35.5 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 5 | 10,236 (6%) | 921 | 2,860 | $0.0716 | 0/0/0/0 | 25.0 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gemini-4-carbon | FAIL | 0 | 0 (0%) | 0 | 0 | $0.0000 | 0/0/0/0 | 0.3 | Unexpected HTTP client error: RangeError: Maximum call stack size exceeded |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gemini-4-carbon | PASS | 6 | 20,338 (31%) | 2,458 | 5,691 | $0.1352 | 0/0/0/0 | 53.8 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 20 | 55,604 (24%) | 3,568 | 5,553 | $0.3064 | 0/0/0/0 | 194.9 | maxTurns (20) reached |
