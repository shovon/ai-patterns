# Functional Core, Imperative Shell

**Functional Core, Imperative Shell** separates pure decision logic (plain data in, plain data out) from side effects (network calls, clocks, filesystem I/O, and tool execution). In `ai-patterns`, conversations are immutable JSON arrays (`Message[]`), so almost every policy—history pruning, token budgets, stream folding, tool-call detection, and routing—belongs in pure functions, leaving only a small outer loop to execute I/O.

## Tangled Service Classes vs. Pure Core + Thin Shell

Object-oriented agent code commonly mixes state mutation, business rules, and API calls inside one class:

```ts
// Avoid: business rules and I/O coupled through mutable `this.messages`.
class ConversationService {
  private messages: AnyMessage[] = [];
  async step() {
    if (this.spentTokens() > 10_000) return;
    this.pruneOldMessages();
    const reply = await this.client.send(this.messages);
    this.messages.push(reply);
  }
}
```

Testing `pruneOldMessages()` or `spentTokens()` requires instantiating the class, mocking `this.client`, and inspecting mutated private fields.

In `ai-patterns`, helpers such as `append()`, `pendingToolCalls()`, `totalUsage()`, `fitToolIds()`, and `cleaned()` are pure functions over `readonly AnyMessage[]`. Your application logic follows the same split.

## Pure Functional Core Over `Message[]`

Write state transitions, filters, and budget checks as pure functions over plain arrays. They need no SDK client, no network, and no test mocks:

<<< ./functional-core.test.ts#pure-core

## Thin Imperative Shell & Plain-Function Test Doubles

Once decisions live in pure functions, the imperative shell shrinks to a short `for (;;)` loop that streams from `model`, folds chunks with `append()`, and runs tools.

Because the shell accepts `model` and `runTool` as plain functions, testing the full loop—including budget stops, multi-turn tool calls, and error paths—takes a four-line `standIn()` fake instead of a mocking framework:

<<< ./functional-core.test.ts#shell

## Immutability & Branching Without Cloning

`append()` returns a new message array without mutating the input array. That value semantics makes speculative branching, retries, and conversation trees trivial—pass the same `base` prefix to multiple `Provider` calls in parallel without defensive copying:

<<< ./functional-core.test.ts#immutable-fork

## Placement Guide: Core vs. Shell

| Responsibility | Belongs In | Examples |
|---|---|---|
| Folding streamed chunks into messages | Functional core | `append()`, `appendWith()`, `collect()` |
| History cleanup, compaction, and windowing | Functional core | `cleaned()`, `fitToolIds()`, `stripReasoning()` |
| Budget, routing, and stopping predicates | Functional core | `totalUsage()`, `pendingToolCalls()`, `overBudget()` |
| Model streaming, disk persistence, and tool execution | Imperative shell | `for await` loops, `fs.writeFileSync`, `execFile` |

## Related Recipes

- [Patterns & Test Stand-Ins](/patterns/#test-stand-ins-standin) — Building deterministic `standIn()` fakes for zero-cost testing.
- [Streaming & Folding](/guide/streaming) — How `append()` and `collect()` fold chunk streams immutably.
- [Middleware Around an Agent](/patterns/middleware) — Stateless request transforms over `request.messages` with `askedWith()`.
- [Freehand Agent Harness](/patterns/freehand/) — Pure transcript helpers (`stripForDisc`, `parseHistory`, `addUsage`) and `@ai-patterns/conversation`'s `parseMessages()` driving a thin disk-backed loop tested with `standIn()`.
