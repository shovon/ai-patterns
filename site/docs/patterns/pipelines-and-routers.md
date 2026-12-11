# Pipelines & Routers

Pipelines and routers combine multiple `Provider` functions into a single `Provider`. A pipeline executes providers sequentially by passing one stage's text output as the next stage's input, while a router selects one target provider per request.

## Sequential Pipelines (`pipeline`)

`pipeline(first, second)` runs `first` to completion with `text()`, then forwards the resulting text as a single `user` message to `second` and yields `second`'s stream:

<<< ./a-pipeline.test.ts#pipeline

Behavioral rules for `pipeline()`:

- **Buffered first stage:** `first` completes before `second` starts; callers see only `second`'s stream.
- **Isolated handoff:** `second` receives only `first`'s text output and `request.signal`—not the original `messages`, `system`, or `tools`.
- **Fail-fast termination:** If `first` throws or ends without a final text answer (for example, `reason: "length"` or pending tool calls), `text()` rejects and terminates the pipeline.

<<< ./a-pipeline.test.ts#ask

### Multi-Stage Pipelines (`reduce`)

Because `pipeline()` returns a `Provider`, chain any number of stages with `Array.prototype.reduce()`:

<<< ./a-pipeline.test.ts#many

Composition is associative: `pipeline(pipeline(writer, checker), editor)` and `pipeline(writer, pipeline(checker, editor))` yield the same output.

### Customizing Stage Handoffs & Observability

- **Passing extra context:** To pass both the original question and the first stage's draft to `second`, construct the `messages` array passed to `second` manually inside your pipeline function.
- **Observing intermediate stages:** Because `text()` consumes earlier stages internally, wrap individual stages with [`traced()`](/patterns/tracing) to log or measure their streams.

## Dynamic Routers (`routed`)

`routed(pick)` evaluates `pick(request)` to choose a target `Provider`, then forwards `request` unchanged and yields the chosen provider's stream:

<<< ./a-router.test.ts#router

### Rule-Based Routing

For synchronous routing based on request metadata (such as prompt length, user tier, or tool presence), return a `Provider` directly from `pick`:

<<< ./a-router.test.ts#rule

### Model-Based Routing

Because `pick` may return a `Promise<Model>`, it can call a lightweight classifier provider before selecting the downstream provider:

<<< ./a-router.test.ts#model

Operational rules for model-based routing:

- **Classification latency:** `sorter` runs to completion before any chunk streams from the selected desk provider.
- **Cancellation forwarding:** Pass `signal` to `sorter({ messages, signal })` so aborting the request cancels classification as well.
- **Safe default:** Always provide a fallback branch (`desks[kind] ?? desks.other!`) in case the classifier outputs an unexpected label.

For the broader pattern behind closed-under-composition operators and single-function contracts, see [Combinators](/foundations/combinators) and [Inversion of Control with Functions](/foundations/inversion-of-control).
