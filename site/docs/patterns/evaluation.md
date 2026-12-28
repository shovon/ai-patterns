# Evaluation & Regression Testing

Most production AI teams bring their own evaluation platform, dataset storage, and release governance (CI gates, red-team scanners, human review queues, or OTLP observability backends). Rather than introducing a proprietary eval framework, `@ai-patterns` keeps prompts, histories, execution trees, and interactive prompts as plain values and functions so any agent plugs directly into existing test runners and enterprise eval stacks.

All runnable helpers on this page are verified by `site/docs/patterns/evaluation.test.ts`.

## Continuous Evaluation Loop

Production AI systems improve through a five-stage feedback loop: production traffic flows down the left spine (**Capture traces → Find problems → Monitor results**), while offline regression building and candidate testing step out to the right (**Build evals → Improve and deploy**).

<div style="margin: 1.25rem 0;">
<svg viewBox="0 0 396 414" style="width: 100%; max-width: 396px; height: auto; display: block; margin: 0 auto;" role="img" aria-label="Top-to-bottom evaluation loop with straight vertical connectors: Capture traces to Find problems, branching right to Build evals and Improve and deploy, returning to Monitor results and looping straight back up to Find problems">
  <defs>
    <marker id="eval-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
      <path d="M 1 1.2 L 9 5 L 1 8.8 Z" fill="var(--vp-c-text-1)" />
    </marker>
  </defs>
  <g fill="none" stroke="var(--vp-c-text-1)" stroke-width="2" opacity="0.82">
    <path d="M 154 67 L 154 91" marker-end="url(#eval-arrow)" />
    <path d="M 242 151 L 242 175" marker-end="url(#eval-arrow)" />
    <path d="M 242 235 L 242 259" marker-end="url(#eval-arrow)" />
    <path d="M 242 319 L 242 343" marker-end="url(#eval-arrow)" />
    <path d="M 66 345 L 66 153" marker-end="url(#eval-arrow)" />
  </g>
  <g>
    <rect x="16" y="10" width="276" height="56" rx="28" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="2" />
    <text x="154" y="29" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-1)" font-size="15" font-weight="600">Capture traces</text>
    <text x="154" y="48" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-2)" font-size="12">withOtelSpan · withOtelAnswer</text>
  </g>
  <g>
    <rect x="16" y="94" width="276" height="56" rx="28" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="2" />
    <text x="154" y="113" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-1)" font-size="15" font-weight="600">Find problems</text>
    <text x="154" y="132" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-2)" font-size="12">Logs · filters · feedback</text>
  </g>
  <g>
    <rect x="104" y="178" width="276" height="56" rx="28" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="2" />
    <text x="242" y="197" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-1)" font-size="15" font-weight="600">Build evals</text>
    <text x="242" y="216" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-2)" font-size="12">parseMessages · replayAnswer</text>
  </g>
  <g>
    <rect x="104" y="262" width="276" height="56" rx="28" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="2" />
    <text x="242" y="281" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-1)" font-size="15" font-weight="600">Improve and deploy</text>
    <text x="242" y="300" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-2)" font-size="12">Eval() · cleaned() · Provider</text>
  </g>
  <g>
    <rect x="16" y="346" width="276" height="56" rx="28" fill="var(--vp-c-brand-soft)" stroke="var(--vp-c-brand-1)" stroke-width="2" />
    <text x="154" y="365" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-1)" font-size="15" font-weight="600">Monitor results</text>
    <text x="154" y="384" text-anchor="middle" dominant-baseline="central" fill="var(--vp-c-text-2)" font-size="12">OTLP · online scoring</text>
  </g>
</svg>
</div>

| Stage | `@ai-patterns/*` Primitives | Platform Seam (e.g., Braintrust / OTel) |
| --- | --- | --- |
| **Capture traces** | [`withOtelSpan()` / `withOtelTools()`](/patterns/opentelemetry), `stripped(request.messages)` | OTLP `gen_ai.*` spans + `braintrust.span_attributes` |
| **Find problems** | `toRoseTree()`, `spanResult()`, `spanEnd()`, plain-JSON logs | Logs UI, error/latency filters, user feedback |
| **Build evals** | `parseMessages()`, `forkAtUserTurn()`, `replayAnswer()`, `summarizeTrajectory()` | Datasets (`initDataset()`) promoted from failing logs |
| **Improve and deploy** | `cleaned()`, `runMatrix()`, `Provider` swap, `fallback()` | `Eval()` experiments comparing scores, cost, and cache reads |
| **Monitor results** | Same OTLP spans + `judgeWith()` or deterministic scorers | Online scoring rules & alerts feeding back to **Find problems** |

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

### Tool Cassettes (`recordAnswer`, `replayAnswer`)

`recordModel()` / `replayModel()` freezes the **model** so you can test the harness. When evaluating a **prompt or model change** against a production failure, you need the inverse: freeze the **tool environment** so a new model can run freely without hitting live databases or side-effecting APIs.

Because tool execution enters `@ai-patterns/agent-loop` through a single `Answer` function (`(call, signal) => Promise<ToolResult | null>`), `recordAnswer()` and `replayAnswer()` wrap that seam directly. On replay, `replayAnswer()` matches calls by canonical `(name, input)` in FIFO order and rewrites `result.id` to match the candidate model's `call.id`—allowing a trace recorded on one vendor (for example OpenAI `call_*` IDs) to replay against another vendor (for example Anthropic `toolu_*` IDs):

<<< ./evaluation.test.ts#tool-cassettes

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

### Braintrust `Eval()` Integration

When production traces are exported over OTLP with canonical `stripped(request.messages)` on the root span (see [Braintrust Span Attributes & Replayable Root Payloads](/patterns/opentelemetry#braintrust-span-attributes-replayable-root-payloads)), promoting a failing trace to a Braintrust Dataset produces rows that feed straight into Braintrust's `Eval()` runner:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { Eval, initDataset } from "braintrust";
import {
  collect,
  isText,
  parseMessages,
  textPart,
  type AnyMessage,
  type Part,
  type Reply,
  type Request,
} from "@ai-patterns/conversation";
import { agentLoop, sequential, tool, type Answer } from "@ai-patterns/agent-loop";
import { anthropic, cleaned } from "@ai-patterns/provider-anthropic";
import { createSpans, foldSpan, type SpanForest } from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
// Helpers defined in the sections above (Tool Cassettes & Trajectory Assertions).
import { replayAnswer, summarizeTrajectory, type ToolCassetteEntry } from "./eval-helpers.ts";

const replyText = (reply: Reply<Part>) =>
  reply
    .filter((m) => m.from === "model")
    .flatMap((m) => m.content)
    .filter(isText)
    .map((p) => p.text)
    .join("");

const claude = anthropic(new Anthropic());
const candidateModel = (request: Request<AnyMessage>) =>
  claude({
    ...request,
    messages: cleaned(request.messages),
    settings: { model: "claude-sonnet-5-5", max_tokens: 4096 },
  });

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

Eval("support-agent", {
  data: initDataset("support-agent", { dataset: "prod-regressions" }),
  task: async (input: { messages: unknown; toolCassette?: ToolCassetteEntry[] }) => {
    const messages = parseMessages(input.messages);
    let forest: SpanForest = new Map();
    const spans = createSpans(nodeAmbient(), (ev) => {
      forest = foldSpan(forest, ev);
    });

    // Inject recorded tool outputs when present, or sandboxed eval tools otherwise.
    const dispatch = (answer: Answer) =>
      sequential(spans.answer(input.toolCassette ? replayAnswer(input.toolCassette) : answer));

    const agent = spans.scope(
      "support-agent",
      agentLoop(spans.provider("chat", candidateModel), [lookupPolicy], dispatch),
    );
    const reply = await collect(agent({ messages }));

    return {
      text: replyText(reply),
      trajectory: summarizeTrajectory(forest),
    };
  },
  scores: [
    ({ output }) => ({
      name: "no_tool_errors",
      score: output.trajectory.toolCalls.every((c) => !c.error) ? 1 : 0,
    }),
    ({ output }) => ({
      name: "token_budget",
      score: output.trajectory.inputTokens <= 16_000 ? 1 : 0,
    }),
  ],
});
```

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
