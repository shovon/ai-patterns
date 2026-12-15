# SDK Benchmark Report — fiveway-high-gemini-4-carbon-retry

Generated: 2026-12-15T00:17:17.654Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 803,251 | 72.5% | 22,819 | $0.7287 | 10.5 | 0/0 | 197.1 |
| ai-patterns-session | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 744,876 | 73.4% | 21,137 | $0.6619 | 10.5 | 0/0 | 156.3 |
| vercel-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 312,862 | 59.4% | 32,130 | $0.5937 | 7.2 | 0/0 | 72.2 |
| microsoft-freehand | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 575,141 | 71.9% | 21,200 | $0.5763 | 8.8 | 0/0 | 134.6 |
| vercel-idiomatic | gemini/gemini-4-carbon | terminal | 6/6 (100%) | 406,803 | 41.9% | 58,545 | $1.0752 | 14.2 | 0/0 | 138.9 |
| ai-patterns | gemini/gemini-4-carbon | desktop | 5/6 (83%) | 203,598 | 35.6% | 12,134 | $0.3907 | 7.5 | 8/6 | 93.2 |
| ai-patterns-session | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 129,883 | 11.9% | 8,169 | $0.3120 | 5.7 | 14/0 | 77.0 |
| vercel-freehand | gemini/gemini-4-carbon | desktop | 2/6 (33%) | 68,798 | 11.6% | 10,821 | $0.2307 | 4.2 | 3/0 | 36.9 |
| microsoft-freehand | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 522,896 | 57.8% | 13,994 | $0.6117 | 7.8 | 4/0 | 96.4 |
| vercel-idiomatic | gemini/gemini-4-carbon | desktop | 6/6 (100%) | 197,091 | 36.0% | 12,825 | $0.3878 | 8.5 | 0/0 | 57.0 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gemini-4-carbon | PASS | 12 | 174,059 (78%) | 5,439 | 27,948 | $0.1454 | 0/0/0/0 | 383.4 |  |
| term-01-log-forensics | terminal | ai-patterns-session | gemini-4-carbon | PASS | 10 | 141,566 (73%) | 3,775 | 29,296 | $0.1241 | 0/0/0/0 | 167.3 |  |
| term-01-log-forensics | terminal | vercel-freehand | gemini-4-carbon | PASS | 8 | 75,363 (68%) | 5,242 | 17,111 | $0.1051 | 0/0/0/0 | 95.6 |  |
| term-01-log-forensics | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 104,972 (73%) | 3,965 | 21,569 | $0.1039 | 0/0/0/0 | 102.5 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 12 | 93,348 (60%) | 8,161 | 17,937 | $0.1614 | 0/0/0/0 | 129.0 |  |
| term-02-broken-service | terminal | ai-patterns | gemini-4-carbon | PASS | 13 | 272,135 (75%) | 7,571 | 40,134 | $0.2348 | 0/0/0/0 | 363.6 |  |
| term-02-broken-service | terminal | ai-patterns-session | gemini-4-carbon | PASS | 15 | 290,086 (82%) | 6,564 | 36,414 | $0.1920 | 0/0/0/0 | 326.4 |  |
| term-02-broken-service | terminal | vercel-freehand | gemini-4-carbon | PASS | 8 | 82,326 (54%) | 11,358 | 16,198 | $0.1934 | 0/0/0/0 | 131.9 |  |
| term-02-broken-service | terminal | microsoft-freehand | gemini-4-carbon | PASS | 13 | 223,776 (78%) | 6,644 | 32,901 | $0.1806 | 0/0/0/0 | 278.9 |  |
| term-02-broken-service | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 22 | 125,917 (43%) | 25,079 | 16,362 | $0.3987 | 0/0/0/0 | 342.1 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns | gemini-4-carbon | PASS | 12 | 160,520 (76%) | 5,354 | 23,104 | $0.1417 | 0/0/0/0 | 133.0 |  |
| term-03-csv-etl-pipeline | terminal | ai-patterns-session | gemini-4-carbon | PASS | 12 | 138,223 (73%) | 5,776 | 19,987 | $0.1417 | 0/0/0/0 | 147.9 |  |
| term-03-csv-etl-pipeline | terminal | vercel-freehand | gemini-4-carbon | PASS | 11 | 104,788 (72%) | 5,672 | 14,689 | $0.1234 | 0/0/0/0 | 81.0 |  |
| term-03-csv-etl-pipeline | terminal | microsoft-freehand | gemini-4-carbon | PASS | 9 | 98,759 (73%) | 5,363 | 19,526 | $0.1144 | 0/0/0/0 | 98.4 |  |
| term-03-csv-etl-pipeline | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 20 | 97,350 (43%) | 11,988 | 12,210 | $0.2354 | 0/0/0/0 | 194.3 | maxTurns (20) reached |
| term-04-git-bisect-patch | terminal | ai-patterns | gemini-4-carbon | PASS | 8 | 66,454 (63%) | 770 | 16,513 | $0.0607 | 0/0/0/0 | 57.8 |  |
| term-04-git-bisect-patch | terminal | ai-patterns-session | gemini-4-carbon | PASS | 10 | 80,042 (66%) | 923 | 15,461 | $0.0697 | 0/0/0/0 | 92.1 |  |
| term-04-git-bisect-patch | terminal | vercel-freehand | gemini-4-carbon | PASS | 5 | 15,389 (27%) | 2,031 | 5,748 | $0.0433 | 0/0/0/0 | 32.8 |  |
| term-04-git-bisect-patch | terminal | microsoft-freehand | gemini-4-carbon | PASS | 8 | 61,062 (64%) | 988 | 15,314 | $0.0582 | 0/0/0/0 | 71.2 |  |
| term-04-git-bisect-patch | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 12 | 49,818 (30%) | 5,276 | 10,095 | $0.1244 | 0/0/0/0 | 66.2 |  |
| term-05-build-debug-c | terminal | ai-patterns | gemini-4-carbon | PASS | 10 | 57,682 (55%) | 2,221 | 12,313 | $0.0773 | 0/0/0/0 | 102.4 |  |
| term-05-build-debug-c | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 32,057 (32%) | 2,207 | 8,619 | $0.0670 | 0/0/0/0 | 82.9 |  |
| term-05-build-debug-c | terminal | vercel-freehand | gemini-4-carbon | PASS | 6 | 18,091 (27%) | 3,207 | 5,262 | $0.0588 | 0/0/0/0 | 36.7 |  |
| term-05-build-debug-c | terminal | microsoft-freehand | gemini-4-carbon | PASS | 7 | 31,291 (47%) | 2,373 | 10,058 | $0.0582 | 0/0/0/0 | 97.4 |  |
| term-05-build-debug-c | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 9 | 19,300 (4%) | 3,948 | 4,945 | $0.0767 | 0/0/0/0 | 44.0 |  |
| term-06-config-checksum-audit | terminal | ai-patterns | gemini-4-carbon | PASS | 8 | 72,401 (66%) | 1,464 | 19,247 | $0.0689 | 0/0/0/0 | 142.6 |  |
| term-06-config-checksum-audit | terminal | ai-patterns-session | gemini-4-carbon | PASS | 8 | 62,902 (65%) | 1,892 | 16,756 | $0.0674 | 0/0/0/0 | 121.1 |  |
| term-06-config-checksum-audit | terminal | vercel-freehand | gemini-4-carbon | PASS | 5 | 16,905 (32%) | 4,620 | 7,760 | $0.0697 | 0/0/0/0 | 55.3 |  |
| term-06-config-checksum-audit | terminal | microsoft-freehand | gemini-4-carbon | PASS | 7 | 55,281 (65%) | 1,867 | 15,343 | $0.0609 | 0/0/0/0 | 159.1 |  |
| term-06-config-checksum-audit | terminal | vercel-idiomatic | gemini-4-carbon | PASS | 10 | 21,070 (11%) | 4,093 | 5,408 | $0.0785 | 0/0/0/0 | 57.6 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gemini-4-carbon | PASS | 5 | 12,339 (14%) | 899 | 4,437 | $0.0305 | 1/0/0/1 | 56.8 |  |
| desk-01-visual-badge-window | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 11,306 (0%) | 710 | 3,936 | $0.0297 | 2/0/0/0 | 56.2 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gemini-4-carbon | FAIL | 1 | 595 (0%) | 0 | 595 | $0.0012 | 0/0/0/0 | 10.0 |  |
| desk-01-visual-badge-window | desktop | microsoft-freehand | gemini-4-carbon | PASS | 8 | 98,187 (64%) | 1,438 | 24,688 | $0.0912 | 1/0/0/0 | 60.6 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 4 | 7,338 (0%) | 871 | 2,561 | $0.0234 | 0/0/0/0 | 42.9 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns | gemini-4-carbon | PASS | 6 | 46,299 (59%) | 2,332 | 12,254 | $0.0640 | 0/0/0/1 | 67.0 |  |
| desk-02-gui-tile-clicker | desktop | ai-patterns-session | gemini-4-carbon | PASS | 6 | 27,797 (11%) | 2,182 | 8,280 | $0.0714 | 3/0/0/0 | 84.9 |  |
| desk-02-gui-tile-clicker | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 10,905 (11%) | 2,268 | 4,135 | $0.0422 | 0/0/0/0 | 36.8 |  |
| desk-02-gui-tile-clicker | desktop | microsoft-freehand | gemini-4-carbon | PASS | 6 | 66,704 (67%) | 2,036 | 17,074 | $0.0690 | 0/0/0/0 | 64.5 |  |
| desk-02-gui-tile-clicker | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 7 | 38,126 (49%) | 1,143 | 8,791 | $0.0521 | 0/0/0/0 | 29.4 |  |
| desk-03-chart-to-csv | desktop | ai-patterns | gemini-4-carbon | PASS | 8 | 26,303 (14%) | 1,706 | 6,172 | $0.0627 | 2/0/0/1 | 123.0 |  |
| desk-03-chart-to-csv | desktop | ai-patterns-session | gemini-4-carbon | PASS | 6 | 27,884 (42%) | 1,080 | 9,423 | $0.0442 | 2/0/0/0 | 142.6 |  |
| desk-03-chart-to-csv | desktop | vercel-freehand | gemini-4-carbon | FAIL | 2 | 1,677 (0%) | 116 | 1,080 | $0.0045 | 0/0/0/0 | 12.4 |  |
| desk-03-chart-to-csv | desktop | microsoft-freehand | gemini-4-carbon | PASS | 7 | 46,427 (34%) | 1,696 | 12,807 | $0.0796 | 2/0/0/0 | 134.2 |  |
| desk-03-chart-to-csv | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 4 | 9,831 (0%) | 2,898 | 4,695 | $0.0486 | 0/0/0/0 | 34.2 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns | gemini-4-carbon | FAIL | 9 | 47,372 (40%) | 2,414 | 11,667 | $0.0832 | 3/0/0/1 | 132.3 |  |
| desk-04-multi-step-form-wizard | desktop | ai-patterns-session | gemini-4-carbon | PASS | 7 | 35,023 (2%) | 1,940 | 8,391 | $0.0884 | 4/0/0/0 | 80.5 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-freehand | gemini-4-carbon | FAIL | 10 | 39,724 (15%) | 6,002 | 8,545 | $0.1283 | 3/0/0/0 | 112.3 |  |
| desk-04-multi-step-form-wizard | desktop | microsoft-freehand | gemini-4-carbon | PASS | 10 | 198,035 (69%) | 3,857 | 32,109 | $0.1752 | 0/0/0/0 | 148.4 |  |
| desk-04-multi-step-form-wizard | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 13 | 62,126 (49%) | 2,582 | 11,321 | $0.0925 | 0/0/0/0 | 88.3 |  |
| desk-05-visual-triage-board | desktop | ai-patterns | gemini-4-carbon | PASS | 9 | 35,509 (28%) | 2,536 | 8,812 | $0.0777 | 2/0/0/1 | 111.5 |  |
| desk-05-visual-triage-board | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 10,637 (0%) | 880 | 3,524 | $0.0301 | 2/0/0/0 | 50.4 |  |
| desk-05-visual-triage-board | desktop | vercel-freehand | gemini-4-carbon | FAIL | 2 | 1,816 (0%) | 149 | 1,206 | $0.0051 | 0/0/0/0 | 12.9 |  |
| desk-05-visual-triage-board | desktop | microsoft-freehand | gemini-4-carbon | PASS | 9 | 75,100 (38%) | 2,718 | 17,986 | $0.1237 | 1/0/0/0 | 110.8 |  |
| desk-05-visual-triage-board | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 4 | 7,628 (0%) | 657 | 2,595 | $0.0218 | 0/0/0/0 | 19.8 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns | gemini-4-carbon | PASS | 8 | 35,776 (31%) | 2,247 | 7,770 | $0.0727 | 0/0/0/1 | 68.6 |  |
| desk-06-gui-layout-fix | desktop | ai-patterns-session | gemini-4-carbon | PASS | 5 | 17,236 (0%) | 1,377 | 6,904 | $0.0482 | 1/0/0/0 | 47.2 |  |
| desk-06-gui-layout-fix | desktop | vercel-freehand | gemini-4-carbon | PASS | 5 | 14,081 (6%) | 2,286 | 4,786 | $0.0494 | 0/0/0/0 | 37.0 |  |
| desk-06-gui-layout-fix | desktop | microsoft-freehand | gemini-4-carbon | PASS | 7 | 38,443 (36%) | 2,249 | 9,276 | $0.0731 | 0/0/0/0 | 60.2 |  |
| desk-06-gui-layout-fix | desktop | vercel-idiomatic | gemini-4-carbon | PASS | 19 | 72,042 (30%) | 4,674 | 7,537 | $0.1493 | 0/0/0/0 | 127.5 |  |
