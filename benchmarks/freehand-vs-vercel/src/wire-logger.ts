import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface WireStats {
  requests: number;
  http4xx: number;
  totalRequestBytes: number;
}

const SECRET_HEADER_KEYS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "proxy-authorization",
  "cookie",
]);

function sanitizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of ["key", "api_key", "apikey", "token"]) {
      if (u.searchParams.has(key)) u.searchParams.set(key, "REDACTED");
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function sanitizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const h = new Headers(headers);
  h.forEach((value, key) => {
    out[key] = SECRET_HEADER_KEYS.has(key.toLowerCase()) ? "REDACTED" : value;
  });
  return out;
}

/**
 * Truncate huge base64 blobs inside logged wire dumps so wire logs stay readable
 * while preserving exact original byte size in metadata.
 */
function redactHugeBase64(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length > 4096 && /^[A-Za-z0-9+/=_\-:\n;]+$/.test(value.slice(0, 256))) {
      return `<base64:${value.length} chars>`;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(redactHugeBase64);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactHugeBase64(v);
    }
    return out;
  }
  return value;
}

export function createWireLogger(wireDir: string): {
  fetch: typeof globalThis.fetch;
  stats: WireStats;
} {
  mkdirSync(wireDir, { recursive: true });
  const baseFetch = globalThis.fetch;
  const summaryPath = join(wireDir, "wire-summary.jsonl");
  const stats: WireStats = { requests: 0, http4xx: 0, totalRequestBytes: 0 };
  let seq = 0;

  const wrappedFetch: typeof globalThis.fetch = async (input, init) => {
    const id = ++seq;
    const tag = String(id).padStart(3, "0");
    const started = Date.now();
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = sanitizeUrl(rawUrl);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers = sanitizeHeaders(init?.headers ?? (input instanceof Request ? input.headers : undefined));

    let bodyText = "";
    if (typeof init?.body === "string") {
      bodyText = init.body;
    } else if (init?.body instanceof Uint8Array) {
      bodyText = Buffer.from(init.body).toString("utf8");
    } else if (init?.body instanceof ArrayBuffer) {
      bodyText = Buffer.from(init.body).toString("utf8");
    }

    stats.requests++;
    stats.totalRequestBytes += Buffer.byteLength(bodyText, "utf8");

    let parsedBody: unknown = undefined;
    try {
      parsedBody = bodyText ? redactHugeBase64(JSON.parse(bodyText)) : undefined;
    } catch {
      parsedBody = bodyText.slice(0, 2000);
    }

    writeFileSync(
      join(wireDir, `${tag}-req.json`),
      JSON.stringify(
        {
          seq: id,
          timestamp: new Date(started).toISOString(),
          method,
          url,
          headers,
          bodyBytes: Buffer.byteLength(bodyText, "utf8"),
          body: parsedBody,
        },
        null,
        2,
      ),
    );

    const response = await baseFetch(input, init);
    const durationMs = Date.now() - started;
    if (response.status >= 400 && response.status < 500) {
      stats.http4xx++;
    }

    // Clone only when status >= 400 or non-SSE so streaming throughput is unaffected.
    const contentType = response.headers.get("content-type") ?? "";
    let errorSnippet: string | undefined;
    if (response.status >= 400) {
      try {
        errorSnippet = (await response.clone().text()).slice(0, 2000);
      } catch {
        errorSnippet = "<unreadable error body>";
      }
    }

    const resMeta = {
      seq: id,
      status: response.status,
      contentType,
      durationMs,
      requestBytes: Buffer.byteLength(bodyText, "utf8"),
      url,
      errorSnippet,
    };
    writeFileSync(join(wireDir, `${tag}-res.json`), JSON.stringify(resMeta, null, 2));
    appendFileSync(summaryPath, JSON.stringify(resMeta) + "\n");
    return response;
  };

  return { fetch: wrappedFetch, stats };
}
