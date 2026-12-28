// Runnable examples embedded in `site/docs/patterns/evaluation.md`.
// Verified by `cd site && npm test` and `cd site && npm run typecheck`.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentLoop,
  agentWith,
  attachTurn,
  parallel,
  sequential,
  tool,
  type Answer,
  type Execute,
  type Session,
} from "@ai-patterns/agent-loop";
import {
  collect,
  isNative,
  isText,
  isToolCall,
  parse,
  parseMessages,
  stripped,
  text,
  textPart,
  totalUsage,
  user,
  type AnyMessage,
  type End,
  type Infer,
  type NativePart,
  type Part,
  type Provider,
  type ReasoningPart,
  type Reply,
  type Takes,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
  type Usage,
} from "@ai-patterns/conversation";
import { cleaned as cleanedForAnthropic } from "@ai-patterns/provider-anthropic";
import {
  askSchema,
  createAskChannel,
  createSpans,
  foldSpan,
  spanEnd,
  spanResult,
  toRoseTree,
  type FormInteraction,
  type RoseNode,
  type SpanForest,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
import { calls, lastAsked, standIn, toldSince, type Model } from "./stand-ins.ts";

// ── 1. Golden Transcripts & Mid-Conversation Replay ─────────────────────────

// #region replay-fixture
/**
 * Slices a conversation history up to and including the `turnIndex`-th user
 * message (0-indexed). Throws if fewer than `turnIndex + 1` user turns exist.
 */
export const forkAtUserTurn = (
  messages: readonly AnyMessage[],
  turnIndex: number,
): AnyMessage[] => {
  let seen = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.from === "user") {
      seen++;
      if (seen === turnIndex) return messages.slice(0, i + 1);
    }
  }
  throw new Error(`Transcript has fewer than ${turnIndex + 1} user turns.`);
};

/**
 * Loads a serialized production transcript, slices to the failing user turn,
 * normalizes vendor-specific blocks with `normalize`, and replays that turn
 * against `candidate`.
 */
export const replayTurn = async (
  rawTranscriptJson: string,
  turnIndex: number,
  candidate: Model,
  normalize: (messages: readonly AnyMessage[]) => readonly AnyMessage[] = stripped,
): Promise<Reply<Part>> => {
  const history = parseMessages(JSON.parse(rawTranscriptJson));
  const prefix = normalize(forkAtUserTurn(history, turnIndex));
  return collect(candidate({ messages: prefix }));
};
// #endregion replay-fixture

// ── 2. Model & Prompt Matrix Runs ───────────────────────────────────────────

// #region matrix-runner
export type EvalCase = {
  readonly id: string;
  readonly messages: readonly AnyMessage[];
  readonly grade: (reply: Reply<Part>, output: string) => boolean | Promise<boolean>;
};

export type EvalCandidate = {
  readonly name: string;
  readonly provider: Model;
};

export type CandidateSummary = {
  readonly name: string;
  readonly cases: number;
  readonly trials: number;
  readonly passRate: number;
  /** Fraction of cases that passed in at least 1 of `trials` runs (capability). */
  readonly passAtK: number;
  /** Fraction of cases that passed in all `trials` runs (`pass^k`, reliability). */
  readonly passAllK: number;
  readonly usage: Required<Usage>;
};

const replyText = (reply: Reply<Part>): string =>
  reply
    .filter((msg) => msg.from === "model")
    .flatMap((msg) => msg.content)
    .filter(isText)
    .map((part) => part.text)
    .join("");

export const runMatrix = async (
  candidates: readonly EvalCandidate[],
  cases: readonly EvalCase[],
  trials = 1,
): Promise<CandidateSummary[]> => {
  const summaries: CandidateSummary[] = [];
  for (const candidate of candidates) {
    let totalPassed = 0;
    let passedAtLeastOnce = 0;
    let passedAllTrials = 0;
    const allReplies: AnyMessage[] = [];

    for (const item of cases) {
      let casePasses = 0;
      for (let t = 0; t < trials; t++) {
        const reply = await collect(candidate.provider({ messages: item.messages }));
        allReplies.push(...reply);
        if (await item.grade(reply, replyText(reply))) {
          casePasses++;
          totalPassed++;
        }
      }
      if (casePasses > 0) passedAtLeastOnce++;
      if (casePasses === trials) passedAllTrials++;
    }

    const totalRuns = cases.length * trials;
    summaries.push({
      name: candidate.name,
      cases: cases.length,
      trials,
      passRate: totalRuns === 0 ? 0 : totalPassed / totalRuns,
      passAtK: cases.length === 0 ? 0 : passedAtLeastOnce / cases.length,
      passAllK: cases.length === 0 ? 0 : passedAllTrials / cases.length,
      usage: totalUsage(allReplies),
    });
  }
  return summaries;
};
// #endregion matrix-runner

// ── 3. Record & Replay Provider (VCR Cassettes) ─────────────────────────────

// #region record-replay
export type CassetteEntry = {
  readonly key: string;
  readonly reply: Reply<Part>;
};

const requestKey = (request: {
  readonly system?: readonly Part[];
  readonly tools?: readonly ToolSpec[];
  readonly messages: readonly AnyMessage[];
}): string =>
  JSON.stringify({
    system: request.system ?? [],
    tools: request.tools?.map((t) => t.name) ?? [],
    messages: stripped(request.messages),
  });

async function* replayReply(reply: Reply<Part>): AsyncIterable<Part | End> {
  for (const message of reply) {
    if (message.from === "tool") {
      for (const result of message.content) yield result;
      continue;
    }
    for (const part of message.content) yield part;
    yield {
      type: "end",
      reason: message.end ?? "stop",
      ...(message.usage ? { usage: message.usage } : {}),
      ...(message.id ? { id: message.id } : {}),
      ...(message.model ? { model: message.model } : {}),
    } satisfies End;
  }
}

/** Records each model turn into a plain-JSON `cassette` array while forwarding chunks live. */
export const recordModel = <
  R extends {
    readonly system?: readonly Part[];
    readonly tools?: readonly ToolSpec[];
    readonly messages: readonly AnyMessage[];
  },
>(
  inner: Takes<R, Part>,
  cassette: CassetteEntry[],
): Takes<R, Part> =>
  async function* (request) {
    const reply = await collect(inner(request));
    cassette.push({ key: requestKey(request), reply });
    yield* replayReply(reply);
  };

/**
 * Replays recorded turns deterministically without network calls.
 * Fails loudly if a prompt or context change alters the serialized request key.
 */
export const replayModel = (cassette: readonly CassetteEntry[]): Model => {
  let cursor = 0;
  return async function* (request) {
    const entry = cassette[cursor++];
    const actualKey = requestKey(request);
    if (!entry) {
      throw new Error(`Cassette exhausted at turn ${cursor} for key ${actualKey}`);
    }
    if (entry.key !== actualKey) {
      throw new Error(
        `Cassette mismatch at turn ${cursor}:\n  expected: ${entry.key}\n  actual:   ${actualKey}`,
      );
    }
    yield* replayReply(entry.reply);
  };
};
// #endregion record-replay

// ── 3b. Tool Cassettes (recordAnswer / replayAnswer) ────────────────────────

// #region tool-cassettes
export type ToolCassetteEntry = {
  readonly key: string;
  readonly result: ToolResult | null;
};

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

const toolCallKey = (call: Pick<ToolCall, "name" | "input">): string =>
  canonicalJson({ name: call.name, input: call.input ?? {} });

/**
 * Records each tool invocation and its `ToolResult` (or `null` for deferred
 * calls) into a plain-JSON `cassette` array while executing `inner` live.
 * Reserves the slot on invocation so concurrent `parallel()` calls with the
 * same `(name, input)` keep invocation order even if they settle out of order.
 */
export const recordAnswer =
  (inner: Answer, cassette: ToolCassetteEntry[]): Answer =>
  async (call, signal) => {
    const entry: { readonly key: string; result: ToolResult | null } = {
      key: toolCallKey(call),
      result: null,
    };
    cassette.push(entry);
    try {
      const result = await inner(call, signal);
      entry.result = result;
      return result;
    } catch (error) {
      const index = cassette.indexOf(entry);
      if (index !== -1) cassette.splice(index, 1);
      throw error;
    }
  };

/**
 * Replays recorded tool outputs deterministically without touching live APIs
 * or databases, while letting a new prompt or model run freely.
 * Matches calls by canonical `(name, input)` in FIFO order and rewrites
 * `result.id` to match the candidate model's `call.id`.
 */
export const replayAnswer = (cassette: readonly ToolCassetteEntry[]): Answer => {
  const queues = new Map<string, (ToolResult | null)[]>();
  for (const entry of cassette) {
    const list = queues.get(entry.key) ?? [];
    list.push(entry.result);
    queues.set(entry.key, list);
  }
  return async (call) => {
    const key = toolCallKey(call);
    const queue = queues.get(key);
    if (!queue || queue.length === 0) {
      throw new Error(`No recorded tool result for ${call.name}(${canonicalJson(call.input ?? {})})`);
    }
    const recorded = queue.shift()!;
    return recorded === null ? null : { ...recorded, id: call.id };
  };
};
// #endregion tool-cassettes

// ── 4. Trajectory & Tool Assertions (@ai-patterns/spans) ────────────────────

// #region trajectory-eval
export type TrajectorySummary = {
  readonly roots: readonly RoseNode[];
  readonly toolCalls: readonly {
    readonly name: string;
    readonly input: unknown;
    readonly status: string;
    readonly error: boolean;
  }[];
  readonly providerTurns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
};

/** Flattens a `SpanForest` into structured trajectory metrics alongside its Rose Tree. */
export const summarizeTrajectory = (forest: SpanForest): TrajectorySummary => {
  const roots = toRoseTree(forest, {
    onCycle: (ids) => {
      throw new Error(`Cycle detected in span forest: ${ids.join(" -> ")}`);
    },
  });
  const toolCalls: TrajectorySummary["toolCalls"][number][] = [];
  let providerTurns = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  const visit = (rose: RoseNode): void => {
    const { node } = rose;
    if (node.kind === "tool") {
      toolCalls.push({
        name: node.name,
        input: node.input,
        status: node.status,
        error: Boolean(spanResult(node)?.error),
      });
    } else if (node.kind === "provider") {
      providerTurns++;
      const usage = spanEnd(node)?.usage;
      if (usage) {
        inputTokens += usage.input;
        outputTokens += usage.output;
      }
    }
    for (const child of rose.children) visit(child);
  };

  for (const root of roots) visit(root);
  return { roots, toolCalls, providerTurns, inputTokens, outputTokens };
};
// #endregion trajectory-eval

// ── 5. LLM-as-a-Judge as a Provider ─────────────────────────────────────────

// #region llm-judge
export const judgeSchema = {
  type: "object",
  properties: {
    pass: { type: "boolean" },
    reason: { type: "string" },
    violatedRules: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["pass", "reason", "violatedRules"],
  additionalProperties: false,
} as const;

export type JudgeVerdict = Infer<typeof judgeSchema>;

/**
 * Wraps any `Provider` (ideally from a different vendor than the agent under test)
 * as a binary rubric grader returning a schema-validated `JudgeVerdict`.
 */
export const judgeWith =
  (judgeModel: Provider<AnyMessage, Part>, rubric: string) =>
  async (input: {
    readonly question: string;
    readonly context?: string;
    readonly answer: string;
  }): Promise<JudgeVerdict> => {
    const prompt = [
      `Question: ${input.question}`,
      ...(input.context ? [`Context:\n${input.context}`] : []),
      `Answer:\n${input.answer}`,
    ].join("\n\n");

    const raw = await text(
      judgeModel({
        system: [
          textPart(
            `Grade the answer strictly against this rubric and respond with JSON only.\n\nRubric:\n${rubric}`,
          ),
        ],
        messages: [user(textPart(prompt))],
        shape: { schema: judgeSchema },
      }),
    );
    return parse(judgeSchema, JSON.parse(raw));
  };
// #endregion llm-judge

// ── 6. Headless Interactive Evals (createAskChannel) ────────────────────────

// #region headless-hitl
const deployDecisionSchema = {
  type: "object",
  properties: {
    approved: { type: "boolean" },
    environment: { enum: ["staging", "production"] },
  },
  required: ["approved", "environment"],
  additionalProperties: false,
} as const;

const runDeployEval = async (
  model: Model,
  policy: (req: { message: string; schema: object }) => {
    approved: boolean;
    environment: "staging" | "production";
  },
) => {
  let forest: SpanForest = new Map();
  const spans = createSpans(nodeAmbient(), (ev) => {
    forest = foldSpan(forest, ev);
  });

  const asked: string[] = [];
  const asks = createAskChannel<FormInteraction>(
    () => spans.currentId(),
    (ev) => {
      if (ev.type !== "ask_open") return;
      asked.push(ev.req.message);
      asks.respond(ev.askId, policy(ev.req));
    },
  );

  const deploy = tool(
    {
      name: "deploy",
      description: "Deploy a service release after operator approval.",
      schema: {
        type: "object",
        properties: { service: { type: "string" } },
        required: ["service"],
      },
    },
    async ({ service }, { signal }) => {
      const decision = await askSchema(
        asks,
        deployDecisionSchema,
        `Approve deploy for ${service}`,
        signal,
      );
      if (!decision.approved) {
        return [textPart(`Deployment of ${service} cancelled by policy.`)];
      }
      return [textPart(`Deployed ${service} to ${decision.environment}.`)];
    },
  );

  const dispatch = (answer: Answer): Execute => sequential(spans.answer(answer));

  const agent = spans.scope(
    "deploy-agent",
    agentLoop(spans.provider("chat", model), [deploy], dispatch),
  );

  const output = await text(
    agent({ messages: [user(textPart("Deploy billing-api."))] }),
  );
  return { output, asked, trajectory: summarizeTrajectory(forest) };
};
// #endregion headless-hitl

// ── Tests ───────────────────────────────────────────────────────────────────

test("forkAtUserTurn + replayTurn normalizes foreign vendor state and replays mid-conversation", async () => {
  // Simulated production transcript originally captured on OpenAI, with a foreign
  // native part, reasoning block, and a non-Anthropic tool_call ID format.
  const reasoning: ReasoningPart = { type: "reasoning", text: "Let me inspect order 42." };
  const foreignNative: NativePart = {
    type: "native",
    provider: "openai",
    value: { encrypted_content: "opaque" },
  };
  const productionTranscript: AnyMessage[] = [
    user(textPart("Check order #42.")),
    {
      from: "model",
      content: [
        reasoning,
        foreignNative,
        calls("call:openai/42", "get_order", { id: "42" }),
      ],
      end: "stop",
    },
    {
      from: "tool",
      content: [{ type: "tool_result", id: "call:openai/42", content: [textPart("status: delayed")] }],
    },
    {
      from: "model",
      content: [textPart("Order #42 is delayed.")],
      end: "stop",
    },
    user(textPart("Issue a refund for #42.")),
    {
      from: "model",
      content: [textPart("Refunded #42 without checking policy.")],
      end: "stop",
    },
  ];

  const rawJson = JSON.stringify(productionTranscript);
  let seenMessages: readonly AnyMessage[] = [];

  const candidate: Model = standIn((messages) => {
    seenMessages = messages;
    return [textPart("Checking refund policy for delayed order #42 first.")];
  });

  // Replay turn index 1 ("Issue a refund for #42.") normalized for Anthropic
  const reply = await replayTurn(rawJson, 1, candidate, cleanedForAnthropic);

  assert.equal(replyText(reply), "Checking refund policy for delayed order #42 first.");
  // Only turns up to the second user message were replayed (the bad model reply was excluded)
  assert.equal(seenMessages.length, 5);
  assert.equal(lastAsked(seenMessages), "Issue a refund for #42.");

  // Foreign OpenAI native part was dropped and invalid Anthropic tool ID was rewritten
  const firstModelParts = seenMessages[1]!.from === "model" ? seenMessages[1]!.content : [];
  assert.equal(firstModelParts.some(isNative), false);
  const rewrittenCall = firstModelParts.find(isToolCall);
  assert.ok(rewrittenCall);
  assert.match(rewrittenCall.id, /^[a-zA-Z0-9_-]+$/);
  const toolMsg = seenMessages[2]!;
  assert.equal(toolMsg.from, "tool");
  assert.equal(toolMsg.content[0]!.id, rewrittenCall.id);
});

test("runMatrix compares reliable vs flaky candidates with passAtK, passAllK, and token usage", async () => {
  const reliable: Model = standIn((messages) => [
    textPart(lastAsked(messages).includes("Peru") ? "Lima" : "Paris"),
  ]);

  let attempts = 0;
  const flaky: Model = standIn(() => {
    attempts++;
    // Succeeds only on the first trial of each case (1 of 3)
    return [textPart(attempts % 3 === 1 ? "Lima" : "Unknown")];
  });

  const cases: EvalCase[] = [
    {
      id: "capital-peru",
      messages: [user(textPart("What is the capital of Peru?"))],
      grade: (_reply, out) => out.includes("Lima"),
    },
  ];

  const results = await runMatrix(
    [
      { name: "reliable", provider: reliable },
      { name: "flaky", provider: flaky },
    ],
    cases,
    3,
  );

  assert.equal(results[0]!.name, "reliable");
  assert.equal(results[0]!.passRate, 1);
  assert.equal(results[0]!.passAtK, 1);
  assert.equal(results[0]!.passAllK, 1);
  assert.equal(results[0]!.usage.input, 30);
  assert.equal(results[0]!.usage.output, 15);

  assert.equal(results[1]!.name, "flaky");
  assert.equal(results[1]!.passAtK, 1); // passed at least once
  assert.equal(results[1]!.passAllK, 0); // failed pass^3 reliability bar
  assert.ok(Math.abs(results[1]!.passRate - 1 / 3) < 1e-9);
});

test("recordModel + replayModel round-trips through JSON and catches prompt drift", async () => {
  let liveCalls = 0;
  const liveModel: Model = standIn((messages) => {
    liveCalls++;
    const seen = toldSince(messages);
    return seen.length === 0
      ? [calls("c1", "lookup", { key: "sla" })]
      : [textPart(`SLA is ${seen[0]}.`)];
  });

  const lookup = tool(
    {
      name: "lookup",
      description: "Look up a policy value.",
      schema: {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
    },
    async ({ key }) => [textPart(key === "sla" ? "99.9%" : "unknown")],
  );

  // Record pass
  const cassette: CassetteEntry[] = [];
  const recordingAgent = agentLoop(recordModel(liveModel, cassette), [lookup]);
  const recordedAnswer = await text(
    recordingAgent({
      system: [textPart("Answer concisely.")],
      messages: [user(textPart("What is our SLA?"))],
    }),
  );
  assert.equal(recordedAnswer, "SLA is 99.9%.");
  assert.equal(liveCalls, 2);
  assert.equal(cassette.length, 2);

  // Persist to JSON and replay with zero live calls
  const loaded = JSON.parse(JSON.stringify(cassette)) as CassetteEntry[];
  const replayingAgent = agentLoop(replayModel(loaded), [lookup]);
  const replayedAnswer = await text(
    replayingAgent({
      system: [textPart("Answer concisely.")],
      messages: [user(textPart("What is our SLA?"))],
    }),
  );
  assert.equal(replayedAnswer, "SLA is 99.9%.");
  assert.equal(liveCalls, 2);

  // Changing the system prompt triggers a loud cassette mismatch
  const driftedAgent = agentLoop(replayModel(loaded), [lookup]);
  await assert.rejects(
    () =>
      text(
        driftedAgent({
          system: [textPart("Answer verbosely.")],
          messages: [user(textPart("What is our SLA?"))],
        }),
      ),
    /Cassette mismatch at turn 1/,
  );
});

// #region trajectory-wiring
const verifySupportTrajectory = async (model: Model) => {
  let forest: SpanForest = new Map();
  const spans = createSpans(nodeAmbient(), (ev) => {
    forest = foldSpan(forest, ev);
  });

  const readDoc = tool(
    {
      name: "read_doc",
      description: "Read an internal document.",
      schema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
    async ({ id }) => {
      if (id === "missing") throw new Error("not found");
      return [textPart("Refund window is 30 days.")];
    },
  );

  const deleteDoc = tool(
    {
      name: "delete_doc",
      description: "Delete a document.",
      schema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
    async () => [textPart("deleted")],
  );

  let live: readonly AnyMessage[] = [];
  const session: Session = {
    messages: () => live,
    set: (next) => {
      live = next;
    },
    commitTurn: (reply, results) => {
      live = attachTurn(live, reply, results);
    },
  };

  const agent = spans.scope(
    "support-agent",
    agentWith(
      spans.provider("chat", model),
      [readDoc, deleteDoc],
      session,
      (answer) => sequential(spans.answer(answer)),
    ),
  );

  const answer = await text(
    agent({ messages: [user(textPart("What is the refund window?"))] }),
  );
  const summary = summarizeTrajectory(forest);

  assert.equal(answer, "Our refund window is 30 days.");
  assert.equal(summary.roots[0]!.node.name, "support-agent");
  assert.equal(summary.providerTurns, 3);
  assert.deepEqual(
    summary.toolCalls.map((c) => c.name),
    ["read_doc", "read_doc"],
  );
  // First tool call failed softly, second succeeded, forbidden tool never called
  assert.equal(summary.toolCalls[0]!.error, true);
  assert.equal(summary.toolCalls[1]!.error, false);
  assert.equal(summary.toolCalls.some((c) => c.name === "delete_doc"), false);
  assert.ok(summary.inputTokens <= 100);
};
// #endregion trajectory-wiring

test("summarizeTrajectory asserts on tool calls, error recovery, and token budget", async () => {
  const model: Model = standIn((messages) => {
    const toolReplies = toldSince(messages);
    if (toolReplies.length === 0) return [calls("c1", "read_doc", { id: "missing" })];
    if (toolReplies.length === 1) return [calls("c2", "read_doc", { id: "refund-policy" })];
    return [textPart("Our refund window is 30 days.")];
  });

  await verifySupportTrajectory(model);
});

test("judgeWith returns schema-validated verdicts from an independent judge Provider", async () => {
  const judgeModel: Provider<AnyMessage, Part> = standIn((messages) => {
    const prompt = lastAsked(messages);
    const grounded = prompt.includes("30 days") && !prompt.includes("60 days");
    const verdict: JudgeVerdict = grounded
      ? { pass: true, reason: "Answer matches the retrieved policy.", violatedRules: [] }
      : {
          pass: false,
          reason: "Answer contradicts the retrieved policy.",
          violatedRules: ["must-match-context"],
        };
    return [textPart(JSON.stringify(verdict))];
  });

  const gradeGroundedness = judgeWith(
    judgeModel,
    "Pass only if every numeric claim in the answer is supported by Context.",
  );

  const good = await gradeGroundedness({
    question: "What is the refund window?",
    context: "Refund window is 30 days.",
    answer: "You can request a refund within 30 days.",
  });
  assert.equal(good.pass, true);
  assert.deepEqual(good.violatedRules, []);

  const hallucinated = await gradeGroundedness({
    question: "What is the refund window?",
    context: "Refund window is 30 days.",
    answer: "You can request a refund within 60 days.",
  });
  assert.equal(hallucinated.pass, false);
  assert.deepEqual(hallucinated.violatedRules, ["must-match-context"]);
});

test("runDeployEval drives AskChannel approvals headlessly in CI for both approve and deny policies", async () => {
  const makeDeployModel = (): Model =>
    standIn((messages) => {
      const results = toldSince(messages);
      return results.length === 0
        ? [calls("d1", "deploy", { service: "billing-api" })]
        : [textPart(results[0]!)];
    });

  const approved = await runDeployEval(makeDeployModel(), () => ({
    approved: true,
    environment: "staging",
  }));
  assert.equal(approved.output, "Deployed billing-api to staging.");
  assert.deepEqual(approved.asked, ["Approve deploy for billing-api"]);
  assert.equal(approved.trajectory.toolCalls.length, 1);

  const denied = await runDeployEval(makeDeployModel(), () => ({
    approved: false,
    environment: "production",
  }));
  assert.equal(denied.output, "Deployment of billing-api cancelled by policy.");
  assert.deepEqual(denied.asked, ["Approve deploy for billing-api"]);
  assert.equal(denied.trajectory.toolCalls.length, 1);
});

test("recordAnswer + replayAnswer freezes tool outputs across model/vendor swaps and catches unrecorded calls", async () => {
  let liveDbHits = 0;
  let attempts = 0;

  const queryOrder = tool(
    {
      name: "query_order",
      description: "Fetch order status from the database.",
      schema: {
        type: "object",
        properties: {
          orderId: { type: "string" },
          region: { type: "string" },
        },
        required: ["orderId", "region"],
      },
    },
    async ({ orderId, region }) => {
      liveDbHits++;
      attempts++;
      if (attempts === 1) throw new Error("transient timeout");
      return [textPart(`order ${orderId} (${region}): shipped`)];
    },
  );

  // Baseline model (OpenAI-style call IDs) records a retry + success against the live tool
  const baselineModel: Model = standIn((messages) => {
    const replies = toldSince(messages);
    if (replies.length === 0) {
      return [calls("call_openai_1", "query_order", { orderId: "42", region: "us" })];
    }
    if (replies.length === 1) {
      return [calls("call_openai_2", "query_order", { orderId: "42", region: "us" })];
    }
    return [textPart(`Baseline: ${replies[1]}`)];
  });

  const cassette: ToolCassetteEntry[] = [];
  const recordingAgent = agentLoop(baselineModel, [queryOrder], (answer) =>
    sequential(recordAnswer(answer, cassette)),
  );
  const baselineOut = await text(
    recordingAgent({ messages: [user(textPart("Check order 42"))] }),
  );
  assert.equal(baselineOut, "Baseline: order 42 (us): shipped");
  assert.equal(liveDbHits, 2);
  assert.equal(cassette.length, 2);
  assert.equal(cassette[0]!.result?.error, true);

  // Candidate model (Anthropic-style call IDs, reversed JSON key order in arguments)
  // replays recorded tool outputs with zero live DB calls
  const loaded = JSON.parse(JSON.stringify(cassette)) as ToolCassetteEntry[];
  const candidateModel: Model = standIn((messages) => {
    const replies = toldSince(messages);
    if (replies.length === 0) {
      return [calls("toolu_claude_a", "query_order", { region: "us", orderId: "42" })];
    }
    if (replies.length === 1) {
      return [calls("toolu_claude_b", "query_order", { region: "us", orderId: "42" })];
    }
    return [textPart(`Candidate: ${replies[1]}`)];
  });

  const replayingAgent = agentLoop(candidateModel, [queryOrder], () =>
    sequential(replayAnswer(loaded)),
  );
  const candidateOut = await text(
    replayingAgent({ messages: [user(textPart("Check order 42"))] }),
  );
  assert.equal(candidateOut, "Candidate: order 42 (us): shipped");
  assert.equal(liveDbHits, 2);

  // Unrecorded arguments fail loudly instead of hitting production
  const unexpectedModel: Model = standIn(() => [
    calls("toolu_claude_x", "query_order", { orderId: "99", region: "eu" }),
  ]);
  const unexpectedAgent = agentLoop(unexpectedModel, [queryOrder], () =>
    sequential(replayAnswer(loaded)),
  );
  await assert.rejects(
    () => text(unexpectedAgent({ messages: [user(textPart("Check order 99"))] })),
    /No recorded tool result for query_order/,
  );

  // Concurrent parallel() calls with identical (name, input) preserve invocation
  // order even when the second call finishes before the first
  let callIndex = 0;
  const nextId = tool(
    {
      name: "next_id",
      description: "Issue the next sequential ticket ID.",
      schema: { type: "object", properties: {} },
    },
    async () => {
      const n = ++callIndex;
      await new Promise((r) => setTimeout(r, n === 1 ? 25 : 5));
      return [textPart(`ticket-${n}`)];
    },
  );

  const parallelModel: Model = standIn((messages) => {
    const replies = toldSince(messages);
    return replies.length === 0
      ? [calls("p1", "next_id", {}), calls("p2", "next_id", {})]
      : [textPart(replies.join(","))];
  });

  const parallelCassette: ToolCassetteEntry[] = [];
  const parallelRecorder = agentLoop(parallelModel, [nextId], (answer) =>
    parallel(recordAnswer(answer, parallelCassette)),
  );
  assert.equal(
    await text(parallelRecorder({ messages: [user(textPart("Two tickets"))] })),
    "ticket-1,ticket-2",
  );

  const parallelReplayer = agentLoop(parallelModel, [nextId], () =>
    parallel(replayAnswer(JSON.parse(JSON.stringify(parallelCassette)) as ToolCassetteEntry[])),
  );
  assert.equal(
    await text(parallelReplayer({ messages: [user(textPart("Two tickets"))] })),
    "ticket-1,ticket-2",
  );
});
