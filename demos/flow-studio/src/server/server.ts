// Live multi-session HTTP server for ai-patterns Flow Studio:
// - POST /s/:sessionId/v1/messages -> Live @ai-patterns/endpoint-anthropic handler
//                                     exclusively for that browser's workflow
// - POST /v1/messages              -> Uses x-api-key session if matched, else "default"
// - GET/POST /api/graph?s=:id      -> Read or hot-reload that session's FlowGraph
// - GET /api/events?s=:id          -> SSE stream of live trace events for that session
// - GET /api/presets               -> Available hackathon presets
// - GET /api/env                   -> Boolean credential readiness (never exposes secrets)
// - Static files from dist/ (when built for single-port `npm start`)

import { existsSync, readFileSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SpanEvent } from "@ai-patterns/spans";
import {
  PRESETS,
  type EnvStatus,
  type FlowGraph,
  type TraceEvent,
} from "../shared/graph.ts";
import {
  compileGraph,
  type CompiledFlow,
  type CompileOptions,
  type SpanMetaDetail,
} from "./compiler.ts";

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
        // Ignore malformed or unreadable .env lines
      }
    }
  }
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/i;
const MAX_SESSIONS = 200;

const sanitizeSessionId = (raw: string | null | undefined): string => {
  if (!raw) return "default";
  const trimmed = raw.trim();
  return SESSION_ID_RE.test(trimmed) ? trimmed : "default";
};

const parseScopedPath = (
  pathname: string,
): { sessionId?: string; subPath: string } => {
  const match = /^\/s\/([a-z0-9][a-z0-9_-]{1,31})(\/.*)?$/i.exec(pathname);
  if (!match) return { subPath: pathname };
  return {
    sessionId: match[1],
    subPath: match[2] || "/",
  };
};

const readBodyBuffer = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
};

const setCorsHeaders = (res: ServerResponse) => {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "content-type, x-api-key, anthropic-version, anthropic-beta, authorization",
  );
};

const sendJson = (res: ServerResponse, status: number, payload: unknown) => {
  setCorsHeaders(res);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
};

type SessionWorkspace = {
  readonly id: string;
  graph: FlowGraph;
  compiled: CompiledFlow;
  readonly sseClients: Set<ServerResponse>;
  readonly recentEvents: TraceEvent[];
  readonly recentSpans: SpanEvent<SpanMetaDetail>[];
  lastAccessedAt: number;
};

export type StudioServer = {
  readonly server: http.Server;
  readonly port: number;
  readonly getGraph: (sessionId?: string) => FlowGraph;
  readonly setGraph: (next: FlowGraph, sessionId?: string) => CompiledFlow;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly close: () => Promise<void>;
};

export function createStudioServer(options: {
  port?: number;
  initialGraph?: FlowGraph;
  env?: Readonly<Record<string, string | undefined>>;
  providerOverrides?: CompileOptions["providerOverrides"];
} = {}): StudioServer {
  const env = options.env ?? process.env;
  const port = options.port ?? Number(env.FLOW_STUDIO_PORT ?? 4100);
  const templateGraph: FlowGraph = structuredClone(
    options.initialGraph ?? PRESETS[0].graph,
  );

  const compileOpts: CompileOptions = {
    env,
    ...(options.providerOverrides
      ? { providerOverrides: options.providerOverrides }
      : {}),
  };

  const sessions = new Map<string, SessionWorkspace>();

  const broadcastToSession = (session: SessionWorkspace, ev: TraceEvent) => {
    session.recentEvents.push(ev);
    if (session.recentEvents.length > 150) session.recentEvents.shift();
    const frame = `event: trace\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const client of session.sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      } else {
        session.sseClients.delete(client);
      }
    }
  };

  const broadcastSpanToSession = (
    session: SessionWorkspace,
    ev: SpanEvent<SpanMetaDetail>,
  ) => {
    // Keep SSE payloads lightweight by keeping all structural/lifecycle events
    // plus terminal End & ToolResult chunks (avoiding flooding 1000s of tiny text deltas).
    const compact: SpanEvent<SpanMetaDetail> | undefined =
      ev.type === "span_chunk" &&
      ev.chunk.type !== "end" &&
      ev.chunk.type !== "tool_result" &&
      ev.chunk.type !== "tool_call"
        ? undefined
        : ev;
    if (!compact) return;

    session.recentSpans.push(compact);
    if (session.recentSpans.length > 400) session.recentSpans.shift();
    const frame = `event: span\ndata: ${JSON.stringify(compact)}\n\n`;
    for (const client of session.sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      } else {
        session.sseClients.delete(client);
      }
    }
  };

  const evictOldestIfNeeded = () => {
    if (sessions.size < MAX_SESSIONS) return;
    let oldestKey: string | undefined;
    let oldestTime = Infinity;
    for (const [id, ws] of sessions.entries()) {
      if (id === "default" || ws.sseClients.size > 0) continue;
      if (ws.lastAccessedAt < oldestTime) {
        oldestTime = ws.lastAccessedAt;
        oldestKey = id;
      }
    }
    if (oldestKey) sessions.delete(oldestKey);
  };

  const getOrCreateSession = (rawId?: string): SessionWorkspace => {
    const id = sanitizeSessionId(rawId);
    const existing = sessions.get(id);
    if (existing) {
      existing.lastAccessedAt = Date.now();
      return existing;
    }
    evictOldestIfNeeded();
    const initial = structuredClone(templateGraph);
    const ws: SessionWorkspace = {
      id,
      graph: initial,
      compiled: undefined as unknown as CompiledFlow,
      sseClients: new Set(),
      recentEvents: [],
      recentSpans: [],
      lastAccessedAt: Date.now(),
    };
    ws.compiled = compileGraph(
      ws.graph,
      (ev) => broadcastToSession(ws, ev),
      { ...compileOpts, onSpan: (ev) => broadcastSpanToSession(ws, ev) },
    );
    sessions.set(id, ws);
    return ws;
  };

  // Pre-create default session
  getOrCreateSession("default");

  const setGraph = (next: FlowGraph, sessionId?: string): CompiledFlow => {
    const ws = getOrCreateSession(sessionId);
    ws.graph = next;
    ws.compiled = compileGraph(
      ws.graph,
      (ev) => broadcastToSession(ws, ev),
      { ...compileOpts, onSpan: (ev) => broadcastSpanToSession(ws, ev) },
    );
    const frame = `event: graph\ndata: ${JSON.stringify({ sessionId: ws.id, graph: ws.graph, status: ws.compiled.status })}\n\n`;
    for (const client of ws.sseClients) {
      if (!client.writableEnded) client.write(frame);
    }
    return ws.compiled;
  };

  const getEnvStatus = (): EnvStatus => {
    const useVertex = env.GOOGLE_GENAI_USE_VERTEXAI === "true";
    const hasGeminiKey = Boolean(env.GEMINI_API_KEY);
    return {
      anthropic: Boolean(env.ANTHROPIC_API_KEY),
      openai: Boolean(env.OPENAI_API_KEY),
      gemini: useVertex || hasGeminiKey,
      ...(useVertex
        ? { geminiMode: "vertex" as const }
        : hasGeminiKey
          ? { geminiMode: "apikey" as const }
          : {}),
      port,
    };
  };

  // Resolve which session handles a /v1/messages call:
  // 1) Explicit /s/:sessionId/v1/messages path segment (exclusive per-user URL)
  // 2) Optional x-api-key header matching an active session id
  // 3) Fallback to "default"
  const resolveMessagesSession = (
    pathSessionId: string | undefined,
    apiKeyHeader: string | undefined,
  ): SessionWorkspace => {
    if (pathSessionId) return getOrCreateSession(pathSessionId);
    if (apiKeyHeader && sessions.has(apiKeyHeader.trim())) {
      return getOrCreateSession(apiKeyHeader.trim());
    }
    return getOrCreateSession("default");
  };

  const handleAnthropicMessages = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathSessionId?: string,
  ) => {
    setCorsHeaders(res);
    const rawApiKey =
      typeof req.headers["x-api-key"] === "string"
        ? req.headers["x-api-key"]
        : undefined;
    const ws = resolveMessagesSession(pathSessionId, rawApiKey);

    if (!ws.compiled.handler || !ws.compiled.status.ok) {
      sendJson(res, 503, {
        type: "error",
        error: {
          type: "api_error",
          message:
            ws.compiled.status.errors.join(" ") ||
            `Flow Studio session "${ws.id}" graph is not valid.`,
        },
      });
      return;
    }

    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });

    const body = await readBodyBuffer(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }

    const host = req.headers.host ?? `localhost:${port}`;
    const webRequest = new Request(`http://${host}/v1/messages`, {
      method: req.method ?? "POST",
      headers,
      body: new Uint8Array(body),
      signal: ac.signal,
    });

    const webResponse = await ws.compiled.handler(webRequest);

    const outHeaders: Record<string, string> = {};
    webResponse.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    res.writeHead(webResponse.status, outHeaders);

    if (!webResponse.body) {
      res.end();
      return;
    }

    const reader = webResponse.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(value);
        }
      }
    } catch {
      // Client disconnected mid-stream
    } finally {
      reader.releaseLock();
      if (!res.writableEnded) res.end();
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = url.pathname;
    const scoped = parseScopedPath(pathname);

    if (req.method === "OPTIONS") {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // ── Anthropic Messages API Endpoint (/v1/messages OR /s/:id/v1/messages) ─
    if (scoped.subPath === "/v1/messages" || scoped.subPath === "/v1/messages/") {
      if (req.method !== "POST") {
        sendJson(res, 405, {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "Use POST /v1/messages with an Anthropic Messages JSON body.",
          },
        });
        return;
      }
      await handleAnthropicMessages(req, res, scoped.sessionId);
      return;
    }

    // Support Anthropic SDK / Claude Code token counting on both scoped and bare paths
    if (scoped.subPath === "/v1/messages/count_tokens" && req.method === "POST") {
      const buf = await readBodyBuffer(req);
      sendJson(res, 200, { input_tokens: Math.max(1, Math.ceil(buf.length / 4)) });
      return;
    }

    // ── Flow Studio Management API (scoped by ?s=<sessionId>) ───────────────
    const sessionParam = url.searchParams.get("s") ?? scoped.sessionId;

    if (pathname === "/api/graph" && req.method === "GET") {
      const ws = getOrCreateSession(sessionParam);
      sendJson(res, 200, {
        sessionId: ws.id,
        graph: ws.graph,
        status: ws.compiled.status,
      });
      return;
    }

    if (pathname === "/api/graph" && req.method === "POST") {
      try {
        const raw = JSON.parse((await readBodyBuffer(req)).toString("utf8")) as FlowGraph;
        if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
          sendJson(res, 400, { error: "Invalid graph payload: expected { nodes, edges }" });
          return;
        }
        const nextCompiled = setGraph(raw, sessionParam);
        const ws = getOrCreateSession(sessionParam);
        sendJson(res, 200, {
          sessionId: ws.id,
          graph: ws.graph,
          status: nextCompiled.status,
        });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "Failed to parse graph JSON",
        });
      }
      return;
    }

    if (pathname === "/api/presets" && req.method === "GET") {
      sendJson(res, 200, { presets: PRESETS });
      return;
    }

    if (pathname === "/api/env" && req.method === "GET") {
      sendJson(res, 200, getEnvStatus());
      return;
    }

    if (pathname === "/api/events" && req.method === "GET") {
      const ws = getOrCreateSession(sessionParam);
      setCorsHeaders(res);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(
        `event: init\ndata: ${JSON.stringify({ sessionId: ws.id, recentEvents: ws.recentEvents.slice(-40), recentSpans: ws.recentSpans, status: ws.compiled.status })}\n\n`,
      );
      ws.sseClients.add(res);
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(": keepalive\n\n");
      }, 20_000);
      req.on("close", () => {
        clearInterval(heartbeat);
        ws.sseClients.delete(res);
      });
      return;
    }

    // ── Static Frontend (production `npm start`) ────────────────────────────
    if (existsSync(distDir)) {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const candidate = resolve(distDir, rel);
      if (candidate.startsWith(distDir) && existsSync(candidate) && statSync(candidate).isFile()) {
        const ext = extname(candidate);
        res.writeHead(200, {
          "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
        });
        res.end(readFileSync(candidate));
        return;
      }
      const indexFile = join(distDir, "index.html");
      if (existsSync(indexFile)) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(indexFile));
        return;
      }
    }

    sendJson(res, 404, {
      error: "Not found. Try POST /s/<sessionId>/v1/messages or start the Vite UI with `npm run dev`.",
    });
  });

  // Web Standard Fetch dispatcher used by unit tests
  const dispatchFetch = async (webRequest: Request): Promise<Response> => {
    const url = new URL(webRequest.url);
    const pathname = url.pathname;
    const scoped = parseScopedPath(pathname);
    const sessionParam = url.searchParams.get("s") ?? scoped.sessionId;
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers":
        "content-type, x-api-key, anthropic-version, anthropic-beta, authorization",
    };

    if (webRequest.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (scoped.subPath === "/v1/messages" || scoped.subPath === "/v1/messages/") {
      if (webRequest.method !== "POST") {
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "Use POST /v1/messages with an Anthropic Messages JSON body.",
            },
          }),
          { status: 405, headers: { ...cors, "content-type": "application/json" } },
        );
      }
      const ws = resolveMessagesSession(
        scoped.sessionId,
        webRequest.headers.get("x-api-key") ?? undefined,
      );
      if (!ws.compiled.handler || !ws.compiled.status.ok) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "api_error",
              message:
                ws.compiled.status.errors.join(" ") ||
                `Flow Studio session "${ws.id}" graph is not valid.`,
            },
          }),
          { status: 503, headers: { ...cors, "content-type": "application/json" } },
        );
      }
      const res = await ws.compiled.handler(webRequest);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }

    if (scoped.subPath === "/v1/messages/count_tokens" && webRequest.method === "POST") {
      const txt = await webRequest.text();
      return new Response(
        JSON.stringify({ input_tokens: Math.max(1, Math.ceil(txt.length / 4)) }),
        { status: 200, headers: { ...cors, "content-type": "application/json" } },
      );
    }

    if (pathname === "/api/graph" && webRequest.method === "GET") {
      const ws = getOrCreateSession(sessionParam);
      return new Response(
        JSON.stringify({
          sessionId: ws.id,
          graph: ws.graph,
          status: ws.compiled.status,
        }),
        { status: 200, headers: { ...cors, "content-type": "application/json" } },
      );
    }

    if (pathname === "/api/graph" && webRequest.method === "POST") {
      const raw = (await webRequest.json()) as FlowGraph;
      if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
        return new Response(
          JSON.stringify({ error: "Invalid graph payload: expected { nodes, edges }" }),
          { status: 400, headers: { ...cors, "content-type": "application/json" } },
        );
      }
      const nextCompiled = setGraph(raw, sessionParam);
      const ws = getOrCreateSession(sessionParam);
      return new Response(
        JSON.stringify({
          sessionId: ws.id,
          graph: ws.graph,
          status: nextCompiled.status,
        }),
        { status: 200, headers: { ...cors, "content-type": "application/json" } },
      );
    }

    if (pathname === "/api/presets" && webRequest.method === "GET") {
      return new Response(JSON.stringify({ presets: PRESETS }), {
        status: 200,
        headers: { ...cors, "content-type": "application/json" },
      });
    }

    if (pathname === "/api/env" && webRequest.method === "GET") {
      return new Response(JSON.stringify(getEnvStatus()), {
        status: 200,
        headers: { ...cors, "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { ...cors, "content-type": "application/json" },
    });
  };

  return {
    server,
    port,
    getGraph: (sessionId?: string) => getOrCreateSession(sessionId).graph,
    setGraph,
    fetch: dispatchFetch,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        for (const ws of sessions.values()) {
          for (const client of ws.sseClients) client.end();
          ws.sseClients.clear();
        }
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}

// Run standalone when invoked directly
const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  loadEnvFiles();
  const host = process.env.FLOW_STUDIO_HOST ?? "0.0.0.0";
  const studio = createStudioServer();
  studio.server.listen(studio.port, host, () => {
    const localBase = `http://localhost:${studio.port}`;
    const lanIps = Object.values(os.networkInterfaces())
      .flatMap((ifaces) => ifaces ?? [])
      .filter((iface) => iface.family === "IPv4" && !iface.internal)
      .map((iface) => iface.address);

    console.log("");
    console.log(`  ai-patterns Flow Studio server is live (listening on ${host}:${studio.port})`);
    console.log(`  Anthropic API (local)  : POST ${localBase}/s/<sessionId>/v1/messages`);
    for (const ip of lanIps) {
      console.log(`  Anthropic API (LAN)    : POST http://${ip}:${studio.port}/s/<sessionId>/v1/messages`);
    }
    if (existsSync(distDir)) {
      console.log(`  Web Studio UI (local)  : ${localBase}`);
      for (const ip of lanIps) {
        console.log(`  Web Studio UI (LAN)    : http://${ip}:${studio.port}`);
      }
    } else {
      console.log("  Web Studio UI (dev)    : http://localhost:5173");
    }
    console.log("");
  });
}
