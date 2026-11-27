import { expect, test } from "bun:test";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { resolveSeparator } from "../extensions/shared/appearance";

const theme = currentTheme();

test("thin powerline separators retain solid, mirrored pill caps", () => {
  const thin = resolveSeparator("powerline-thin", theme);
  const solid = resolveSeparator("powerline", theme);
  expect(thin.dot).toBe(theme.symbols.symbol("sep.powerlineThinLeft"));
  expect(thin.dot).not.toBe(solid.dot);
  expect(thin.cap).toBe(solid.dot);
  expect(thin.rightCap).toBe(theme.symbols.symbol("sep.powerlineRight"));
  expect(thin.cap).not.toBe(thin.rightCap);
});

test("plain separator styles do not leave powerline caps behind", () => {
  for (const style of ["slash", "pipe"] as const) {
    expect(resolveSeparator(style, theme)).toEqual({
      dot: theme.symbols.symbol(`sep.${style}`).trim(),
      cap: null,
      rightCap: null,
    });
  }
  expect(resolveSeparator("none", theme)).toEqual({
    dot: theme.symbols.symbol("sep.space"),
    cap: null,
    rightCap: null,
  });
});
