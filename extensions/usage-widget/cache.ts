import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Best-effort disk-backed last-good cache. Mirrors the design in
// stevejkang/opencode-claude-usage (MIT) — this widget's own in-memory
// last-good fallback (see index.ts's refreshUsage()) only survives within
// one omp process, so a brand-new session's very first fetch has nothing to
// fall back to if it hits a transient failure (e.g. a 429). Seeding from a
// recent disk cache closes that gap without ever blocking a live refresh.
const CACHE_DIR = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "omp-usage-widget");
const CACHE_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes, same TTL as the reference plugin

interface CacheEntry<T> {
  data: T;
  cachedAt: number;
}

export function readCache<T>(key: string): T | null {
  try {
    const entry = JSON.parse(readFileSync(join(CACHE_DIR, `${key}.json`), "utf8")) as CacheEntry<T>;
    if (Date.now() - entry.cachedAt > CACHE_MAX_AGE_MS) return null;
    return entry.data;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, data: T): void {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    const entry: CacheEntry<T> = { data, cachedAt: Date.now() };
    writeFileSync(join(CACHE_DIR, `${key}.json`), JSON.stringify(entry));
  } catch {
    // best-effort only — a cache miss just means no seed data, never a crash
  }
}
