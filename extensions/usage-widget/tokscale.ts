import { execFile } from "node:child_process";

// Ported from stevejkang/opencode-tokscale (MIT) — shells out to the
// `tokscale` CLI (github.com/junhoyeo/tokscale, `npm i -g @tokscale/cli`)
// instead of hitting any network API: tokscale itself parses each
// provider's local usage logs and reports token counts + USD cost.
//
// The reference plugin filters to opencode's own traffic (`-c opencode`),
// so its widget shows "cost from opencode only". This widget deliberately
// does NOT filter by client — tokscale sees every AI CLI tool on the
// machine (`claude`/`opencode`/`pi`/...), and the point here is one "total
// AI tooling spend" figure, not a per-tool silo. (An earlier version
// filtered to `-c pi`, this harness's own client id, but that just made
// this widget's number diverge from — and get confused with — the
// opencode-tokscale widget's own opencode-only figure, for no benefit.)
const TOKSCALE_TIMEOUT_MS = 15_000;

export type TokscalePeriod = "today" | "week" | "month";

export interface TokscaleUsage {
  totalTokens: number;
  totalCost: number;
  totalMessages: number;
}

export type TokscaleAvailability = "unknown" | "available" | "not-installed";

let cachedAvailability: TokscaleAvailability = "unknown";

function execTokscale(args: string[]): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  execFile("tokscale", args, { timeout: TOKSCALE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) => {
    resolve(error || !stdout ? null : stdout);
  });
  return promise;
}

/** Synchronous snapshot of the last `detectTokscale()` result — "unknown"
 *  until the first check completes. Lets the renderer show a distinct
 *  install-prompt state without awaiting inside a render pass. */
export function getCachedAvailability(): TokscaleAvailability {
  return cachedAvailability;
}

/** Cached across calls within a process — `which tokscale` never changes mid-session. */
export async function detectTokscale(): Promise<TokscaleAvailability> {
  if (cachedAvailability !== "unknown") return cachedAvailability;
  const { promise: found, resolve: resolveFound } = Promise.withResolvers<boolean>();
  execFile("which", ["tokscale"], { timeout: 5000 }, error => resolveFound(!error));
  cachedAvailability = (await found) ? "available" : "not-installed";
  return cachedAvailability;
}

const PERIOD_FLAGS: Record<TokscalePeriod, string> = { today: "--today", week: "--week", month: "--month" };

export async function fetchTokscaleUsage(period: TokscalePeriod): Promise<TokscaleUsage | null> {
  const availability = await detectTokscale();
  if (availability !== "available") return null;

  const stdout = await execTokscale(["models", "--json", PERIOD_FLAGS[period], "--no-spinner"]);
  if (!stdout) return null;

  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    const totalInput = raw.totalInput;
    const totalOutput = raw.totalOutput;
    const totalCacheRead = raw.totalCacheRead;
    const totalCacheWrite = raw.totalCacheWrite;
    const totalCost = raw.totalCost;
    const totalMessages = raw.totalMessages;
    if (
      typeof totalInput !== "number" ||
      typeof totalOutput !== "number" ||
      typeof totalCacheRead !== "number" ||
      typeof totalCacheWrite !== "number" ||
      typeof totalCost !== "number" ||
      typeof totalMessages !== "number"
    ) {
      return null;
    }
    return { totalTokens: totalInput + totalOutput + totalCacheRead + totalCacheWrite, totalCost, totalMessages };
  } catch {
    return null;
  }
}

export function formatTokens(count: number): string {
  if (count <= 0) return "0";
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatCost(cost: number): string {
  if (cost <= 0) return "$0.00";
  return currencyFormatter.format(cost);
}
