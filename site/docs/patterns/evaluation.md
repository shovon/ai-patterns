# Evaluation & Regression Testing

Most production AI teams bring their own evaluation platform, dataset storage, and release governance (CI gates, red-team scanners, human review queues, or OTLP observability backends). Rather than introducing a proprietary eval framework, `@ai-patterns` keeps prompts, histories, execution trees, and interactive prompts as plain values and functions so any agent plugs directly into existing test runners and enterprise eval stacks.

All runnable helpers on this page are verified by `site/docs/patterns/evaluation.test.ts`.

## Evaluation Tiers

Match the evaluation layer to the regression risk and execution budget:

| Tier | Cadence | Target | Recommended Primitives |
| --- | --- | --- | --- |
| **1. Deterministic harness tests** | Every commit / PR | Loop logic, routing, tool dispatch, schema contracts, prompt drift. | [`standIn()`](/patterns/#test-stand-ins-standin), mocked tools, and [`recordModel()` / `replayModel()`](#record-replay-provider-recordmodel-replaymodel). Zero API cost. |
| **2. Offline behavioral & trajectory evals** | Pre-merge / release gate | End-to-end quality, multi-turn edge cases, tool-call invariants, model or prompt swaps. | Golden `AnyMessage[]` fixtures with [`parseMessages()` / `cleaned()`](#golden-transcripts-mid-conversation-replay-parsemessages-cleaned), [`runMatrix()`](#model-prompt-matrix-runs-runmatrix), [`summarizeTrajectory()`](#trajectory-tool-assertions-torosetree), and [`judgeWith()`](#llm-as-a-judge-provider-judgewith). |
| **3. Platform evals, red-teaming & online monitoring** | Nightly / production traffic | Security/adversarial suites, human side-by-side review, live drift detection. | Stateless [`endpoint-*`](#external-eval-platforms-online-monitoring) HTTP handlers and [`withOtelSpan()`](/patterns/opentelemetry) OTLP `gen_ai.*` traces. |

## Golden Transcripts & Mid-Conversation Replay (`parseMessages`, `cleaned`)

Production failures often happen deep inside multi-turn conversations (for example, turn 6 after several tool calls). Because every `@ai-patterns/conversation` transcript is plain JSON (`AnyMessage[]`), a failing production log can be committed directly as an offline regression fixture and replayed from the exact failing turn without re-executing earlier turns.

`forkAtUserTurn()` slices a transcript up to the failing user turn, and `replayTurn()` validates the JSON with `parseMessages()`, normalizes vendor-specific blocks, and runs a candidate `Provider`:

<<< ./evaluation.test.ts#replay-fixture

- **Vendor-neutral storage:** Pass `stripped()` (from `@ai-patterns/conversation`) to drop vendor `native` parts, reasoning blocks, and response metadata when storing golden fixtures in Git.
- **Cross-vendor replay:** Pass the target vendor's `cleaned()` helper (for example, `cleaned` from `@ai-patterns/provider-anthropic` or `@ai-patterns/provider-openai`) to replay a failure captured on one vendor against another vendor without HTTP `400` errors on foreign `native` blocks or tool-call ID formats. See [History Cleanup (`cleaned`)](/guide/settings-and-history#history-cleanup-cleaned).

## Model & Prompt Matrix Runs (`runMatrix`)

When agents are exported as plain data (`{ system, tools }`, see [Sharing Agents as Plain Data](/patterns/sharing-an-agent)), comparing two models or two prompt revisions requires only wiring each candidate into a `Provider` closure and passing the candidate list to `runMatrix()`.

Because LLM outputs are non-deterministic, `runMatrix()` runs each case `trials` times and tracks both capability and reliability alongside `totalUsage()`:

- **`passAtK`:** Fraction of cases that passed in at least one of `trials` runs (whether the candidate *can* solve the case).
- **`passAllK` (`pass^k`):** Fraction of cases that passed in *every* trial (whether the candidate solves the case reliably enough for production).

<<< ./evaluation.test.ts#matrix-runner

## Record & Replay Provider (`recordModel`, `replayModel`)

`recordModel()` wraps any `Provider`, compacts each turn with `collect()` into a plain-JSON `CassetteEntry[]`, and forwards the stream unchanged. `replayModel()` serves those recorded turns back in CI with zero network calls.

Each entry is keyed by `system`, tool names, and `stripped(request.messages)`. If a prompt edit, tool change, or context-assembly refactor alters the request sent to the model, `replayModel()` throws a mismatch error instead of silently serving a stale recording:

<<< ./evaluation.test.ts#record-replay

> [!TIP]
> **Separate harness tests from behavioral evals:** Use `replayModel()` for fast, deterministic PR tests of context builders, routers, and tool dispatchers. Re-record cassettes (or run live Tier 2 evals) whenever you intentionally change prompts or model versions.

## Trajectory & Tool Assertions (`toRoseTree`)

Grading only the final response string misses silent regressions such as retry loops, unnecessary tool calls, forbidden side effects, or token-budget overruns.

Wrap the composite agent with `spans.scope()`, the inner model with `spans.provider()`, and tool dispatch with `spans.answer()` from [`@ai-patterns/spans`](/packages/spans). `summarizeTrajectory()` projects the resulting `SpanForest` via `toRoseTree()`, reads terminal `End` usage via `spanEnd()`, and checks soft tool failures via `spanResult()`:

<<< ./evaluation.test.ts#trajectory-eval

At the test site, wire `spans` around `agentWith()` without modifying tool definitions or business logic, then assert directly on the trajectory:

<<< ./evaluation.test.ts#trajectory-wiring

## LLM-as-a-Judge Provider (`judgeWith`)

For open-ended criteria (groundedness against retrieved context, policy compliance, tone), wrap a second `Provider` with `shape: { schema: judgeSchema }` and validate the response with `parse()` (see [Structured Outputs & Partial JSON](/guide/structured-outputs)):

<<< ./evaluation.test.ts#llm-judge

### Rubric & Calibration Practices

- **Prefer binary pass/fail rubrics over vague scales:** Narrow criteria (for example, *"every numeric claim in Answer is supported by Context"*) produce more consistent judge verdicts than subjective `1–5` ratings.
- **Swap vendors to reduce self-preference bias:** Because `judgeWith()` accepts any `Provider`, an agent running on Anthropic can be graded by an OpenAI or Gemini `Provider` (or vice versa) with zero adapter changes.
- **Calibrate against human labels:** Grade a stratified sample of `50–200` outputs by hand and measure agreement with `judgeWith()`. Refine the rubric whenever judge verdicts diverge from domain experts before using the judge as a CI release gate.

## Headless Interactive Evals (`createAskChannel`)

Agents that pause mid-tool for human approvals or structured forms are difficult to test when prompt UIs are coupled to tool implementations.

When tools request input through [`createAskChannel()`](/packages/spans) and `askSchema()`, an eval harness can attach an automated policy callback—or a simulated-user `Provider`—to `ask_open` events and verify both approval and denial paths headlessly in CI:

<<< ./evaluation.test.ts#headless-hitl

## External Eval Platforms & Online Monitoring

Because every composed agent stays a standard `Provider`, external corporate tooling integrates through standard wire protocols and plain functions rather than vendor-specific plugins:

| Integration Pattern | Target Tools | Wiring Seam |
| --- | --- | --- |
| **HTTP wire endpoints** | Promptfoo, red-team scanners (Garak, PyRIT), internal HTTP eval gateways. | Wrap the composed agent with `openaiEndpoint()` ([`/v1/responses`](/endpoints/openai/)), `chatCompletionsEndpoint()` ([`/v1/chat/completions`](/endpoints/chat-completions/)), or `anthropicEndpoint()` ([`/v1/messages`](/endpoints/anthropic/)). |
| **Code-first eval & test runners** | `node:test`, Vitest, Braintrust / Langfuse TypeScript eval runners. | Pass `(messages) => collect(agent({ messages }))` directly as the task function and return `summarizeTrajectory(forest)` metadata alongside the final output. |
| **Online production evals & trace capture** | Langfuse, Arize Phoenix, Datadog, Braintrust, Grafana Tempo. | Wrap `Provider` and tool dispatch with [`withOtelSpan()` and `withOtelTools()`](/patterns/opentelemetry) to emit OTLP `gen_ai.*` traces; export failing production conversations back to `AnyMessage[]` fixtures for [`replayTurn()`](#golden-transcripts-mid-conversation-replay-parsemessages-cleaned). |

### Exposing an Agent to HTTP Eval & Red-Team Tools

```ts
import Anthropic from "@anthropic-ai/sdk";
import { textPart, type PortableMessage, type Request } from "@ai-patterns/conversation";
import { agentLoop, tool } from "@ai-patterns/agent-loop";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { chatCompletionsEndpoint } from "@ai-patterns/endpoint-chat-completions";

const claude = anthropic(new Anthropic());
const boundModel = (request: Request<PortableMessage>) =>
  claude({ ...request, settings: { model: "claude-sonnet-5-5", max_tokens: 4096 } });

const lookupPolicy = tool(
  {
    name: "lookup_policy",
    description: "Look up a company policy by topic.",
    schema: {
      type: "object",
      properties: { topic: { type: "string" } },
      required: ["topic"],
    },
  },
  async ({ topic }) => [textPart(`Policy for ${topic}: 30-day refund window.`)],
);

const supportAgent = agentLoop(boundModel, [lookupPolicy]);

// Expose the composed agent behind a standard /v1/chat/completions Web Fetch handler.
export const evalHandler = chatCompletionsEndpoint(
  (request: Request<PortableMessage>) => supportAgent(request),
);
```

Point any OpenAI-compatible eval runner or security scanner at the local server hosting `evalHandler`—the scanner exercises the real prompt, tool loop, and guardrails end to end without custom glue code.

## Related Pages

- [OpenTelemetry & Production Observability](/patterns/opentelemetry) — OTLP `gen_ai.*` tracing for online evals and production monitoring.
- [Sharing Agents as Plain Data](/patterns/sharing-an-agent) — Exporting `{ system, tools }` so eval harnesses can swap models and wrap tools.
- [Nested Agents & Span Trees](/patterns/nested-agents) — Multi-level Rose Tree spans and `AskChannel` coordination.
- [Settings & History Cleanup](/guide/settings-and-history) — `cleaned()` and `stripped()` guarantees for cross-vendor replay.
- [Structured Outputs & Partial JSON](/guide/structured-outputs) — Cross-vendor schema rules for `judgeWith()` and `parse()`.
