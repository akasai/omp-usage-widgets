import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Ported from omp's own openai-codex usage provider
// (packages/ai/src/usage/openai-codex.ts) — same ~/.codex/auth.json the Codex
// CLI already stores, hitting the same wham/usage endpoint it uses internally.
const AUTH_FILE = join(homedir(), ".codex", "auth.json");
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

export interface CodexWindow {
  usedPercent: number | null;
  resetsAt: string | null;
  windowSeconds: number | null;
}

export interface CodexUsage {
  /** Every window-shaped entry found under `rate_limit`, in display order
   *  (primary/secondary pinned first, anything OpenAI adds later follows). */
  windows: CodexWindow[];
}

function readCreds(): { accessToken: string; accountId?: string } | null {
  try {
    const raw = JSON.parse(readFileSync(AUTH_FILE, "utf8"));
    const accessToken = raw?.tokens?.access_token;
    if (typeof accessToken !== "string") return null;
    return { accessToken, accountId: raw?.tokens?.account_id };
  } catch {
    return null;
  }
}

function toWindow(w: unknown): CodexWindow | null {
  if (typeof w !== "object" || w === null) return null;
  const entry = w as { used_percent?: unknown; reset_at?: unknown; reset_after_seconds?: unknown; limit_window_seconds?: unknown };
  if (typeof entry.used_percent !== "number") return null;
  const resetAtMs =
    typeof entry.reset_at === "number"
      ? entry.reset_at * 1000
      : typeof entry.reset_after_seconds === "number"
        ? Date.now() + entry.reset_after_seconds * 1000
        : null;
  return {
    usedPercent: entry.used_percent,
    resetsAt: resetAtMs ? new Date(resetAtMs).toISOString() : null,
    windowSeconds: typeof entry.limit_window_seconds === "number" ? entry.limit_window_seconds : null,
  };
}

async function requestCodexUsage(creds: { accessToken: string; accountId?: string }): Promise<CodexUsage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.accessToken}`,
    "User-Agent": "OpenCode-Status-Plugin/1.0",
  };
  if (creds.accountId) headers["ChatGPT-Account-Id"] = creds.accountId;
  const res = await fetch(USAGE_URL, { headers, signal: controller.signal });
  clearTimeout(timer);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${(await res.text()).slice(0, 300)}`);
  }
  const raw: unknown = await res.json();
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`non-object JSON response: ${JSON.stringify(raw).slice(0, 200)}`);
  }
  const rate = (raw as Record<string, unknown>).rate_limit;
  if (typeof rate !== "object" || rate === null) return { windows: [] };

  // Discover every window-shaped entry under rate_limit instead of
  // hardcoding primary_window/secondary_window, so sections OpenAI adds or
  // renames later show up without a code change. Known keys are pinned
  // first for stable ordering.
  const windows: CodexWindow[] = [];
  const seen = new Set<string>();
  const pushWindow = (key: string, value: unknown) => {
    if (seen.has(key)) return;
    const w = toWindow(value);
    if (!w) return;
    seen.add(key);
    windows.push(w);
  };
  const rateRecord = rate as Record<string, unknown>;
  for (const key of ["primary_window", "secondary_window"]) pushWindow(key, rateRecord[key]);
  for (const [key, value] of Object.entries(rateRecord)) pushWindow(key, value);
  return { windows };
}

// The wham/usage endpoint occasionally returns a 200 with an empty body
// (observed: `res.json()` throwing "Unexpected end of JSON input") even
// though the credentials and connection are fine. One quick retry clears it
// instead of leaving the widget on "not signed in" until the next scheduled
// refresh (up to `refreshMs`, default 60s).
const RETRY_DELAY_MS = 300;

export async function fetchCodexUsage(): Promise<CodexUsage | null> {
  const creds = readCreds();
  if (!creds) return null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await requestCodexUsage(creds);
    } catch {
      if (attempt === 2) return null;
      const { promise: delay, resolve: resolveDelay } = Promise.withResolvers<void>();
      setTimeout(resolveDelay, RETRY_DELAY_MS);
      await delay;
    }
  }
  return null;
}

/** Codex windows aren't a fixed 5h/7d pair like Claude's — the API reports an
 *  arbitrary seconds duration per window, so the label has to be derived. */
export function windowLabel(seconds: number | null): string {
  if (seconds == null) return "?";
  const days = seconds / 86400;
  if (days >= 1) return `${Math.round(days)}d`;
  return `${Math.max(1, Math.round(seconds / 3600))}h`;
}
