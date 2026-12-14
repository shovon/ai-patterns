# SDK Benchmark Report — fiveway-high-gpt-6-astra

Generated: 2026-12-14T09:14:36.908Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-6-astra | terminal | 6/6 (100%) | 63,216 | 51.9% | 13,201 | $1.0622 | 4.3 | 0/0 | 30.5 |
| ai-patterns-session | openai/gpt-6-astra | terminal | 6/6 (100%) | 67,424 | 54.9% | 12,791 | $1.0454 | 4.5 | 0/0 | 29.7 |
| vercel-freehand | openai/gpt-6-astra | terminal | 6/6 (100%) | 79,077 | 58.2% | 12,658 | $1.0789 | 5.0 | 0/0 | 33.1 |
| microsoft-freehand | openai/gpt-6-astra | terminal | 6/6 (100%) | 89,860 | 58.2% | 15,110 | $1.2613 | 5.0 | 0/0 | 37.1 |
| vercel-idiomatic | openai/gpt-6-astra | terminal | 6/6 (100%) | 117,828 | 61.7% | 19,852 | $1.6157 | 6.8 | 0/0 | 44.8 |
| ai-patterns | openai/gpt-6-astra | desktop | 6/6 (100%) | 54,205 | 49.5% | 3,506 | $0.5277 | 5.3 | 8/0 | 13.9 |
| ai-patterns-session | openai/gpt-6-astra | desktop | 6/6 (100%) | 55,938 | 48.0% | 3,616 | $0.5548 | 5.3 | 8/0 | 13.2 |
| vercel-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 61,084 | 48.1% | 3,569 | $0.5881 | 5.5 | 6/0 | 13.2 |
| microsoft-freehand | openai/gpt-6-astra | desktop | 6/6 (100%) | 84,452 | 55.2% | 4,459 | $0.7122 | 6.3 | 8/0 | 17.9 |
| vercel-idiomatic | openai/gpt-6-astra | desktop | 6/6 (100%) | 98,655 | 70.1% | 3,373 | $0.5987 | 7.2 | 0/0 | 17.2 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 12,507 (54%) | 2,808 | 5,273 | $0.2176 | 0/0/0/0 | 31.5 |  |
| term-01-log-forensics | terminal | ai-patterns-session | gpt-6-astra | PASS | 6 | 16,824 (65%) | 2,689 | 5,381 | $0.2173 | 0/0/0/0 | 31.6 |  |
| term-01-log-forensics | terminal | vercel-freehand | gpt-6-astra | PASS | 6 | 17,963 (63%) | 2,285 | 6,206 | $0.2076 | 0/0/0/0 | 29.9 |  |
| term-01-log-forensics | terminal | microsoft-freehand | gpt-6-astra | PASS | 5 | 13,462 (56%) | 2,672 | 5,072 | $0.2134 | 0/0/0/0 | 29.7 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 18,835 (64%) | 2,759 | 6,379 | $0.2333 | 0/0/0/0 | 32.2 |  |
| term-02-broken-service | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 20,689 (66%) | 3,584 | 6,563 | $0.2792 | 0/0/0/0 | 47.2 |  |
| term-02-broken-service | terminal | ai-patterns-session | gpt-6-astra | PASS | 5 | 20,539 (66%) | 3,613 | 6,483 | $0.2795 | 0/0/0/0 | 46.8 |  |
| term-02-broken-service | terminal | vercel-freehand | gpt-6-astra | PASS | 6 | 28,420 (70%) | 3,635 | 8,057 | $0.3066 | 0/0/0/0 | 55.9 |  |
| term-02-broken-service | terminal | microsoft-freehand | gpt-6-astra | PASS | 6 | 31,494 (67%) | 4,545 | 9,500 | $0.3762 | 0/0/0/0 | 71.7 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gpt-6-astra | PASS | 10 | 42,208 (60%) | 6,551 | 10,333 | $0.5601 | 0/0/0/0 | 92.6 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gpt-6-astra | PASS | 5 | 11,181 (47%) | 2,062 | 4,726 | $0.1794 | 0/0/0/0 | 27.2 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns-session | gpt-6-astra | PASS | 5 | 10,492 (47%) | 1,601 | 4,384 | $0.1518 | 0/0/0/0 | 20.7 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 8,109 (46%) | 1,484 | 3,208 | $0.1298 | 0/0/0/0 | 23.0 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | gpt-6-astra | PASS | 5 | 12,801 (55%) | 2,055 | 4,824 | $0.1792 | 0/0/0/0 | 26.6 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 15,388 (63%) | 3,532 | 5,325 | $0.2564 | 0/0/0/0 | 35.1 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 8,013 (44%) | 1,232 | 4,057 | $0.1201 | 0/0/0/0 | 18.4 |  |
| term-04-git-bisect-patch | terminal | ai-patterns-session | gpt-6-astra | PASS | 4 | 8,210 (44%) | 1,400 | 4,170 | $0.1300 | 0/0/0/0 | 23.0 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 11,676 (60%) | 1,293 | 4,282 | $0.1293 | 0/0/0/0 | 23.6 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | gpt-6-astra | PASS | 6 | 14,356 (56%) | 1,392 | 4,506 | $0.1517 | 0/0/0/0 | 25.7 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gpt-6-astra | PASS | 7 | 19,874 (69%) | 1,850 | 4,951 | $0.1802 | 0/0/0/0 | 31.0 |  |
| term-05-build-debug-c | terminal | ai-patterns | gpt-6-astra | PASS | 4 | 7,257 (48%) | 2,179 | 3,262 | $0.1581 | 0/0/0/0 | 36.1 |  |
| term-05-build-debug-c | terminal | ai-patterns-session | gpt-6-astra | PASS | 4 | 7,729 (50%) | 2,114 | 3,350 | $0.1563 | 0/0/0/0 | 33.8 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gpt-6-astra | PASS | 5 | 8,937 (45%) | 2,190 | 3,396 | $0.1709 | 0/0/0/0 | 36.6 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 9,095 (49%) | 2,108 | 3,716 | $0.1651 | 0/0/0/0 | 32.4 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 12,593 (68%) | 2,619 | 3,631 | $0.1887 | 0/0/0/0 | 38.3 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gpt-6-astra | PASS | 3 | 3,569 (0%) | 1,336 | 2,192 | $0.1080 | 0/0/0/0 | 22.5 |  |
| term-06-config-checksum-audit | terminal | ai-patterns-session | gpt-6-astra | PASS | 3 | 3,630 (0%) | 1,374 | 2,240 | $0.1106 | 0/0/0/0 | 22.1 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gpt-6-astra | PASS | 3 | 3,972 (0%) | 1,771 | 2,607 | $0.1348 | 0/0/0/0 | 29.6 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | gpt-6-astra | PASS | 4 | 8,652 (47%) | 2,338 | 3,691 | $0.1756 | 0/0/0/0 | 36.7 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,930 (35%) | 2,541 | 3,607 | $0.1969 | 0/0/0/0 | 39.5 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,861 (49%) | 474 | 2,848 | $0.0751 | 1/0/0/0 | 10.0 |  |
| desk-01-visual-badge-window | desktop | ai-patterns-session | gpt-6-astra | PASS | 5 | 7,770 (48%) | 507 | 2,838 | $0.0765 | 1/0/0/0 | 11.5 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 8,092 (49%) | 537 | 2,947 | $0.0795 | 1/0/0/0 | 9.9 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | gpt-6-astra | PASS | 6 | 11,065 (52%) | 713 | 3,415 | $0.1032 | 1/0/0/0 | 15.9 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,018 (67%) | 477 | 2,171 | $0.0609 | 0/0/0/0 | 9.3 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,592 (49%) | 419 | 2,737 | $0.0705 | 1/0/0/0 | 12.6 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns-session | gpt-6-astra | PASS | 5 | 7,527 (48%) | 440 | 2,736 | $0.0714 | 1/0/0/0 | 12.0 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,585 (49%) | 387 | 2,732 | $0.0685 | 1/0/0/0 | 11.3 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | gpt-6-astra | PASS | 5 | 9,453 (47%) | 467 | 3,188 | $0.0859 | 1/0/0/0 | 12.4 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 9,888 (64%) | 197 | 3,060 | $0.0597 | 0/0/0/0 | 10.0 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 6,467 (45%) | 639 | 2,247 | $0.0758 | 1/0/0/0 | 12.1 |  |
| desk-03-chart-to-csv | desktop | ai-patterns-session | gpt-6-astra | PASS | 5 | 7,211 (48%) | 589 | 2,499 | $0.0767 | 1/0/0/0 | 10.5 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,357 (48%) | 598 | 2,570 | $0.0779 | 1/0/0/0 | 11.1 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | gpt-6-astra | PASS | 6 | 10,293 (51%) | 832 | 3,024 | $0.1044 | 1/0/0/0 | 16.9 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gpt-6-astra | PASS | 4 | 6,886 (56%) | 843 | 2,560 | $0.0825 | 0/0/0/0 | 14.8 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gpt-6-astra | PASS | 8 | 17,906 (51%) | 894 | 4,093 | $0.1605 | 4/0/0/0 | 25.5 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns-session | gpt-6-astra | PASS | 8 | 20,026 (46%) | 973 | 4,751 | $0.1892 | 4/0/0/0 | 22.6 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gpt-6-astra | PASS | 9 | 20,888 (45%) | 984 | 3,540 | $0.1983 | 1/0/0/0 | 22.9 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | gpt-6-astra | PASS | 8 | 22,773 (61%) | 807 | 5,926 | $0.1581 | 3/0/0/0 | 23.9 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gpt-6-astra | PASS | 12 | 25,321 (75%) | 274 | 3,013 | $0.1121 | 0/0/0/0 | 20.5 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 7,331 (49%) | 451 | 2,509 | $0.0700 | 1/0/0/0 | 9.3 |  |
| desk-05-visual-triage-board | desktop | ai-patterns-session | gpt-6-astra | PASS | 5 | 7,221 (48%) | 449 | 2,471 | $0.0693 | 1/0/0/0 | 8.9 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 6,990 (49%) | 424 | 2,408 | $0.0666 | 1/0/0/0 | 9.0 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | gpt-6-astra | PASS | 6 | 11,747 (36%) | 641 | 3,456 | $0.1253 | 1/0/0/0 | 14.7 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 8,192 (67%) | 511 | 2,239 | $0.0637 | 0/0/0/0 | 9.6 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gpt-6-astra | PASS | 4 | 7,048 (52%) | 629 | 2,820 | $0.0759 | 0/0/0/0 | 13.7 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns-session | gpt-6-astra | PASS | 4 | 6,183 (52%) | 658 | 2,390 | $0.0716 | 0/0/0/0 | 13.4 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gpt-6-astra | PASS | 4 | 10,172 (52%) | 639 | 4,377 | $0.0973 | 1/0/0/0 | 14.8 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | gpt-6-astra | PASS | 7 | 19,121 (69%) | 999 | 4,920 | $0.1352 | 1/0/0/0 | 23.7 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gpt-6-astra | PASS | 12 | 40,350 (73%) | 1,071 | 5,503 | $0.2199 | 0/0/0/0 | 39.2 |  |
