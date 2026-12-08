# SDK Benchmark Report — full-claude-opus-5-5

Generated: 2026-12-08T05:43:05.097Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 80,226 | 63.1% | 11,572 | $1.4981 | 4.3 | 0/0 | 18.1 |
| vercel-freehand | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 80,433 | 61.9% | 11,948 | $1.5449 | 4.2 | 0/0 | 18.5 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 390,360 | 79.4% | 18,495 | $3.3606 | 6.3 | 0/0 | 32.5 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 4/6 (67%) | 108,274 | 56.3% | 7,690 | $1.5552 | 6.3 | 11/4 | 17.7 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 5/6 (83%) | 87,131 | 67.5% | 7,084 | $1.1495 | 6.0 | 7/0 | 17.3 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | desktop | 5/6 (83%) | 488,480 | 64.7% | 9,696 | $4.4322 | 9.8 | 0/0 | 32.5 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 17,161 (67%) | 2,068 | 5,665 | $0.2787 | 0/0/0/0 | 19.7 |  |
| term-01-log-forensics | terminal | vercel-freehand | claude-opus-5-5 | PASS | 6 | 23,971 (70%) | 2,056 | 7,280 | $0.3159 | 0/0/0/0 | 20.3 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 25,898 (71%) | 2,396 | 7,405 | $0.3464 | 0/0/0/0 | 26.7 |  |
| term-02-broken-service | terminal | ai-patterns | claude-opus-5-5 | PASS | 3 | 11,834 (47%) | 2,188 | 6,285 | $0.2903 | 0/0/0/0 | 19.2 |  |
| term-02-broken-service | terminal | vercel-freehand | claude-opus-5-5 | PASS | 3 | 12,726 (44%) | 3,034 | 7,109 | $0.3693 | 0/0/0/0 | 26.3 |  |
| term-02-broken-service | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 11 | 76,336 (77%) | 6,121 | 10,892 | $0.8715 | 0/0/0/0 | 66.1 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 19,221 (64%) | 2,841 | 6,864 | $0.3604 | 0/0/0/0 | 24.4 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 20,012 (68%) | 2,447 | 6,393 | $0.3239 | 0/0/0/0 | 23.6 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 7 | 249,991 (83%) | 3,966 | 43,044 | $1.4151 | 0/0/0/0 | 39.6 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | claude-opus-5-5 | FAIL | 4 | 10,119 (63%) | 1,161 | 3,754 | $0.1671 | 0/0/0/0 | 13.3 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | claude-opus-5-5 | FAIL | 4 | 9,102 (65%) | 899 | 3,169 | $0.1358 | 0/0/0/0 | 10.3 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | claude-opus-5-5 | FAIL | 4 | 12,612 (61%) | 1,521 | 4,942 | $0.2183 | 0/0/0/0 | 17.8 |  |
| term-05-build-debug-c | terminal | ai-patterns | claude-opus-5-5 | PASS | 6 | 15,849 (76%) | 1,888 | 3,845 | $0.2319 | 0/0/0/0 | 19.3 |  |
| term-05-build-debug-c | terminal | vercel-freehand | claude-opus-5-5 | PASS | 4 | 8,257 (60%) | 1,823 | 3,270 | $0.2056 | 0/0/0/0 | 16.0 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 12,409 (70%) | 2,192 | 3,726 | $0.2474 | 0/0/0/0 | 23.4 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | claude-opus-5-5 | PASS | 3 | 6,042 (49%) | 1,426 | 3,105 | $0.1696 | 0/0/0/0 | 12.6 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | claude-opus-5-5 | PASS | 3 | 6,365 (47%) | 1,689 | 3,360 | $0.1943 | 0/0/0/0 | 14.8 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 13,114 (69%) | 2,299 | 4,031 | $0.2618 | 0/0/0/0 | 21.6 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 16,128 (66%) | 1,063 | 4,616 | $0.1995 | 1/0/0/1 | 13.7 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 10,104 (70%) | 969 | 3,057 | $0.1407 | 1/0/0/0 | 11.2 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 3 | 7,205 (58%) | 361 | 3,036 | $0.0903 | 0/0/0/0 | 6.6 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 16,876 (51%) | 1,162 | 4,372 | $0.2550 | 3/0/0/0 | 19.7 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | claude-opus-5-5 | PASS | 8 | 21,166 (75%) | 1,599 | 3,924 | $0.2431 | 3/0/0/0 | 26.9 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 9 | 43,875 (74%) | 1,371 | 9,294 | $0.3625 | 0/0/0/0 | 29.9 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | claude-opus-5-5 | FAIL | 5 | 8,532 (71%) | 938 | 2,485 | $0.1261 | 1/0/0/1 | 12.2 | Cannot read properties of undefined (reading 'map') |
| desk-03-chart-to-csv | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 11,588 (64%) | 1,179 | 2,786 | $0.1774 | 1/0/0/0 | 13.3 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 10 | 81,294 (75%) | 1,533 | 17,767 | $0.5811 | 0/0/0/0 | 22.4 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | claude-opus-5-5 | PASS | 13 | 52,901 (50%) | 2,819 | 6,245 | $0.7438 | 5/0/0/1 | 41.3 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | claude-opus-5-5 | PASS | 9 | 28,474 (63%) | 1,508 | 4,566 | $0.3392 | 2/0/0/0 | 31.0 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | claude-opus-5-5 | FAIL | 25 | 120,906 (76%) | 3,745 | 9,724 | $0.9691 | 0/0/0/0 | 99.3 | maxTurns (25) reached |
| desk-05-visual-triage-board | desktop | ai-patterns | claude-opus-5-5 | FAIL | 4 | 6,070 (64%) | 773 | 2,175 | $0.1047 | 1/0/0/1 | 8.7 | Cannot read properties of undefined (reading 'map') |
| desk-05-visual-triage-board | desktop | vercel-freehand | claude-opus-5-5 | FAIL | 3 | 4,119 (58%) | 581 | 1,715 | $0.0794 | 0/0/0/0 | 6.2 | Cannot read properties of undefined (reading 'type') |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 14,136 (75%) | 829 | 3,571 | $0.1451 | 0/0/0/0 | 12.6 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | claude-opus-5-5 | PASS | 4 | 7,767 (67%) | 935 | 2,563 | $0.1261 | 0/0/0/0 | 10.9 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 11,680 (71%) | 1,248 | 3,384 | $0.1696 | 0/0/0/0 | 15.1 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 7 | 221,064 (52%) | 1,857 | 105,098 | $2.2840 | 0/0/0/0 | 24.1 |  |
