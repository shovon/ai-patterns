// Pluggable Web Search & Safe Page Fetch capabilities for Deep Research:
// - Native vendor web search (zero extra API keys): Gemini google_search, OpenAI web_search, Anthropic web_search
// - Optional external search APIs: Tavily, Exa, Brave
// - Safe HTML/text page fetcher with SSRF guards, timeouts, byte caps, and per-run URL cache
// - Deterministic mock search & page corpus for unit/integration tests

import {
  isSource,
  isText,
  textPart,
  user,
  type AnyMessage,
  type Part,
  type Provider,
} from "@ai-patterns/conversation";
import { fallback } from "@ai-patterns/fallback";
import { anthropic } from "@ai-patterns/provider-anthropic";
import { gemini } from "@ai-patterns/provider-gemini";
import { openai, type OpenAIClient } from "@ai-patterns/provider-openai";
import type { SearchBackendKind } from "../shared/protocol.ts";
import { createVendorClients, type EnvLike, type VendorClients } from "./models.ts";

export type SearchHit = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
};

export type SearchResult = {
  readonly query: string;
  readonly backend: string;
  readonly hits: readonly SearchHit[];
  readonly summary?: string;
};

export type SearchBackend = {
  readonly name: string;
  readonly search: (
    query: string,
    options?: { readonly maxResults?: number; readonly signal?: AbortSignal },
  ) => Promise<SearchResult>;
};

export type FetchedPage = {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly contentType: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly cached: boolean;
};

export type PageFetcher = {
  readonly fetchPage: (
    url: string,
    options?: { readonly maxChars?: number; readonly signal?: AbortSignal },
  ) => Promise<FetchedPage>;
};

// ── URL normalization & SSRF protection ─────────────────────────────────────

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[fc[0-9a-f]{2}:.*\]|\[fd[0-9a-f]{2}:.*\]|\[fe80:.*\]|metadata\.google\.internal)$/i;

export function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Disallowed URL scheme "${parsed.protocol}" (only http/https allowed).`);
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Blocked private or loopback host "${host}".`);
  }
  return parsed;
}

// ── Clean HTML-to-text / lightweight Markdown extraction ────────────────────

const ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
  "&ndash;": "–",
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|mdash|ndash);/g, (m) => ENTITY_MAP[m] ?? m)
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

export function extractHtmlContent(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, " ").trim())
    : "";

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|canvas|iframe|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi, "\n## $2\n")
    .replace(/<(li)\b[^>]*>/gi, "\n- ")
    .replace(/<(p|div|section|article|br|tr|blockquote|pre)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const text = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return { title, text };
}

// ── Safe page fetcher with per-run cache ────────────────────────────────────

export function createSafePageFetcher(options: {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly defaultMaxChars?: number;
  readonly fetchImpl?: typeof fetch;
} = {}): PageFetcher {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBytes = options.maxBytes ?? 600_000;
  const defaultMaxChars = options.defaultMaxChars ?? 12_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const cache = new Map<string, FetchedPage>();

  return {
    async fetchPage(rawUrl, reqOptions) {
      const parsed = assertSafePublicUrl(rawUrl);
      const cacheKey = parsed.toString();
      const maxChars = reqOptions?.maxChars ?? defaultMaxChars;

      const existing = cache.get(cacheKey);
      if (existing) {
        const sliced = existing.text.slice(0, maxChars);
        return {
          ...existing,
          text: sliced,
          truncated: existing.truncated || existing.text.length > maxChars,
          cached: true,
        };
      }

      const timeoutAc = new AbortController();
      const timer = setTimeout(() => timeoutAc.abort(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
      const signal = reqOptions?.signal
        ? AbortSignal.any([reqOptions.signal, timeoutAc.signal])
        : timeoutAc.signal;

      try {
        const response = await fetchImpl(cacheKey, {
          redirect: "follow",
          signal,
          headers: {
            "user-agent": "ai-patterns-deep-research/0.1 (+https://github.com/shovon/ai-patterns)",
            accept: "text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.1",
          },
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${cacheKey}`);
        }

        const finalUrl = response.url || cacheKey;
        assertSafePublicUrl(finalUrl);

        const contentType = response.headers.get("content-type") ?? "text/plain";
        if (
          !/(text\/|application\/json|application\/xhtml|application\/xml|\+xml|\+json)/i.test(
            contentType,
          )
        ) {
          throw new Error(`Unsupported binary content-type "${contentType}" at ${finalUrl}`);
        }

        const reader = response.body?.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        let byteTruncated = false;

        if (reader) {
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            if (received + step.value.byteLength > maxBytes) {
              const remaining = Math.max(0, maxBytes - received);
              if (remaining > 0) chunks.push(step.value.subarray(0, remaining));
              byteTruncated = true;
              await reader.cancel();
              break;
            }
            chunks.push(step.value);
            received += step.value.byteLength;
          }
        } else {
          const text = await response.text();
          chunks.push(new TextEncoder().encode(text.slice(0, maxBytes)));
        }

        const rawText = new TextDecoder("utf-8", { fatal: false }).decode(
          Buffer.concat(chunks),
        );

        let title = parsed.hostname;
        let text = rawText;
        if (/html|xhtml/i.test(contentType)) {
          const extracted = extractHtmlContent(rawText);
          if (extracted.title) title = extracted.title;
          text = extracted.text;
        }

        const fullPage: FetchedPage = {
          url: cacheKey,
          finalUrl,
          title,
          contentType,
          text,
          truncated: byteTruncated,
          cached: false,
        };
        cache.set(cacheKey, fullPage);

        return {
          ...fullPage,
          text: text.slice(0, maxChars),
          truncated: byteTruncated || text.length > maxChars,
          cached: false,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// ── Zero-key Native Vendor Web Search Backend ───────────────────────────────

const URL_IN_TEXT_RE = /https?:\/\/[^\s)\]>"'`]+/g;

function extractHitsFromStreamOutput(
  sources: readonly { url?: string; title?: string; quote?: string }[],
  fullText: string,
  maxResults: number,
): SearchHit[] {
  const seen = new Set<string>();
  const hits: SearchHit[] = [];

  const pushHit = (urlRaw: string, titleRaw?: string, snippetRaw?: string) => {
    const cleaned = urlRaw.replace(/[.,;:!?]+$/, "");
    let normalized: string;
    try {
      const parsed = assertSafePublicUrl(cleaned);
      normalized = parsed.toString();
    } catch {
      return;
    }
    if (seen.has(normalized) || hits.length >= maxResults) return;
    seen.add(normalized);
    const domain = new URL(normalized).hostname.replace(/^www\./, "");
    hits.push({
      url: normalized,
      title: titleRaw?.trim() || domain,
      snippet: snippetRaw?.trim() || "",
    });
  };

  for (const s of sources) {
    if (s.url) pushHit(s.url, s.title, s.quote);
  }

  // Fallback: extract any explicit markdown links or bare URLs from the model's grounded summary.
  const mdLinkRe = /\[([^\]]{2,140})\]\((https?:\/\/[^\s)]+)\)/g;
  for (const match of fullText.matchAll(mdLinkRe)) {
    pushHit(match[2], match[1], "");
  }
  for (const match of fullText.matchAll(URL_IN_TEXT_RE)) {
    pushHit(match[0], undefined, "");
  }

  // Fill empty snippets with a concise slice of the grounded summary so workers always have context.
  const summaryExcerpt = fullText.replace(/\s+/g, " ").trim().slice(0, 420);
  return hits.map((h) => ({
    ...h,
    snippet: h.snippet || summaryExcerpt,
  }));
}

/**
 * Zero-key SearchBackend powered by ai-patterns' own providers with native server-side search:
 * Gemini (`google_search`), OpenAI (`web_search`), and Anthropic (`web_search_20260209`),
 * chained with `@ai-patterns/fallback` so any configured vendor works seamlessly.
 */
export function createNativeSearchBackend(
  clients: VendorClients,
): SearchBackend {
  const providers: Provider<AnyMessage, Part>[] = [];
  const labels: string[] = [];

  if (clients.gemini) {
    const base = gemini(clients.gemini);
    labels.push("gemini:google_search");
    providers.push((request) =>
      base({
        messages: request.messages as never,
        signal: request.signal,
        settings: {
          model: "gemini-3.8-flash",
          store: false,
          generation_config: { max_output_tokens: 1500 },
          tools: [{ type: "google_search" }],
        },
      }),
    );
  }

  if (clients.openai) {
    const base = openai(clients.openai as unknown as OpenAIClient);
    labels.push("openai:web_search");
    providers.push((request) =>
      base({
        messages: request.messages as never,
        signal: request.signal,
        settings: {
          model: "gpt-5.4-mini",
          store: false,
          max_output_tokens: 1500,
          tools: [{ type: "web_search" }],
        },
      }),
    );
  }

  if (clients.anthropic) {
    const base = anthropic(clients.anthropic);
    labels.push("anthropic:web_search");
    providers.push((request) =>
      base({
        messages: request.messages as never,
        signal: request.signal,
        settings: {
          model: "claude-haiku-5-5",
          max_tokens: 1500,
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
        },
      }),
    );
  }

  if (providers.length === 0) {
    throw new Error(
      "Native web search requires at least one of OPENAI_API_KEY, GEMINI_API_KEY, or ANTHROPIC_API_KEY.",
    );
  }

  // Chain all available native-search providers with @ai-patterns/fallback.
  const searchProvider = providers.reduce((acc, next) => fallback(acc, next));
  const backendName = `native(${labels.join(" -> ")})`;

  return {
    name: backendName,
    async search(query, options) {
      const maxResults = options?.maxResults ?? 6;
      const sources: { url?: string; title?: string; quote?: string }[] = [];
      let text = "";

      const prompt = [
        `Search the web for: ${query}`,
        `Return a concise bullet list of the top ${maxResults} authoritative findings with concrete facts, dates, numbers, and source URLs.`,
        "Prioritize primary documentation, official sources, papers, and reputable reporting.",
      ].join("\n");

      for await (const chunk of searchProvider({
        messages: [user(textPart(prompt))],
        signal: options?.signal,
      })) {
        if (isText(chunk)) {
          text += chunk.text;
        } else if (isSource(chunk)) {
          sources.push({
            url: chunk.url,
            title: chunk.title,
            quote: chunk.quote,
          });
        }
      }

      const hits = extractHitsFromStreamOutput(sources, text, maxResults);
      return {
        query,
        backend: backendName,
        hits,
        summary: text.trim().slice(0, 2000),
      };
    },
  };
}

// ── Dedicated Search API Adapters (Tavily, Exa, Brave) ──────────────────────

export function createTavilySearchBackend(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): SearchBackend {
  return {
    name: "tavily",
    async search(query, options) {
      const maxResults = options?.maxResults ?? 6;
      const res = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        signal: options?.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: maxResults,
          search_depth: "advanced",
          include_answer: true,
        }),
      });
      if (!res.ok) {
        throw new Error(`Tavily API error: HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        answer?: string;
        results?: readonly { title?: string; url?: string; content?: string }[];
      };
      const hits: SearchHit[] = (data.results ?? [])
        .filter((r): r is { title?: string; url: string; content?: string } => Boolean(r.url))
        .slice(0, maxResults)
        .map((r) => ({
          title: r.title?.trim() || r.url,
          url: r.url,
          snippet: (r.content ?? "").slice(0, 600),
        }));
      return { query, backend: "tavily", hits, summary: data.answer };
    },
  };
}

export function createExaSearchBackend(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): SearchBackend {
  return {
    name: "exa",
    async search(query, options) {
      const maxResults = options?.maxResults ?? 6;
      const res = await fetchImpl("https://api.exa.ai/search", {
        method: "POST",
        signal: options?.signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: { highlights: { numSentences: 3 } },
        }),
      });
      if (!res.ok) {
        throw new Error(`Exa API error: HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        results?: readonly {
          title?: string;
          url?: string;
          highlights?: readonly string[];
          text?: string;
        }[];
      };
      const hits: SearchHit[] = (data.results ?? [])
        .filter((r): r is { title?: string; url: string; highlights?: readonly string[]; text?: string } =>
          Boolean(r.url),
        )
        .slice(0, maxResults)
        .map((r) => ({
          title: r.title?.trim() || r.url,
          url: r.url,
          snippet: (r.highlights?.join(" ") || r.text || "").slice(0, 600),
        }));
      return { query, backend: "exa", hits };
    },
  };
}

export function createBraveSearchBackend(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): SearchBackend {
  return {
    name: "brave",
    async search(query, options) {
      const maxResults = options?.maxResults ?? 6;
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", query);
      url.searchParams.set("count", String(maxResults));
      const res = await fetchImpl(url, {
        signal: options?.signal,
        headers: {
          accept: "application/json",
          "x-subscription-token": apiKey,
        },
      });
      if (!res.ok) {
        throw new Error(`Brave Search API error: HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        web?: {
          results?: readonly {
            title?: string;
            url?: string;
            description?: string;
          }[];
        };
      };
      const hits: SearchHit[] = (data.web?.results ?? [])
        .filter((r): r is { title?: string; url: string; description?: string } => Boolean(r.url))
        .slice(0, maxResults)
        .map((r) => ({
          title: r.title?.trim() || r.url,
          url: r.url,
          snippet: (r.description ?? "").slice(0, 600),
        }));
      return { query, backend: "brave", hits };
    },
  };
}

export function resolveSearchBackend(
  kind: SearchBackendKind = "auto",
  env: EnvLike = process.env,
  clients: VendorClients = createVendorClients(env),
): SearchBackend {
  if (kind === "tavily") {
    if (!env.TAVILY_API_KEY?.trim()) throw new Error("TAVILY_API_KEY is not set.");
    return createTavilySearchBackend(env.TAVILY_API_KEY.trim());
  }
  if (kind === "exa") {
    if (!env.EXA_API_KEY?.trim()) throw new Error("EXA_API_KEY is not set.");
    return createExaSearchBackend(env.EXA_API_KEY.trim());
  }
  if (kind === "brave") {
    if (!env.BRAVE_API_KEY?.trim()) throw new Error("BRAVE_API_KEY is not set.");
    return createBraveSearchBackend(env.BRAVE_API_KEY.trim());
  }
  if (kind === "native") {
    return createNativeSearchBackend(clients);
  }

  // Auto priority: dedicated search key if configured -> zero-key native vendor search.
  if (env.TAVILY_API_KEY?.trim()) {
    return createTavilySearchBackend(env.TAVILY_API_KEY.trim());
  }
  if (env.EXA_API_KEY?.trim()) {
    return createExaSearchBackend(env.EXA_API_KEY.trim());
  }
  if (env.BRAVE_API_KEY?.trim()) {
    return createBraveSearchBackend(env.BRAVE_API_KEY.trim());
  }
  return createNativeSearchBackend(clients);
}

// ── Deterministic Mock Search & Page Corpus for Tests ───────────────────────

export type MockDocument = {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly body: string;
  readonly keywords: readonly string[];
};

export function createMockSearchEnv(docs: readonly MockDocument[]): {
  readonly searchBackend: SearchBackend;
  readonly pageFetcher: PageFetcher;
  readonly searchQueries: string[];
  readonly fetchedUrls: string[];
} {
  const searchQueries: string[] = [];
  const fetchedUrls: string[] = [];
  const byUrl = new Map(docs.map((d) => [d.url, d]));

  const searchBackend: SearchBackend = {
    name: "mock",
    async search(query, options) {
      options?.signal?.throwIfAborted();
      searchQueries.push(query);
      const qLower = query.toLowerCase();
      const maxResults = options?.maxResults ?? 6;
      const scored = docs
        .map((doc) => {
          const score = doc.keywords.reduce(
            (sum, kw) => sum + (qLower.includes(kw.toLowerCase()) ? 1 : 0),
            0,
          );
          return { doc, score };
        })
        .sort((a, b) => b.score - a.score);
      const hits = scored.slice(0, maxResults).map(({ doc }) => ({
        title: doc.title,
        url: doc.url,
        snippet: doc.snippet,
      }));
      return { query, backend: "mock", hits };
    },
  };

  const pageFetcher: PageFetcher = {
    async fetchPage(url, options) {
      options?.signal?.throwIfAborted();
      fetchedUrls.push(url);
      const doc = byUrl.get(url);
      if (!doc) {
        throw new Error(`404 Not Found in mock corpus: ${url}`);
      }
      const maxChars = options?.maxChars ?? 12_000;
      return {
        url,
        finalUrl: url,
        title: doc.title,
        contentType: "text/plain",
        text: doc.body.slice(0, maxChars),
        truncated: doc.body.length > maxChars,
        cached: false,
      };
    },
  };

  return { searchBackend, pageFetcher, searchQueries, fetchedUrls };
}
