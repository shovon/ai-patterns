# SDK Benchmark Report — fiveway-high-gemini-4-carbon-chat

Generated: 2026-12-14T20:13:49.727Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 675,071 | 72.2% | 22,629 | $0.6508 | 9.8 | 0/0 | 147.9 |
| ai-patterns-session | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 668,496 | 72.1% | 21,639 | $0.6371 | 10.2 | 0/0 | 135.2 |
| vercel-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 284,907 | 59.6% | 27,885 | $0.5259 | 7.5 | 0/0 | 70.8 |
| microsoft-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 712,998 | 74.0% | 21,342 | $0.6370 | 10.3 | 0/0 | 148.5 |
| vercel-idiomatic | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 340,045 | 39.6% | 36,650 | $0.7910 | 13.5 | 0/0 | 93.8 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 134,038 | 27.2% | 9,869 | $0.2976 | 6.8 | 11/6 | 131.5 |
| ai-patterns-session | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 135,195 | 22.3% | 9,636 | $0.3096 | 5.3 | 9/0 | 78.3 |
| vercel-freehand | gemini/gemini-4-carbon | desktop | 4/6 (67%) | 106,037 | 27.3% | 15,585 | $0.3130 | 5.7 | 4/0 | 63.7 |
| microsoft-freehand | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 633,367 | 65.2% | 14,347 | $0.6261 | 8.5 | 4/0 | 95.5 |
| vercel-idiomatic | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 240,187 | 40.2% | 18,690 | $0.4840 | 9.8 | 0/0 | 109.2 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gemini-4-carbon | PASS | 9 | 114,802 (74%) | 5,709 | 23,161 | $0.1252 | 0/0/0/0 | 164.6 |  |
| term-01-log-forensics | terminal | ai-patterns-session | gemini-4-carbon | PASS | 11 | 135,964 (75%) | 5,497 | 23,405 | $0.1335 | 0/0/0/0 | 121.8 |  |
| term-01-log-forensics | terminal | vercel-freehand | gemini-4-carbon | PASS | 8 | 68,985 (66%) | 5,469 | 14,678 | $0.1060 | 0/0/0/0 | 69.9 |  |
| term-01-log-forensics | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 108,899 (73%) | 4,042 | 22,500 | $0.1079 | 0/0/0/0 | 110.2 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 48,020 (44%) | 2,583 | 10,394 | $0.0817 | 0/0/0/0 | 40.7 |  |
| term-02-broken-service | terminal | ai-patterns | gemini-4-carbon | PASS | 11 | 249,733 (80%) | 6,525 | 40,282 | $0.1833 | 0/0/0/0 | 317.0 |  |
| term-02-broken-service | terminal | ai-patterns-session | gemini-4-carbon | PASS | 17 | 287,712 (80%) | 5,985 | 34,097 | $0.1972 | 0/0/0/0 | 299.3 |  |
| term-02-broken-service | terminal | vercel-freehand | gemini-4-carbon | PASS | 8 | 67,984 (64%) | 7,958 | 13,426 | $0.1323 | 0/0/0/0 | 90.1 |  |
| term-02-broken-service | terminal | microsoft-freehand | gemini-4-carbon | PASS | 14 | 249,443 (81%) | 6,333 | 32,721 | $0.1761 | 0/0/0/0 | 286.2 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 20 | 92,392 (40%) | 12,120 | 12,960 | $0.2353 | 0/0/0/0 | 179.6 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gemini-4-carbon | PASS | 11 | 118,416 (71%) | 5,304 | 19,237 | $0.1297 | 0/0/0/0 | 105.6 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns-session | gemini-4-carbon | PASS | 9 | 88,527 (70%) | 5,371 | 18,009 | $0.1128 | 0/0/0/0 | 109.7 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gemini-4-carbon | PASS | 10 | 90,808 (70%) | 5,868 | 14,955 | $0.1197 | 0/0/0/0 | 135.2 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | gemini-4-carbon | PASS | 11 | 138,138 (76%) | 5,460 | 21,789 | $0.1314 | 0/0/0/0 | 165.5 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 11 | 60,157 (52%) | 6,623 | 10,058 | $0.1269 | 0/0/0/0 | 82.2 |  |
| term-04-git-bisect-patch | terminal | ai-patterns | gemini-4-carbon | PASS | 9 | 61,841 (59%) | 1,147 | 14,137 | $0.0659 | 0/0/0/0 | 72.3 |  |
| term-04-git-bisect-patch | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 60,898 (68%) | 848 | 14,707 | $0.0515 | 0/0/0/0 | 63.3 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 19,004 (30%) | 1,244 | 5,453 | $0.0397 | 0/0/0/0 | 26.7 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | gemini-4-carbon | PASS | 8 | 69,790 (63%) | 1,021 | 16,829 | $0.0660 | 0/0/0/0 | 87.7 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 19 | 78,733 (42%) | 5,246 | 8,351 | $0.1476 | 0/0/0/0 | 107.2 |  |
| term-05-build-debug-c | terminal | ai-patterns | gemini-4-carbon | PASS | 10 | 53,372 (54%) | 2,261 | 11,280 | $0.0750 | 0/0/0/0 | 104.1 |  |
| term-05-build-debug-c | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 30,244 (43%) | 1,678 | 7,822 | $0.0523 | 0/0/0/0 | 70.4 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gemini-4-carbon | PASS | 7 | 21,095 (32%) | 3,704 | 5,885 | $0.0664 | 0/0/0/0 | 56.6 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | gemini-4-carbon | PASS | 11 | 68,754 (61%) | 2,358 | 12,316 | $0.0811 | 0/0/0/0 | 124.4 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 13 | 32,569 (17%) | 4,500 | 4,676 | $0.0994 | 0/0/0/0 | 70.1 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gemini-4-carbon | PASS | 9 | 76,907 (68%) | 1,683 | 17,307 | $0.0717 | 0/0/0/0 | 123.9 |  |
| term-06-config-checksum-audit | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 65,151 (51%) | 2,260 | 17,751 | $0.0899 | 0/0/0/0 | 146.6 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 17,031 (27%) | 3,642 | 7,102 | $0.0619 | 0/0/0/0 | 46.3 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 77,974 (69%) | 2,128 | 16,239 | $0.0744 | 0/0/0/0 | 117.0 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 11 | 28,174 (22%) | 5,578 | 6,051 | $0.1001 | 0/0/0/0 | 83.2 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gemini-4-carbon | PASS | 6 | 15,806 (16%) | 1,123 | 4,703 | $0.0380 | 2/0/0/1 | 102.9 |  |
| desk-01-visual-badge-window | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 12,762 (16%) | 804 | 4,604 | $0.0297 | 2/0/0/0 | 53.8 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 9,799 (0%) | 2,187 | 3,470 | $0.0415 | 1/0/0/0 | 33.1 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | gemini-4-carbon | PASS | 8 | 231,888 (72%) | 1,607 | 58,471 | $0.1621 | 2/0/0/0 | 104.1 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 5 | 10,252 (7%) | 1,053 | 2,907 | $0.0297 | 0/0/0/0 | 17.5 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gemini-4-carbon | PASS | 7 | 18,504 (7%) | 2,403 | 4,876 | $0.0585 | 3/0/0/1 | 89.6 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns-session | gemini-4-carbon | PASS | 6 | 30,332 (11%) | 2,833 | 9,127 | $0.0826 | 3/0/0/0 | 84.3 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gemini-4-carbon | PASS | 7 | 22,285 (41%) | 3,451 | 6,039 | $0.0618 | 0/0/0/0 | 60.6 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | gemini-4-carbon | PASS | 6 | 38,766 (44%) | 1,519 | 9,670 | $0.0604 | 0/0/0/0 | 62.2 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 38,395 (35%) | 1,318 | 8,855 | $0.0645 | 0/0/0/0 | 34.9 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gemini-4-carbon | PASS | 8 | 35,046 (33%) | 1,800 | 8,347 | $0.0659 | 2/0/0/1 | 120.0 |  |
| desk-03-chart-to-csv | desktop | ai-patterns-session | gemini-4-carbon | PASS | 7 | 39,515 (41%) | 1,387 | 10,185 | $0.0622 | 2/0/0/0 | 85.0 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gemini-4-carbon | PASS | 8 | 40,354 (41%) | 4,124 | 8,385 | $0.0906 | 2/0/0/0 | 87.9 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | gemini-4-carbon | PASS | 12 | 104,387 (56%) | 2,677 | 17,181 | $0.1243 | 1/0/0/0 | 131.9 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 5 | 13,071 (14%) | 2,345 | 4,161 | $0.0461 | 0/0/0/0 | 139.6 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gemini-4-carbon | FAIL | 8 | 23,150 (16%) | 1,759 | 6,393 | $0.0568 | 3/0/0/1 | 236.2 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns-session | gemini-4-carbon | FAIL | 3 | 11,507 (26%) | 514 | 5,961 | $0.0225 | 0/0/0/0 | 97.3 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gemini-4-carbon | FAIL | 6 | 16,130 (0%) | 3,552 | 6,049 | $0.0678 | 1/0/0/0 | 116.6 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | gemini-4-carbon | PASS | 9 | 83,703 (70%) | 3,242 | 16,406 | $0.0883 | 0/0/0/0 | 112.8 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 18 | 89,829 (51%) | 6,733 | 9,988 | $0.1596 | 0/0/0/0 | 257.8 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gemini-4-carbon | PASS | 5 | 12,600 (23%) | 937 | 5,128 | $0.0291 | 1/0/0/1 | 116.9 |  |
| desk-05-visual-triage-board | desktop | ai-patterns-session | gemini-4-carbon | PASS | 6 | 23,829 (0%) | 2,460 | 7,426 | $0.0723 | 2/0/0/0 | 102.0 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gemini-4-carbon | FAIL | 2 | 1,843 (0%) | 176 | 1,233 | $0.0054 | 0/0/0/0 | 48.1 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | gemini-4-carbon | PASS | 10 | 147,325 (68%) | 3,391 | 33,411 | $0.1378 | 1/0/0/0 | 103.9 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 4 | 8,017 (0%) | 844 | 2,801 | $0.0245 | 0/0/0/0 | 14.5 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gemini-4-carbon | PASS | 7 | 28,932 (49%) | 1,847 | 7,444 | $0.0493 | 0/0/0/1 | 123.8 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 17,250 (32%) | 1,638 | 6,420 | $0.0404 | 0/0/0/0 | 47.6 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gemini-4-carbon | PASS | 6 | 15,626 (21%) | 2,095 | 4,234 | $0.0459 | 0/0/0/0 | 36.0 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | gemini-4-carbon | PASS | 6 | 27,298 (40%) | 1,911 | 7,934 | $0.0532 | 0/0/0/0 | 57.9 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gemini-4-carbon | FAIL | 20 | 80,623 (43%) | 6,397 | 8,336 | $0.1596 | 0/0/0/0 | 191.0 | maxTurns (20) reached |
