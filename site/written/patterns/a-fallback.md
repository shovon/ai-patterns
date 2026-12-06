# A fallback

A fallback is a second provider for when the first cannot answer. There are two cases, and they are not written the same way.

Both are in `@ai-patterns/fallback`, and this page shows that package's source. Use them from there, or copy one from here and change it.

```sh
npm install @ai-patterns/conversation @ai-patterns/fallback
```

[Fallback](/fallback/) is the package's own pages, and [What each decides](/fallback/what-each-decides) lists every rule the two have.

## When the first fails

A provider that fails throws. If it throws before it has said anything, the second can take its place and nobody is the wiser:

<<< ../../../packages/fallback/fallback.ts#fallback

- Once a chunk has been yielded it has been shown, and cannot be taken back. A failure after that is passed on.
- A request you cancelled also throws. It is not tried again.
- The first one's failure is not kept. To see it, put [a tracer](/patterns/tracing) around the first.

<<< ./a-fallback.test.ts#ask

## When the first declines

A provider that declines does not throw. Its turn ends with `refusal`, and that is only known at the end of the turn, after whatever it said on the way.

So this one holds the first one's chunks back until they have all come:

<<< ../../../packages/fallback/unless-refused.ts#unless-refused

- Nothing of the first is shown while it works. That is the price of being able to take it back.
- What is kept is yielded as the chunks that came, so whoever reads the stream gets what the first gave.
- Only how the first ended counts. An agent whose turn declined on the way, and which answered after it, is kept.

<<< ./a-fallback.test.ts#declined

Anthropic can do this on its side, for its own models, and then nothing is held back. See [Fallbacks](/anthropic/betas#fallbacks).

## Two vendors

Neither function asks that the two be alike. What it gives back takes a request that both take, and gives the parts of either. So Claude can have GPT behind it. Each is first put in a closure that binds it to its own settings and puts its own cleaning before it, so that the request carries no settings and each vendor is sent a history it will take: [Two vendors](/fallback/two-vendors) has it whole, and says what happens without either.

## Both at once

Each is a provider made from providers, so one goes inside the other:

<<< ./a-fallback.test.ts#both
