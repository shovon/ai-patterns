// Verifies that `skills/ai-patterns/`, package `AGENTS.md` files, `package.json`
// `"files"` entries, `README.md` pointers, and generated `llms.txt`/`.md` mirrors
// stay in sync and never drift from `site/docs/`.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { sidebar } from "./.vitepress/config.ts";
import { generateLlmsArtifacts, stripFrontmatter } from "./.vitepress/llms.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const skillDir = join(repoRoot, "skills", "ai-patterns");
const packagesDir = join(repoRoot, "packages");
const conversationDir = join(packagesDir, "conversation");
const docsDir = fileURLToPath(new URL("./docs", import.meta.url));

test("skills/ai-patterns/SKILL.md has valid frontmatter and stays synced with packages/conversation/AGENTS.md", () => {
  const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  assert.match(skillMd, /^---\r?\nname: ai-patterns\r?\ndescription: .+/);

  const expectedAgentsMd = stripFrontmatter(skillMd).replaceAll("references/", "agents/");
  const actualAgentsMd = readFileSync(join(conversationDir, "AGENTS.md"), "utf8");
  assert.equal(
    actualAgentsMd,
    expectedAgentsMd,
    "packages/conversation/AGENTS.md drifted from skills/ai-patterns/SKILL.md",
  );

  // Verify every reference link in both files exists.
  const skillRefs = [...skillMd.matchAll(/references\/([\w-]+\.md)/g)].map((m) => m[1]!);
  assert.ok(skillRefs.length > 0, "SKILL.md should link to focused reference slices");
  for (const ref of skillRefs) {
    assert.ok(
      existsSync(join(skillDir, "references", ref)),
      `Missing skill reference file: skills/ai-patterns/references/${ref}`,
    );
  }

  const agentRefs = [...actualAgentsMd.matchAll(/agents\/([\w-]+\.md)/g)].map((m) => m[1]!);
  assert.deepEqual(agentRefs, skillRefs);
  for (const ref of agentRefs) {
    assert.ok(
      existsSync(join(conversationDir, "agents", ref)),
      `Missing conversation agent slice: packages/conversation/agents/${ref}`,
    );
  }
});

test("skills/ai-patterns/references/* matches packages/conversation/agents/* byte-for-byte", () => {
  const skillRefFiles = readdirSync(join(skillDir, "references"))
    .filter((f) => f.endsWith(".md"))
    .sort();
  const packageAgentFiles = readdirSync(join(conversationDir, "agents"))
    .filter((f) => f.endsWith(".md"))
    .sort();

  assert.deepEqual(packageAgentFiles, skillRefFiles);
  for (const file of skillRefFiles) {
    assert.equal(
      readFileSync(join(conversationDir, "agents", file), "utf8"),
      readFileSync(join(skillDir, "references", file), "utf8"),
      `packages/conversation/agents/${file} drifted from skills/ai-patterns/references/${file}`,
    );
  }
});

test("every package ships AGENTS.md in package.json files and documents it in README.md", () => {
  const packageNames = readdirSync(packagesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  assert.ok(packageNames.length >= 14, `Expected at least 14 packages, found ${packageNames.length}`);

  for (const dir of packageNames) {
    const pkgPath = join(packagesDir, dir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name: string;
      files?: string[];
    };

    const agentsPath = join(packagesDir, dir, "AGENTS.md");
    assert.ok(existsSync(agentsPath), `Missing ${dir}/AGENTS.md`);
    const agentsContent = readFileSync(agentsPath, "utf8");
    assert.ok(agentsContent.trim().length > 100, `${dir}/AGENTS.md is unexpectedly short`);

    assert.ok(
      pkg.files?.includes("AGENTS.md"),
      `${pkg.name} package.json "files" must include "AGENTS.md"`,
    );

    if (dir === "conversation") {
      assert.ok(
        pkg.files?.includes("agents"),
        `@ai-patterns/conversation package.json "files" must include "agents"`,
      );
    } else {
      assert.match(
        agentsContent,
        /node_modules\/@ai-patterns\/conversation\/AGENTS\.md/,
        `${dir}/AGENTS.md must point back to node_modules/@ai-patterns/conversation/AGENTS.md`,
      );
    }

    const readme = readFileSync(join(packagesDir, dir, "README.md"), "utf8");
    assert.match(readme, /## For Coding Agents/, `${dir}/README.md missing "## For Coding Agents"`);
    assert.match(
      readme,
      /node_modules\/@ai-patterns\/conversation\/AGENTS\.md/,
      `${dir}/README.md missing pointer to @ai-patterns/conversation/AGENTS.md`,
    );
  }
});

test("generateLlmsArtifacts expands every <<< #region snippet and produces llms.txt, llms-full.txt, and .md twins", () => {
  const artifacts = generateLlmsArtifacts({
    docsDir,
    base: "/ai-patterns/",
    sidebar,
    coreAgentGuidePath: join(conversationDir, "AGENTS.md"),
  });

  assert.ok(artifacts.twins.size > 30, "Expected .md twins for all docs pages");
  assert.ok(
    artifacts.twins.has("guide/coding-agents.md"),
    "Missing .md twin for guide/coding-agents.md",
  );
  assert.ok(
    artifacts.twins.has("foundations/composition-roots-and-anti-patterns.md"),
    "Missing .md twin for foundations/composition-roots-and-anti-patterns.md",
  );

  for (const [relPath, content] of artifacts.twins) {
    assert.doesNotMatch(
      content,
      /^<<< /m,
      `${relPath} twin still contains an unexpanded <<< directive`,
    );
  }

  assert.match(artifacts.llmsTxt, /^# ai-patterns/m);
  assert.match(artifacts.llmsTxt, /https:\/\/shovon\.github\.io\/ai-patterns\/llms-full\.txt/);
  assert.match(
    artifacts.llmsTxt,
    /https:\/\/shovon\.github\.io\/ai-patterns\/guide\/coding-agents\.md/,
  );

  assert.match(artifacts.llmsFullTxt, /Core Agent Guide \(packages\/conversation\/AGENTS\.md\)/);
  assert.doesNotMatch(
    artifacts.llmsFullTxt,
    /^<<< /m,
    "llms-full.txt still contains an unexpanded <<< directive",
  );
  assert.match(artifacts.llmsFullTxt, /agentWith\(/);
});
