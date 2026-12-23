import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isSource,
  textPart,
  type AnyMessage,
  type End,
  type Part,
  type Provider,
  type Request,
  type ToolCall,
} from "@ai-patterns/conversation";
import type { RoleModelSet } from "../core/models.ts";
import { createMockSearchEnv } from "../core/search.ts";
import type { RunEvent } from "../shared/protocol.ts";
import { createDeepResearchApp } from "./server.ts";

function standIn(
  fn: (req: Request<AnyMessage>) => readonly (Part | End)[],
): Provider<AnyMessage, Part> {
  return async function* (req) {
    req.signal?.throwIfAborted();
    for (const chunk of fn(req)) yield chunk;
  };
}

const toolCall = (id: string, name: string, input: unknown): ToolCall => ({
  type: "tool_call",
  id,
  name,
  input,
});

const endTurn: End = { type: "end", reason: "stop", usage: { input: 50, output: 25 } };

describe("Deep Research HTTP/SSE App", () => {
  it("streams SpanEvents, pauses on AskChannel plan approval, resumes via POST /ask, and emits verified SourceParts", async () => {
    const mockSearch = createMockSearchEnv([
      {
        url: "https://example.org/wasm-gc",
        title: "WebAssembly GC Spec",
        snippet: "WasmGC adds managed structs and arrays to WebAssembly.",
        body: "WebAssembly GC enables managed languages like Kotlin and Dart to compile cleanly to Wasm.",
        keywords: ["wasm", "gc", "webassembly"],
      },
    ]);

    const models: RoleModelSet = {
      classifier: {
        role: "classifier",
        id: "gemini:gemini-3.8-flash",
        vendor: "gemini",
        model: "gemini-3.8-flash",
        pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
        provider: standIn(() => [
          textPart(
            JSON.stringify({
              route: "deep",
              confidence: 0.95,
              rationale: "Technical deep dive.",
              suggestedQuestions: ["WasmGC status"],
            }),
          ),
          endTurn,
        ]),
      },
      planner: {
        role: "planner",
        id: "openai:gpt-5.4-mini",
        vendor: "openai",
        model: "gpt-5.4-mini",
        pricing: { inputPerMillion: 0.4, outputPerMillion: 1.6 },
        provider: standIn(() => [
          textPart(
            JSON.stringify({
              objective: "Investigate WasmGC adoption",
              maxRounds: 1,
              reportOutline: ["Summary", "Adoption"],
              tracks: [
                {
                  id: "t1",
                  title: "WasmGC Spec",
                  question: "What does WasmGC add?",
                  searchHints: ["wasm gc"],
                },
              ],
            }),
          ),
          endTurn,
        ]),
      },
      researcher: {
        role: "researcher",
        id: "gemini:gemini-3.8-flash",
        vendor: "gemini",
        model: "gemini-3.8-flash",
        pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
        provider: standIn((req) => {
          if (!req.messages.some((m) => m.from === "tool")) {
            return [toolCall("c1", "web_search", { query: "wasm gc" }), endTurn];
          }
          return [textPart("WasmGC adds managed structs and arrays [1]."), endTurn];
        }),
      },
      synthesizer: {
        role: "synthesizer",
        id: "anthropic:claude-opus-5-5",
        vendor: "anthropic",
        model: "claude-opus-5-5",
        pricing: { inputPerMillion: 4, outputPerMillion: 20 },
        provider: standIn(() => [
          textPart("# WasmGC\n\nWasmGC adds managed structs [1]."),
          endTurn,
        ]),
      },
    };

    const app = createDeepResearchApp({
      env: {},
      resolveRuntime: () => ({
        models,
        search: mockSearch.searchBackend,
        fetcher: mockSearch.pageFetcher,
      }),
    });

    try {
      const baseUrl = "http://deep-research.local";

      // 1. Check /api/env
      const envRes = await app.fetch(new Request(`${baseUrl}/api/env`));
      assert.equal(envRes.status, 200);

      // 2. Start run
      const startRes = await app.fetch(
        new Request(`${baseUrl}/api/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "How is WasmGC adopted?" }),
        }),
      );
      assert.equal(startRes.status, 201);
      const { runId } = (await startRes.json()) as { runId: string };

      // 3. Consume SSE stream, automatically answering the AskChannel approval prompt over HTTP!
      const sseRes = await app.fetch(
        new Request(`${baseUrl}/api/runs/${runId}/stream`),
      );
      assert.equal(sseRes.status, 200);
      assert.ok(sseRes.body);

      const events: RunEvent[] = [];
      let approvedOverHttp = false;
      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      for (;;) {
        const step = await reader.read();
        if (step.done) break;
        buf += decoder.decode(step.value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() ?? "";
        for (const frame of frames) {
          const dataLine = frame
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const raw = dataLine.slice(6);
          if (raw === "{}") continue;
          const ev = JSON.parse(raw) as RunEvent;
          events.push(ev);

          if (ev.type === "ask" && ev.event.type === "ask_open" && !approvedOverHttp) {
            approvedOverHttp = true;
            const askRes = await app.fetch(
              new Request(`${baseUrl}/api/runs/${runId}/ask/${ev.event.askId}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  action: "approve",
                  plan: ev.event.req.plan,
                }),
              }),
            );
            assert.equal(askRes.status, 200);
          }
        }
      }

      assert.equal(approvedOverHttp, true);
      assert.ok(
        events.some(
          (e) =>
            e.type === "chunk" &&
            isSource(e.chunk) &&
            e.chunk.url === "https://example.org/wasm-gc",
        ),
      );
      assert.ok(
        events.some((e) => e.type === "run_status" && e.status === "done"),
      );
    } finally {
      app.close();
    }
  });
});
