// The site's entry point. The eight READMEs are read here, cut into pages, and
// written to `pages/`, which is what VitePress builds. What is in `written/`
// goes there too, as it is: the pages written for the site alone, and the
// files they show. A folder of `written/` is a group in the sidebar. `pages/` is made anew each time and is not checked in: to
// change what a page says, change the README it was cut from, or its file in
// `written/`.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { defineConfig } from "vitepress";
import { held, hold } from "../folder.ts";
import { slug } from "../markdown.ts";
import { address, site, writtenIn, type Page, type Source } from "../pages.ts";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const pages = fileURLToPath(new URL("../pages", import.meta.url));
const own = fileURLToPath(new URL("../written", import.meta.url));

const readmes = {
  start: "README.md",
  guide: "packages/conversation/README.md",
  agent: "packages/agent/README.md",
  observer: "packages/observer/README.md",
  fallback: "packages/fallback/README.md",
  anthropic: "packages/anthropic-provider/README.md",
  openai: "packages/openai-provider/README.md",
  chat: "packages/chat-completions-provider/README.md",
  gemini: "packages/gemini-provider/README.md",
};

/** The pages of `written/patterns`, in the order the sidebar lists them. A page not named here comes after these. */
const patternsInOrder = ["index", "an-agent", "around-an-agent", "sub-agents", "watching-a-sub-agent", "a-pipeline", "a-router", "a-fallback", "tracing"];

const read = (file: string): Source => ({ file, text: readFileSync(join(repo, file), "utf8") });

/** Read the READMEs and what is in `written/`, write the pages they make, and give the pages back. */
const make = () => {
  const cut = site({
    start: read(readmes.start),
    guide: read(readmes.guide),
    agent: read(readmes.agent),
    observer: read(readmes.observer),
    fallback: read(readmes.fallback),
    anthropic: read(readmes.anthropic),
    openai: read(readmes.openai),
    chat: read(readmes.chat),
    gemini: read(readmes.gemini),
  });
  const fromReadmes = new Map(
    [cut.start, ...cut.guide, ...cut.agent, ...cut.observer, ...cut.fallback, ...cut.anthropic, ...cut.openai, ...cut.chat, ...cut.gemini].map((page) => [
      `${page.path}.md`,
      page.text,
    ]),
  );
  const asWritten = held(own);
  for (const file of asWritten.keys())
    if (fromReadmes.has(file)) throw new Error(`written/${file} is where a page cut from a README goes.`);
  hold(pages, new Map([...fromReadmes, ...asWritten]));

  const closer = writtenIn("a-closer-look", asWritten);
  // The page that says what the patterns are, then each in the order it is best read.
  const [patterns, ...each] = writtenIn("patterns", asWritten, patternsInOrder);
  if (patterns?.path !== "patterns/index") throw new Error("written/patterns has no index.md.");
  return { ...cut, closer, patterns, each };
};

const made = make();

const entry = (page: Page) => ({ text: page.title, link: address(page) });

export default defineConfig({
  title: "ai-patterns",
  description: "Plain values and functions for talking to a model, in TypeScript.",
  // GitHub Pages serves a repo's site under the repo's name.
  base: "/ai-patterns/",
  srcDir: "pages",
  // A heading gets the name GitHub gives it, so a link written in a README
  // finds the same heading here.
  markdown: { anchor: { slugify: slug } },
  themeConfig: {
    search: { provider: "local" },
    outline: [2, 3],
    nav: [
      { text: "Guide", link: address(made.guide[0]!) },
      { text: "Agent", link: address(made.agent[0]!) },
      { text: "Observer", link: address(made.observer[0]!) },
      { text: "Fallback", link: address(made.fallback[0]!) },
      { text: "Anthropic", link: address(made.anthropic[0]!) },
      { text: "OpenAI", link: address(made.openai[0]!) },
      { text: "Chat Completions", link: address(made.chat[0]!) },
      { text: "Gemini", link: address(made.gemini[0]!) },
      { text: "Patterns", link: address(made.patterns) },
      { text: "Write a provider", link: "/guide/write-a-provider" },
    ],
    sidebar: [
      { text: "Start", link: address(made.start) },
      { text: "Guide", items: made.guide.map(entry) },
      { text: "Agent", items: made.agent.map(entry) },
      { text: "Observer", items: made.observer.map(entry) },
      { text: "Fallback", items: made.fallback.map(entry) },
      { text: "Anthropic", items: made.anthropic.map(entry) },
      { text: "OpenAI", items: made.openai.map(entry) },
      { text: "Chat Completions", items: made.chat.map(entry) },
      { text: "Gemini", items: made.gemini.map(entry) },
      { text: "Patterns", link: address(made.patterns), items: made.each.map(entry) },
      { text: "A closer look", items: made.closer.map(entry) },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/shovon/ai-patterns" }],
  },
  vite: {
    plugins: [
      {
        // While `npm run dev` is up, a saved README or a file in `written/`
        // makes the pages again. A new page, or a new or renamed section,
        // shows in the sidebar after a restart.
        name: "pages-from-readmes",
        configureServer(server) {
          const watched = Object.values(readmes).map((file) => join(repo, file));
          server.watcher.add([...watched, own]);
          server.watcher.on("all", (_, file) => {
            if (watched.includes(file) || file.startsWith(own)) make();
          });
        },
      },
    ],
  },
});
