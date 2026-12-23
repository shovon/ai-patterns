// Plain-JSON protocol types shared across the Deep Research core, CLI, HTTP/SSE server, and React UI.

import type { End, Part, Usage } from "@ai-patterns/conversation";
import type { AskEvent, SpanEvent } from "@ai-patterns/spans";

/** User-selectable routing mode: "auto" uses the depth classifier; others force a branch. */
export type DepthMode = "auto" | "direct" | "quick" | "deep";

/** Concrete execution branch selected by the depth classifier (or manual override). */
export type DepthRoute = "direct" | "quick" | "deep";

/** Output of the depth classifier before execution begins. */
export type DepthClassification = {
  readonly route: DepthRoute;
  readonly confidence: number;
  readonly rationale: string;
  readonly suggestedQuestions: readonly string[];
  readonly forced?: boolean;
};

/** One focused research thread assigned to a parallel worker sub-agent. */
export type ResearchTrack = {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly searchHints: readonly string[];
};

/** Structured research plan generated in Phase 1 and optionally edited by the user via AskChannel. */
export type ResearchPlan = {
  readonly objective: string;
  readonly tracks: readonly ResearchTrack[];
  readonly maxRounds: number;
  readonly reportOutline: readonly string[];
};

/** Interactive AskChannel catalog for Deep Research runs. */
export type ResearchAskMap = {
  approve_plan: {
    readonly req: {
      readonly query: string;
      readonly classification: DepthClassification;
      readonly plan: ResearchPlan;
    };
    readonly res:
      | { readonly action: "approve"; readonly plan: ResearchPlan }
      | { readonly action: "cancel"; readonly reason?: string };
  };
};

/** One claim/excerpt recorded by a researcher sub-agent, anchored to a verified source ID. */
export type EvidenceClaim = {
  readonly claim: string;
  readonly quote: string;
  readonly trackId: string;
  readonly round: number;
};

/** One canonical, deduplicated source in the shared EvidenceLedger. */
export type EvidenceRecord = {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly fetchedAt: number;
  readonly fetchedFullText: boolean;
  readonly domain: string;
  readonly claims: readonly EvidenceClaim[];
};

/** Report of citation grounding after final synthesis. */
export type CitationAudit = {
  readonly verifiedIds: readonly number[];
  readonly droppedIds: readonly number[];
  readonly totalSourceParts: number;
};

/** Structured detail attached to @ai-patterns/spans events via `spans.emit(...)`. */
export type ResearchSpanDetail =
  | {
      readonly kind: "classification";
      readonly classification: DepthClassification;
    }
  | {
      readonly kind: "plan";
      readonly plan: ResearchPlan;
      readonly approved: boolean;
    }
  | {
      readonly kind: "round";
      readonly round: number;
      readonly maxRounds: number;
      readonly trackCount: number;
    }
  | {
      readonly kind: "gap_check";
      readonly round: number;
      readonly sufficient: boolean;
      readonly rationale: string;
      readonly followUpCount: number;
    }
  | {
      readonly kind: "model_meta";
      readonly role: ModelRole;
      readonly vendor: VendorId;
      readonly model: string;
    }
  | {
      readonly kind: "citation_audit";
      readonly audit: CitationAudit;
    }
  | {
      readonly kind: "budget";
      readonly calls: number;
      readonly maxCalls: number;
      readonly totalTokens: number;
      readonly maxTokens: number;
      readonly estimatedCostUsd: number;
      readonly maxCostUsd: number;
    }
  | {
      readonly kind: "note";
      readonly message: string;
    };

export type VendorId = "anthropic" | "openai" | "gemini";

export type ModelRole =
  | "classifier"
  | "planner"
  | "researcher"
  | "synthesizer";

export type ModelOption = {
  readonly id: string;
  readonly vendor: VendorId;
  readonly model: string;
  readonly label: string;
  readonly tier: "fast" | "balanced" | "frontier";
  readonly available: boolean;
  readonly costPerMillion: {
    readonly input: number;
    readonly output: number;
  };
};

export type ModelRoleSelection = Partial<Record<ModelRole, string>>;

export type SearchBackendKind =
  | "auto"
  | "native"
  | "tavily"
  | "exa"
  | "brave";

export type SearchBackendOption = {
  readonly id: Exclude<SearchBackendKind, "auto">;
  readonly label: string;
  readonly available: boolean;
  readonly detail: string;
};

export type BudgetConfig = {
  readonly maxCalls?: number;
  readonly maxTokens?: number;
  readonly maxCostUsd?: number;
};

export type BudgetSnapshot = {
  readonly calls: number;
  readonly maxCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly maxTokens: number;
  readonly estimatedCostUsd: number;
  readonly maxCostUsd: number;
};

export type EnvStatus = {
  readonly vendors: Readonly<Record<VendorId, boolean>>;
  readonly models: readonly ModelOption[];
  readonly defaultRoles: Readonly<Record<ModelRole, string | null>>;
  readonly searchBackends: readonly SearchBackendOption[];
  readonly defaultSearchBackend: Exclude<SearchBackendKind, "auto"> | null;
};

export type StartRunRequest = {
  readonly query: string;
  readonly mode?: DepthMode;
  readonly roles?: ModelRoleSelection;
  readonly searchBackend?: SearchBackendKind;
  readonly maxRounds?: number;
  readonly autoApprovePlan?: boolean;
  readonly budget?: BudgetConfig;
};

export type RunStatus =
  | "running"
  | "awaiting_plan"
  | "done"
  | "error"
  | "cancelled";

/** Live SSE event envelope streamed from `GET /api/runs/:id/stream`. */
export type RunEvent =
  | { readonly type: "run_status"; readonly status: RunStatus; readonly error?: string }
  | { readonly type: "span"; readonly event: SpanEvent<ResearchSpanDetail> }
  | { readonly type: "ask"; readonly event: AskEvent<ResearchAskMap> }
  | { readonly type: "chunk"; readonly chunk: Part | End }
  | { readonly type: "evidence"; readonly records: readonly EvidenceRecord[] }
  | { readonly type: "budget"; readonly budget: BudgetSnapshot }
  | { readonly type: "classification"; readonly classification: DepthClassification }
  | { readonly type: "citation_audit"; readonly audit: CitationAudit }
  | { readonly type: "usage"; readonly usage: Usage };
