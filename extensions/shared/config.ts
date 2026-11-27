import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-utils/dirs";

// Read persisted settings directly: project values override the active
// profile's config, without depending on an initialized settings singleton.

/** Status-line styles shared by both widgets. */
export type SeparatorStyle = "powerline" | "powerline-thin" | "slash" | "pipe" | "block" | "none" | "ascii";

const SEPARATOR_STYLES: readonly SeparatorStyle[] = ["powerline", "powerline-thin", "slash", "pipe", "block", "none", "ascii"];

export interface StatusLineConfig {
  transparent: boolean;
  separator: SeparatorStyle;
}

export interface UsageWidgetConfig extends StatusLineConfig {
  leftInset: number;
  rightInset: number;
  refreshMs: number;
  showClaude: boolean;
  showCodex: boolean;
  /** Show today's, this week's, and this month's tokscale cost. */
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

// Native defaults when no status-line value has been persisted.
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

function loadConfig(cwd?: string): RawConfigFile {
  const user = readYaml(join(getAgentDir(), "config.yml"));
  const project = cwd ? readYaml(join(cwd, ".omp", "config.yml")) : {};
  return {
    usageWidget: { ...user.usageWidget, ...project.usageWidget },
    statusLine: { ...user.statusLine, ...project.statusLine },
  };
}

function statusLineConfig(raw: RawStatusLineConfig = {}): StatusLineConfig {
  return {
    transparent: raw.transparent ?? NATIVE_DEFAULT_TRANSPARENT,
    separator: isSeparatorStyle(raw.separator) ? raw.separator : NATIVE_DEFAULT_SEPARATOR,
  };
}

/** Re-read on redraw so persisted settings changes do not need a restart. */
export function loadStatusLineConfig(cwd?: string): StatusLineConfig {
  return statusLineConfig(loadConfig(cwd).statusLine);
}

export function loadUsageWidgetConfig(cwd?: string): UsageWidgetConfig {
  const config = loadConfig(cwd);
  const raw = config.usageWidget ?? {};
  const statusLine = statusLineConfig(config.statusLine);
  return {
    leftInset: raw.leftInset ?? DEFAULTS.leftInset,
    rightInset: raw.rightInset ?? DEFAULTS.rightInset,
    refreshMs: raw.refreshMs ?? DEFAULTS.refreshMs,
    showClaude: raw.showClaude ?? DEFAULTS.showClaude,
    showCodex: raw.showCodex ?? DEFAULTS.showCodex,
    showCost: raw.showCost ?? DEFAULTS.showCost,
    transparent: raw.transparent ?? statusLine.transparent,
    separator: statusLine.separator,
  };
}
