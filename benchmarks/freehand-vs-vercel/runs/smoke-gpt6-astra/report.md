# SDK Benchmark Report — smoke-gpt6-astra

Generated: 2026-12-08T03:56:47.044Z

## Summary by Harness & Category

| Harness | Model | Category | Score | Total In | Cache Hit % | Total Out | Spend ($) | Avg Turns | Edits (ok/rev) | Avg Time (s) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| ai-patterns | openai/gpt-6-astra | terminal | 1/1 (100%) | 18,101 | 51.9% | 1,904 | $0.1314 | 6.0 | 0/0 | 23.7 |
| vercel-freehand | openai/gpt-6-astra | terminal | 1/1 (100%) | 15,621 | 65.5% | 1,488 | $0.0742 | 6.0 | 0/0 | 24.9 |
| vercel-idiomatic | openai/gpt-6-astra | terminal | 1/1 (100%) | 14,561 | 64.9% | 1,669 | $0.0797 | 6.0 | 0/0 | 20.7 |
| ai-patterns | openai/gpt-6-astra | desktop | 1/1 (100%) | 10,324 | 35.5% | 407 | $0.0592 | 5.0 | 1/0 | 12.7 |
| vercel-freehand | openai/gpt-6-astra | desktop | 1/1 (100%) | 7,255 | 47.7% | 432 | $0.0324 | 5.0 | 1/0 | 8.5 |
| vercel-idiomatic | openai/gpt-6-astra | desktop | 1/1 (100%) | 7,859 | 68.0% | 373 | $0.0248 | 5.0 | 0/0 | 9.5 |

## Per-Task Breakdown

| Task | Cat | Harness | Model | Pass | Turns | In (Cached%) | Out | Peak Ctx | Spend ($) | Edits (ok/parse/zod/400) | Sec | Error |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| term-01-log-forensics | terminal | ai-patterns | gpt-6-astra | PASS | 6 | 18,101 (52%) | 1,904 | 4,788 | $0.1314 | 0/0/0/0 | 23.7 |  |
| term-01-log-forensics | terminal | vercel-freehand | gpt-6-astra | PASS | 6 | 15,621 (66%) | 1,488 | 4,943 | $0.0742 | 0/0/0/0 | 24.9 |  |
| term-01-log-forensics | terminal | vercel-idiomatic | gpt-6-astra | PASS | 6 | 14,561 (65%) | 1,669 | 4,770 | $0.0797 | 0/0/0/0 | 20.7 |  |
| desk-01-visual-badge-window | desktop | ai-patterns | gpt-6-astra | PASS | 5 | 10,324 (35%) | 407 | 3,877 | $0.0592 | 1/0/0/0 | 12.7 |  |
| desk-01-visual-badge-window | desktop | vercel-freehand | gpt-6-astra | PASS | 5 | 7,255 (48%) | 432 | 2,633 | $0.0324 | 1/0/0/0 | 8.5 |  |
| desk-01-visual-badge-window | desktop | vercel-idiomatic | gpt-6-astra | PASS | 5 | 7,859 (68%) | 373 | 2,065 | $0.0248 | 0/0/0/0 | 9.5 |  |
