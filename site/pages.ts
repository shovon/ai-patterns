// Which pages the site has, and what each one says. Most of the words are the
// READMEs': here are the rules for cutting them up, and for where a link leads
// once they are cut. A page written for the site alone is taken as it is.

import { posix } from "node:path";
import { cut, headings, raise, relink, type Heading } from "./markdown.ts";

/** A Markdown file of the repo. `file` is its path from the repo's root. */
export type Source = { file: string; text: string };

/** A page of the site. `path` is from the site's root, with no ending: `guide/the-loop`. */
export type Page = { path: string; title: string; text: string };

export type Site = {
  start: Page;
  guide: Page[];
  agent: Page[];
  observer: Page[];
  fallback: Page[];
  anthropic: Page[];
  openai: Page[];
  chat: Page[];
  gemini: Page[];
};

/** Where the site is read on the web, for a link to it from a README. */
const onTheWeb = "https://shovon.github.io/ai-patterns/";

/** Where the repo is read on the web, for a link to a file the site does not hold. */
const onGitHub = "https://github.com/shovon/ai-patterns/blob/main/";

// A README is also read on npm, where a link to another package's README has
// to be a full address. Either name the repo has had counts.
const fullAddress = /^https:\/\/github\.com\/shovon\/(?:ai-core|ai-patterns)\/(?:blob|tree)\/main\/(.*)$/;

/** The sections of the root README that the start page keeps. The rest are about working on the repo. */
const onTheStartPage = ["Packages", "Write your own provider", "What is left out"];

/** Where a page is on the site, as a link from any other page. */
export const address = (page: Pick<Page, "path">): string => `/${page.path.replace(/(^|\/)index$/, "$1")}`;

// A page, with what it takes to find it again from a link written for GitHub:
// the file it was cut from, and each heading in it under two names. The first
// is the heading's name in the whole file. The second is its name on this
// page, which is empty for the page's own title.
type Cut = Page & { file: string; names: Map<string, string> };

type Piece = { text: string; named: Heading[] };

/** A file cut at its sections. Each piece keeps its headings as the whole file names them. */
const pieces = (source: Source): Piece[] => {
  const named = headings(source.text);
  let taken = 0;
  return cut(source.text, 2).map((text) => {
    const count = headings(text).length;
    taken += count;
    return { text, named: named.slice(taken - count, taken) };
  });
};

/** One page, made of pieces of one file. `text` is the pieces as the page shows them. */
const page = (file: string, path: string, made: readonly Piece[], text: string): Cut => {
  const here = headings(text);
  const named = made.flatMap((piece) => piece.named);
  return {
    file,
    path,
    title: (here[0]?.text ?? path).replaceAll("`", ""),
    text,
    names: new Map(named.map((heading, i) => [heading.anchor, i === 0 ? "" : here[i]!.anchor])),
  };
};

/** A file as a folder of pages: what comes before its first section, then a page for each section. */
const pagePerSection = (source: Source, under: string): Cut[] =>
  pieces(source).map((piece, i) =>
    i === 0
      ? page(source.file, `${under}/index`, [piece], piece.text)
      : page(source.file, `${under}/${piece.named[0]!.anchor}`, [piece], raise(piece.text)),
  );

/** A file as one page that keeps only some of its sections. */
const onePage = (source: Source, path: string, keep: readonly string[]): Cut => {
  const kept = pieces(source).filter((piece, i) => i === 0 || keep.includes(piece.named[0]!.text));
  return page(source.file, path, kept, kept.map((piece) => piece.text).join("\n"));
};

/** The file a link leads to and the heading in it, or nothing for a link out of the repo. */
const pointsAt = (target: string, from: string): { file: string; anchor: string } | undefined => {
  const hash = target.indexOf("#");
  const path = hash < 0 ? target : target.slice(0, hash);
  const anchor = hash < 0 ? "" : target.slice(hash + 1);
  if (path === "") return { file: from, anchor };
  const full = fullAddress.exec(path);
  if (full) return { file: full[1]!, anchor };
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined;
  return { file: posix.normalize(posix.join(posix.dirname(from), path)), anchor };
};

/**
 * Where a link written in a file of the repo leads from a page of the site.
 *
 * - A link to the site by its full address, as a README has to write it,
 *   leads to the same page from within.
 * - Any other link out of the repo is left as it is.
 * - A link to a heading the site holds leads to its page.
 * - A link to anything else in the repo leads to GitHub.
 * - A link to a heading that its file does not have is a mistake, and throws.
 */
const leadsTo = (target: string, from: string, sources: readonly Source[], cuts: readonly Cut[]): string => {
  if (target.startsWith(onTheWeb)) return `/${target.slice(onTheWeb.length)}`;
  const pointed = pointsAt(target, from);
  if (!pointed) return target;
  const { file, anchor } = pointed;
  const elsewhere = `${onGitHub}${file}${anchor && `#${anchor}`}`;

  const of = cuts.filter((made) => made.file === file);
  if (of.length === 0) return elsewhere;
  if (anchor === "") return address(of[0]!);

  const holder = of.find((made) => made.names.has(anchor));
  if (holder) {
    const name = holder.names.get(anchor)!;
    return `${address(holder)}${name && `#${name}`}`;
  }

  const source = sources.find((known) => known.file === file)!;
  if (headings(source.text).some((heading) => heading.anchor === anchor)) return elsewhere;
  throw new Error(`${from} links to ${target}, and ${file} has no heading by that name.`);
};

/** A page written for the site, from the Markdown file that holds it. Its title is its first heading. */
export const written = (file: string, text: string): Page => {
  const path = file.replace(/\.md$/, "");
  return { path, title: (headings(text)[0]?.text ?? path).replaceAll("`", ""), text };
};

/**
 * The pages written for the site that are in one folder of `written/`, out
 * of every file there. Those named in `first` lead, in that order, and the
 * rest follow by path. A page is named by its file, without the folder and
 * the ending.
 */
export const writtenIn = (
  folder: string,
  files: ReadonlyMap<string, string>,
  first: readonly string[] = [],
): Page[] => {
  const place = (page: Page): number => {
    const at = first.indexOf(page.path.slice(folder.length + 1));
    return at < 0 ? first.length : at;
  };
  return [...files]
    .filter(([file]) => file.startsWith(`${folder}/`) && file.endsWith(".md"))
    .map(([file, text]) => written(file, text))
    .sort((a, b) => place(a) - place(b) || a.path.localeCompare(b.path));
};

/** The pages made from the READMEs: the repo's own, and one for each package. */
export const site = (readmes: {
  start: Source;
  guide: Source;
  agent: Source;
  observer: Source;
  fallback: Source;
  anthropic: Source;
  openai: Source;
  chat: Source;
  gemini: Source;
}): Site => {
  const sources = Object.values(readmes);
  const start = onePage(readmes.start, "index", onTheStartPage);
  const guide = pagePerSection(readmes.guide, "guide");
  const agent = pagePerSection(readmes.agent, "agent");
  const observer = pagePerSection(readmes.observer, "observer");
  const fallback = pagePerSection(readmes.fallback, "fallback");
  const anthropic = pagePerSection(readmes.anthropic, "anthropic");
  const openai = pagePerSection(readmes.openai, "openai");
  const chat = pagePerSection(readmes.chat, "chat-completions");
  const gemini = pagePerSection(readmes.gemini, "gemini");
  const cuts = [start, ...guide, ...agent, ...observer, ...fallback, ...anthropic, ...openai, ...chat, ...gemini];

  const finished = ({ path, title, text, file }: Cut): Page => ({
    path,
    title,
    text: relink(text, (target) => leadsTo(target, file, sources, cuts)),
  });

  return {
    start: finished(start),
    guide: guide.map(finished),
    agent: agent.map(finished),
    observer: observer.map(finished),
    fallback: fallback.map(finished),
    anthropic: anthropic.map(finished),
    openai: openai.map(finished),
    chat: chat.map(finished),
    gemini: gemini.map(finished),
  };
};
