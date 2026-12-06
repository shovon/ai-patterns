import assert from "node:assert/strict";
import { test } from "node:test";
import { address, site, written, writtenIn, type Source } from "./pages.ts";

const start: Source = {
  file: "README.md",
  text: [
    "# The library",
    "",
    "Read [the guide](packages/conversation/README.md), or [how it loops](packages/conversation/README.md#the-loop).",
    "",
    "## Packages",
    "",
    "See [the demo](demo/app) and [working on it](#working-on-it).",
    "",
    "## Working on it",
    "",
    "Run the tests.",
  ].join("\n"),
};

const guide: Source = {
  file: "packages/conversation/README.md",
  text: [
    "# The guide",
    "",
    "Start with [the loop](#the-loop).",
    "",
    "## The loop",
    "",
    "It may [throw](#when-it-throws). See [betas](https://github.com/shovon/ai-core/blob/main/packages/anthropic-provider/README.md#betas).",
    "",
    "### When it throws",
    "",
    "### What has been tried",
    "",
    "## Settings",
    "",
    "See [what was tried here](#what-has-been-tried-1), and [the site](https://example.com/#top).",
    "",
    "There is [a closer look](https://shovon.github.io/ai-patterns/a-closer-look/settings#why).",
    "",
    "### What has been tried",
  ].join("\n"),
};

const anthropic: Source = {
  file: "packages/anthropic-provider/README.md",
  text: ["# Anthropic", "", "For [the guide](../conversation/README.md).", "", "## Betas", "", "Text."].join("\n"),
};

const agent: Source = {
  file: "packages/agent/README.md",
  text: ["# Agent", "", "Built on [the loop](../conversation/README.md#the-loop).", "", "## A tool", "", "Text."].join("\n"),
};

const observer: Source = {
  file: "packages/observer/README.md",
  text: [
    "# Observer",
    "",
    "Goes around [an agent](https://github.com/shovon/ai-patterns/blob/main/packages/agent/README.md#a-tool).",
    "",
    "## Trace a provider",
    "",
    "Text.",
  ].join("\n"),
};

const fallback: Source = {
  file: "packages/fallback/README.md",
  text: [
    "# Fallback",
    "",
    "To see why, [trace it](https://github.com/shovon/ai-patterns/blob/main/packages/observer/README.md#trace-a-provider).",
    "",
    "## When the first fails",
    "",
    "Text.",
  ].join("\n"),
};

const openai: Source = {
  file: "packages/openai-provider/README.md",
  text: [
    "# OpenAI",
    "",
    "Made as [Anthropic's](https://github.com/shovon/ai-patterns/blob/main/packages/anthropic-provider/README.md#betas) is.",
    "",
    "## Settings",
    "",
    "Text.",
  ].join("\n"),
};

const chat: Source = {
  file: "packages/chat-completions-provider/README.md",
  text: [
    "# Chat Completions",
    "",
    "For OpenAI's own models, see [the other](https://github.com/shovon/ai-patterns/blob/main/packages/openai-provider/README.md#settings).",
    "",
    "## The name",
    "",
    "Text.",
  ].join("\n"),
};

const gemini: Source = {
  file: "packages/gemini-provider/README.md",
  text: [
    "# Gemini",
    "",
    "Behind a fallback, see [the other](https://github.com/shovon/ai-patterns/blob/main/packages/openai-provider/README.md#settings).",
    "",
    "## Thinking",
    "",
    "Text.",
  ].join("\n"),
};

const made = site({ start, guide, agent, observer, fallback, anthropic, openai, chat, gemini });
const page = (path: string) =>
  [made.start, ...made.guide, ...made.agent, ...made.observer, ...made.fallback, ...made.anthropic, ...made.openai, ...made.chat, ...made.gemini].find(
    (known) => known.path === path,
  )!;

test("the start page keeps the opening and the chosen sections", () => {
  assert.equal(made.start.path, "index");
  assert.equal(made.start.title, "The library");
  assert.match(made.start.text, /## Packages/);
  assert.doesNotMatch(made.start.text, /Working on it\n/);
});

test("a README becomes an opening page and a page for each section", () => {
  assert.deepEqual(made.guide.map((known) => known.path), ["guide/index", "guide/the-loop", "guide/settings"]);
  assert.deepEqual(made.guide.map((known) => known.title), ["The guide", "The loop", "Settings"]);
  assert.deepEqual(made.guide.map(address), ["/guide/", "/guide/the-loop", "/guide/settings"]);
});

test("each package's README is a folder of pages of its own", () => {
  assert.deepEqual(made.agent.map((known) => known.path), ["agent/index", "agent/a-tool"]);
  assert.deepEqual(made.observer.map((known) => known.path), ["observer/index", "observer/trace-a-provider"]);
  assert.deepEqual(made.fallback.map((known) => known.path), ["fallback/index", "fallback/when-the-first-fails"]);
  assert.deepEqual(made.anthropic.map((known) => known.path), ["anthropic/index", "anthropic/betas"]);
  assert.deepEqual(made.openai.map((known) => known.path), ["openai/index", "openai/settings"]);
  assert.deepEqual(made.chat.map((known) => known.path), ["chat-completions/index", "chat-completions/the-name"]);
  assert.deepEqual(made.gemini.map((known) => known.path), ["gemini/index", "gemini/thinking"]);
  assert.match(page("agent/index").text, /\[the loop\]\(\/guide\/the-loop\)/);
});

test("a section's heading becomes its page's title, and the headings under it rise with it", () => {
  assert.match(page("guide/the-loop").text, /^# The loop\n/);
  assert.match(page("guide/the-loop").text, /\n## When it throws\n/);
});

test("a link to a README leads to its opening page, and a link to a section leads to that section's page", () => {
  assert.match(made.start.text, /\[the guide\]\(\/guide\/\)/);
  assert.match(made.start.text, /\[how it loops\]\(\/guide\/the-loop\)/);
  assert.match(page("guide/index").text, /\[the loop\]\(\/guide\/the-loop\)/);
  assert.match(page("anthropic/index").text, /\[the guide\]\(\/guide\/\)/);
});

test("a link to a heading inside a section leads to that heading on the section's page", () => {
  assert.match(page("guide/the-loop").text, /\[throw\]\(\/guide\/the-loop#when-it-throws\)/);
});

test("a full address of another README in the repo leads to the site", () => {
  assert.match(page("guide/the-loop").text, /\[betas\]\(\/anthropic\/betas\)/);
  assert.match(page("openai/index").text, /\[Anthropic's\]\(\/anthropic\/betas\)/);
  assert.match(page("chat-completions/index").text, /\[the other\]\(\/openai\/settings\)/);
  assert.match(page("observer/index").text, /\[an agent\]\(\/agent\/a-tool\)/);
  assert.match(page("fallback/index").text, /\[trace it\]\(\/observer\/trace-a-provider\)/);
});

test("a heading numbered in the whole README is found under the name it has on its page", () => {
  assert.match(page("guide/settings").text, /\[what was tried here\]\(\/guide\/settings#what-has-been-tried\)/);
});

test("a link to what the site does not hold leads to GitHub", () => {
  assert.match(made.start.text, /\[the demo\]\(https:\/\/github\.com\/shovon\/ai-patterns\/blob\/main\/demo\/app\)/);
  assert.match(
    made.start.text,
    /\[working on it\]\(https:\/\/github\.com\/shovon\/ai-patterns\/blob\/main\/README\.md#working-on-it\)/,
  );
});

test("a link out of the repo is left as it is", () => {
  assert.match(page("guide/settings").text, /\[the site\]\(https:\/\/example\.com\/#top\)/);
});

test("a link to a heading that is not there throws, and says which", () => {
  const broken = { ...guide, text: `${guide.text}\n\nSee [nothing](#no-such-heading).` };
  assert.throws(() => site({ start, guide: broken, agent, observer, fallback, anthropic, openai, chat, gemini }), /packages\/conversation\/README\.md links to #no-such-heading/);
});

test("a link to the site by its full address leads to the same page from within", () => {
  assert.match(page("guide/settings").text, /\[a closer look\]\(\/a-closer-look\/settings#why\)/);
});

test("a page written for the site is taken as it is, and named by its first heading", () => {
  const text = "# What a history is `waiting` on\n\nSee [the loop](/guide/the-loop).";
  assert.deepEqual(written("a-closer-look/waiting.md", text), {
    path: "a-closer-look/waiting",
    title: "What a history is waiting on",
    text,
  });
});

test("the pages of one folder are those named first, in that order, then the rest by path", () => {
  const files = new Map([
    ["patterns/tracing.md", "# Tracing"],
    ["patterns/an-agent.md", "# An agent"],
    ["patterns/a-router.md", "# A router"],
    ["patterns/index.md", "# Patterns"],
    ["patterns/an-agent.test.ts", "// not a page"],
    ["a-closer-look/waiting.md", "# Waiting"],
  ]);
  assert.deepEqual(
    writtenIn("patterns", files, ["index", "an-agent"]).map((page) => page.path),
    ["patterns/index", "patterns/an-agent", "patterns/a-router", "patterns/tracing"],
  );
  assert.deepEqual(writtenIn("a-closer-look", files).map((page) => page.title), ["Waiting"]);
  assert.deepEqual(writtenIn("nowhere", files), []);
});
