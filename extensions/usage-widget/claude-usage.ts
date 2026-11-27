import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Ported from https://github.com/stevejkang/opencode-claude-usage (MIT) —
// same OAuth token Claude Code already stores locally, no special API needed.
const CREDENTIALS_FILE = join(homedir(), ".claude", ".credentials.json");
const KEYCHAIN_SERVICE = "Claude Code-credentials";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

export interface UsageWindow {
  utilization: number | null;
  resetsAt: string | null;
}

/** One usage section discovered from the response, in display order. */
export interface LabeledWindow {
  /** Display label: derived from the payload key ("5h", "7d", ...) or the
   *  model family display name for scoped rows ("Fable", "Opus", ...). */
  label: string;
  window: UsageWindow;
}

export interface ClaudeUsage {
  windows: LabeledWindow[];
}

/** Known payload-key spellings; unknown keys fall back to a readable form of
 *  the key itself so newly-added sections render without a code change. */
const BUCKET_KEY_LABELS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "7d",
};

function labelForBucketKey(key: string): string {
  return BUCKET_KEY_LABELS[key] ?? key.replace(/^five_hour/, "5h").replace(/^seven_day/, "7d").replace(/_/g, " ");
}

function extractToken(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    const inner = parsed.claudeAiOauth ?? parsed;
    return typeof inner?.accessToken === "string" ? inner.accessToken : null;
  } catch {
    return null;
  }
}

function readKeychainToken(): Promise<string | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise(resolve => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
      { timeout: 5000 },
      (error, stdout) => resolve(error || !stdout ? null : extractToken(stdout.trim())),
    );
  });
}

async function getToken(): Promise<string | null> {
  const envToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (envToken) return envToken;
  try {
    return extractToken(readFileSync(CREDENTIALS_FILE, "utf8"));
  } catch {
    return readKeychainToken();
  }
}

export async function fetchClaudeUsage(): Promise<ClaudeUsage | null> {
  const token = await getToken();
  if (!token) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.0",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    if (typeof raw !== "object" || raw === null) return null;
    const payload = raw as Record<string, unknown>;

    const toWindow = (w: unknown): UsageWindow | null => {
      if (typeof w !== "object" || w === null) return null;
      const bucket = w as { utilization?: unknown; resets_at?: unknown };
      return {
        utilization: typeof bucket.utilization === "number" ? bucket.utilization : null,
        resetsAt: typeof bucket.resets_at === "string" ? bucket.resets_at : null,
      };
    };

    // Discover every top-level usage bucket instead of hardcoding
    // five_hour/seven_day: any object value carrying a numeric `utilization`
    // is a renderable section. Known keys get compact labels; unknown keys
    // (whatever Anthropic adds next) fall back to a readable form of the key.
    // five_hour/seven_day are pinned first for stable ordering.
    const windows: LabeledWindow[] = [];
    const seen = new Set<string>();
    const pushBucket = (key: string, value: unknown) => {
      const w = toWindow(value);
      if (!w || w.utilization === null || seen.has(key)) return;
      seen.add(key);
      windows.push({ label: labelForBucketKey(key), window: w });
    };
    for (const key of ["five_hour", "seven_day"]) pushBucket(key, payload[key]);
    for (const [key, value] of Object.entries(payload)) pushBucket(key, value);

    // Model-scoped caps (Opus/Sonnet/Fable/Mythos/...). The legacy per-model
    // keys (`seven_day_opus`/`seven_day_sonnet`) are permanently null since
    // 2026-07-02; scoped rows now arrive only as generic `limits[]` entries
    // with the family named by `scope.model.display_name`
    // (see pi-ai/src/usage/claude.ts). Unlike that core parser — which drops
    // `is_active === false` rows because the native status line only shows
    // the single currently-binding limit — this widget lists every
    // model-scoped bucket that has real data, active or not, so a new
    // category (e.g. Fable) shows up the moment Anthropic starts reporting
    // it instead of waiting for it to become the binding constraint.
    if (Array.isArray(payload.limits)) {
      for (const rawEntry of payload.limits as unknown[]) {
        if (typeof rawEntry !== "object" || rawEntry === null) continue;
        const entry = rawEntry as {
          kind?: unknown;
          percent?: unknown;
          resets_at?: unknown;
          scope?: { model?: { display_name?: unknown } | null } | null;
        };
        if (typeof entry.kind !== "string") continue;
        if (typeof entry.percent !== "number") continue;
        const label = entry.scope?.model?.display_name;
        if (typeof label !== "string" || !label.trim() || seen.has(label)) continue;
        seen.add(label);
        windows.push({
          label: label.trim(),
          window: {
            utilization: entry.percent,
            resetsAt: typeof entry.resets_at === "string" ? entry.resets_at : null,
          },
        });
      }
    }

    return { windows };
  } catch {
    return null;
  }
}

/** Same thresholds as the native status line's usage segment. */
export function pickUsageColor(percent: number): "muted" | "warning" | "error" {
  if (percent >= 80) return "error";
  if (percent >= 50) return "warning";
  return "muted";
}

export function formatResetIn(isoString: string | null): string {
  if (!isoString) return "—";
  const diffMs = new Date(isoString).getTime() - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return "now";
  const totalMin = Math.floor(diffMs / 60000);
  const h = Math.floor(totalMin / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${totalMin % 60}m`;
  return `${totalMin}m`;
}

const BAR_WIDTH = 6;
const FILLED_CHAR = "▰";
const EMPTY_CHAR = "▱";

export function formatBar(utilization: number | null, width: number = BAR_WIDTH): string {
  if (utilization == null) return EMPTY_CHAR.repeat(width);
  const clamped = Math.max(0, Math.min(100, utilization));
  const filled = Math.round((clamped / 100) * width);
  return FILLED_CHAR.repeat(filled) + EMPTY_CHAR.repeat(width - filled);
}
