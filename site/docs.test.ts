// Verifies that every `<<< path#region` snippet inclusion in `site/docs/`
// references an existing file and a properly closed `#region`/`#endregion` pair.
// VitePress does not fail the build on missing snippet files or regions.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const docsDir = fileURLToPath(new URL("./docs", import.meta.url));

const markdownFiles = readdirSync(docsDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
  .map((entry) => relative(docsDir, join(entry.parentPath, entry.name)))
  .sort();

test("site/docs contains markdown pages", () => {
  assert.notEqual(markdownFiles.length, 0);
});

for (const page of markdownFiles) {
  test(`${page} includes only valid snippet regions`, () => {
    const pagePath = join(docsDir, page);
    const text = readFileSync(pagePath, "utf8");
    const includes = [...text.matchAll(/^<<< (\S+?)#([\w-]+)$/gm)];

    for (const [line, targetPath, region] of includes) {
      const resolved = join(dirname(pagePath), targetPath!);
      let source: string;
      try {
        source = readFileSync(resolved, "utf8");
      } catch {
        assert.fail(`${line}: referenced file does not exist (${resolved})`);
      }
      assert.match(source, new RegExp(`^// #region ${region}$`, "m"), `${line}: missing #region ${region} in ${targetPath}`);
      assert.match(source, new RegExp(`^// #endregion ${region}$`, "m"), `${line}: unclosed #region ${region} in ${targetPath}`);
    }

    const totalIncludeLines = text.split("\n").filter((line) => line.startsWith("<<<")).length;
    assert.equal(includes.length, totalIncludeLines, `${page}: every <<< directive must specify a #region`);
  });
}
