import type { ExtensionAPI, ExtensionContext, Theme } from "@oh-my-pi/pi-coding-agent";
import { visibleWidth } from "@oh-my-pi/pi-tui";
import { readCache, writeCache } from "./cache";
import { fetchClaudeUsage, formatBar, formatResetIn, pickUsageColor, type ClaudeUsage, type UsageWindow } from "./claude-usage";
import { fetchCodexUsage, windowLabel, type CodexUsage, type CodexWindow } from "./codex-usage";
import { loadUsageWidgetConfig, type SeparatorStyle, type UsageWidgetConfig } from "./config";
import {
  fetchTokscaleUsage,
  formatCost,
  getCachedAvailability,
  type TokscaleUsage,
} from "./tokscale";

const WIDGET_KEY = "usage-widget";

// Fixed brand colors instead of theme-palette names: these identify the
// provider itself, not a semantic state, so they should stay put across
// theme switches. Anthropic clay/orange and OpenAI teal-green.
const CLAUDE_ORANGE = "#D97757";
const CODEX_GREEN = "#10A37F";

function fgBrand(theme: Theme, hex: string, text: string): string {
  const ansi = Bun.color(hex, theme.getColorMode() === "truecolor" ? "ansi-16m" : "ansi-256");
  return ansi ? `${ansi}${text}\x1b[39m` : theme.fg("muted", text);
}

// Seeded from the on-disk last-good cache so a brand-new process has
// something to show immediately instead of "not signed in" while the first
// live refresh is in flight (or if it fails, e.g. a transient rate limit).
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

// Right-aligned counterpart to the Claude/Codex pill — ported from
// stevejkang/opencode-tokscale's sidebar rows (which show Today/This
// Week/This Month as three separate rows), condensed onto one line here:
// "Today $X · Wk $Y · Mo $Z". Token counts are dropped to keep three
// periods within the same width budget as the old single-period segment.
// Mirrors the left pill's own bg + powerline tip, just with the tip on its
// *leading* (left) edge instead of trailing, since this pill tapers into
// its own background from the opposite direction (native `endCaps.left` vs
// `endCaps.right` — see resolveSeparator's `rightCap`).
// Missing-dependency state mirrors the reference plugin's own behavior
// (shows an install prompt instead of numbers) rather than the "not signed
// in" wording used for Claude/Codex, since there's no auth involved here.
function renderCostSegment(ctx: ExtensionContext, config: UsageWidgetConfig): string | null {
  if (!tokscaleLoaded) return null;
  const theme = ctx.ui.theme;
  const icon = theme.fg("accent", theme.icon.cost);
  const { dot: dotGlyph, rightCap } = resolveSeparator(config.separator, theme);
  const dot = theme.fg("statusLineSep", dotGlyph);

  let inner: string;
  if (getCachedAvailability() === "not-installed") {
    inner = `${icon} ${theme.fg("muted", "tokscale not installed")}`;
  } else if (tokscaleToday === null && tokscaleWeek === null && tokscaleMonth === null) {
    return null;
  } else {
    // Each period renders independently — if e.g. only "week" failed this
    // refresh (or was never seeded), the other two still show rather than
    // blanking the whole segment (same last-good-per-field philosophy as
    // the Claude/Codex pills).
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

// Native powerline endcaps taper a segment's bg color to a point by drawing
// the cap glyph with fg = that bg's own color, on the terminal's default bg
// (separators.ts: endCaps.useBgAsFg). Theme only exposes fg/bg by name, so we
// lift the bg's RGB out of its ANSI escape and reuse it as a foreground.
function bgTipGlyph(theme: Theme, glyph: string): string {
  const fgAnsi = theme.getBgAnsi("statusLineBg").replace("[48;", "[38;");
  return `${fgAnsi}${glyph}\x1b[39m`;
}

/** Mirrors `getSeparator()` in status-line/separators.ts (not part of the
 *  package's public API, so re-derived here) — only the pieces this widget
 *  needs: the inter-segment dot glyph, the left pill's trailing tip (native
 *  `endCaps.right`), and the right pill's leading tip (native
 *  `endCaps.left`) — mirrored glyphs since a right-side pill tapers into its
 *  own bg from the *opposite* direction. Only powerline styles draw either. */
function resolveSeparator(style: SeparatorStyle, theme: Theme): { dot: string; cap: string | null; rightCap: string | null } {
  switch (style) {
    case "powerline":
      return { dot: theme.sep.powerlineLeft, cap: theme.sep.powerlineLeft, rightCap: theme.sep.powerlineRight };
    case "powerline-thin":
      return { dot: theme.sep.powerlineThinLeft, cap: theme.sep.powerlineLeft, rightCap: theme.sep.powerlineRight };
    case "slash":
      return { dot: theme.sep.slash.trim(), cap: null, rightCap: null };
    case "pipe":
      return { dot: theme.sep.pipe.trim(), cap: null, rightCap: null };
    case "block":
      return { dot: theme.sep.block, cap: null, rightCap: null };
    case "none":
      return { dot: theme.sep.space, cap: null, rightCap: null };
    case "ascii":
      return { dot: theme.sep.asciiLeft, cap: null, rightCap: null };
    default:
      return { dot: theme.sep.powerlineThinLeft, cap: theme.sep.powerlineLeft, rightCap: theme.sep.powerlineRight };
  }
}

function renderLine(ctx: ExtensionContext, config: UsageWidgetConfig): string {
  const theme = ctx.ui.theme;
  const { dot: dotGlyph, cap } = resolveSeparator(config.separator, theme);
  const dot = theme.fg("statusLineSep", dotGlyph);

  // Native leftSegments opens with the "pi" segment (theme.icon.pi, accent
  // color) — mirrored here as our own opening segment for visual parity.
  // Its content is literally "{icon} " (own trailing space baked in), so
  // joined with the usual " {sep} " it reads as icon + 2 spaces + sep, one
  // more than every other segment gap — replicated with the extra space below.
  // `icon.pi` (17.x) was renamed to `icon.omp` in the 18.x symbol set, so the
  // old key now resolves to undefined and printed the literal "undefined".
  // Index-cast so it type-checks against either package version, prefer the
  // new key, fall back to the old one, and skip the glyph if neither exists.
  const iconMap = theme.icon as Record<string, string | undefined>;
  const brandGlyph = iconMap.omp ?? iconMap.pi ?? "";
  const piIcon = brandGlyph ? theme.fg("accent", brandGlyph) : "";

  // Both provider sections are driven entirely by whatever windows the APIs
  // report (Claude: top-level buckets + model-scoped limits[] rows like
  // Fable/Opus; Codex: every rate_limit window) — sections added or removed
  // upstream appear/disappear here without code changes.
  const providerPart = (label: string, brandHex: string, loaded: boolean, segments: string[] | null): string =>
    `${fgBrand(theme, brandHex, `${theme.icon.time} ${label}`)} ${dot} ${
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

  // Native builds ONE bg/fg pair per group and joins every segment inside it
  // (component.ts: bgAnsi/fgAnsi computed once, not per-segment) — so pi icon
  // and both provider sections all sit in the same continuous background
  // block here too, instead of pi/dot floating on the default terminal bg.
  const inner = [brandGlyph ? `${piIcon} ` : null, claudePart, codexPart].filter(Boolean).join(` ${dot} `);
  if (config.transparent) return ` ${inner} `;

  const pill = theme.bg("statusLineBg", ` ${inner} `);
  if (!cap) return pill;

  const rightTip = bgTipGlyph(theme, cap);
  return `${pill}${rightTip}`;
}

function render(ctx: ExtensionContext) {
  if (!ctx.hasUI) return;
  const config = loadUsageWidgetConfig(ctx.cwd);
  // string[] content forces a hardcoded 1-char left/right pad in the harness
  // (extension-ui-controller's Text(line, 1, 0)); we bypass that with a raw
  // component and draw our own "╭──...──╮" corners + leftInset/rightInset
  // margins instead — the native status line gets its corners for free from
  // the editor's own top-border wrapper (`setTopBorderProvider`), which this
  // standalone `aboveEditor` widget has no access to, so we draw them ourselves.
  const theme = ctx.ui.theme;
  const cornerLeft = theme.fg("border", theme.boxRound.topLeft);
  const cornerRight = theme.fg("border", theme.boxRound.topRight);
  const insetRule = (count: number) => theme.fg("border", theme.boxRound.horizontal.repeat(count));
  const leftCore = `${insetRule(config.leftInset)}${renderLine(ctx, config)}`;
  const rightSegment = config.showCost ? renderCostSegment(ctx, config) : null;
  // Mirrors `leftInset`: `rightInset` dashes of margin between the cost
  // pill and the right corner, folded into `rightCore` itself so the width
  // math below is a single measurement.
  const rightCore = rightSegment === null ? null : `${rightSegment}${insetRule(config.rightInset)}`;
  // Built once per refresh/redraw tick (same cadence as before) and closed
  // over here — the widget's own `render(width)` below runs on every repaint
  // the TUI does (far more often, e.g. every keystroke), so it stays pure
  // string math against these two already-built lines instead of re-reading
  // config.yml or rebuilding segments per keystroke.
  ctx.ui.setWidget(
    WIDGET_KEY,
    () => ({
      render: (width: number): readonly string[] => {
        // 2 columns reserved for the corner glyphs themselves.
        const contentWidth = Math.max(0, width - 2);
        const leftWidth = visibleWidth(leftCore);
        // Mirrors the native status line's own `#buildStatusLine` gap fill
        // (component.ts: `gapFill = gapColor + boxRound.horizontal.repeat(gapWidth)`)
        // — a "border"-colored dashed rule instead of blank space. Used both
        // for the real left/right gap and as the fallback fill up to the
        // right corner when the cost segment doesn't fit or is off, so the
        // border reads as one continuous frame either way (mirrors the
        // editor's own top border, which is drawn regardless of content).
        const dashFill = (count: number) => theme.fg("border", theme.boxRound.horizontal.repeat(Math.max(0, count)));
        const gap = rightCore ? contentWidth - leftWidth - visibleWidth(rightCore) : -1;
        const body = gap >= 1 ? `${leftCore}${dashFill(gap)}${rightCore}` : `${leftCore}${dashFill(contentWidth - leftWidth)}`;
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
  // A fetch failure returns null — keep the last-good data (in-memory, or
  // disk-cache-seeded) instead of blanking the widget on a transient blip
  // (mirrors AuthStorage's own last-good `UsageReport` retention on fetch
  // failure). Successes are persisted to disk so the *next* process has a
  // seed too. Only a session's very first fetch, with no cache and nothing
  // in-memory yet, still shows the "not signed in" / "no data" state.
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
  // A null tokscale result also covers "not installed" — renderCostSegment
  // distinguishes that case itself via getCachedAvailability(), so this
  // still needs `tokscaleLoaded = true` to clear the initial blank
  // (pre-first-fetch) state and let that install prompt show. Each period
  // is retained independently — one period failing doesn't blank the others.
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
  tokscaleLoaded = true;
  render(ctx);
}

// No "theme changed" hook exists (checked all 38 event names in types.ts), so
// a live theme switch wouldn't repaint until the next usage refetch — up to
// `refreshMs` later. This separate no-network redraw tick just re-reads
// ctx.ui.theme (and, now, the live `statusLine.*` settings) and re-renders
// with the already-cached usage data, so a theme or settings change shows up
// in a few seconds instead of up to a minute.
const REDRAW_MS = 3_000;

export default function usageWidget(pi: ExtensionAPI) {
  pi.setLabel("Usage Widget");

  pi.on("session_start", async (_event, ctx) => {
    render(ctx);
    void refreshUsage(ctx);

    // `refreshMs` itself is only re-read at session start — changing the
    // interval's own period live would require recreating the timer, which
    // is out of scope here; every other setting is re-resolved on each tick.
    const { refreshMs } = loadUsageWidgetConfig(ctx.cwd);
    const usageTimer = ctx.setInterval(() => void refreshUsage(ctx), refreshMs);
    const redrawTimer = ctx.setInterval(() => render(ctx), REDRAW_MS);
    pi.on("session_shutdown", () => {
      ctx.clearTimer(usageTimer);
      ctx.clearTimer(redrawTimer);
    });
  });
}
