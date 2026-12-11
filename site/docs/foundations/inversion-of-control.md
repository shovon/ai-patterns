# Inversion of Control with Functions

Inversion of control lets a generic algorithm (such as an agent loop or router) delegate variable steps to caller-supplied behavior. Instead of Template Method inheritance (`class CustomAgent extends BaseAgent`) or multi-method strategy interfaces, JavaScript expresses inversion of control by passing a single plain function.

## Inheritance & Strategy Classes vs. Single-Function Contracts

Object-oriented libraries commonly ask callers to subclass a base class and override protected hooks:

```ts
// Avoid: rigid base class hierarchy and implicit `this` coupling.
class ApprovalAgent extends BaseAgent {
  protected override async executeTool(call: ToolCall) {
    if (call.name === "delete_note") return this.pause(call);
    return super.executeTool(call);
  }
}
```

Inheritance couples your custom behavior to the base class's internal lifecycle, breaks when you want to combine two independent overrides, and forces every caller to construct objects instead of passing functions.

In `ai-patterns`, every extension point is a narrow single-function contract:

| Function Contract | Signature | Used By |
|---|---|---|
| `Provider` / `Takes<R, Out>` | `(request: R) => AsyncIterable<Out \| End>` | Every provider, agent, fallback, pipeline, and router |
| `Answer` | `(call: ToolCall, signal?: AbortSignal) => Promise<ToolResult \| undefined> \| ToolResult \| undefined` | `looping()` in `@ai-patterns/agent` |
| `Say` | `(work: Work) => void` | `open()`, `heard()`, and `inView()` in `@ai-patterns/observer` |
| `see` | `(seen: Seen<R, Out>) => void` | `traced()` in `@ai-patterns/observer` |
| `pick` | `(request: R) => Provider \| Promise<Provider>` | `routed()` in [Pipelines & Routers](/patterns/pipelines-and-routers) |
| `change` | `(request: R) => R` | `askedWith()` in [Middleware Around an Agent](/patterns/middleware) |

## Plugging Custom Behavior into `looping()` (`Answer`)

`looping(model, answer)` owns the turn loop, parallel execution, and pause continuation, while inverting tool dispatch to `answer`. Returning `undefined` from `answer` pauses the loop and hands control back to the caller—enabling human-in-the-loop approval with a plain function and no subclassing:

<<< ./inversion-of-control.test.ts#custom-answer

The same `Answer` contract handles schema validation (`answerWith()`), custom authorization queues, tool-call correlation by `call.id`, or rich `FilePart` error payloads without changing `looping()`.

## Single-Function Routing (`routed`)

When a generic helper accepts a function that may return either a value or a `Promise`, the same helper supports both synchronous rules and asynchronous model classifiers without separate classes or config modes:

<<< ./inversion-of-control.test.ts#router-contract

## Designing Narrow Function Contracts

When you invert control in your own agent utilities, keep contracts minimal so callers can pass inline arrow functions:

- **One responsibility per function:** Prefer `(call, signal) => Promise<ToolResult | undefined>` over a four-method `{ canRun, before, run, onError }` interface.
- **Accept data, return data:** Pass explicit inputs (`call`, `request`, `seen`) rather than a mutable `this` context object.
- **Use `undefined` or tagged unions for control signals:** Returning `undefined` from `Answer` signals "leave this call pending" cleanly without inventing custom control-flow exceptions.
- **Allow sync or async returns where cheap:** Accepting `T | Promise<T>` (as `Answer` and `pick` do) lets callers write plain synchronous logic without boilerplate `async` wrappers.

## Related Recipes

- [Custom Agent Loop](/patterns/agent-loop) — Full `looping()` source and custom `Answer` examples.
- [Pipelines & Routers](/patterns/pipelines-and-routers) — Synchronous rule-based and asynchronous model-based `routed()` implementations.
- [Pending Tool Calls](/guide/pending-tool-calls) — Resuming paused conversations after human or external tool approval.
