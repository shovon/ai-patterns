# SDK Benchmark Report — fiveway-high-gemini-4-carbon

Generated: 2026-12-14T16:27:44.772Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 326,786 | 55.1% | 36,618 | $0.6779 | 8.2 | 0/0 | 92.9 |
| ai-patterns-session | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 296,821 | 63.1% | 25,725 | $0.4952 | 7.2 | 0/0 | 70.2 |
| vercel-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 302,518 | 53.3% | 33,501 | $0.6337 | 7.2 | 0/0 | 82.5 |
| microsoft-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 706,936 | 64.3% | 23,211 | $0.7826 | 9.7 | 0/0 | 177.5 |
| vercel-idiomatic | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 379,047 | 48.8% | 41,311 | $0.8196 | 9.3 | 0/0 | 105.6 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 1/6 (17%) | 16,551 | 0.0% | 3,262 | $0.0657 | 1.7 | 0/0 | 26.9 |
| ai-patterns-session | gemini/gemini-4-carbon | desktop | 3/6 (50%) | 75,535 | 31.4% | 9,328 | $0.1992 | 3.5 | 0/1 | 40.7 |
| vercel-freehand | gemini/gemini-4-carbon | desktop | 4/6 (67%) | 77,157 | 0.0% | 10,727 | $0.2616 | 4.7 | 4/0 | 48.6 |
| microsoft-freehand | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 384,129 | 38.7% | 12,751 | $0.6134 | 7.5 | 6/0 | 96.1 |
| vercel-idiomatic | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 223,419 | 24.0% | 17,017 | $0.5152 | 10.3 | 0/0 | 74.1 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gemini-4-carbon | PASS | 6 | 28,250 (48%) | 5,737 | 10,610 | $0.0883 | 0/0/0/0 | 86.0 |  |
| term-01-log-forensics | terminal | ai-patterns-session | gemini-4-carbon | PASS | 6 | 39,943 (63%) | 4,829 | 12,415 | $0.0805 | 0/0/0/0 | 95.0 |  |
| term-01-log-forensics | terminal | vercel-freehand | gemini-4-carbon | PASS | 7 | 59,679 (46%) | 6,327 | 15,874 | $0.1306 | 0/0/0/0 | 86.5 |  |
| term-01-log-forensics | terminal | microsoft-freehand | gemini-4-carbon | PASS | 10 | 129,132 (55%) | 5,687 | 27,141 | $0.1806 | 0/0/0/0 | 162.1 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 61,462 (59%) | 5,826 | 15,676 | $0.1126 | 0/0/0/0 | 80.2 |  |
| term-02-broken-service | terminal | ai-patterns | gemini-4-carbon | PASS | 10 | 120,506 (61%) | 15,372 | 20,936 | $0.2557 | 0/0/0/0 | 214.0 |  |
| term-02-broken-service | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 59,772 (62%) | 6,453 | 11,905 | $0.1135 | 0/0/0/0 | 87.0 |  |
| term-02-broken-service | terminal | vercel-freehand | gemini-4-carbon | PASS | 7 | 68,300 (50%) | 10,473 | 15,027 | $0.1767 | 0/0/0/0 | 133.1 |  |
| term-02-broken-service | terminal | microsoft-freehand | gemini-4-carbon | PASS | 14 | 277,786 (80%) | 6,761 | 37,056 | $0.2000 | 0/0/0/0 | 333.3 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 13 | 75,943 (51%) | 17,164 | 14,149 | $0.2503 | 0/0/0/0 | 197.2 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gemini-4-carbon | PASS | 13 | 113,827 (70%) | 6,623 | 14,652 | $0.1415 | 0/0/0/0 | 101.4 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns-session | gemini-4-carbon | PASS | 13 | 146,384 (75%) | 6,628 | 17,342 | $0.1499 | 0/0/0/0 | 112.9 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gemini-4-carbon | PASS | 9 | 84,847 (68%) | 5,127 | 14,787 | $0.1107 | 0/0/0/0 | 74.2 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 97,428 (69%) | 5,517 | 18,722 | $0.1218 | 0/0/0/0 | 164.2 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 11 | 170,184 (57%) | 7,030 | 43,443 | $0.2261 | 0/0/0/0 | 127.9 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | gemini-4-carbon | PASS | 6 | 19,057 (9%) | 1,661 | 5,818 | $0.0514 | 0/0/0/0 | 34.5 |  |
| term-04-git-bisect-patch | terminal | ai-patterns-session | gemini-4-carbon | PASS | 5 | 12,679 (21%) | 895 | 4,224 | $0.0293 | 0/0/0/0 | 27.1 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 31,185 (51%) | 1,815 | 9,379 | $0.0501 | 0/0/0/0 | 43.4 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 87,814 (56%) | 1,035 | 17,090 | $0.0930 | 0/0/0/0 | 108.3 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 27,223 (27%) | 3,349 | 6,977 | $0.0739 | 0/0/0/0 | 51.1 |  |
| term-05-build-debug-c | terminal | ai-patterns | gemini-4-carbon | PASS | 6 | 15,517 (6%) | 2,515 | 4,649 | $0.0543 | 0/0/0/0 | 41.0 |  |
| term-05-build-debug-c | terminal | ai-patterns-session | gemini-4-carbon | PASS | 4 | 9,988 (15%) | 2,692 | 4,325 | $0.0441 | 0/0/0/0 | 40.4 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gemini-4-carbon | PASS | 8 | 34,564 (46%) | 5,288 | 8,319 | $0.0918 | 0/0/0/0 | 83.4 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 55,535 (56%) | 2,281 | 11,430 | $0.0744 | 0/0/0/0 | 169.1 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 18,473 (13%) | 3,448 | 5,262 | $0.0668 | 0/0/0/0 | 53.1 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gemini-4-carbon | PASS | 8 | 29,629 (35%) | 4,710 | 7,719 | $0.0866 | 0/0/0/0 | 80.4 |  |
| term-06-config-checksum-audit | terminal | ai-patterns-session | gemini-4-carbon | PASS | 7 | 28,055 (38%) | 4,228 | 7,350 | $0.0780 | 0/0/0/0 | 58.8 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 23,943 (41%) | 4,471 | 8,166 | $0.0738 | 0/0/0/0 | 74.6 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | gemini-4-carbon | PASS | 7 | 59,241 (22%) | 1,930 | 16,729 | $0.1126 | 0/0/0/0 | 127.8 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 11 | 25,762 (13%) | 4,494 | 4,703 | $0.0900 | 0/0/0/0 | 124.0 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gemini-4-carbon | FAIL | 1 | 599 (0%) | 99 | 599 | $0.0022 | 0/0/0/0 | 29.7 | gemini: Request blocked due to prohibited content guidelines. Please modify your |
| desk-01-visual-badge-window | desktop | ai-patterns-session | gemini-4-carbon | FAIL | 1 | 599 (0%) | 94 | 599 | $0.0021 | 0/0/0/0 | 33.3 | gemini: Request blocked due to prohibited content guidelines. Please modify your |
| desk-01-visual-badge-window | desktop | vercel-freehand | gemini-4-carbon | PASS | 4 | 6,998 (0%) | 1,388 | 2,796 | $0.0279 | 1/0/0/0 | 51.0 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | gemini-4-carbon | PASS | 7 | 32,439 (25%) | 2,012 | 7,920 | $0.0697 | 2/0/0/0 | 83.3 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 6 | 12,542 (0%) | 932 | 2,959 | $0.0344 | 0/0/0/0 | 25.3 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gemini-4-carbon | FAIL | 1 | 573 (0%) | 363 | 573 | $0.0048 | 0/0/0/0 | 33.3 | gemini: Request blocked due to prohibited content guidelines. Please modify your |
| desk-02-gui-tile-clicker | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 26,508 (46%) | 2,244 | 7,704 | $0.0525 | 0/0/0/0 | 41.2 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gemini-4-carbon | FAIL | 3 | 2,705 (0%) | 445 | 1,254 | $0.0099 | 0/0/0/0 | 59.7 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | gemini-4-carbon | PASS | 6 | 71,529 (58%) | 2,187 | 18,137 | $0.0867 | 0/0/0/0 | 87.1 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 21,970 (25%) | 1,354 | 5,644 | $0.0471 | 0/0/0/0 | 48.8 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gemini-4-carbon | FAIL | 1 | 601 (0%) | 116 | 601 | $0.0024 | 0/0/0/0 | 20.0 | 400 Request blocked due to prohibited content guidelines. Please modify your inp |
| desk-03-chart-to-csv | desktop | ai-patterns-session | gemini-4-carbon | FAIL | 1 | 601 (0%) | 104 | 601 | $0.0022 | 0/0/0/0 | 14.6 | 400 Request blocked due to prohibited content guidelines. Please modify your inp |
| desk-03-chart-to-csv | desktop | vercel-freehand | gemini-4-carbon | PASS | 6 | 10,321 (0%) | 2,749 | 2,573 | $0.0481 | 1/0/0/0 | 49.2 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | gemini-4-carbon | PASS | 10 | 118,640 (40%) | 1,760 | 27,874 | $0.1648 | 2/0/0/0 | 135.6 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 22,088 (26%) | 2,773 | 5,159 | $0.0611 | 0/0/0/0 | 49.7 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gemini-4-carbon | FAIL | 1 | 540 (0%) | 126 | 540 | $0.0023 | 0/0/0/0 | 23.8 | gemini: Request blocked due to prohibited content guidelines. Please modify your |
| desk-04-multi-step-form-wizard | desktop | ai-patterns-session | gemini-4-carbon | PASS | 8 | 33,385 (33%) | 4,265 | 7,901 | $0.0888 | 0/0/1/0 | 100.1 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gemini-4-carbon | FAIL | 5 | 32,498 (0%) | 1,318 | 12,504 | $0.0782 | 1/0/0/0 | 44.0 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | gemini-4-carbon | PASS | 11 | 105,427 (47%) | 3,251 | 16,051 | $0.1490 | 0/0/0/0 | 153.0 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 18 | 89,062 (29%) | 6,808 | 11,317 | $0.1971 | 0/0/0/0 | 164.5 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gemini-4-carbon | FAIL | 1 | 614 (0%) | 284 | 614 | $0.0041 | 0/0/0/0 | 19.1 | 400 Request blocked due to prohibited content guidelines. Please modify your inp |
| desk-05-visual-triage-board | desktop | ai-patterns-session | gemini-4-carbon | FAIL | 1 | 614 (0%) | 135 | 614 | $0.0026 | 0/0/0/0 | 16.8 | 400 Request blocked due to prohibited content guidelines. Please modify your inp |
| desk-05-visual-triage-board | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 11,546 (0%) | 2,371 | 4,858 | $0.0468 | 1/0/0/0 | 48.3 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | gemini-4-carbon | PASS | 6 | 37,158 (2%) | 1,812 | 17,714 | $0.0911 | 2/0/0/0 | 65.1 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 4 | 8,163 (0%) | 938 | 2,837 | $0.0257 | 0/0/0/0 | 21.0 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gemini-4-carbon | PASS | 5 | 13,624 (0%) | 2,274 | 4,659 | $0.0500 | 0/0/0/0 | 35.9 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 13,828 (6%) | 2,486 | 4,565 | $0.0510 | 0/0/0/0 | 38.4 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 13,089 (0%) | 2,456 | 4,356 | $0.0507 | 0/0/0/0 | 39.4 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | gemini-4-carbon | PASS | 5 | 18,936 (9%) | 1,729 | 6,660 | $0.0520 | 0/0/0/0 | 52.4 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 20 | 69,594 (24%) | 4,212 | 8,513 | $0.1497 | 0/0/0/0 | 135.6 | maxTurns (20) reached |
