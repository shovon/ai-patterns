// Shared EvidenceLedger and streaming SourcePart citation verifier/emitter.
// Guarantees every emitted `SourcePart` maps to a real URL observed during search/fetch,
// and strips hallucinated citation IDs before they reach the user.

import {
  isText,
  textPart,
  type End,
  type Part,
  type SourcePart,
} from "@ai-patterns/conversation";
import type {
  CitationAudit,
  EvidenceClaim,
  EvidenceRecord,
} from "../shared/protocol.ts";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
]);

export function canonicalizeUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }
  parsed.searchParams.sort();
  let normalized = parsed.toString();
  if (parsed.pathname === "/" && normalized.endsWith("/") && !parsed.search) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export class EvidenceLedger {
  private nextId = 1;
  private readonly byCanonical = new Map<string, EvidenceRecord>();
  private readonly byId = new Map<number, EvidenceRecord>();
  private readonly onChange?: (records: readonly EvidenceRecord[]) => void;

  constructor(onChange?: (records: readonly EvidenceRecord[]) => void) {
    this.onChange = onChange;
  }

  /** Registers or updates a source by URL and returns its stable 1-based citation ID. */
  registerSource(input: {
    readonly url: string;
    readonly title?: string;
    readonly snippet?: string;
    readonly fetchedFullText?: boolean;
  }): EvidenceRecord {
    const canonical = canonicalizeUrl(input.url);
    const existing = this.byCanonical.get(canonical);
    const domain = new URL(canonical).hostname.replace(/^www\./, "");

    if (existing) {
      const updated: EvidenceRecord = {
        ...existing,
        title:
          input.title && input.title.trim().length > existing.title.length
            ? input.title.trim()
            : existing.title,
        snippet:
          input.snippet && input.snippet.trim().length > existing.snippet.length
            ? input.snippet.trim().slice(0, 800)
            : existing.snippet,
        fetchedFullText: existing.fetchedFullText || Boolean(input.fetchedFullText),
      };
      this.byCanonical.set(canonical, updated);
      this.byId.set(updated.id, updated);
      this.emitChange();
      return updated;
    }

    const record: EvidenceRecord = {
      id: this.nextId++,
      url: canonical,
      title: input.title?.trim() || domain,
      snippet: (input.snippet ?? "").trim().slice(0, 800),
      fetchedAt: Date.now(),
      fetchedFullText: Boolean(input.fetchedFullText),
      domain,
      claims: [],
    };
    this.byCanonical.set(canonical, record);
    this.byId.set(record.id, record);
    this.emitChange();
    return record;
  }

  /** Attaches a structured claim/quote from a researcher sub-agent to an existing (or newly registered) source. */
  addClaim(
    urlOrId: string | number,
    claim: EvidenceClaim,
    meta?: { readonly title?: string; readonly snippet?: string },
  ): EvidenceRecord {
    let record: EvidenceRecord | undefined;
    if (typeof urlOrId === "number") {
      record = this.byId.get(urlOrId);
      if (!record) {
        throw new Error(`Unknown source ID [${urlOrId}] in EvidenceLedger.`);
      }
    } else {
      record = this.registerSource({
        url: urlOrId,
        title: meta?.title,
        snippet: meta?.snippet ?? claim.quote,
      });
    }

    // Deduplicate identical claims on the same source.
    const dup = record.claims.some(
      (c) => c.claim.trim().toLowerCase() === claim.claim.trim().toLowerCase(),
    );
    if (dup) return record;

    const updated: EvidenceRecord = {
      ...record,
      claims: [...record.claims, claim],
    };
    this.byCanonical.set(updated.url, updated);
    this.byId.set(updated.id, updated);
    this.emitChange();
    return updated;
  }

  getById(id: number): EvidenceRecord | undefined {
    return this.byId.get(id);
  }

  getByUrl(url: string): EvidenceRecord | undefined {
    try {
      return this.byCanonical.get(canonicalizeUrl(url));
    } catch {
      return undefined;
    }
  }

  list(): readonly EvidenceRecord[] {
    return [...this.byId.values()].sort((a, b) => a.id - b.id);
  }

  /** Renders a compact, numbered evidence catalog suitable for gap-checking or final synthesis prompts. */
  formatForPrompt(maxSources = 40): string {
    const records = this.list().slice(0, maxSources);
    if (records.length === 0) {
      return "(No external web sources have been recorded yet.)";
    }
    return records
      .map((rec) => {
        const lines: string[] = [
          `[${rec.id}] ${rec.title} — ${rec.url}${rec.fetchedFullText ? " (full page read)" : ""}`,
        ];
        if (rec.claims.length > 0) {
          for (const c of rec.claims.slice(0, 6)) {
            lines.push(`  - Finding: ${c.claim}`);
            if (c.quote) lines.push(`    Quote: "${c.quote.slice(0, 320)}"`);
          }
        } else if (rec.snippet) {
          lines.push(`  - Excerpt: ${rec.snippet.slice(0, 380)}`);
        }
        return lines.join("\n");
      })
      .join("\n\n");
  }

  private emitChange() {
    this.onChange?.(this.list());
  }
}

// Matches inline numeric citations such as [1], [1, 2], [1, 3, 5], or [cite: 1, 2].
const CITATION_RE = /\[(?:cite:\s*)?(\d+(?:\s*,\s*\d+)*)\]/gi;

/**
 * Splits a streaming synthesis response at verified `[1]` / `[1, 2]` markers:
 * - Every verified ID emits a canonical `@ai-patterns/conversation` `SourcePart`
 *   immediately following the marker text (`span` covers the marker).
 * - Any hallucinated citation ID absent from `ledger` is stripped and logged in `CitationAudit`.
 * - Buffers trailing `[...` fragments across text deltas so markers split across chunks still resolve.
 */
export async function* streamWithVerifiedCitations(
  source: AsyncIterable<Part | End>,
  ledger: EvidenceLedger,
  onAudit?: (audit: CitationAudit) => void,
): AsyncIterable<Part | End> {
  let pending = "";
  const verifiedSet = new Set<number>();
  const droppedSet = new Set<number>();
  let totalSourceParts = 0;

  const flush = function* (final: boolean): Generator<Part> {
    if (!pending) return;

    // Hold back a potential partial citation like "[1" or "[cite: 1," at chunk end unless flushing final.
    let processable = pending;
    if (!final) {
      const lastOpen = pending.lastIndexOf("[");
      const lastClose = pending.lastIndexOf("]");
      if (lastOpen > lastClose && pending.length - lastOpen <= 32) {
        processable = pending.slice(0, lastOpen);
        pending = pending.slice(lastOpen);
      } else {
        pending = "";
      }
    } else {
      pending = "";
    }

    if (!processable) return;

    let cursor = 0;
    CITATION_RE.lastIndex = 0;
    for (const match of processable.matchAll(CITATION_RE)) {
      const idx = match.index ?? 0;
      const before = processable.slice(cursor, idx);
      if (before) yield textPart(before);

      const rawNums = match[1]
        .split(",")
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));

      const validRecords: EvidenceRecord[] = [];
      for (const n of rawNums) {
        const rec = ledger.getById(n);
        if (rec) {
          verifiedSet.add(n);
          validRecords.push(rec);
        } else {
          droppedSet.add(n);
        }
      }

      if (validRecords.length > 0) {
        const uniqueValid = validRecords.filter(
          (rec, pos, arr) => arr.findIndex((r) => r.id === rec.id) === pos,
        );
        const marker = `[${uniqueValid.map((r) => r.id).join(", ")}]`;
        yield textPart(marker);
        for (const rec of uniqueValid) {
          const quote = rec.claims[0]?.quote || rec.snippet || undefined;
          const part: SourcePart = {
            type: "source",
            span: marker.length,
            title: rec.title,
            url: rec.url,
            ...(quote ? { quote } : {}),
            details: { "deep-research": { sourceId: rec.id, domain: rec.domain } },
          };
          totalSourceParts += 1;
          yield part;
        }
      }

      cursor = idx + match[0].length;
    }

    const tail = processable.slice(cursor);
    if (tail) yield textPart(tail);
  };

  for await (const chunk of source) {
    if (isText(chunk)) {
      pending += chunk.text;
      yield* flush(false);
    } else {
      // Flush any buffered text before emitting reasoning / end / other chunks.
      yield* flush(true);
      if (chunk.type === "end") {
        const audit: CitationAudit = {
          verifiedIds: [...verifiedSet].sort((a, b) => a - b),
          droppedIds: [...droppedSet].sort((a, b) => a - b),
          totalSourceParts,
        };
        onAudit?.(audit);
      }
      yield chunk;
    }
  }

  yield* flush(true);
}
