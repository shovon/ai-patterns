// XDG storage seam: resolves ~/.config/ai-patterns/{models,auth,settings}.json and
// per-cwd session files under ~/.local/share/ai-patterns/sessions/<cwd-slug>/ so target repositories stay clean.

import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isText, parseMessages, type AnyMessage } from "@ai-patterns/conversation";

export type XdgPaths = {
  readonly configDir: string;
  readonly dataDir: string;
  readonly modelsFile: string;
  readonly authFile: string;
  readonly settingsFile: string;
  readonly sessionsRoot: string;
};

export function resolveXdgPaths(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): XdgPaths {
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  const dataHome = env.XDG_DATA_HOME || join(home, ".local", "share");
  const configDir = join(configHome, "ai-patterns");
  const dataDir = join(dataHome, "ai-patterns");
  return {
    configDir,
    dataDir,
    modelsFile: join(configDir, "models.json"),
    authFile: join(configDir, "auth.json"),
    settingsFile: join(configDir, "settings.json"),
    sessionsRoot: join(dataDir, "sessions"),
  };
}

// ── Credential storage (`auth.json`, dir 0700 / file 0600) ──────────────────

export type AuthEntry = {
  readonly type: "api_key";
  readonly key: string;
};

export type AuthStore = Record<string, AuthEntry>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function loadAuthStore(authFile: string): {
  store: AuthStore;
  error?: string;
} {
  if (!existsSync(authFile)) return { store: {} };
  try {
    const raw: unknown = JSON.parse(readFileSync(authFile, "utf8"));
    if (!isPlainObject(raw)) {
      return { store: {}, error: "auth.json must contain a JSON object." };
    }
    const store: AuthStore = {};
    for (const [providerId, entry] of Object.entries(raw)) {
      if (
        isPlainObject(entry) &&
        entry.type === "api_key" &&
        typeof entry.key === "string" &&
        entry.key.length > 0
      ) {
        store[providerId] = { type: "api_key", key: entry.key };
      }
    }
    return { store };
  } catch (err) {
    return {
      store: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function saveAuthStore(authFile: string, store: AuthStore): void {
  const dir = dirname(authFile);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = `${authFile}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(tmp, 0o600);
  renameSync(tmp, authFile);
}

export function setAuthApiKey(
  authFile: string,
  providerId: string,
  apiKey: string,
): AuthStore {
  const { store } = loadAuthStore(authFile);
  const next: AuthStore = {
    ...store,
    [providerId]: { type: "api_key", key: apiKey },
  };
  saveAuthStore(authFile, next);
  return next;
}

export function removeAuthEntry(
  authFile: string,
  providerId: string,
): { store: AuthStore; removed: boolean } {
  const { store } = loadAuthStore(authFile);
  if (!(providerId in store)) {
    return { store, removed: false };
  }
  const next: AuthStore = { ...store };
  delete next[providerId];
  saveAuthStore(authFile, next);
  return { store: next, removed: true };
}

// ── User preferences (`settings.json`) ──────────────────────────────────────

export type FreehandSettings = {
  readonly defaultModel?: string;
};

export function loadSettings(settingsFile: string): {
  settings: FreehandSettings;
  error?: string;
} {
  if (!existsSync(settingsFile)) return { settings: {} };
  try {
    const raw: unknown = JSON.parse(readFileSync(settingsFile, "utf8"));
    if (!isPlainObject(raw)) {
      return {
        settings: {},
        error: "settings.json must contain a JSON object.",
      };
    }
    const defaultModel =
      typeof raw.defaultModel === "string" && raw.defaultModel.trim().length > 0
        ? raw.defaultModel.trim()
        : undefined;
    return {
      settings: {
        ...(defaultModel !== undefined && { defaultModel }),
      },
    };
  } catch (err) {
    return {
      settings: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function saveSettings(
  settingsFile: string,
  patch: Partial<FreehandSettings>,
): FreehandSettings {
  let existing: Record<string, unknown> = {};
  if (existsSync(settingsFile)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(settingsFile, "utf8"));
      if (isPlainObject(parsed)) existing = { ...parsed };
    } catch {
      // Overwrite corrupt settings file on explicit save.
    }
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete existing[k];
    else existing[k] = v;
  }
  const dir = dirname(settingsFile);
  mkdirSync(dir, { recursive: true });
  const tmp = `${settingsFile}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  renameSync(tmp, settingsFile);

  const defaultModel =
    typeof existing.defaultModel === "string" &&
    existing.defaultModel.trim().length > 0
      ? existing.defaultModel.trim()
      : undefined;
  return {
    ...(defaultModel !== undefined && { defaultModel }),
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
