# SDK Benchmark Report — fourway-high-gpt-6-astra

Generated: 2026-12-08T18:00:56.902Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-6-astra | terminal | 6/6 (100%) | 66,433 | 53.8% | 12,772 | $1.0489 | 4.5 | 0/0 | 31.6 |
| vercel-freehand | openai/gpt-6-astra | terminal | 6/6 (100%) | 64,845 | 51.4% | 13,715 | $1.1021 | 4.5 | 0/0 | 40.7 |
| microsoft-freehand | openai/gpt-6-astra | terminal | 6/6 (100%) | 84,935 | 59.6% | 15,152 | $1.2230 | 4.7 | 0/0 | 44.4 |
| vercel-idiomatic | openai/gpt-6-astra | terminal | 6/6 (100%) | 122,492 | 64.9% | 18,102 | $1.5078 | 7.0 | 0/0 | 49.9 |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 55,531 | 48.2% | 3,585 | $0.5465 | 5.3 | 8/0 | 16.8 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 65,565 | 56.3% | 3,602 | $0.5591 | 5.7 | 5/0 | 16.7 |
| microsoft-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 79,363 | 54.9% | 4,284 | $0.6782 | 6.0 | 8/0 | 19.1 |
| vercel-idiomatic | openai/gpt-6-astra | desktop | 6/6 (100%) | 89,882 | 65.4% | 3,649 | $0.6190 | 7.5 | 0/0 | 21.1 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gpt-6-astra | PASS | 6 | 17,338 (62%) | 2,048 | 6,137 | $0.1944 | 0/0/0/0 | 30.9 |  |
| term-01-log-forensics | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 11,997 (56%) | 2,708 | 4,883 | $0.2075 | 0/0/0/0 | 41.7 |  |
| term-01-log-forensics | terminal | microsoft-freehand | gpt-6-astra | PASS | 5 | 14,186 (55%) | 2,694 | 5,532 | $0.2206 | 0/0/0/0 | 58.2 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 24,707 (66%) | 2,521 | 7,365 | $0.2439 | 0/0/0/0 | 37.5 |  |
| term-02-broken-service | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 14,561 (53%) | 3,604 | 6,376 | $0.2719 | 0/0/0/0 | 44.9 |  |
| term-02-broken-service | terminal | vercel-freehand | gpt-6-astra | PASS | 4 | 15,286 (53%) | 4,084 | 6,770 | $0.3010 | 0/0/0/0 | 65.2 |  |
| term-02-broken-service | terminal | microsoft-freehand | gpt-6-astra | PASS | 7 | 33,777 (75%) | 3,666 | 7,373 | $0.3106 | 0/0/0/0 | 67.2 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gpt-6-astra | PASS | 10 | 40,203 (66%) | 5,593 | 7,709 | $0.4763 | 0/0/0/0 | 93.0 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 12,031 (56%) | 2,042 | 4,786 | $0.1733 | 0/0/0/0 | 26.9 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 11,340 (46%) | 1,741 | 4,933 | $0.1658 | 0/0/0/0 | 31.0 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 10,483 (46%) | 3,207 | 4,838 | $0.2342 | 0/0/0/0 | 42.3 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 14,846 (58%) | 3,023 | 5,141 | $0.2347 | 0/0/0/0 | 39.9 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 11,637 (60%) | 1,454 | 4,211 | $0.1366 | 0/0/0/0 | 26.6 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 12,287 (59%) | 1,341 | 4,630 | $0.1363 | 0/0/0/0 | 26.6 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 8,891 (46%) | 1,265 | 3,993 | $0.1254 | 0/0/0/0 | 21.1 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 21,918 (73%) | 2,205 | 5,584 | $0.1993 | 0/0/0/0 | 41.5 |  |
| term-05-build-debug-c | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 7,138 (48%) | 2,138 | 3,210 | $0.1553 | 0/0/0/0 | 33.7 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gpt-6-astra | PASS | 4 | 7,560 (51%) | 2,045 | 3,257 | $0.1515 | 0/0/0/0 | 41.8 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 9,351 (49%) | 2,246 | 3,856 | $0.1739 | 0/0/0/0 | 38.1 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,846 (49%) | 2,462 | 3,201 | $0.1803 | 0/0/0/0 | 41.5 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gpt-6-astra | PASS | 3 | 3,728 (0%) | 1,486 | 2,332 | $0.1174 | 0/0/0/0 | 27.0 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gpt-6-astra | PASS | 4 | 6,375 (36%) | 1,796 | 2,746 | $0.1400 | 0/0/0/0 | 38.0 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 8,247 (49%) | 2,074 | 3,373 | $0.1584 | 0/0/0/0 | 39.3 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 11,972 (64%) | 2,298 | 3,155 | $0.1734 | 0/0/0/0 | 45.7 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 8,215 (49%) | 557 | 2,981 | $0.0812 | 1/0/0/0 | 14.9 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,734 (48%) | 547 | 2,831 | $0.0782 | 1/0/0/0 | 13.0 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | gpt-6-astra | PASS | 5 | 9,560 (46%) | 559 | 3,301 | $0.0921 | 1/0/0/0 | 13.8 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,054 (67%) | 497 | 2,197 | $0.0622 | 0/0/0/0 | 14.5 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 8,065 (49%) | 470 | 2,905 | $0.0759 | 1/0/0/0 | 14.2 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,358 (48%) | 410 | 2,669 | $0.0687 | 1/0/0/0 | 14.9 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | gpt-6-astra | PASS | 5 | 9,288 (47%) | 435 | 3,131 | $0.0833 | 1/0/0/0 | 14.4 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 9,873 (64%) | 192 | 3,055 | $0.0593 | 0/0/0/0 | 14.4 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,080 (48%) | 573 | 2,460 | $0.0750 | 1/0/0/0 | 12.1 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,519 (49%) | 618 | 2,609 | $0.0796 | 1/0/0/0 | 12.8 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | gpt-6-astra | PASS | 6 | 11,763 (35%) | 852 | 3,522 | $0.1370 | 1/0/0/0 | 17.9 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gpt-6-astra | PASS | 4 | 7,077 (56%) | 967 | 2,689 | $0.0903 | 0/0/0/0 | 16.4 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gpt-6-astra | PASS | 8 | 18,600 (52%) | 892 | 4,207 | $0.1627 | 4/0/0/0 | 26.4 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gpt-6-astra | PASS | 10 | 29,345 (65%) | 994 | 4,846 | $0.1946 | 1/0/0/0 | 32.9 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | gpt-6-astra | PASS | 9 | 26,960 (68%) | 1,039 | 6,520 | $0.1720 | 3/0/0/0 | 29.3 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gpt-6-astra | PASS | 15 | 28,018 (68%) | 349 | 3,016 | $0.1462 | 0/0/0/0 | 31.3 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 6,282 (31%) | 440 | 2,169 | $0.0729 | 1/0/0/0 | 16.1 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,005 (49%) | 432 | 2,414 | $0.0671 | 1/0/0/0 | 11.5 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | gpt-6-astra | PASS | 6 | 10,351 (52%) | 633 | 2,975 | $0.0940 | 1/0/0/0 | 16.7 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,239 (67%) | 553 | 2,265 | $0.0662 | 0/0/0/0 | 11.4 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gpt-6-astra | PASS | 4 | 7,289 (52%) | 653 | 2,932 | $0.0787 | 0/0/0/0 | 17.3 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gpt-6-astra | PASS | 4 | 6,604 (53%) | 601 | 2,547 | $0.0708 | 0/0/0/0 | 15.0 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | gpt-6-astra | PASS | 5 | 11,441 (60%) | 766 | 3,595 | $0.0998 | 1/0/0/0 | 22.6 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gpt-6-astra | PASS | 11 | 28,621 (65%) | 1,091 | 4,370 | $0.1948 | 0/0/0/0 | 38.3 |  |
