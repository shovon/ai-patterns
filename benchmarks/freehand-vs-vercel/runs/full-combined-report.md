
> report
> node src/report.ts runs/full-claude-opus-5-5/summary.json runs/full-gemini-4-carbon/summary.json runs/full-gpt-6-astra/summary.json

# SDK Benchmark Report — runs/full-claude-opus-5-5/summary.json + runs/full-gemini-4-carbon/summary.json + runs/full-gpt-6-astra/summary.json

Generated: 2026-12-08T07:00:43.372Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 80,226 | 63.1% | 11,572 | $1.4981 | 4.3 | 0/0 | 18.1 |
| vercel-freehand | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 80,433 | 61.9% | 11,948 | $1.5449 | 4.2 | 0/0 | 18.5 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | terminal | 5/6 (83%) | 390,360 | 79.4% | 18,495 | $3.3606 | 6.3 | 0/0 | 32.5 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 4/6 (67%) | 108,274 | 56.3% | 7,690 | $1.5552 | 6.3 | 11/4 | 17.7 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 5/6 (83%) | 87,131 | 67.5% | 7,084 | $1.1495 | 6.0 | 7/0 | 17.3 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | desktop | 5/6 (83%) | 488,480 | 64.7% | 9,696 | $4.4322 | 9.8 | 0/0 | 32.5 |
| ai-patterns | gemini/gemini-4-carbon | terminal | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.3 |
| vercel-freehand | gemini/gemini-4-carbon | terminal | 5/6 (83%) | 303,160 | 62.0% | 33,510 | $1.5082 | 7.2 | 0/0 | 97.1 |
| vercel-idiomatic | gemini/gemini-4-carbon | terminal | 4/6 (67%) | 364,795 | 47.3% | 53,086 | $2.3746 | 12.8 | 0/0 | 218.7 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 0/6 (0%) | 0 | 0.0% | 0 | $0.0000 | 0.0 | 0/0 | 0.3 |
| vercel-freehand | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 100,346 | 22.5% | 16,246 | $0.8061 | 5.5 | 5/0 | 55.1 |
| vercel-idiomatic | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 233,705 | 32.7% | 13,949 | $1.1736 | 11.5 | 0/0 | 112.3 |
| ai-patterns | openai/gpt-6-astra | terminal | 5/6 (83%) | 49,100 | 51.4% | 8,260 | $0.5943 | 4.3 | 0/0 | 20.4 |
| vercel-freehand | openai/gpt-6-astra | terminal | 5/6 (83%) | 46,554 | 49.4% | 7,756 | $0.5690 | 4.3 | 0/0 | 20.5 |
| vercel-idiomatic | openai/gpt-6-astra | terminal | 5/6 (83%) | 84,101 | 65.9% | 12,154 | $0.8286 | 6.0 | 0/0 | 32.8 |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 123,635 | 42.6% | 5,207 | $0.9708 | 7.3 | 18/0 | 21.8 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 50,752 | 46.2% | 2,916 | $0.4130 | 5.3 | 5/0 | 13.1 |
| vercel-idiomatic | openai/gpt-6-astra | desktop | 6/6 (100%) | 73,652 | 65.5% | 2,693 | $0.4098 | 6.7 | 0/0 | 15.0 |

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
| term-01-log-forensics | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 11,175 (55%) | 1,511 | 4,613 | $0.1172 | 0/0/0/0 | 23.7 |  |
| term-01-log-forensics | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 10,128 (56%) | 1,387 | 4,011 | $0.1057 | 0/0/0/0 | 21.0 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 13,857 (66%) | 1,935 | 4,364 | $0.1336 | 0/0/0/0 | 27.2 |  |
| term-02-broken-service | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 12,553 (57%) | 2,306 | 5,018 | $0.1537 | 0/0/0/0 | 26.4 |  |
| term-02-broken-service | terminal | vercel-freehand | gpt-6-astra | PASS | 4 | 11,612 (57%) | 1,884 | 4,597 | $0.1320 | 0/0/0/0 | 24.3 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 25,062 (76%) | 2,847 | 5,459 | $0.1922 | 0/0/0/0 | 52.9 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 7,416 (56%) | 1,326 | 2,766 | $0.0895 | 0/0/0/0 | 18.7 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 7,320 (43%) | 1,344 | 2,732 | $0.0989 | 0/0/0/0 | 21.1 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 12,079 (56%) | 2,392 | 3,957 | $0.1558 | 0/0/0/0 | 28.7 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | gpt-6-astra | FAIL | 5 | 9,090 (65%) | 868 | 2,729 | $0.0722 | 0/0/0/0 | 16.4 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gpt-6-astra | FAIL | 5 | 8,664 (65%) | 843 | 2,577 | $0.0693 | 0/0/0/0 | 15.3 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gpt-6-astra | FAIL | 6 | 17,545 (69%) | 1,645 | 5,149 | $0.1325 | 0/0/0/0 | 28.1 |  |
| term-05-build-debug-c | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 5,603 (34%) | 1,184 | 2,225 | $0.0864 | 0/0/0/0 | 18.1 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gpt-6-astra | PASS | 4 | 5,643 (34%) | 1,252 | 2,259 | $0.0893 | 0/0/0/0 | 20.0 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gpt-6-astra | PASS | 5 | 7,601 (49%) | 1,829 | 2,639 | $0.1158 | 0/0/0/0 | 31.3 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gpt-6-astra | PASS | 3 | 3,263 (0%) | 1,065 | 1,920 | $0.0752 | 0/0/0/0 | 19.1 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gpt-6-astra | PASS | 3 | 3,187 (0%) | 1,046 | 1,879 | $0.0737 | 0/0/0/0 | 21.3 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 7,957 (57%) | 1,506 | 2,252 | $0.0986 | 0/0/0/0 | 28.5 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,987 (49%) | 393 | 2,875 | $0.0603 | 1/0/0/0 | 9.6 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,794 (49%) | 388 | 2,823 | $0.0592 | 1/0/0/0 | 11.0 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 7,859 (68%) | 371 | 2,065 | $0.0453 | 0/0/0/0 | 9.2 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,998 (50%) | 374 | 2,848 | $0.0590 | 1/0/0/0 | 11.6 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,139 (48%) | 339 | 2,554 | $0.0538 | 1/0/0/0 | 12.5 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 9,828 (64%) | 178 | 3,040 | $0.0489 | 0/0/0/0 | 8.7 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,356 (49%) | 503 | 2,513 | $0.0611 | 1/0/0/0 | 10.9 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 6,944 (48%) | 495 | 2,394 | $0.0590 | 1/0/0/0 | 11.6 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gpt-6-astra | PASS | 4 | 6,784 (57%) | 775 | 2,492 | $0.0642 | 0/0/0/0 | 12.5 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gpt-6-astra | PASS | 20 | 86,166 (41%) | 3,073 | 7,054 | $0.6687 | 14/0/0/0 | 78.4 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gpt-6-astra | PASS | 8 | 17,233 (47%) | 810 | 3,331 | $0.1324 | 1/0/0/0 | 21.6 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gpt-6-astra | PASS | 15 | 28,009 (68%) | 343 | 3,016 | $0.1230 | 0/0/0/0 | 32.7 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 6,140 (31%) | 395 | 2,063 | $0.0600 | 1/0/0/0 | 9.1 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 6,055 (31%) | 382 | 2,038 | $0.0588 | 1/0/0/0 | 9.7 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,103 (68%) | 490 | 2,160 | $0.0514 | 0/0/0/0 | 10.9 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gpt-6-astra | PASS | 4 | 7,988 (52%) | 469 | 3,314 | $0.0616 | 0/0/0/0 | 11.2 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gpt-6-astra | PASS | 4 | 5,587 (52%) | 502 | 2,136 | $0.0498 | 0/0/0/0 | 12.1 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gpt-6-astra | PASS | 6 | 13,069 (64%) | 536 | 4,240 | $0.0770 | 0/0/0/0 | 16.1 |  |

