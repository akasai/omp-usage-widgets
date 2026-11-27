import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { FG_DEFAULT, fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { resolveSeparator } from "../shared/appearance";
import { loadUsageWidgetConfig, type UsageWidgetConfig } from "../shared/config";
import { readCache, writeCache } from "./cache";
import { fetchClaudeUsage, formatBar, formatResetIn, pickUsageColor, type ClaudeUsage, type UsageWindow } from "./claude-usage";
import { fetchCodexUsage, windowLabel, type CodexUsage, type CodexWindow } from "./codex-usage";
import {
  fetchTokscaleUsage,
  formatCost,
  getCachedAvailability,
  type TokscaleUsage,
} from "./tokscale";

const WIDGET_KEY = "usage-widget";

// Provider identities stay recognizable across theme switches.
const CLAUDE_ORANGE = "#D97757";
const CODEX_GREEN = "#10A37F";

// Keep the last successful usage snapshot across process restarts.
let claudeUsage: ClaudeUsage | null = readCache<ClaudeUsage>("claude");
let claudeUsageLoaded = false;
let codexUsage: CodexUsage | null = readCache<CodexUsage>("codex");
let codexUsageLoaded = false;
let tokscaleToday: TokscaleUsage | null = readCache<TokscaleUsage>("tokscale-today");
let tokscaleWeek: TokscaleUsage | null = readCache<TokscaleUsage>("tokscale-week");
let tokscaleMonth: TokscaleUsage | null = readCache<TokscaleUsage>("tokscale-month");
let tokscaleLoaded = false;

function windowSegment(theme: Theme, label: string, w: UsageWindow | null): string {
  if (w?.utilization == null) return theme.fg("muted", `${label} —`);
  const color = pickUsageColor(w.utilization);
  const bar = theme.fg(color, formatBar(w.utilization));
  const pct = theme.fg(color, `${Math.round(w.utilization)}%`);
  const reset = theme.fg("muted", `(${formatResetIn(w.resetsAt)})`);
  return `${label} ${bar} ${pct} ${reset}`;
}

function codexWindowSegment(theme: Theme, w: CodexWindow | null): string {
  const label = windowLabel(w?.windowSeconds ?? null);
  if (w?.usedPercent == null) return theme.fg("muted", `${label} —`);
  const color = pickUsageColor(w.usedPercent);
  const bar = theme.fg(color, formatBar(w.usedPercent));
  const pct = theme.fg(color, `${Math.round(w.usedPercent)}%`);
  const reset = theme.fg("muted", `(${formatResetIn(w.resetsAt)})`);
  return `${label} ${bar} ${pct} ${reset}`;
}

// Fit all available cost periods into one right-aligned pill.
function renderCostSegment(ctx: ExtensionContext, config: UsageWidgetConfig): string | null {
  if (!tokscaleLoaded) return null;
  const theme = ctx.ui.theme;
  const icon = theme.fg("accent", theme.symbols.icon("cost"));
  const { dot: dotGlyph, rightCap } = resolveSeparator(config.separator, theme);
  const dot = theme.fg("statusLineSep", dotGlyph);

  let inner: string;
  if (getCachedAvailability() === "not-installed") {
    inner = `${icon} ${theme.fg("muted", "tokscale not installed")}`;
  } else if (tokscaleToday === null && tokscaleWeek === null && tokscaleMonth === null) {
    return null;
  } else {
    const period = (label: string, usage: TokscaleUsage | null): string | null =>
      usage === null ? null : `${theme.fg("muted", label)} ${formatCost(usage.totalCost)}`;
    const parts = [period("Today", tokscaleToday), period("Wk", tokscaleWeek), period("Mo", tokscaleMonth)].filter(
      (part): part is string => part !== null,
    );
    inner = `${icon} ${parts.join(` ${dot} `)}`;
  }

  if (config.transparent) return ` ${inner} `;

  const pill = theme.bg("statusLineBg", ` ${inner} `);
  if (!rightCap) return pill;

  const leftTip = bgTipGlyph(theme, rightCap);
  return `${leftTip}${pill}`;
}

// Paint the powerline tip in the pill's background color.
function bgTipGlyph(theme: Theme, glyph: string): string {
  return `${fgSgr(theme.hex("statusLineBg"), theme.depth)}${glyph}${FG_DEFAULT}`;
}

function renderLine(ctx: ExtensionContext, config: UsageWidgetConfig): string {
  const theme = ctx.ui.theme;
  const { dot: dotGlyph, cap } = resolveSeparator(config.separator, theme);
  const dot = theme.fg("statusLineSep", dotGlyph);

  const brandGlyph = theme.symbols.icon("omp");
  const timeGlyph = theme.symbols.icon("time");

  // Show every usage window reported by the provider.
  const providerPart = (label: string, brandHex: string, loaded: boolean, segments: string[] | null): string =>
    `${fgSgr(brandHex, theme.depth)}${timeGlyph} ${label}${FG_DEFAULT} ${dot} ${
      !loaded
        ? theme.fg("muted", "loading…")
        : segments === null
          ? theme.fg("muted", "not signed in")
          : segments.length === 0
            ? theme.fg("muted", "no data")
            : segments.join(` ${dot} `)
    }`;

  const claudePart = config.showClaude
    ? providerPart(
        "Claude",
        CLAUDE_ORANGE,
        claudeUsageLoaded,
        claudeUsage === null ? null : claudeUsage.windows.map(w => windowSegment(theme, w.label, w.window)),
      )
    : null;

  const codexPart = config.showCodex
    ? providerPart(
        "Codex",
        CODEX_GREEN,
        codexUsageLoaded,
        codexUsage === null ? null : codexUsage.windows.map(w => codexWindowSegment(theme, w)),
      )
    : null;

  // Keep the logo's extra trailing space to match the native status line.
  const logo = brandGlyph ? `${theme.fg("accent", brandGlyph)} ` : null;
  const inner = [logo, claudePart, codexPart].filter(Boolean).join(` ${dot} `);
  if (config.transparent) return ` ${inner} `;

  const pill = theme.bg("statusLineBg", ` ${inner} `);
  if (!cap) return pill;

  const rightTip = bgTipGlyph(theme, cap);
  return `${pill}${rightTip}`;
}

function render(ctx: ExtensionContext) {
  if (!ctx.hasUI) return;
  const config = loadUsageWidgetConfig(ctx.cwd);
  // Use raw rows so the frame reaches both edges without the widget's text padding.
  const theme = ctx.ui.theme;
  const box = theme.symbols.box;
  const cornerLeft = theme.fg("border", box.topLeft);
  const cornerRight = theme.fg("border", box.topRight);
  const rule = (count: number) => theme.fg("border", box.horizontal.repeat(Math.max(0, count)));
  const leftCore = `${rule(config.leftInset)}${renderLine(ctx, config)}`;
  const rightSegment = config.showCost ? renderCostSegment(ctx, config) : null;
  const rightCore = rightSegment === null ? null : `${rightSegment}${rule(config.rightInset)}`;
  const leftWidth = visibleWidth(leftCore);
  const rightWidth = rightCore === null ? 0 : visibleWidth(rightCore);
  ctx.ui.setWidget(
    WIDGET_KEY,
    () => ({
      render: (width: number): readonly string[] => {
        const remaining = Math.max(0, width - 2) - leftWidth;
        const gap = remaining - rightWidth;
        const body = rightCore !== null && gap >= 1
          ? `${leftCore}${rule(gap)}${rightCore}`
          : `${leftCore}${rule(remaining)}`;
        return [`${cornerLeft}${body}${cornerRight}`];
      },
    }),
    { placement: "aboveEditor" },
  );
}

async function refreshUsage(ctx: ExtensionContext) {
  const config = loadUsageWidgetConfig(ctx.cwd);
  const [claude, codex, today, week, month] = await Promise.all([
    config.showClaude ? fetchClaudeUsage() : Promise.resolve(null),
    config.showCodex ? fetchCodexUsage() : Promise.resolve(null),
    config.showCost ? fetchTokscaleUsage("today") : Promise.resolve(null),
    config.showCost ? fetchTokscaleUsage("week") : Promise.resolve(null),
    config.showCost ? fetchTokscaleUsage("month") : Promise.resolve(null),
  ]);
  // Failed fetches leave the last successful snapshot intact.
  if (claude !== null) {
    claudeUsage = claude;
    writeCache("claude", claude);
  }
  claudeUsageLoaded = true;
  if (codex !== null) {
    codexUsage = codex;
    writeCache("codex", codex);
  }
  codexUsageLoaded = true;
  if (today !== null) {
    tokscaleToday = today;
    writeCache("tokscale-today", today);
  }
  if (week !== null) {
    tokscaleWeek = week;
    writeCache("tokscale-week", week);
  }
  if (month !== null) {
    tokscaleMonth = month;
    writeCache("tokscale-month", month);
  }
  // A completed attempt can reveal the install prompt even without cost data.
  tokscaleLoaded = true;
  render(ctx);
}

// Pick up theme and settings changes without fetching usage again.
const REDRAW_MS = 3_000;

export default function usageWidget(pi: ExtensionAPI) {
  pi.setLabel("Usage Widget");

  pi.on("session_start", (_event, ctx) => {
    render(ctx);
    const initialRefresh = ctx.setTimeout(() => refreshUsage(ctx), 0);

    // Only the network refresh interval is fixed for the session.
    const { refreshMs } = loadUsageWidgetConfig(ctx.cwd);
    const usageTimer = ctx.setInterval(() => refreshUsage(ctx), refreshMs);
    const redrawTimer = ctx.setInterval(() => render(ctx), REDRAW_MS);
    pi.on("session_shutdown", () => {
      ctx.clearTimer(initialRefresh);
      ctx.clearTimer(usageTimer);
      ctx.clearTimer(redrawTimer);
    });
  });
}
