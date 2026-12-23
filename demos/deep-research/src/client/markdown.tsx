// Lightweight Markdown renderer with interactive verified citation chips `[1]`, `[1, 2]`.
// Zero external dependencies; renders headings, lists, blockquotes, fenced code blocks,
// GFM-style tables, inline emphasis/code/links, and clickable citation pills linked to EvidenceRecords.

import type { ReactNode } from "react";
import type { EvidenceRecord } from "../shared/protocol.ts";

type MarkdownProps = {
  readonly content: string;
  readonly evidenceById: ReadonlyMap<number, EvidenceRecord>;
  readonly onCiteClick: (sourceId: number) => void;
};

const INLINE_TOKEN_RE =
  /(\[\d+(?:\s*,\s*\d+)*\]|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;

function renderInline(
  text: string,
  evidenceById: ReadonlyMap<number, EvidenceRecord>,
  onCiteClick: (id: number) => void,
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let tokenIdx = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      nodes.push(text.slice(cursor, start));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (/^\[\d+(?:\s*,\s*\d+)*\]$/.test(token)) {
      const ids = token
        .slice(1, -1)
        .split(",")
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n));

      nodes.push(
        <span key={key} className="inline-flex items-center gap-0.5 align-baseline mx-0.5">
          {ids.map((id) => {
            const rec = evidenceById.get(id);
            return (
              <button
                key={`${key}-${id}`}
                type="button"
                onClick={() => onCiteClick(id)}
                title={rec ? `[${id}] ${rec.title} — ${rec.url}` : `Source [${id}]`}
                className="inline-flex items-center justify-center rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-amber-300 ring-1 ring-amber-400/35 hover:bg-amber-500/35 hover:text-amber-100 transition cursor-pointer"
              >
                {id}
              </button>
            );
          })}
        </span>,
      );
    } else if (token.startsWith("[") && token.includes("](")) {
      const splitIdx = token.indexOf("](");
      const label = token.slice(1, splitIdx);
      const href = token.slice(splitIdx + 2, -1);
      nodes.push(
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
        >
          {label}
        </a>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-stone-800/90 px-1.5 py-0.5 text-[12px] text-amber-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key} className="font-semibold text-stone-50">
          {renderInline(token.slice(2, -2), evidenceById, onCiteClick, `${key}-b`)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key} className="italic text-stone-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }

    cursor = start + token.length;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

const isTableRow = (line: string) =>
  line.trim().startsWith("|") && line.trim().endsWith("|");

const isTableSeparator = (line: string) =>
  /^\|[\s:|-]+\|$/.test(line.trim());

const splitTableCells = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((c) => c.trim());

export function MarkdownReport({
  content,
  evidenceById,
  onCiteClick,
}: MarkdownProps) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-3 overflow-x-auto rounded-lg border border-stone-800 bg-stone-900/90 p-3 text-xs leading-relaxed text-stone-200"
        >
          {lang && (
            <div className="mb-1.5 text-[10px] uppercase tracking-wider text-stone-500">
              {lang}
            </div>
          )}
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2];
      const cls =
        level === 1
          ? "mt-2 mb-3 text-2xl font-bold tracking-tight text-stone-50"
          : level === 2
            ? "mt-6 mb-2.5 border-b border-stone-800 pb-1.5 text-lg font-semibold text-stone-100"
            : level === 3
              ? "mt-4 mb-1.5 text-base font-semibold text-stone-200"
              : "mt-3 mb-1 text-sm font-semibold text-stone-300";
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {renderInline(headingText, evidenceById, onCiteClick, `h-${i}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-4 border-stone-800" />);
      i += 1;
      continue;
    }

    // Table
    if (
      isTableRow(line) &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-4 overflow-x-auto rounded-lg border border-stone-800"
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-stone-900/90 text-stone-300">
              <tr>
                {headers.map((h, ci) => (
                  <th
                    key={ci}
                    className="border-b border-stone-800 px-3 py-2 font-semibold"
                  >
                    {renderInline(h, evidenceById, onCiteClick, `th-${i}-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-800/70">
              {rows.map((row, ri) => (
                <tr key={ri} className="hover:bg-stone-900/40">
                  {row.map((cell, ci) => (
                    <td key={ci} className="px-3 py-2 text-stone-300 align-top">
                      {renderInline(
                        cell,
                        evidenceById,
                        onCiteClick,
                        `td-${i}-${ri}-${ci}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="my-3 border-l-2 border-amber-500/60 bg-stone-900/40 pl-3 py-1.5 text-sm italic text-stone-300"
        >
          {renderInline(quoteLines.join(" "), evidenceById, onCiteClick, `bq-${i}`)}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul
          key={`ul-${i}`}
          className="my-2.5 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-stone-300"
        >
          {items.map((item, idx) => (
            <li key={idx}>
              {renderInline(item, evidenceById, onCiteClick, `ul-${i}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol
          key={`ol-${i}`}
          className="my-2.5 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-stone-300"
        >
          {items.map((item, idx) => (
            <li key={idx}>
              {renderInline(item, evidenceById, onCiteClick, `ol-${i}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|```|>|[-*+]\s+|\d+\.\s+|(-{3,}|\*{3,}))/.test(
        lines[i].trim(),
      ) &&
      !isTableRow(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p
        key={`p-${i}`}
        className="my-2.5 text-sm leading-7 text-stone-200"
      >
        {renderInline(paraLines.join(" "), evidenceById, onCiteClick, `p-${i}`)}
      </p>,
    );
  }

  return <div className="space-y-1">{blocks}</div>;
}
