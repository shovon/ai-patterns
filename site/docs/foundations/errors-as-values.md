# Errors as Values & Boundary Parsing

In an agentic flow, some failures belong to the model (a tool threw on bad input, or a file was not found so the model should try another path), while other failures belong to the application (the user cancelled the request, a network transport failed, or your own schema has a bug). Treating every failure as an untyped `try/catch` exception blurs that line.

Two complementary patterns keep error handling predictable: **errors as values** (represent expected outcomes as plain tagged data) and **parse, don't validate** (parse untrusted inputs once at the boundary so downstream code trusts narrowed types).

## Two Failure Channels in `ai-patterns`

Draw a hard boundary between expected outcomes returned as values and unrecoverable faults thrown as exceptions:

| Failure Kind | Representation | Who Handles It | Examples |
|---|---|---|---|
| **Expected domain / tool failure** | Plain value (`ToolResult` with `error: true`) | The model on the next turn | `toolFailure(call, error)`, missing file, non-zero command exit, invalid tool arguments |
| **Non-normal turn ending** | Plain value (`End.reason`) | Caller or continuation loop | `reason: "refusal"`, `reason: "length"`, `reason: "pause"` |
| **Stream lifecycle outcome** | Discriminated union (`Seen`) | Observer callback (`traced`) | `{ type: "finished" }`, `{ type: "failed", error }`, `{ type: "left" }` |
| **Cancellation** | Thrown exception (`AbortError`) | Outer caller | `signal?.throwIfAborted()` |
| **Programmer / schema bug** | Thrown exception (`SchemaError`) | Developer / crash reporting | Unsupported JSON Schema keyword detected by `isSchemaError(error)` |
| **Transport / server fault** | Thrown exception | Failover combinator (`fallback`) or caller | HTTP `5xx`, network disconnect |

## Separating Values from Exceptions at the Tool Boundary

`answerWith()` in `@ai-patterns/agent-loop` enforces this boundary automatically:

- Arguments from the model are parsed with `parse(spec.schema, call.input)`. If the model sends wrong argument types or the runner throws a normal runtime error, `answerWith()` catches it and returns `toolFailure(call, error)` as a plain value so the model can recover.
- If `spec.schema` itself is malformed (`isSchemaError(error)`) or `signal` was aborted (`signal?.throwIfAborted()`), `answerWith()` rethrows instead of hiding the fault inside conversation history.

<<< ./errors-as-values.test.ts#error-boundary

## Modeling Turn & Stream Outcomes as Tagged Unions

Because `End.reason` and `Seen` are plain discriminated unions rather than exception subclasses, callers branch on them directly without `instanceof` checks or control-flow `try/catch` blocks:

<<< ./errors-as-values.test.ts#tagged-outcomes

This is why `fallback()` only catches thrown pre-stream failures: transport errors throw before streaming starts, whereas refusals arrive as a valid `End` value (`reason === "refusal"`) that callers inspect explicitly at the turn boundary.

## Parse, Don't Validate at System Boundaries

"Parse, don't validate" means checking untrusted data once at the boundary and returning a narrowed typed value (or a tagged failure), rather than sprinkling defensive `if (typeof x !== "string")` checks across internal code.

`tool()` applies this to model-generated tool inputs via `parse(spec.schema, call.input)`, and `@ai-patterns/conversation` provides `parseMessages()` for validating untrusted conversation histories—such as loading a disk-backed `transcript.json` that an agent or user may have edited:

<<< ./errors-as-values.test.ts#parse-history

When `parseHistory()` returns `{ ok: false, reason }`, the imperative shell can revert to the previous snapshot and surface the reason cleanly—without corrupting the next model request or scattering `Array.isArray()` checks through the loop. See [Boundary Parsing & Validation (`parseMessages`)](/guide/settings-and-history#boundary-parsing-validation-parsemessages) for the full list of invariants enforced.

## Related Recipes

- [`@ai-patterns/agent-loop` Reference](/packages/agent-loop) — Exact rules for `answerWith()`, `parse()`, `isSchemaError()`, and `toolFailure()`.
- [Fallbacks & Multi-Vendor Routing](/patterns/fallbacks) — Handling thrown pre-stream failures (`fallback`) vs. inspecting `reason: "refusal"` values at the call site.
- [Tracing Providers](/patterns/tracing) — Observing the `Seen` discriminated union (`asked`, `chunk`, `finished`, `failed`, `left`).
- [Structured Outputs & Partial JSON](/guide/structured-outputs) — Parsing model responses against JSON Schema at the output boundary.
- [Freehand Agent Harness: Prompt Rules & Boundary Parsing](/patterns/freehand/boundary-parsing) — Parsing and validating model-edited `transcript.json` files at the `read()` boundary and feeding revert notices back to the model.
