import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// No official extension-settings API exists for *custom* keys (ExtensionContext
// has no `settings`/`session` field, confirmed against types.ts), so
// widget-specific options (`showClaude`, `refreshMs`, ...) come from our own
// `usageWidget:` block in config.yml, read by hand below.
//
// `statusLine.transparent` / `statusLine.separator` ARE native settings — but
// we deliberately do NOT read them through the `settings` singleton exported
// by `@oh-my-pi/pi-coding-agent`: that singleton lives inside whichever *copy*
// of the package this module happens to resolve, and under npm-installed
// plugin distribution (`~/.omp/plugins/node_modules/...`) that copy is never
// the one the running omp process initialized, so `settings.get()` throws
// "Settings not initialized" unconditionally. Instead we read the same
// config.yml the Settings class itself persists to (native `statusLine:` keys
// sit right next to our `usageWidget:` block in the same file), mirroring the
// native merge order (project .omp/config.yml overrides the user file).
//
// Trade-off vs the singleton: changes made through the /settings UI become
// visible to us only once omp flushes them to disk (it queues a save on every
// change), so they show up on the next redraw tick instead of instantly —
// indistinguishable in practice, and it keeps this package free of any
// runtime dependency on `@oh-my-pi/pi-coding-agent`.
const USER_CONFIG_FILE = join(homedir(), ".omp", "agent", "config.yml");

/** Mirrors `StatusLineSeparatorStyle` from settings-schema.ts. */
export type SeparatorStyle = "powerline" | "powerline-thin" | "slash" | "pipe" | "block" | "none" | "ascii";

const SEPARATOR_STYLES: readonly SeparatorStyle[] = ["powerline", "powerline-thin", "slash", "pipe", "block", "none", "ascii"];

export interface UsageWidgetConfig {
  /** Defaults to the native `statusLine.transparent`; overridable via `usageWidget.transparent` to diverge on purpose. */
  transparent: boolean;
  /** Always follows the native `statusLine.separator` — no local override. */
  separator: SeparatorStyle;
  leftInset: number;
  /** Mirrors `leftInset` for the right-aligned cost segment — space between its pill and the terminal's true right edge. */
  rightInset: number;
  refreshMs: number;
  showClaude: boolean;
  showCodex: boolean;
  /** Right-aligned tokscale (today's $ cost) segment — see tokscale.ts. */
  showCost: boolean;
}

interface RawUsageWidgetConfig {
  transparent?: boolean;
  leftInset?: number;
  rightInset?: number;
  refreshMs?: number;
  showClaude?: boolean;
  showCodex?: boolean;
  showCost?: boolean;
}

interface RawStatusLineConfig {
  transparent?: boolean;
  separator?: string;
}

interface RawConfigFile {
  usageWidget?: RawUsageWidgetConfig;
  statusLine?: RawStatusLineConfig;
}

const DEFAULTS: Required<RawUsageWidgetConfig> = {
  transparent: false,
  leftInset: 2,
  rightInset: 2,
  refreshMs: 60_000,
  showClaude: true,
  showCodex: true,
  showCost: true,
};

// Schema defaults from settings-schema.ts, used when the key was never
// persisted (omp only writes settings the user actually changed).
const NATIVE_DEFAULT_TRANSPARENT = false;
const NATIVE_DEFAULT_SEPARATOR: SeparatorStyle = "powerline-thin";

function readYaml(path: string): RawConfigFile {
  try {
    return (Bun.YAML.parse(readFileSync(path, "utf8")) ?? {}) as RawConfigFile;
  } catch {
    return {};
  }
}

function isSeparatorStyle(value: unknown): value is SeparatorStyle {
  return typeof value === "string" && (SEPARATOR_STYLES as readonly string[]).includes(value);
}

/** Re-resolved on every call (two small YAML parses) so config.yml edits,
 *  /settings changes (once flushed to disk), and project overrides all apply
 *  without restarting omp. `cwd` enables the project-level
 *  `<cwd>/.omp/config.yml` overlay, mirroring the native settings merge. */
export function loadUsageWidgetConfig(cwd?: string): UsageWidgetConfig {
  const user = readYaml(USER_CONFIG_FILE);
  const project = cwd ? readYaml(join(cwd, ".omp", "config.yml")) : {};

  const raw: RawUsageWidgetConfig = { ...user.usageWidget, ...project.usageWidget };
  const statusLine: RawStatusLineConfig = { ...user.statusLine, ...project.statusLine };

  return {
    leftInset: raw.leftInset ?? DEFAULTS.leftInset,
    rightInset: raw.rightInset ?? DEFAULTS.rightInset,
    refreshMs: raw.refreshMs ?? DEFAULTS.refreshMs,
    showClaude: raw.showClaude ?? DEFAULTS.showClaude,
    showCodex: raw.showCodex ?? DEFAULTS.showCodex,
    showCost: raw.showCost ?? DEFAULTS.showCost,
    transparent: raw.transparent ?? statusLine.transparent ?? NATIVE_DEFAULT_TRANSPARENT,
    separator: isSeparatorStyle(statusLine.separator) ? statusLine.separator : NATIVE_DEFAULT_SEPARATOR,
  };
}
