# SDK Benchmark Report — full-gpt-6-astra

Generated: 2026-12-08T05:57:49.858Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-6-astra | terminal | 5/6 (83%) | 49,100 | 51.4% | 8,260 | $0.5943 | 4.3 | 0/0 | 20.4 |
| vercel-freehand | openai/gpt-6-astra | terminal | 5/6 (83%) | 46,554 | 49.4% | 7,756 | $0.5690 | 4.3 | 0/0 | 20.5 |
| vercel-idiomatic | openai/gpt-6-astra | terminal | 5/6 (83%) | 84,101 | 65.9% | 12,154 | $0.8286 | 6.0 | 0/0 | 32.8 |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 123,635 | 42.6% | 5,207 | $0.9708 | 7.3 | 18/0 | 21.8 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 50,752 | 46.2% | 2,916 | $0.4130 | 5.3 | 5/0 | 13.1 |
| vercel-idiomatic | openai/gpt-6-astra | desktop | 6/6 (100%) | 73,652 | 65.5% | 2,693 | $0.4098 | 6.7 | 0/0 | 15.0 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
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
