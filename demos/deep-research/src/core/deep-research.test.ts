import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collect,
  isSource,
  isText,
  text,
  textPart,
  user,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
  type ToolCall,
  type Usage,
} from "@ai-patterns/conversation";
import {
  createAskChannel,
  createSpans,
  foldSpan,
  toRoseTree,
  type RoseNode,
  type SpanForest,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
import type {
  CitationAudit,
  DepthClassification,
  ResearchAskMap,
  ResearchSpanDetail,
} from "../shared/protocol.ts";
import { BudgetExceededError } from "./budget.ts";
import { createDeepResearchProvider } from "./deep-research.ts";
import {
  canonicalizeUrl,
  EvidenceLedger,
  streamWithVerifiedCitations,
} from "./evidence.ts";
import type { RoleModelSet } from "./models.ts";
import {
  assertSafePublicUrl,
  createMockSearchEnv,
  extractHtmlContent,
  type MockDocument,
} from "./search.ts";

// ── Test helpers ────────────────────────────────────────────────────────────

function standIn(
  handler: (
    request: Request<AnyMessage>,
    callIndex: number,
  ) => readonly (Part | End)[] | Promise<readonly (Part | End)[]>,
): Provider<AnyMessage, Part> {
  let count = 0;
  return async function* (request) {
    request.signal?.throwIfAborted();
    const chunks = await handler(request, ++count);
    for (const chunk of chunks) {
      request.signal?.throwIfAborted();
      yield chunk;
    }
  };
}

const toolCall = (id: string, name: string, input: unknown): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const endTurn = (usage: Usage = { input: 100, output: 50 }): End => ({
  type: "end",
  reason: "stop",
  usage,
});

function makeRoleModels(overrides: {
  classifier?: Provider<AnyMessage, Part>;
  planner?: Provider<AnyMessage, Part>;
  researcher?: Provider<AnyMessage, Part>;
  synthesizer?: Provider<AnyMessage, Part>;
}): RoleModelSet {
  const noop = standIn(() => [textPart("ok"), endTurn()]);
  return {
    classifier: {
      role: "classifier",
      id: "gemini:gemini-3.8-flash",
      vendor: "gemini",
      model: "gemini-3.8-flash",
      provider: overrides.classifier ?? noop,
      pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
    },
    planner: {
      role: "planner",
      id: "openai:gpt-5.4-mini",
      vendor: "openai",
      model: "gpt-5.4-mini",
      provider: overrides.planner ?? noop,
      pricing: { inputPerMillion: 0.4, outputPerMillion: 1.6 },
    },
    researcher: {
      role: "researcher",
      id: "gemini:gemini-3.8-flash",
      vendor: "gemini",
      model: "gemini-3.8-flash",
      provider: overrides.researcher ?? noop,
      pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
    },
    synthesizer: {
      role: "synthesizer",
      id: "anthropic:claude-opus-5-5",
      vendor: "anthropic",
      model: "claude-opus-5-5",
      provider: overrides.synthesizer ?? noop,
      pricing: { inputPerMillion: 4, outputPerMillion: 20 },
    },
  };
}

const SAMPLE_DOCS: readonly MockDocument[] = [
  {
    url: "https://example.org/sqlite-wal?utm_source=test",
    title: "SQLite WAL Mode Architecture",
    snippet: "WAL mode allows concurrent readers while a single writer appends frames.",
    body: "SQLite Write-Ahead Logging (WAL) allows concurrent readers and one writer. Checkpointing merges WAL frames back into the main database file.",
    keywords: ["sqlite", "wal", "concurrency", "architecture"],
  },
  {
    url: "https://example.com/postgres-mvcc",
    title: "PostgreSQL MVCC Internals",
    snippet: "PostgreSQL uses Multi-Version Concurrency Control with tuple visibility headers.",
    body: "PostgreSQL MVCC keeps old row versions so readers never block writers and writers never block readers. Autovacuum reclaims dead tuples.",
    keywords: ["postgres", "postgresql", "mvcc", "concurrency"],
  },
  {
    url: "https://example.net/benchmarks-2026",
    title: "Embedded vs Client-Server Benchmarks",
    snippet: "Local SQLite reads achieve sub-millisecond p99 latency with zero network hops.",
    body: "Benchmarks show SQLite achieves <0.2ms p99 point lookups locally while PostgreSQL scales to hundreds of concurrent write connections.",
    keywords: ["benchmarks", "latency", "sqlite", "postgres", "follow-up"],
  },
];

function flattenTreeNames(nodes: readonly RoseNode<ResearchSpanDetail>[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    out.push(n.node.name);
    out.push(...flattenTreeNames(n.children));
  }
  return out;
}

// ── Unit Tests: Evidence, Citations, Search Security ────────────────────────

describe("EvidenceLedger & Citation Verification", () => {
  it("canonicalizes URLs, strips tracking params, and deduplicates sources", () => {
    const ledger = new EvidenceLedger();
    const r1 = ledger.registerSource({
      url: "https://example.org/doc?utm_source=x&b=2&a=1#section",
      title: "Short",
      snippet: "Snippet A",
    });
    const r2 = ledger.registerSource({
      url: "https://example.org/doc?a=1&b=2&utm_medium=y",
      title: "A Longer Authoritative Title",
      fetchedFullText: true,
    });

    assert.equal(r1.id, 1);
    assert.equal(r2.id, 1);
    assert.equal(ledger.list().length, 1);
    assert.equal(r2.url, "https://example.org/doc?a=1&b=2");
    assert.equal(r2.title, "A Longer Authoritative Title");
    assert.equal(r2.fetchedFullText, true);
    assert.equal(canonicalizeUrl("https://example.com/"), "https://example.com");
  });

  it("emits canonical SourceParts across split chunks and strips hallucinated citation IDs", async () => {
    const ledger = new EvidenceLedger();
    ledger.registerSource({
      url: "https://example.org/one",
      title: "Source One",
      snippet: "Fact one snippet.",
    });
    ledger.registerSource({
      url: "https://example.org/two",
      title: "Source Two",
      snippet: "Fact two snippet.",
    });

    // Deliberately split `[1, 99]` and `[2]` across streaming deltas.
    async function* fakeSynth(): AsyncIterable<Part | End> {
      yield textPart("SQLite uses WAL [1, ");
      yield textPart("99] and Postgres uses MVCC [");
      yield textPart("2]. Invalid only [42] disappears.");
      yield endTurn();
    }

    let audit: CitationAudit | undefined;
    const emitted: (Part | End)[] = [];
    for await (const c of streamWithVerifiedCitations(fakeSynth(), ledger, (a) => {
      audit = a;
    })) {
      emitted.push(c);
    }

    const combinedText = emitted
      .filter(isText)
      .map((p) => p.text)
      .join("");
    const sources = emitted.filter(isSource);

    assert.equal(
      combinedText,
      "SQLite uses WAL [1] and Postgres uses MVCC [2]. Invalid only  disappears.",
    );
    assert.equal(sources.length, 2);
    assert.equal(sources[0].url, "https://example.org/one");
    assert.equal(sources[0].span, 3); // "[1]"
    assert.equal(sources[1].url, "https://example.org/two");
    assert.deepEqual(audit, {
      verifiedIds: [1, 2],
      droppedIds: [42, 99],
      totalSourceParts: 2,
    });
  });

  it("blocks private/loopback URLs (SSRF) and extracts clean text from HTML", () => {
    assert.throws(() => assertSafePublicUrl("http://127.0.0.1:8080/secret"));
    assert.throws(() => assertSafePublicUrl("http://localhost/admin"));
    assert.throws(() => assertSafePublicUrl("http://169.254.169.254/latest/meta-data"));
    assert.throws(() => assertSafePublicUrl("file:///etc/passwd"));
    assert.equal(
      assertSafePublicUrl("https://example.org/article").hostname,
      "example.org",
    );

    const extracted = extractHtmlContent(`
      <html><head><title>Test &amp; Demo</title><script>alert(1)</script></head>
      <body><nav>Menu</nav><main><h1>Overview</h1><p>Hello &mdash; world.</p></main></body></html>
    `);
    assert.equal(extracted.title, "Test & Demo");
    assert.match(extracted.text, /## Overview/);
    assert.match(extracted.text, /Hello — world\./);
    assert.doesNotMatch(extracted.text, /alert/);
    assert.doesNotMatch(extracted.text, /Menu/);
  });
});

// ── Integration Tests: Depth Router, AskChannel, Parallel Rounds, Budgets ───

describe("Deep Research Provider", () => {
  it("routes simple queries to the `direct` branch via the depth classifier without searching", async () => {
    let forest: SpanForest<ResearchSpanDetail> = new Map();
    const spans = createSpans<ResearchSpanDetail>(nodeAmbient(), (ev) => {
      forest = foldSpan(forest, ev);
    });
    const { searchBackend, pageFetcher, searchQueries } = createMockSearchEnv(SAMPLE_DOCS);

    const models = makeRoleModels({
      classifier: standIn(() => [
        textPart(
          JSON.stringify({
            route: "direct",
            confidence: 0.96,
            rationale: "Timeless arithmetic question.",
            suggestedQuestions: [],
          }),
        ),
        endTurn({ input: 40, output: 20 }),
      ]),
      planner: standIn(() => [
        textPart("2 + 2 = 4."),
        endTurn({ input: 30, output: 10 }),
      ]),
    });

    let seenClass: DepthClassification | undefined;
    const dr = createDeepResearchProvider({
      models,
      search: searchBackend,
      fetcher: pageFetcher,
      spans,
      mode: "auto",
      onClassification: (c) => {
        seenClass = c;
      },
    });

    const answer = await text(dr({ messages: [user(textPart("What is 2 + 2?"))] }));
    assert.equal(answer, "2 + 2 = 4.");
    assert.equal(seenClass?.route, "direct");
    assert.equal(searchQueries.length, 0);

    const names = flattenTreeNames(toRoseTree(forest));
    assert.ok(names.includes("deep-research"));
    assert.ok(names.includes("depth-classifier"));
    assert.ok(names.includes("direct-answer"));
  });

  it("executes full multi-round Deep Research with AskChannel plan edits, parallel workers, gap check, and verified SourceParts", async () => {
    let forest: SpanForest<ResearchSpanDetail> = new Map();
    const spans = createSpans<ResearchSpanDetail>(nodeAmbient(), (ev) => {
      forest = foldSpan(forest, ev);
    });

    const askPrompts: string[] = [];
    const asks = createAskChannel<ResearchAskMap>(
      () => spans.currentId(),
      (ev) => {
        if (ev.type === "ask_open" && ev.kind === "approve_plan") {
          askPrompts.push(ev.req.plan.objective);
          // Simulate user approving AND editing track title + setting maxRounds = 2
          asks.respond(ev.askId, {
            action: "approve",
            plan: {
              ...ev.req.plan,
              maxRounds: 2,
              tracks: ev.req.plan.tracks.map((t, i) =>
                i === 0 ? { ...t, title: `${t.title} (Edited)` } : t,
              ),
            },
          });
        }
      },
    );

    const { searchBackend, pageFetcher, searchQueries, fetchedUrls } =
      createMockSearchEnv(SAMPLE_DOCS);

    const models = makeRoleModels({
      classifier: standIn(() => [
        textPart(
          JSON.stringify({
            route: "deep",
            confidence: 0.94,
            rationale: "Comparative architecture research across multiple databases.",
            suggestedQuestions: ["SQLite WAL", "Postgres MVCC"],
          }),
        ),
        endTurn({ input: 50, output: 30 }),
      ]),
      planner: standIn((req, callIdx) => {
        if (callIdx === 1) {
          return [
            textPart(
              JSON.stringify({
                objective: "Compare SQLite WAL and PostgreSQL MVCC concurrency",
                maxRounds: 2,
                reportOutline: ["Overview", "Concurrency Models", "Benchmarks"],
                tracks: [
                  {
                    id: "t1",
                    title: "SQLite WAL",
                    question: "How does SQLite WAL handle concurrent readers and writers?",
                    searchHints: ["sqlite wal concurrency"],
                  },
                  {
                    id: "t2",
                    title: "Postgres MVCC",
                    question: "How does PostgreSQL MVCC handle concurrency?",
                    searchHints: ["postgres mvcc concurrency"],
                  },
                ],
              }),
            ),
            endTurn({ input: 120, output: 90 }),
          ];
        }
        // Gap check after round 1 -> trigger 1 follow-up track in round 2
        return [
          textPart(
            JSON.stringify({
              sufficient: false,
              rationale: "Need latency benchmark figures to complete section 3.",
              followUpTracks: [
                {
                  id: "t3",
                  title: "Latency Benchmarks",
                  question: "What are p99 latency differences?",
                  searchHints: ["benchmarks latency sqlite postgres"],
                },
              ],
            }),
          ),
          endTurn({ input: 200, output: 60 }),
        ];
      }),
      researcher: standIn((req) => {
        const hasToolMsg = req.messages.some((m) => m.from === "tool");
        const promptText = req.messages
          .filter((m) => m.from === "user")
          .flatMap((m) => m.content)
          .filter(isText)
          .map((p) => p.text)
          .join("\n");

        if (!hasToolMsg) {
          if (promptText.includes("Assigned Track (t1)")) {
            return [
              toolCall("c1", "web_search", { query: "sqlite wal concurrency" }),
              toolCall("c2", "fetch_page", {
                url: "https://example.org/sqlite-wal?utm_source=test",
              }),
              endTurn({ input: 100, output: 40 }),
            ];
          }
          if (promptText.includes("Assigned Track (t2)")) {
            return [
              toolCall("c3", "web_search", { query: "postgres mvcc concurrency" }),
              toolCall("c4", "record_finding", {
                url: "https://example.com/postgres-mvcc",
                title: "PostgreSQL MVCC Internals",
                claim: "Readers never block writers in PostgreSQL MVCC.",
                quote: "readers never block writers and writers never block readers",
              }),
              endTurn({ input: 100, output: 40 }),
            ];
          }
          return [
            toolCall("c5", "web_search", { query: "benchmarks latency sqlite postgres" }),
            toolCall("c6", "record_finding", {
              url: "https://example.net/benchmarks-2026",
              title: "Embedded vs Client-Server Benchmarks",
              claim: "SQLite point lookups achieve sub-0.2ms p99 locally.",
              quote: "SQLite achieves <0.2ms p99 point lookups locally",
            }),
            endTurn({ input: 100, output: 40 }),
          ];
        }
        return [
          textPart("Completed track brief with verified findings."),
          endTurn({ input: 180, output: 45 }),
        ];
      }),
      synthesizer: standIn(() => [
        textPart("# SQLite vs PostgreSQL\n\nSQLite WAL enables concurrent reads [1], "),
        textPart("while PostgreSQL uses MVCC [2]. Benchmarks confirm <0.2ms p99 [3, 999]."),
        endTurn({ input: 400, output: 120 }),
      ]),
    });

    let citationAudit: CitationAudit | undefined;
    const dr = createDeepResearchProvider({
      models,
      search: searchBackend,
      fetcher: pageFetcher,
      spans,
      asks,
      mode: "auto",
      onCitationAudit: (a) => {
        citationAudit = a;
      },
    });

    const turns = await collect(
      dr({
        messages: [user(textPart("Compare SQLite WAL vs PostgreSQL MVCC"))],
      }),
    );

    // 1. Canonical Provider output has only the final synthesized report + verified SourceParts.
    assert.equal(turns.length, 1);
    const modelTurn = turns[0];
    assert.equal(modelTurn.from, "model");
    const sources = modelTurn.content.filter(isSource);
    assert.equal(sources.length, 3);
    assert.deepEqual(citationAudit?.verifiedIds, [1, 2, 3]);
    assert.deepEqual(citationAudit?.droppedIds, [999]);

    const finalText = modelTurn.content
      .filter(isText)
      .map((p) => p.text)
      .join("");
    assert.match(finalText, /\[3\]\./);
    assert.doesNotMatch(finalText, /999/);

    // 2. AskChannel intercepted plan approval and applied user's edit.
    assert.equal(askPrompts.length, 1);
    const tree = toRoseTree(forest);
    const names = flattenTreeNames(tree);
    assert.ok(names.includes("researcher: SQLite WAL (Edited)"));
    assert.ok(names.includes("researcher: Postgres MVCC"));
    assert.ok(names.includes("gap-check (round 1)"));
    assert.ok(names.includes("research-round-2"));
    assert.ok(names.includes("researcher: Latency Benchmarks"));
    assert.ok(names.includes("synthesizer"));

    // 3. Search & fetch tools actually executed across both rounds.
    assert.equal(searchQueries.length, 3);
    assert.equal(fetchedUrls.length, 1);
  });

  it("aborts cleanly when the user cancels plan approval via AskChannel", async () => {
    let forest: SpanForest<ResearchSpanDetail> = new Map();
    const spans = createSpans<ResearchSpanDetail>(nodeAmbient(), (ev) => {
      forest = foldSpan(forest, ev);
    });
    const asks = createAskChannel<ResearchAskMap>(
      () => spans.currentId(),
      (ev) => {
        if (ev.type === "ask_open") {
          asks.respond(ev.askId, { action: "cancel", reason: "Not needed" });
        }
      },
    );
    const { searchBackend, pageFetcher } = createMockSearchEnv(SAMPLE_DOCS);
    const models = makeRoleModels({
      planner: standIn(() => [
        textPart(
          JSON.stringify({
            objective: "Test",
            maxRounds: 1,
            reportOutline: ["Summary"],
            tracks: [
              { id: "t1", title: "Track 1", question: "Q1?", searchHints: ["q1"] },
            ],
          }),
        ),
        endTurn(),
      ]),
    });

    const dr = createDeepResearchProvider({
      models,
      search: searchBackend,
      fetcher: pageFetcher,
      spans,
      asks,
      mode: "deep",
    });

    await assert.rejects(
      () => collect(dr({ messages: [user(textPart("Research topic"))] })),
      /Not needed/,
    );
    const root = toRoseTree(forest)[0];
    assert.equal(root.node.status, "error");
  });

  it("enforces the global call budget circuit breaker across nested workers", async () => {
    let forest: SpanForest<ResearchSpanDetail> = new Map();
    const spans = createSpans<ResearchSpanDetail>(nodeAmbient(), (ev) => {
      forest = foldSpan(forest, ev);
    });
    const { searchBackend, pageFetcher } = createMockSearchEnv(SAMPLE_DOCS);
    const models = makeRoleModels({
      planner: standIn(() => [
        textPart(
          JSON.stringify({
            objective: "Budget test",
            maxRounds: 2,
            reportOutline: ["Summary"],
            tracks: [
              { id: "t1", title: "A", question: "QA?", searchHints: ["a"] },
              { id: "t2", title: "B", question: "QB?", searchHints: ["b"] },
            ],
          }),
        ),
        endTurn({ input: 500, output: 200 }),
      ]),
      researcher: standIn(() => [
        textPart("worker reply"),
        endTurn({ input: 500, output: 200 }),
      ]),
    });

    const dr = createDeepResearchProvider({
      models,
      search: searchBackend,
      fetcher: pageFetcher,
      spans,
      mode: "deep",
      autoApprovePlan: true,
      budget: { maxCalls: 2 }, // Planner takes call 1, first worker takes call 2, second trips budget!
    });

    await assert.rejects(
      () => collect(dr({ messages: [user(textPart("Expensive topic"))] })),
      (err) => err instanceof BudgetExceededError,
    );
    assert.ok(forest.size > 0);
  });
});
