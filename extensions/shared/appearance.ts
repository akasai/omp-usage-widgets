import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import type { SeparatorStyle } from "./config";

const SEPARATOR_SYMBOLS: Record<SeparatorStyle, string> = {
  powerline: "sep.powerlineLeft",
  "powerline-thin": "sep.powerlineThinLeft",
  slash: "sep.slash",
  pipe: "sep.pipe",
  block: "sep.block",
  none: "sep.space",
  ascii: "sep.asciiLeft",
};

/** Powerline pills use solid, mirrored caps even when their separators are thin. */
export function resolveSeparator(style: SeparatorStyle, theme: Theme): {
  dot: string;
  cap: string | null;
  rightCap: string | null;
} {
  const dot = theme.symbols.symbol(SEPARATOR_SYMBOLS[style]);
  const powerline = style === "powerline" || style === "powerline-thin";
  return {
    dot: style === "slash" || style === "pipe" ? dot.trim() : dot,
    cap: powerline ? theme.symbols.symbol("sep.powerlineLeft") : null,
    rightCap: powerline ? theme.symbols.symbol("sep.powerlineRight") : null,
  };
}
