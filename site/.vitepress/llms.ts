import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import type { DefaultTheme, SiteConfig } from "vitepress";

const SITE_ORIGIN = "https://shovon.github.io";

const LANG_BY_EXT: Readonly<Record<string, string>> = {
  ".ts": "ts",
  ".mts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".jsx": "jsx",
  ".json": "json",
  ".sh": "sh",
  ".bash": "bash",
  ".md": "md",
  ".yaml": "yaml",
  ".yml": "yaml",
};

const dedent = (text: string): string => {
  const lines = text.replace(/^\n+|\n+$/g, "").split("\n");
  const indents = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => line.match(/^(\s*)/)?.[1]?.length ?? 0);
  const minIndent = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(minIndent)).join("\n");
};

const extractRegion = (source: string, region: string, targetPath: string): string => {
  const lines = source.split(/\r?\n/);
  const startMarker = `// #region ${region}`;
  const endMarker = `// #endregion ${region}`;
  const start = lines.findIndex((line) => line.trim() === startMarker);
  if (start === -1) {
    throw new Error(`llms: missing ${startMarker} in ${targetPath}`);
  }
  const end = lines.findIndex((line, i) => i > start && line.trim() === endMarker);
  if (end === -1) {
    throw new Error(`llms: missing ${endMarker} in ${targetPath}`);
  }
  return dedent(lines.slice(start + 1, end).join("\n"));
};

/**
 * Strips leading YAML frontmatter (`--- ... ---`) from a Markdown document.
 */
export const stripFrontmatter = (markdown: string): string =>
  markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "");

/**
 * Expands every VitePress `<<< path#region` directive in `markdown` into an
 * inline fenced code block read from the referenced file.
 */
export const expandSnippets = (markdown: string, pagePath: string): string =>
  markdown.replace(/^<<< (\S+?)#([\w-]+)\s*$/gm, (_match, targetPath: string, region: string) => {
    const resolved = resolve(dirname(pagePath), targetPath);
    const source = readFileSync(resolved, "utf8");
    const snippet = extractRegion(source, region, resolved);
    const lang = LANG_BY_EXT[extname(resolved)] ?? "";
    return `\`\`\`${lang}\n${snippet}\n\`\`\``;
  });

const linkToDocRelativePath = (link: string): string => {
  const trimmed = link.replace(/^\/+/, "");
  if (trimmed === "") return "index.md";
  if (trimmed.endsWith("/")) return `${trimmed}index.md`;
  return trimmed.endsWith(".md") ? trimmed : `${trimmed}.md`;
};

const docRelativePathToUrl = (base: string, relPath: string): string => {
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${SITE_ORIGIN}${normalizedBase}${relPath.replaceAll("\\", "/")}`;
};

const summarizeMarkdown = (markdown: string): string => {
  const body = stripFrontmatter(markdown);
  for (const block of body.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("```") ||
      trimmed.startsWith(">") ||
      trimmed.startsWith("|") ||
      trimmed.startsWith("-") ||
      trimmed.startsWith("<<<")
    ) {
      continue;
    }
    const oneLine = trimmed.replace(/\s+/g, " ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    return oneLine.length > 180 ? `${oneLine.slice(0, 177)}...` : oneLine;
  }
  return "";
};

type FlattenedItem = {
  section: string;
  text: string;
  relPath: string;
};

const flattenSidebar = (
  sidebar: DefaultTheme.SidebarItem[],
  parentSection = "",
): FlattenedItem[] => {
  const items: FlattenedItem[] = [];
  for (const entry of sidebar) {
    const label = entry.text ?? parentSection;
    if (entry.link) {
      items.push({
        section: parentSection || "Overview",
        text: label,
        relPath: linkToDocRelativePath(entry.link),
      });
    }
    if (entry.items && entry.items.length > 0) {
      const nextSection = parentSection ? `${parentSection} — ${label}` : label;
      items.push(...flattenSidebar(entry.items, nextSection));
    }
  }
  return items;
};

export type LlmsArtifacts = {
  llmsTxt: string;
  llmsFullTxt: string;
  twins: ReadonlyMap<string, string>;
};

/**
 * Generates `llms.txt`, `llms-full.txt`, and expanded `.md` page twins from
 * `docsDir` and the VitePress sidebar configuration.
 */
export const generateLlmsArtifacts = (opts: {
  docsDir: string;
  base: string;
  sidebar: DefaultTheme.SidebarItem[];
  coreAgentGuidePath?: string;
}): LlmsArtifacts => {
  const { docsDir, base, sidebar, coreAgentGuidePath } = opts;

  const markdownFiles = readdirSync(docsDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => relative(docsDir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();

  const twins = new Map<string, string>();
  for (const relPath of markdownFiles) {
    const absPath = join(docsDir, relPath);
    const raw = readFileSync(absPath, "utf8");
    const expanded = expandSnippets(stripFrontmatter(raw), absPath).trimEnd() + "\n";
    twins.set(relPath, expanded);
  }

  const ordered = flattenSidebar(sidebar).filter((item) => twins.has(item.relPath));
  const seen = new Set(ordered.map((item) => item.relPath));
  for (const relPath of markdownFiles) {
    if (!seen.has(relPath)) {
      ordered.push({ section: "Additional Pages", text: relPath, relPath });
    }
  }

  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  const indexLines: string[] = [
    "# ai-patterns",
    "",
    "> Plain TypeScript values and functions for talking to AI models and composing agents. Every model, agent loop, fallback, tracer, and test stand-in shares one `Provider` signature (`Request -> AsyncIterable<Part | End>`).",
    "",
    "## Quick Agent Setup",
    "",
    `- Full documentation in one file: ${SITE_ORIGIN}${normalizedBase}llms-full.txt`,
    `- Coding-agent guide & setup: ${docRelativePathToUrl(base, "guide/coding-agents.md")}`,
    "- Install Agent Skill: `npx skills add shovon/ai-patterns`",
    "- Local version-locked guide (inside npm packages): `node_modules/@ai-patterns/conversation/AGENTS.md` (and `node_modules/@ai-patterns/<pkg>/AGENTS.md` for sibling packages)",
    "",
  ];

  let currentSection = "";
  for (const item of ordered) {
    if (item.section !== currentSection) {
      currentSection = item.section;
      indexLines.push(`## ${currentSection}`, "");
    }
    const url = docRelativePathToUrl(base, item.relPath);
    const summary = summarizeMarkdown(twins.get(item.relPath) ?? "");
    indexLines.push(summary ? `- [${item.text}](${url}): ${summary}` : `- [${item.text}](${url})`);
  }
  indexLines.push("");

  const fullParts: string[] = [
    "# ai-patterns — Full Documentation",
    "",
    `Source index: ${SITE_ORIGIN}${normalizedBase}llms.txt`,
    "",
  ];

  if (coreAgentGuidePath) {
    const coreGuide = readFileSync(coreAgentGuidePath, "utf8").trimEnd();
    fullParts.push(
      "<!-- Core Agent Guide (packages/conversation/AGENTS.md) -->",
      "",
      coreGuide,
      "",
      "---",
      "",
    );
  }

  for (const item of ordered) {
    const url = docRelativePathToUrl(base, item.relPath);
    const content = (twins.get(item.relPath) ?? "").trimEnd();
    fullParts.push(`<!-- Source: ${url} -->`, "", content, "", "---", "");
  }

  return {
    llmsTxt: indexLines.join("\n"),
    llmsFullTxt: fullParts.join("\n"),
    twins,
  };
};

/**
 * VitePress `buildEnd` hook: writes `llms.txt`, `llms-full.txt`, and expanded
 * `.md` twins for every documentation page into `siteConfig.outDir`.
 */
export const writeLlmsArtifacts = (
  siteConfig: SiteConfig,
  sidebar: DefaultTheme.SidebarItem[],
  coreAgentGuidePath?: string,
): void => {
  const artifacts = generateLlmsArtifacts({
    docsDir: siteConfig.srcDir,
    base: siteConfig.site.base,
    sidebar,
    coreAgentGuidePath,
  });

  writeFileSync(join(siteConfig.outDir, "llms.txt"), artifacts.llmsTxt, "utf8");
  writeFileSync(join(siteConfig.outDir, "llms-full.txt"), artifacts.llmsFullTxt, "utf8");

  for (const [relPath, content] of artifacts.twins) {
    const outPath = join(siteConfig.outDir, relPath);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, content, "utf8");
  }
};
