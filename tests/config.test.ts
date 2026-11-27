import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const configModule = pathToFileURL(resolve(import.meta.dir, "../extensions/shared/config.ts")).href;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omp-widgets-config-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function saveConfig(directory: string, source: string) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.yml"), source);
}

function loadConfig(profile = "") {
  const script = `
    import { loadStatusLineConfig, loadUsageWidgetConfig } from ${JSON.stringify(configModule)};
    const cwd = ${JSON.stringify(join(root, "project"))};
    console.log(JSON.stringify({ status: loadStatusLineConfig(cwd), usage: loadUsageWidgetConfig(cwd) }));
  `;
  const result = Bun.spawnSync([process.execPath, "--eval", script], {
    env: {
      ...process.env,
      HOME: root,
      PI_CONFIG_DIR: ".omp",
      PI_CODING_AGENT_DIR: join(root, "agent"),
      OMP_PROFILE: profile,
      PI_PROFILE: "",
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      XDG_DATA_HOME: join(root, "xdg-data"),
      XDG_STATE_HOME: join(root, "xdg-state"),
      XDG_CACHE_HOME: join(root, "xdg-cache"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString()) as unknown;
}

test("both widgets inherit the active agent settings and project overrides", () => {
  saveConfig(join(root, "agent"), "statusLine: {transparent: true, separator: slash}\nusageWidget: {showCost: false, refreshMs: 12000}\n");
  saveConfig(join(root, "project", ".omp"), "statusLine: {separator: pipe}\nusageWidget: {leftInset: 5}\n");
  expect(loadConfig()).toMatchObject({
    status: { transparent: true, separator: "pipe" },
    usage: { transparent: true, separator: "pipe", showCost: false, refreshMs: 12000, leftInset: 5 },
  });
});

test("a named OMP profile does not read the default agent directory", () => {
  saveConfig(join(root, "agent"), "statusLine: {separator: slash}\nusageWidget: {showCost: true}\n");
  saveConfig(join(root, ".omp", "profiles", "work", "agent"), "statusLine: {separator: block}\nusageWidget: {showCost: false}\n");
  expect(loadConfig("work")).toMatchObject({
    status: { separator: "block" },
    usage: { separator: "block", showCost: false },
  });
});

test("usage transparency overrides do not change the agent widget's native setting", () => {
  saveConfig(join(root, "agent"), "statusLine: {transparent: true}\nusageWidget: {transparent: false}\n");
  expect(loadConfig()).toMatchObject({ status: { transparent: true }, usage: { transparent: false } });
});
