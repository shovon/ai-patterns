// XDG storage seam: resolves ~/.config/freehand/models.json and per-cwd session files
// under ~/.local/share/freehand/sessions/<cwd-slug>/ so target repositories stay clean.

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isText, parseMessages, type AnyMessage } from "@ai-patterns/conversation";

export type XdgPaths = {
  readonly configDir: string;
  readonly dataDir: string;
  readonly modelsFile: string;
  readonly sessionsRoot: string;
};

export function resolveXdgPaths(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): XdgPaths {
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  const dataHome = env.XDG_DATA_HOME || join(home, ".local", "share");
  const configDir = join(configHome, "freehand");
  const dataDir = join(dataHome, "freehand");
  return {
    configDir,
    dataDir,
    modelsFile: join(configDir, "models.json"),
    sessionsRoot: join(dataDir, "sessions"),
  };
}

/** Stable, filesystem-safe directory name scoped to a working directory. */
export function cwdSlug(cwd: string): string {
  const abs = resolve(cwd);
  const name = basename(abs).replace(/[^a-zA-Z0-9._-]+/g, "-") || "root";
  const hash = createHash("sha256").update(abs).digest("hex").slice(0, 10);
  return `${name}-${hash}`;
}

export function sessionsDirForCwd(cwd: string, paths: XdgPaths): string {
  return join(paths.sessionsRoot, cwdSlug(cwd));
}

export function newSessionFile(cwd: string, paths: XdgPaths): string {
  const dir = sessionsDirForCwd(cwd, paths);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);
  return join(dir, `${stamp}-${randomUUID().slice(0, 8)}.json`);
}

export type SessionSummary = {
  readonly id: string;
  readonly file: string;
  readonly updatedAt: Date;
  readonly messageCount: number;
  readonly preview: string;
};

const firstUserPreview = (messages: readonly AnyMessage[]): string => {
  const first = messages.find((m) => m.from === "user");
  if (!first) return "(empty session)";
  const text = first.content
    .filter(isText)
    .map((p) => p.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "(non-text prompt)";
  return text.length > 72 ? `${text.slice(0, 71)}…` : text;
};

/** Lists valid sessions for `cwd`, newest first. */
export function listSessions(cwd: string, paths: XdgPaths): SessionSummary[] {
  const dir = sessionsDirForCwd(cwd, paths);
  if (!existsSync(dir)) return [];
  const entries: SessionSummary[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || name.endsWith(".tmp")) continue;
    const file = join(dir, name);
    try {
      const st = statSync(file);
      if (!st.isFile()) continue;
      const messages = parseMessages(JSON.parse(readFileSync(file, "utf8")));
      entries.push({
        id: name.slice(0, -".json".length),
        file,
        updatedAt: st.mtime,
        messageCount: messages.length,
        preview: firstUserPreview(messages),
      });
    } catch {
      // Skip corrupt/partial files in listing.
    }
  }
  entries.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return entries;
}

export function latestSession(
  cwd: string,
  paths: XdgPaths,
): SessionSummary | undefined {
  return listSessions(cwd, paths)[0];
}
