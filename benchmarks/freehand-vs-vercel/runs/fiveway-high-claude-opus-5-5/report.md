# SDK Benchmark Report — fiveway-high-claude-opus-5-5

Generated: 2026-12-14T08:44:57.948Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 120,557 | 71.0% | 15,249 | $0.4966 | 5.3 | 0/0 | 24.2 |
| ai-patterns-session | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 102,594 | 70.4% | 14,813 | $0.4625 | 4.7 | 0/0 | 22.8 |
| vercel-freehand | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 85,750 | 63.8% | 13,297 | $0.4322 | 4.2 | 0/0 | 20.9 |
| microsoft-freehand | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 120,827 | 68.6% | 14,489 | $0.4961 | 4.7 | 0/0 | 27.0 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | terminal | 6/6 (100%) | 218,190 | 72.9% | 23,960 | $0.8062 | 6.5 | 0/0 | 41.4 |
| ai-patterns | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 144,435 | 63.6% | 9,654 | $0.4740 | 6.8 | 13/3 | 24.5 |
| ai-patterns-session | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 110,954 | 72.6% | 9,087 | $0.3495 | 6.8 | 11/2 | 23.5 |
| vercel-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 144,209 | 58.1% | 8,728 | $0.4931 | 7.0 | 8/1 | 25.6 |
| microsoft-freehand | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 133,231 | 67.5% | 9,642 | $0.4271 | 6.8 | 9/0 | 26.8 |
| vercel-idiomatic | anthropic/claude-opus-5-5 | desktop | 6/6 (100%) | 357,914 | 68.5% | 10,811 | $0.8284 | 9.0 | 0/0 | 36.6 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | claude-opus-5-5 | PASS | 6 | 23,919 (76%) | 2,237 | 6,807 | $0.0776 | 0/0/0/0 | 21.1 |  |
| term-01-log-forensics | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 6 | 23,365 (74%) | 2,253 | 7,136 | $0.0794 | 0/0/0/0 | 21.1 |  |
| term-01-log-forensics | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 17,041 (73%) | 1,816 | 5,648 | $0.0621 | 0/0/0/0 | 17.6 |  |
| term-01-log-forensics | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 6 | 31,315 (72%) | 2,429 | 10,213 | $0.0969 | 0/0/0/0 | 33.3 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 36,316 (76%) | 2,931 | 9,677 | $0.1074 | 0/0/0/0 | 28.0 |  |
| term-02-broken-service | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 25,927 (67%) | 3,824 | 8,637 | $0.1232 | 0/0/0/0 | 36.0 |  |
| term-02-broken-service | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 4 | 20,189 (67%) | 3,334 | 7,558 | $0.1028 | 0/0/0/0 | 30.5 |  |
| term-02-broken-service | terminal | vercel-freehand | claude-opus-5-5 | PASS | 4 | 20,703 (62%) | 3,556 | 7,785 | $0.1127 | 0/0/0/0 | 33.5 |  |
| term-02-broken-service | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 30,923 (72%) | 3,681 | 8,568 | $0.1210 | 0/0/0/0 | 37.7 |  |
| term-02-broken-service | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 10 | 65,289 (73%) | 7,304 | 10,753 | $0.2453 | 0/0/0/0 | 99.2 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | claude-opus-5-5 | PASS | 6 | 29,600 (73%) | 3,190 | 8,114 | $0.1087 | 0/0/0/0 | 27.7 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 5 | 24,075 (68%) | 3,179 | 8,744 | $0.1056 | 0/0/0/0 | 27.4 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | claude-opus-5-5 | PASS | 5 | 22,337 (66%) | 2,863 | 7,668 | $0.0986 | 0/0/0/0 | 27.5 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 22,159 (69%) | 2,907 | 6,959 | $0.0960 | 0/0/0/0 | 29.6 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 61,488 (74%) | 5,331 | 16,001 | $0.1958 | 0/0/0/0 | 46.0 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | claude-opus-5-5 | PASS | 7 | 22,179 (78%) | 1,996 | 4,813 | $0.0675 | 0/0/0/0 | 19.8 |  |
| term-04-git-bisect-patch | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 5 | 16,183 (74%) | 2,125 | 5,114 | $0.0660 | 0/0/0/0 | 21.4 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | claude-opus-5-5 | PASS | 4 | 10,339 (62%) | 1,561 | 3,962 | $0.0523 | 0/0/0/0 | 15.8 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 4 | 12,756 (63%) | 1,544 | 4,688 | $0.0560 | 0/0/0/0 | 18.7 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 17,122 (68%) | 2,167 | 5,542 | $0.0734 | 0/0/0/0 | 20.6 |  |
| term-05-build-debug-c | terminal | ai-patterns | claude-opus-5-5 | PASS | 5 | 12,321 (69%) | 2,150 | 3,770 | $0.0636 | 0/0/0/0 | 19.1 |  |
| term-05-build-debug-c | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 5 | 12,233 (77%) | 2,009 | 3,837 | $0.0563 | 0/0/0/0 | 17.5 |  |
| term-05-build-debug-c | terminal | vercel-freehand | claude-opus-5-5 | PASS | 4 | 9,110 (59%) | 1,960 | 3,751 | $0.0591 | 0/0/0/0 | 17.1 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 15,457 (70%) | 2,342 | 4,696 | $0.0725 | 0/0/0/0 | 25.3 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 16,637 (73%) | 2,731 | 4,455 | $0.0794 | 0/0/0/0 | 24.2 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | claude-opus-5-5 | PASS | 3 | 6,611 (44%) | 1,852 | 3,674 | $0.0560 | 0/0/0/0 | 21.4 |  |
| term-06-config-checksum-audit | terminal | ai-patterns-session | claude-opus-5-5 | PASS | 3 | 6,549 (60%) | 1,913 | 3,612 | $0.0523 | 0/0/0/0 | 19.0 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | claude-opus-5-5 | PASS | 3 | 6,220 (48%) | 1,541 | 3,215 | $0.0475 | 0/0/0/0 | 13.8 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | claude-opus-5-5 | PASS | 3 | 8,217 (48%) | 1,586 | 4,242 | $0.0537 | 0/0/0/0 | 17.4 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | claude-opus-5-5 | PASS | 6 | 21,338 (70%) | 3,496 | 6,418 | $0.1050 | 0/0/0/0 | 30.2 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 12,052 (67%) | 864 | 3,983 | $0.0388 | 1/0/0/0 | 9.2 |  |
| desk-01-visual-badge-window | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 5 | 10,773 (76%) | 850 | 3,596 | $0.0313 | 1/0/0/0 | 8.4 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | claude-opus-5-5 | PASS | 4 | 9,231 (62%) | 725 | 3,482 | $0.0331 | 1/0/0/0 | 9.1 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 6 | 17,825 (56%) | 1,017 | 4,914 | $0.0613 | 1/0/0/0 | 18.5 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 3 | 7,200 (58%) | 341 | 3,031 | $0.0228 | 0/0/0/0 | 5.6 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | claude-opus-5-5 | PASS | 7 | 15,445 (71%) | 1,322 | 3,293 | $0.0512 | 2/0/1/0 | 18.2 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 12 | 37,394 (80%) | 2,874 | 5,415 | $0.1011 | 3/0/1/0 | 36.6 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 17,212 (67%) | 1,134 | 4,559 | $0.0532 | 1/0/0/0 | 23.3 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 10 | 38,914 (80%) | 2,149 | 6,402 | $0.0883 | 1/0/0/0 | 34.1 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 19,969 (68%) | 738 | 6,399 | $0.0495 | 0/0/0/0 | 11.2 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 11,625 (61%) | 1,608 | 3,697 | $0.0563 | 2/0/0/0 | 20.3 |  |
| desk-03-chart-to-csv | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 7 | 20,558 (66%) | 1,729 | 4,395 | $0.0725 | 3/0/0/0 | 24.6 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 15,167 (65%) | 1,317 | 4,305 | $0.0546 | 1/0/1/0 | 12.8 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 6 | 21,355 (62%) | 1,394 | 6,048 | $0.0711 | 2/0/0/0 | 25.4 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 53,727 (69%) | 1,244 | 16,879 | $0.1167 | 0/0/0/0 | 15.1 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | claude-opus-5-5 | PASS | 13 | 80,856 (61%) | 3,376 | 12,457 | $0.2347 | 7/0/1/0 | 71.9 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 7 | 20,892 (57%) | 1,605 | 4,340 | $0.0789 | 3/0/1/0 | 48.3 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | claude-opus-5-5 | PASS | 15 | 77,873 (51%) | 3,204 | 7,890 | $0.2618 | 4/0/0/0 | 79.1 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 7 | 23,934 (56%) | 2,512 | 5,028 | $0.1059 | 4/0/0/0 | 37.5 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 25 | 105,142 (66%) | 4,521 | 8,652 | $0.2817 | 0/0/0/0 | 139.6 | maxTurns (25) reached |
| desk-05-visual-triage-board | desktop | ai-patterns | claude-opus-5-5 | PASS | 6 | 12,077 (66%) | 1,173 | 3,345 | $0.0456 | 1/0/1/0 | 12.4 |  |
| desk-05-visual-triage-board | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 6 | 12,805 (79%) | 1,077 | 3,211 | $0.0367 | 1/0/0/0 | 12.2 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | claude-opus-5-5 | PASS | 6 | 13,579 (64%) | 1,264 | 3,765 | $0.0513 | 1/0/0/0 | 12.8 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 7 | 17,739 (71%) | 1,294 | 3,483 | $0.0542 | 1/0/0/0 | 20.8 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 5 | 13,842 (75%) | 893 | 3,475 | $0.0373 | 0/0/0/0 | 10.2 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | claude-opus-5-5 | PASS | 5 | 12,380 (69%) | 1,311 | 3,882 | $0.0474 | 0/0/0/0 | 14.9 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns-session | claude-opus-5-5 | PASS | 4 | 8,532 (80%) | 952 | 2,850 | $0.0291 | 0/0/0/0 | 10.9 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | claude-opus-5-5 | PASS | 5 | 11,147 (71%) | 1,084 | 3,174 | $0.0392 | 0/0/0/0 | 16.7 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | claude-opus-5-5 | PASS | 5 | 13,464 (72%) | 1,276 | 3,752 | $0.0463 | 0/0/0/0 | 24.6 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | claude-opus-5-5 | PASS | 11 | 158,034 (70%) | 3,074 | 26,931 | $0.3203 | 0/0/0/0 | 37.8 |  |
