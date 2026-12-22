// Vendor-agnostic Deep Research `Provider` built entirely on `@ai-patterns/*`:
// - Depth Router Classifier (`request.shape`) -> `direct` | `quick` | `deep`
// - Multi-vendor model tiering (`classifier`, `planner`, `researcher`, `synthesizer`)
// - Interactive plan approval via `@ai-patterns/spans` `AskChannel`
// - Parallel multi-round researcher sub-agents (`loop` + `answerWith` + `failFastMap`)
// - Shared `EvidenceLedger` + verified canonical `SourcePart` citations on the output stream
// - Global budget circuit breaker + Rose Tree execution spans (`createSpans`)

import {
  collect,
  isEnd,
  isToolCall,
  parse,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
  type Usage,
} from "@ai-patterns/conversation";
import { answerWith, loop, tool } from "@ai-patterns/agent-loop";
import type { AskChannel, SpanScope } from "@ai-patterns/spans";
import type {
  BudgetConfig,
  BudgetSnapshot,
  CitationAudit,
  DepthClassification,
  DepthMode,
  EvidenceRecord,
  ModelRole,
  ResearchAskMap,
  ResearchPlan,
  ResearchSpanDetail,
  ResearchTrack,
} from "../shared/protocol.ts";
import {
  answerFatalAware,
  createGlobalBudget,
  failFastMap,
  type GlobalBudget,
} from "./budget.ts";
import { EvidenceLedger, streamWithVerifiedCitations } from "./evidence.ts";
import type { RoleModelSet } from "./models.ts";
import type { PageFetcher, SearchBackend } from "./search.ts";

// ── Structured-output JSON Schemas (`request.shape`) ────────────────────────

const depthClassifierSchema = {
  type: "object",
  additionalProperties: false,
  required: ["route", "confidence", "rationale", "suggestedQuestions"],
  properties: {
    route: { type: "string", enum: ["direct", "quick", "deep"] },
    confidence: { type: "number" },
    rationale: { type: "string" },
    suggestedQuestions: {
      type: "array",
      items: { type: "string" },
    },
  },
} as const;

const researchTrackSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "question", "searchHints"],
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    question: { type: "string" },
    searchHints: { type: "array", items: { type: "string" } },
  },
} as const;

const researchPlanSchema = {
  type: "object",
  additionalProperties: false,
  required: ["objective", "tracks", "maxRounds", "reportOutline"],
  properties: {
    objective: { type: "string" },
    tracks: { type: "array", items: researchTrackSchema },
    maxRounds: { type: "number" },
    reportOutline: { type: "array", items: { type: "string" } },
  },
} as const;

const gapCheckSchema = {
  type: "object",
  additionalProperties: false,
  required: ["sufficient", "rationale", "followUpTracks"],
  properties: {
    sufficient: { type: "boolean" },
    rationale: { type: "string" },
    followUpTracks: { type: "array", items: researchTrackSchema },
  },
} as const;

// ── Helpers ─────────────────────────────────────────────────────────────────

function extractLatestUserQuery(messages: readonly AnyMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.from === "user") {
      const joined = msg.content
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim();
      if (joined) return joined;
    }
  }
  throw new Error("Deep Research requires at least one user text message.");
}

function parseJsonShape<const S extends object>(schema: S, raw: string) {
  const trimmed = raw.trim();
  // Strip accidental markdown code fences if a model wraps structured JSON.
  const unwrapped = trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
    : trimmed;
  return parse(schema, JSON.parse(unwrapped));
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

// ── Options & Factory ───────────────────────────────────────────────────────

export type DeepResearchOptions = {
  readonly models: RoleModelSet;
  readonly search: SearchBackend;
  readonly fetcher: PageFetcher;
  readonly spans: SpanScope<ResearchSpanDetail>;
  readonly asks?: AskChannel<ResearchAskMap>;
  readonly mode?: DepthMode;
  readonly maxRounds?: number;
  readonly maxTracksPerRound?: number;
  readonly maxWorkerTurns?: number;
  readonly autoApprovePlan?: boolean;
  readonly budget?: BudgetConfig;
  readonly onClassification?: (classification: DepthClassification) => void;
  readonly onEvidence?: (records: readonly EvidenceRecord[]) => void;
  readonly onBudget?: (snapshot: BudgetSnapshot) => void;
  readonly onCitationAudit?: (audit: CitationAudit) => void;
};

/**
 * Builds a complete, composable `@ai-patterns/conversation` `Provider` that performs
 * depth-routed Deep Research across multiple vendors while emitting only canonical
 * `Part | End` chunks (including verified `SourcePart` citations).
 */
export function createDeepResearchProvider(
  options: DeepResearchOptions,
): Provider<AnyMessage, Part> {
  const {
    models,
    search,
    fetcher,
    spans,
    asks,
    mode = "auto",
    maxRounds: maxRoundsOverride,
    maxTracksPerRound = 4,
    maxWorkerTurns = 4,
    autoApprovePlan = false,
  } = options;

  const budget: GlobalBudget = createGlobalBudget(options.budget, (snap) => {
    options.onBudget?.(snap);
  });

  // Wrap each role's leaf model with BOTH the global budget circuit breaker AND spans.provider().
  const roleModel = (role: ModelRole, spanName: string): Provider<AnyMessage, Part> => {
    const entry = models[role];
    const budgeted = budget.wrap(entry.provider, entry.pricing);
    const tagged: Provider<AnyMessage, Part> = async function* (req: Request<AnyMessage>) {
      spans.emit({
        kind: "model_meta",
        role,
        vendor: entry.vendor,
        model: entry.model,
      });
      yield* budgeted(req);
    };
    return spans.provider(spanName, tagged);
  };

  // ── Researcher Sub-Agent Builder ──────────────────────────────────────────

  const runResearcherTrack = async (
    track: ResearchTrack,
    round: number,
    query: string,
    ledger: EvidenceLedger,
    signal?: AbortSignal,
  ): Promise<{ readonly track: ResearchTrack; readonly brief: string }> => {
    const webSearchTool = tool(
      {
        name: "web_search",
        description:
          "Search the web for authoritative sources on a specific query. Automatically registers discovered URLs in the EvidenceLedger with stable numeric IDs.",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: {
            query: { type: "string" },
            max_results: { type: "number" },
          },
        },
      },
      async ({ query: q, max_results }, ctx) => {
        const res = await search.search(q, {
          maxResults: clamp(Math.round(max_results ?? 5), 1, 8),
          signal: ctx.signal ?? signal,
        });
        const lines: string[] = [
          `Search backend: ${res.backend} (${res.hits.length} results)`,
        ];
        if (res.summary) {
          lines.push(`Grounded summary: ${res.summary.slice(0, 900)}`);
        }
        for (const hit of res.hits) {
          const rec = ledger.registerSource({
            url: hit.url,
            title: hit.title,
            snippet: hit.snippet,
          });
          lines.push(
            `[${rec.id}] ${rec.title}\n  URL: ${rec.url}\n  Snippet: ${hit.snippet.slice(0, 320)}`,
          );
        }
        return [textPart(lines.join("\n"))];
      },
    );

    const fetchPageTool = tool(
      {
        name: "fetch_page",
        description:
          "Fetch and read the cleaned text of a specific public web page URL for deeper verification and direct quotes.",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["url"],
          properties: {
            url: { type: "string" },
            max_chars: { type: "number" },
          },
        },
      },
      async ({ url, max_chars }, ctx) => {
        const page = await fetcher.fetchPage(url, {
          maxChars: clamp(Math.round(max_chars ?? 7000), 500, 16_000),
          signal: ctx.signal ?? signal,
        });
        const rec = ledger.registerSource({
          url: page.finalUrl,
          title: page.title,
          snippet: page.text.slice(0, 600),
          fetchedFullText: true,
        });
        return [
          textPart(
            `[${rec.id}] ${page.title} (${page.finalUrl})${page.cached ? " [cached]" : ""}${page.truncated ? " [truncated]" : ""}\n\n${page.text}`,
          ),
        ];
      },
    );

    const recordFindingTool = tool(
      {
        name: "record_finding",
        description:
          "Record a verified, concise factual finding anchored to a source URL (or source_id) in the shared EvidenceLedger.",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["url", "claim", "quote"],
          properties: {
            url: { type: "string" },
            title: { type: "string" },
            claim: { type: "string" },
            quote: { type: "string" },
          },
        },
      },
      async ({ url, title, claim, quote }) => {
        const rec = ledger.addClaim(
          url,
          { claim, quote, trackId: track.id, round },
          { title, snippet: quote },
        );
        return [textPart(`Recorded under source [${rec.id}] (${rec.domain}).`)];
      },
    );

    // Hard turn cap per researcher so a worker is guaranteed to converge even if a model
    // attempts extra tool calls after tools are withheld.
    let workerTurns = 0;
    const baseWorkerModel = roleModel("researcher", `llm:${models.researcher.model}`);
    const boundedWorkerModel: Provider<AnyMessage, Part> = async function* (req) {
      workerTurns += 1;
      const isFinalTurn = workerTurns >= maxWorkerTurns;
      const effectiveReq = isFinalTurn
        ? {
            ...req,
            tools: [],
            messages: [
              ...req.messages,
              user(
                textPart(
                  "Tool budget reached for this track. Do NOT call any more tools. Write your concise 4-8 bullet research brief citing sources by their numeric [id] now.",
                ),
              ),
            ],
          }
        : req;
      for await (const chunk of baseWorkerModel(effectiveReq)) {
        if (isFinalTurn && isToolCall(chunk)) continue;
        yield chunk;
      }
    };

    const workerTools = [webSearchTool, fetchPageTool, recordFindingTool];
    const workerAnswer = spans.answer(answerFatalAware(answerWith(workerTools)));
    const workerAgent = spans.scope(
      `researcher: ${track.title}`,
      loop(boundedWorkerModel, workerAnswer),
    );

    const workerSystem = [
      textPart(
        [
          "You are a focused research worker sub-agent inside a Deep Research pipeline.",
          "Your job is to investigate ONE assigned research track thoroughly using `web_search`, `fetch_page`, and `record_finding`.",
          "Workflow (be fast and disciplined — you have at most 3 tool turns):",
          "1. Turn 1: Run 1-2 targeted `web_search` queries in parallel using the track's question and search hints.",
          "2. Turn 2: Optionally `fetch_page` 1 authoritative primary URL if needed, and call `record_finding` for the 2-4 most important verified facts with concise claims and short quotes.",
          "3. Final turn: Stop calling tools and write a compact 4-8 bullet research brief citing sources by their numeric `[id]`.",
          "Never fabricate URLs, statistics, or citations.",
        ].join("\n"),
      ),
    ];

    const workerPrompt = [
      `Main Research Topic: ${query}`,
      `Assigned Track (${track.id}): ${track.title}`,
      `Specific Question: ${track.question}`,
      track.searchHints.length > 0
        ? `Suggested Search Queries: ${track.searchHints.join(" | ")}`
        : "",
      `Round: ${round}`,
    ]
      .filter(Boolean)
      .join("\n");

    const turns = await collect(
      workerAgent({
        system: workerSystem,
        messages: [user(textPart(workerPrompt))],
        tools: workerTools.map((t) => t.spec),
        signal,
      }),
    );

    const brief = turns
      .filter((m) => m.from === "model")
      .flatMap((m) => m.content)
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n")
      .trim();

    return { track, brief: brief || "(No narrative brief returned.)" };
  };

  // ── Phase 0: Depth Router Classifier ──────────────────────────────────────

  const classifyDepth = async (
    query: string,
    signal?: AbortSignal,
  ): Promise<DepthClassification> => {
    if (mode !== "auto") {
      const forced: DepthClassification = {
        route: mode,
        confidence: 1,
        rationale: `Manually routed to "${mode}" mode.`,
        suggestedQuestions: [query],
        forced: true,
      };
      spans.emit({ kind: "classification", classification: forced });
      options.onClassification?.(forced);
      return forced;
    }

    const classifierScope = spans.scope(
      "depth-classifier",
      roleModel("classifier", `llm:${models.classifier.model}`),
    );

    const raw = await text(
      classifierScope({
        system: [
          textPart(
            [
              "Classify the user's request into the appropriate research depth:",
              '- "direct": Timeless conceptual, math, coding, or simple factual question answerable reliably without web browsing.',
              '- "quick": Needs fresh/current web facts or verification of 1-2 specific items, answerable in a single search pass.',
              '- "deep": Open-ended, comparative, multi-faceted, market/technical/historical investigation requiring multiple parallel research tracks and a structured cited report.',
              "Return strict JSON matching the schema.",
            ].join("\n"),
          ),
        ],
        messages: [user(textPart(query))],
        shape: {
          schema: depthClassifierSchema,
          settings: { openai: { name: "depth_classification", strict: true } },
        },
        signal,
      }),
    );

    const parsed = parseJsonShape(depthClassifierSchema, raw);
    const classification: DepthClassification = {
      route: parsed.route,
      confidence: clamp(parsed.confidence, 0, 1),
      rationale: parsed.rationale,
      suggestedQuestions: parsed.suggestedQuestions.slice(0, 5),
      forced: false,
    };
    spans.emit({ kind: "classification", classification });
    options.onClassification?.(classification);
    return classification;
  };

  // ── Phase 1: Planner ──────────────────────────────────────────────────────

  const createPlan = async (
    query: string,
    classification: DepthClassification,
    signal?: AbortSignal,
  ): Promise<ResearchPlan> => {
    const plannerScope = spans.scope(
      "planner",
      roleModel("planner", `llm:${models.planner.model}`),
    );

    const raw = await text(
      plannerScope({
        system: [
          textPart(
            [
              "You are a senior research director designing a focused Deep Research plan.",
              `Decompose the user's topic into 2 to ${maxTracksPerRound} orthogonal, non-overlapping research tracks that can be investigated in parallel.`,
              "Each track needs a short id (e.g. t1, t2), concise title, concrete research question, and 2-3 crisp search query hints.",
              "Also provide maxRounds (1 to 3) and a clean reportOutline of 3-6 section headings.",
              "Return strict JSON matching the schema.",
            ].join("\n"),
          ),
        ],
        messages: [
          user(
            textPart(
              [
                `Topic: ${query}`,
                classification.suggestedQuestions.length > 0
                  ? `Initial angles: ${classification.suggestedQuestions.join("; ")}`
                  : "",
              ]
                .filter(Boolean)
                .join("\n"),
            ),
          ),
        ],
        shape: {
          schema: researchPlanSchema,
          settings: { openai: { name: "research_plan", strict: true } },
        },
        signal,
      }),
    );

    const parsed = parseJsonShape(researchPlanSchema, raw);
    const tracks = parsed.tracks.slice(0, maxTracksPerRound);
    const plan: ResearchPlan = {
      objective: parsed.objective || query,
      tracks:
        tracks.length > 0
          ? tracks
          : [
              {
                id: "t1",
                title: "Primary Investigation",
                question: query,
                searchHints: [query],
              },
            ],
      maxRounds: clamp(
        Math.round(maxRoundsOverride ?? parsed.maxRounds ?? 2),
        1,
        3,
      ),
      reportOutline:
        parsed.reportOutline.length > 0
          ? parsed.reportOutline
          : ["Executive Summary", "Key Findings", "Analysis & Trade-offs", "Conclusion"],
    };
    spans.emit({ kind: "plan", plan, approved: autoApprovePlan || !asks });
    return plan;
  };

  // ── Phase 2b: Gap Check ───────────────────────────────────────────────────

  const runGapCheck = async (
    query: string,
    plan: ResearchPlan,
    round: number,
    briefs: readonly { readonly track: ResearchTrack; readonly brief: string }[],
    ledger: EvidenceLedger,
    signal?: AbortSignal,
  ) => {
    const gapScope = spans.scope(
      `gap-check (round ${round})`,
      roleModel("planner", `llm:${models.planner.model}`),
    );

    const raw = await text(
      gapScope({
        system: [
          textPart(
            [
              "Review the research findings collected so far against the objective and report outline.",
              "Decide if the evidence is sufficient to write a thorough, well-cited report, OR if 1-2 targeted follow-up tracks are needed to fill critical gaps or resolve contradictions.",
              "Be disciplined: if coverage is already solid, set sufficient: true and followUpTracks: [].",
              "Return strict JSON matching the schema.",
            ].join("\n"),
          ),
        ],
        messages: [
          user(
            textPart(
              [
                `Topic: ${query}`,
                `Objective: ${plan.objective}`,
                `Outline: ${plan.reportOutline.join(" | ")}`,
                "",
                "## Worker Briefs",
                ...briefs.map((b) => `### ${b.track.title}\n${b.brief}`),
                "",
                "## Verified Evidence Ledger",
                ledger.formatForPrompt(30),
              ].join("\n"),
            ),
          ),
        ],
        shape: {
          schema: gapCheckSchema,
          settings: { openai: { name: "gap_check", strict: true } },
        },
        signal,
      }),
    );

    const parsed = parseJsonShape(gapCheckSchema, raw);
    const followUpTracks = parsed.followUpTracks.slice(0, Math.min(2, maxTracksPerRound));
    spans.emit({
      kind: "gap_check",
      round,
      sufficient: parsed.sufficient || followUpTracks.length === 0,
      rationale: parsed.rationale,
      followUpCount: followUpTracks.length,
    });
    return {
      sufficient: parsed.sufficient || followUpTracks.length === 0,
      rationale: parsed.rationale,
      followUpTracks,
    };
  };

  // ── Main Deep Research Provider ───────────────────────────────────────────

  const rootProvider: Provider<AnyMessage, Part> = async function* (request) {
    const { signal } = request;
    signal?.throwIfAborted();

    const query = extractLatestUserQuery(request.messages);
    const ledger = new EvidenceLedger((records) => {
      options.onEvidence?.(records);
    });

    // 1. Classify depth (direct | quick | deep)
    const classification = await classifyDepth(query, signal);

    // ── Branch A: Direct Answer (no browsing) ───────────────────────────────
    if (classification.route === "direct") {
      const directModel = spans.scope(
        "direct-answer",
        roleModel("planner", `llm:${models.planner.model}`),
      );
      for await (const chunk of directModel({
        system: request.system ?? [
          textPart(
            "Answer the user's question clearly, concisely, and accurately in Markdown.",
          ),
        ],
        messages: request.messages,
        signal,
      })) {
        if (isEnd(chunk)) {
          yield {
            ...chunk,
            details: {
              ...chunk.details,
              "deep-research": {
                classification,
                budget: budget.snapshot(),
                sourcesCount: 0,
              },
            },
          } satisfies End;
        } else {
          yield chunk;
        }
      }
      return;
    }

    // ── Branch B: Quick Search + Grounded Answer ────────────────────────────
    if (classification.route === "quick") {
      const quickTrack: ResearchTrack = {
        id: "quick-1",
        title: "Quick Verification",
        question: query,
        searchHints: classification.suggestedQuestions.length > 0
          ? classification.suggestedQuestions.slice(0, 2)
          : [query],
      };

      const { brief } = await runResearcherTrack(quickTrack, 1, query, ledger, signal);

      const quickWriter = spans.scope(
        "quick-synthesizer",
        roleModel("synthesizer", `llm:${models.synthesizer.model}`),
      );

      let audit: CitationAudit | undefined;
      const verifiedStream = streamWithVerifiedCitations(
        quickWriter({
          system: [
            textPart(
              [
                "Write a concise, well-grounded Markdown answer using ONLY the verified sources below.",
                "Cite claims inline using numeric brackets like [1] or [1, 2] matching the Evidence Ledger.",
                "Do NOT invent citation numbers or add a separate raw URL dump unless helpful.",
              ].join("\n"),
            ),
          ],
          messages: [
            user(
              textPart(
                [
                  `Question: ${query}`,
                  "",
                  "## Research Notes",
                  brief,
                  "",
                  "## Verified Evidence Ledger",
                  ledger.formatForPrompt(20),
                ].join("\n"),
              ),
            ),
          ],
          signal,
        }),
        ledger,
        (a) => {
          audit = a;
          spans.emit({ kind: "citation_audit", audit: a });
          options.onCitationAudit?.(a);
        },
      );

      for await (const chunk of verifiedStream) {
        if (isEnd(chunk)) {
          yield attachFinalDetails(chunk, classification, budget.snapshot(), ledger, audit);
        } else {
          yield chunk;
        }
      }
      return;
    }

    // ── Branch C: Full Multi-Phase Deep Research ────────────────────────────

    // Phase 1: Generate Research Plan
    let activePlan = await createPlan(query, classification, signal);

    // Phase 1b: Interactive Plan Approval via @ai-patterns/spans AskChannel
    if (!autoApprovePlan && asks) {
      const approvalResponse = await asks.ask(
        "approve_plan",
        { query, classification, plan: activePlan },
        signal,
      );
      if (approvalResponse.action === "cancel") {
        throw new DOMException(
          approvalResponse.reason || "Research plan cancelled by user.",
          "AbortError",
        );
      }
      activePlan = {
        ...approvalResponse.plan,
        maxRounds: clamp(Math.round(approvalResponse.plan.maxRounds), 1, 3),
        tracks: approvalResponse.plan.tracks.slice(0, maxTracksPerRound),
      };
      spans.emit({ kind: "plan", plan: activePlan, approved: true });
    }

    // Phase 2: Multi-round parallel researcher fan-out + gap-check
    const allBriefs: { readonly track: ResearchTrack; readonly brief: string }[] = [];
    let currentTracks: readonly ResearchTrack[] = activePlan.tracks;

    for (let round = 1; round <= activePlan.maxRounds; round++) {
      signal?.throwIfAborted();
      if (currentTracks.length === 0) break;

      spans.emit({
        kind: "round",
        round,
        maxRounds: activePlan.maxRounds,
        trackCount: currentTracks.length,
      });

      const roundScope = spans.scope(
        `research-round-${round}`,
        async function* () {
          const roundBriefs = await failFastMap(
            currentTracks,
            (track, _idx, branchSignal) =>
              runResearcherTrack(track, round, query, ledger, branchSignal),
            signal,
          );
          allBriefs.push(...roundBriefs);
          // Emit nothing on the canonical stream; progress lives in SpanTree.
          yield* [];
        },
      );

      // Drain the scope generator so its span opens/closes properly around the parallel batch.
      for await (const _ of roundScope(undefined)) {
        // intentionally empty
      }

      if (round < activePlan.maxRounds) {
        const gap = await runGapCheck(
          query,
          activePlan,
          round,
          allBriefs,
          ledger,
          signal,
        );
        if (gap.sufficient) break;
        currentTracks = gap.followUpTracks;
      }
    }

    // Phase 3: Frontier Synthesis with verified SourcePart citations
    const synthesizerScope = spans.scope(
      "synthesizer",
      roleModel("synthesizer", `llm:${models.synthesizer.model}`),
    );

    const synthSystem = [
      textPart(
        [
          "You are an expert research analyst writing the final Deep Research report in clean Markdown.",
          "Requirements:",
          "- Structure the report clearly using headings, concise paragraphs, bullet lists, and Markdown comparison tables where useful.",
          "- Ground every non-trivial factual claim with inline numeric citations like [1] or [1, 3] corresponding ONLY to IDs in the Verified Evidence Ledger.",
          "- Never cite an ID that is not in the Evidence Ledger. If evidence is conflicting or incomplete, explicitly note the disagreement or limitation.",
          "- Do not include a raw References footer list (the UI/client renders verified citations directly from SourcePart metadata).",
        ].join("\n"),
      ),
    ];

    const synthPrompt = [
      `# Research Request\n${query}`,
      `\n# Approved Objective\n${activePlan.objective}`,
      `\n# Target Outline\n${activePlan.reportOutline.map((h, i) => `${i + 1}. ${h}`).join("\n")}`,
      `\n# Parallel Researcher Briefs\n${allBriefs.map((b) => `## ${b.track.title} (${b.track.id})\n${b.brief}`).join("\n\n")}`,
      `\n# Verified Evidence Ledger\n${ledger.formatForPrompt(45)}`,
    ].join("\n");

    let audit: CitationAudit | undefined;
    const verifiedStream = streamWithVerifiedCitations(
      synthesizerScope({
        system: synthSystem,
        messages: [user(textPart(synthPrompt))],
        signal,
      }),
      ledger,
      (a) => {
        audit = a;
        spans.emit({ kind: "citation_audit", audit: a });
        options.onCitationAudit?.(a);
      },
    );

    for await (const chunk of verifiedStream) {
      if (isEnd(chunk)) {
        yield attachFinalDetails(chunk, classification, budget.snapshot(), ledger, audit);
      } else {
        yield chunk;
      }
    }
  };

  return spans.scope("deep-research", rootProvider);
}

function attachFinalDetails(
  end: End,
  classification: DepthClassification,
  budget: BudgetSnapshot,
  ledger: EvidenceLedger,
  audit?: CitationAudit,
): End {
  const aggregateUsage: Usage | undefined =
    budget.totalTokens > 0
      ? {
          input: budget.inputTokens,
          output: budget.outputTokens,
        }
      : end.usage;

  return {
    ...end,
    ...(aggregateUsage ? { usage: aggregateUsage } : {}),
    details: {
      ...end.details,
      "deep-research": {
        classification,
        budget,
        sourcesCount: ledger.list().length,
        ...(audit ? { citationAudit: audit } : {}),
      },
    },
  };
}
