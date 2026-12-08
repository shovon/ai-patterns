# SDK Benchmark Report — runs/fourway-high-claude-opus-5-5/summary.json + runs/fourway-high-gpt-6-astra/summary.json

Generated: 2026-12-08T18:26:37.406Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 100,741 | 64.1% | 13,609 | $0.4660 | 4.5 | 0/0 | 21.4 |
| vercel-freehand | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 121,340 | 68.3% | 14,644 | $0.5016 | 5.0 | 0/0 | 24.9 |
| microsoft-freehand | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 115,836 | 65.1% | 15,252 | $0.5221 | 4.5 | 0/0 | 27.5 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 264,043 | 76.2% | 25,483 | $0.8639 | 7.2 | 0/0 | 42.4 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 99,972 | 63.3% | 7,959 | $0.3552 | 6.7 | 12/1 | 17.1 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 104,084 | 69.3% | 8,652 | $0.3472 | 6.5 | 6/1 | 18.7 |
| microsoft-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 134,892 | 63.9% | 8,938 | $0.4394 | 6.5 | 9/0 | 24.8 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 359,541 | 75.8% | 9,627 | $0.6814 | 7.8 | 0/0 | 29.9 |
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
| term-01-log-forensics | terminal | ai-patterns | claude-opus-5-5 | PASS | 6 | 24,271 (70%) | 2,361 | 7,209 | $0.0867 | 0/0/0/0 | 23.4 |  |
| term-01-log-forensics | terminal | vercel-freehand | claude-opus-5-5 | PASS | 6 | 24,140 (70%) | 2,379 | 7,217 | $0.0871 | 0/0/0/0 | 23.9 |  |
| term-01-log-forensics | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 6 | 28,728 (69%) | 2,657 | 8,905 | $0.1017 | 0/0/0/0 | 29.3 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 36,551 (72%) | 2,754 | 10,106 | $0.1109 | 0/0/0/0 | 27.5 |  |
| term-02-broken-service | terminal | ai-patterns | claude-opus-5-5 | PASS | 4 | 21,136 (62%) | 2,818 | 8,035 | $0.0992 | 0/0/0/0 | 28.8 |  |
| term-02-broken-service | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 29,954 (70%) | 3,690 | 8,860 | $0.1224 | 0/0/0/0 | 35.3 |  |
| term-02-broken-service | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 27,318 (68%) | 3,918 | 8,761 | $0.1259 | 0/0/0/0 | 42.1 |  |
| term-02-broken-service | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 11 | 85,412 (77%) | 8,052 | 12,630 | $0.2721 | 0/0/0/0 | 89.6 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 25,668 (64%) | 3,466 | 9,262 | $0.1189 | 0/0/0/0 | 30.1 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 26,202 (64%) | 3,064 | 9,361 | $0.1115 | 0/0/0/0 | 33.7 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 27,827 (66%) | 3,180 | 9,520 | $0.1149 | 0/0/0/0 | 31.9 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 7 | 78,668 (79%) | 5,930 | 16,592 | $0.2140 | 0/0/0/0 | 53.0 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | claude-opus-5-5 | PASS | 4 | 11,442 (60%) | 1,321 | 4,584 | $0.0507 | 0/0/0/0 | 13.8 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 18,132 (70%) | 1,649 | 5,464 | $0.0629 | 0/0/0/0 | 20.1 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 4 | 12,646 (62%) | 1,674 | 4,739 | $0.0588 | 0/0/0/0 | 20.5 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 21,003 (73%) | 2,464 | 5,686 | $0.0808 | 0/0/0/0 | 24.2 |  |
| term-05-build-debug-c | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 11,916 (69%) | 1,853 | 3,679 | $0.0571 | 0/0/0/0 | 17.1 |  |
| term-05-build-debug-c | terminal | vercel-freehand | claude-opus-5-5 | PASS | 6 | 16,449 (75%) | 2,140 | 4,022 | $0.0654 | 0/0/0/0 | 21.0 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 4 | 11,154 (62%) | 1,914 | 4,252 | $0.0609 | 0/0/0/0 | 20.8 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 7 | 22,448 (78%) | 3,013 | 5,016 | $0.0889 | 0/0/0/0 | 31.3 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | claude-opus-5-5 | PASS | 3 | 6,308 (46%) | 1,790 | 3,371 | $0.0533 | 0/0/0/0 | 15.4 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | claude-opus-5-5 | PASS | 3 | 6,463 (46%) | 1,722 | 3,458 | $0.0524 | 0/0/0/0 | 15.4 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 3 | 8,163 (49%) | 1,909 | 4,187 | $0.0599 | 0/0/0/0 | 20.5 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 19,961 (71%) | 3,270 | 5,783 | $0.0972 | 0/0/0/0 | 28.9 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 11,753 (64%) | 1,225 | 3,436 | $0.0470 | 3/0/0/0 | 14.1 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 10,964 (67%) | 858 | 3,595 | $0.0366 | 1/0/0/0 | 9.8 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 6 | 17,939 (68%) | 1,034 | 4,951 | $0.0515 | 1/0/0/0 | 20.2 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 3 | 7,199 (58%) | 377 | 3,030 | $0.0235 | 0/0/0/0 | 7.1 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | claude-opus-5-5 | PASS | 7 | 15,449 (77%) | 1,333 | 3,467 | $0.0464 | 2/0/1/0 | 19.0 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | claude-opus-5-5 | PASS | 7 | 17,589 (77%) | 1,342 | 4,076 | $0.0500 | 2/0/0/0 | 21.6 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 7 | 26,779 (51%) | 1,538 | 5,779 | $0.0988 | 2/0/0/0 | 28.6 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 11 | 60,960 (76%) | 1,860 | 9,666 | $0.1198 | 0/0/0/0 | 42.6 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 12,268 (68%) | 1,094 | 3,931 | $0.0432 | 1/0/0/0 | 11.6 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 14,141 (71%) | 1,614 | 4,053 | $0.0546 | 1/0/1/0 | 15.8 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 14,616 (62%) | 1,163 | 4,484 | $0.0528 | 1/0/0/0 | 17.3 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 70,883 (76%) | 1,382 | 17,207 | $0.1245 | 0/0/0/0 | 15.8 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | claude-opus-5-5 | PASS | 10 | 32,649 (47%) | 1,832 | 4,657 | $0.1261 | 5/0/0/0 | 26.9 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | claude-opus-5-5 | PASS | 9 | 29,444 (65%) | 2,218 | 6,083 | $0.1004 | 1/0/0/0 | 32.9 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 9 | 37,684 (63%) | 2,482 | 6,327 | $0.1233 | 4/0/0/0 | 37.7 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 12 | 71,378 (74%) | 1,877 | 10,568 | $0.1413 | 0/0/0/0 | 55.8 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 13,073 (71%) | 1,034 | 3,273 | $0.0418 | 1/0/0/0 | 13.4 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | claude-opus-5-5 | PASS | 7 | 20,811 (69%) | 1,396 | 4,690 | $0.0635 | 1/0/0/0 | 16.5 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 7 | 22,300 (72%) | 1,348 | 5,119 | $0.0610 | 1/0/0/0 | 25.2 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 14,284 (74%) | 915 | 3,641 | $0.0387 | 0/0/0/0 | 14.6 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 14,780 (74%) | 1,441 | 3,901 | $0.0505 | 0/0/0/0 | 17.6 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 11,135 (71%) | 1,224 | 3,189 | $0.0421 | 0/0/0/0 | 15.4 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 15,574 (71%) | 1,373 | 4,443 | $0.0519 | 0/0/0/0 | 19.8 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 10 | 134,837 (78%) | 3,216 | 27,590 | $0.2337 | 0/0/0/0 | 43.5 |  |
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

