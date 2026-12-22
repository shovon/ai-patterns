// Live HTTP + SSE server for Deep Research Studio (`demos/deep-research`):
// - Exposes a portable Web Fetch handler (`createDeepResearchApp`) for in-process testing
//   or edge runtimes, plus a Node HTTP server wrapper (`createDeepResearchServer`).
// - GET  /api/env                      -> Credential readiness, model catalog, search backends
// - POST /api/runs                     -> Start background Deep Research run, returns { runId }
// - GET  /api/runs/:id/stream          -> Replaying SSE stream of SpanEvents, AskEvents, chunks, evidence
// - POST /api/runs/:id/ask/:askId      -> Respond to AskChannel interactive plan approval
// - POST /api/runs/:id/cancel          -> Abort active run cleanly
// - Static files from dist/            -> Production single-port serving (`npm start`)

import { existsSync, readFileSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isEnd, textPart, user } from "@ai-patterns/conversation";
import {
  createAskChannel,
  createSpans,
  type AskChannel,
} from "@ai-patterns/spans";
import { nodeAmbient } from "@ai-patterns/spans/node";
import { createDeepResearchProvider } from "../core/deep-research.ts";
import {
  createVendorClients,
  inspectEnv,
  resolveRoleModels,
  type EnvLike,
  type RoleModelSet,
} from "../core/models.ts";
import {
  createSafePageFetcher,
  resolveSearchBackend,
  type PageFetcher,
  type SearchBackend,
} from "../core/search.ts";
import type {
  ResearchAskMap,
  ResearchSpanDetail,
  RunEvent,
  RunStatus,
  StartRunRequest,
} from "../shared/protocol.ts";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const demoRoot = resolve(__dirname, "../..");
const repoRoot = resolve(demoRoot, "../..");
const distDir = join(demoRoot, "dist");

const loadEnvFiles = () => {
  for (const envPath of [join(repoRoot, ".env"), join(demoRoot, ".env")]) {
    if (existsSync(envPath)) {
      try {
        process.loadEnvFile(envPath);
      } catch {
        // Ignore malformed lines
      }
    }
  }
};

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
    },
  });

type SseSink = {
  readonly write: (frame: string) => void;
  readonly close: () => void;
};

type RunState = {
  readonly id: string;
  status: RunStatus;
  readonly controller: AbortController;
  readonly asks: AskChannel<ResearchAskMap>;
  readonly events: RunEvent[];
  readonly sinks: Set<SseSink>;
  readonly createdAt: number;
};

export type DeepResearchAppOptions = {
  readonly env?: EnvLike;
  /** Optional overrides for deterministic HTTP/SSE integration tests. */
  readonly resolveRuntime?: (req: StartRunRequest) => {
    readonly models: RoleModelSet;
    readonly search: SearchBackend;
    readonly fetcher: PageFetcher;
  };
};

export type DeepResearchApp = {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly close: () => void;
};

let runSeq = 1;
const makeRunId = () => `dr_${Date.now().toString(36)}_${runSeq++}`;

export function createDeepResearchApp(
  options: DeepResearchAppOptions = {},
): DeepResearchApp {
  const env = options.env ?? process.env;
  const runs = new Map<string, RunState>();
  const MAX_RUNS = 50;

  const pushEvent = (run: RunState, event: RunEvent) => {
    run.events.push(event);
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const sink of run.sinks) {
      sink.write(payload);
    }
  };

  const pruneRuns = () => {
    if (runs.size <= MAX_RUNS) return;
    const oldest = [...runs.values()]
      .filter((r) => r.status !== "running" && r.status !== "awaiting_plan")
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const r of oldest) {
      if (runs.size <= MAX_RUNS) break;
      runs.delete(r.id);
    }
  };

  const startRun = (body: StartRunRequest): string => {
    pruneRuns();
    const id = makeRunId();
    const controller = new AbortController();

    const runtime = options.resolveRuntime
      ? options.resolveRuntime(body)
      : (() => {
          const clients = createVendorClients(env);
          return {
            models: resolveRoleModels(body.roles, env, clients),
            search: resolveSearchBackend(body.searchBackend ?? "auto", env, clients),
            fetcher: createSafePageFetcher(),
          };
        })();

    const runState: RunState = {
      id,
      status: "running",
      controller,
      asks: null as unknown as AskChannel<ResearchAskMap>,
      events: [],
      sinks: new Set(),
      createdAt: Date.now(),
    };

    const spans = createSpans<ResearchSpanDetail>(
      nodeAmbient(),
      (event) => pushEvent(runState, { type: "span", event }),
      (spanId) => asks.cancelBySpan(spanId),
    );

    const asks = createAskChannel<ResearchAskMap>(
      () => spans.currentId(),
      (event) => {
        pushEvent(runState, { type: "ask", event });
        if (event.type === "ask_open") {
          runState.status = "awaiting_plan";
          pushEvent(runState, { type: "run_status", status: "awaiting_plan" });
        } else if (
          event.type === "ask_closed" &&
          !event.cancelled &&
          runState.status === "awaiting_plan"
        ) {
          runState.status = "running";
          pushEvent(runState, { type: "run_status", status: "running" });
        }
      },
    );

    (runState as { asks: AskChannel<ResearchAskMap> }).asks = asks;
    runs.set(id, runState);

    pushEvent(runState, { type: "run_status", status: "running" });

    const provider = createDeepResearchProvider({
      models: runtime.models,
      search: runtime.search,
      fetcher: runtime.fetcher,
      spans,
      asks,
      mode: body.mode ?? "auto",
      maxRounds: body.maxRounds,
      autoApprovePlan: Boolean(body.autoApprovePlan),
      budget: body.budget,
      onClassification: (classification) =>
        pushEvent(runState, { type: "classification", classification }),
      onEvidence: (records) => pushEvent(runState, { type: "evidence", records }),
      onBudget: (budget) => pushEvent(runState, { type: "budget", budget }),
      onCitationAudit: (audit) =>
        pushEvent(runState, { type: "citation_audit", audit }),
    });

    // Detach execution from the POST request so browser refreshes never kill a run.
    void (async () => {
      try {
        for await (const chunk of provider({
          messages: [user(textPart(body.query))],
          signal: controller.signal,
        })) {
          pushEvent(runState, { type: "chunk", chunk });
          if (isEnd(chunk) && chunk.usage) {
            pushEvent(runState, { type: "usage", usage: chunk.usage });
          }
        }
        runState.status = "done";
        pushEvent(runState, { type: "run_status", status: "done" });
      } catch (err) {
        const aborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError");
        runState.status = aborted ? "cancelled" : "error";
        pushEvent(runState, {
          type: "run_status",
          status: runState.status,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        for (const sink of [...runState.sinks]) {
          sink.write("event: done\ndata: {}\n\n");
          sink.close();
        }
        runState.sinks.clear();
      }
    })();

    return id;
  };

  const fetch = async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (method === "GET" && url.pathname === "/api/env") {
        return jsonResponse(200, inspectEnv(env));
      }

      if (method === "POST" && url.pathname === "/api/runs") {
        const body = (await request.json().catch(() => ({}))) as Partial<StartRunRequest>;
        if (!body.query || typeof body.query !== "string" || !body.query.trim()) {
          return jsonResponse(400, { error: "Missing non-empty 'query' field." });
        }
        const runId = startRun({ ...body, query: body.query.trim() });
        return jsonResponse(201, { runId });
      }

      const streamMatch = /^\/api\/runs\/([^/]+)\/stream$/.exec(url.pathname);
      if (method === "GET" && streamMatch) {
        const run = runs.get(streamMatch[1]);
        if (!run) {
          return jsonResponse(404, { error: "Run not found." });
        }

        const encoder = new TextEncoder();
        let activeSink: SseSink | undefined;
        let keepalive: ReturnType<typeof setInterval> | undefined;

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false;
            const write = (frame: string) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(frame));
              } catch {
                closed = true;
              }
            };
            const close = () => {
              if (closed) return;
              closed = true;
              if (keepalive) clearInterval(keepalive);
              if (activeSink) run.sinks.delete(activeSink);
              try {
                controller.close();
              } catch {
                // Already closed
              }
            };

            for (const ev of run.events) {
              write(`data: ${JSON.stringify(ev)}\n\n`);
            }

            if (
              run.status === "done" ||
              run.status === "error" ||
              run.status === "cancelled"
            ) {
              write("event: done\ndata: {}\n\n");
              close();
              return;
            }

            activeSink = { write, close };
            run.sinks.add(activeSink);
            keepalive = setInterval(() => write(": keepalive\n\n"), 15_000);
          },
          cancel() {
            if (keepalive) clearInterval(keepalive);
            if (activeSink) run.sinks.delete(activeSink);
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
          },
        });
      }

      const askMatch = /^\/api\/runs\/([^/]+)\/ask\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && askMatch) {
        const run = runs.get(askMatch[1]);
        if (!run) return jsonResponse(404, { error: "Run not found." });
        const payload = (await request.json()) as ResearchAskMap["approve_plan"]["res"];
        const ok = run.asks.respond(askMatch[2], payload);
        if (!ok) return jsonResponse(409, { error: "Ask already settled or unknown." });
        return jsonResponse(200, { ok: true });
      }

      const cancelMatch = /^\/api\/runs\/([^/]+)\/cancel$/.exec(url.pathname);
      if (method === "POST" && cancelMatch) {
        const run = runs.get(cancelMatch[1]);
        if (!run) return jsonResponse(404, { error: "Run not found." });
        run.asks.cancelAll(new DOMException("Cancelled by user.", "AbortError"));
        run.controller.abort(new DOMException("Cancelled by user.", "AbortError"));
        return jsonResponse(200, { ok: true });
      }

      if (method === "GET" && existsSync(distDir)) {
        const rel = url.pathname === "/" ? "/index.html" : url.pathname;
        const candidate = resolve(distDir, "." + rel);
        const target =
          candidate.startsWith(distDir) &&
          existsSync(candidate) &&
          statSync(candidate).isFile()
            ? candidate
            : join(distDir, "index.html");
        if (existsSync(target)) {
          const mime = MIME_TYPES[extname(target)] ?? "application/octet-stream";
          return new Response(readFileSync(target), {
            status: 200,
            headers: { "content-type": mime },
          });
        }
      }

      return jsonResponse(404, { error: "Not found" });
    } catch (error) {
      return jsonResponse(500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const close = () => {
    for (const run of runs.values()) {
      run.asks.cancelAll();
      run.controller.abort();
      for (const sink of [...run.sinks]) sink.close();
      run.sinks.clear();
    }
  };

  return { fetch, close };
}

export type DeepResearchServerOptions = DeepResearchAppOptions & {
  readonly port?: number;
  readonly host?: string;
};

export type DeepResearchServer = {
  readonly server: http.Server;
  readonly port: number;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly close: () => Promise<void>;
};

const readBodyBuffer = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
};

export function createDeepResearchServer(
  options: DeepResearchServerOptions = {},
): Promise<DeepResearchServer> {
  const app = createDeepResearchApp(options);

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const url = `http://${req.headers.host ?? "127.0.0.1"}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) headers.set(k, v.join(", "));
      else if (v !== undefined) headers.set(k, v);
    }

    const body =
      method === "GET" || method === "HEAD" ? undefined : await readBodyBuffer(req);

    const webRes = await app.fetch(
      new Request(url, {
        method,
        headers,
        ...(body ? { body: new Uint8Array(body) } : {}),
      }),
    );

    const outHeaders: Record<string, string> = {};
    webRes.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res.writeHead(webRes.status, outHeaders);

    if (!webRes.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(webRes.body as never);
    req.on("close", () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  });

  const port = options.port ?? Number(process.env.DEEP_RESEARCH_PORT ?? "4200");
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      resolveServer({
        server,
        port: boundPort,
        fetch: app.fetch,
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            app.close();
            server.close((err) => (err ? rejectClose(err) : resolveClose()));
          }),
      });
    });
  });
}

// Direct entrypoint: `node -C @ai-patterns/source src/server/server.ts`
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvFiles();
  const port = Number(process.env.DEEP_RESEARCH_PORT ?? "4200");
  const host = process.env.DEEP_RESEARCH_HOST ?? "127.0.0.1";
  const srv = await createDeepResearchServer({ port, host });
  console.log(`Deep Research server listening at http://${host}:${srv.port}`);
}
