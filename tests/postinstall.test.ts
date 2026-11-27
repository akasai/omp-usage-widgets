import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const installer = resolve(import.meta.dir, "../postinstall.ts");
let agentDir: string;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "omp-widgets-install-"));
});

afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

function install() {
  return Bun.spawnSync([process.execPath, installer], {
    cwd: agentDir,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    stdout: "pipe",
    stderr: "pipe",
  });
}

for (const source of [
  "usageWidget: {showCost: false}\n# keep this comment\n",
  "usageWidget: # personalized\n  refreshMs: 12345\n",
  '"usageWidget":\n  leftInset: 7\n',
]) {
  test(`preserves an existing widget configuration: ${source.split("\n")[0]}`, () => {
    const config = join(agentDir, "config.yml");
    writeFileSync(config, source);
    const result = install();
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(readFileSync(config, "utf8")).toBe(source);
  });
}

test("adds widget settings without changing other settings, and upgrades idempotently", () => {
  const config = join(agentDir, "config.yml");
  const original = "# native settings\nstatusLine:\n  transparent: true\n";
  writeFileSync(config, original);
  expect(install().exitCode).toBe(0);
  const installed = readFileSync(config, "utf8");
  expect(installed.startsWith(original)).toBe(true);
  expect(Bun.YAML.parse(installed)).toMatchObject({
    statusLine: { transparent: true },
    usageWidget: { showClaude: true, showCodex: true, showCost: true },
  });
  expect(install().exitCode).toBe(0);
  expect(readFileSync(config, "utf8")).toBe(installed);
});

for (const source of ["usageWidget: [\n", "- not a settings mapping\n", "{statusLine: {transparent: true}}\n"]) {
  test(`refuses an unsafe configuration append without changing the installation: ${source.trim()}`, () => {
    const config = join(agentDir, "config.yml");
    writeFileSync(config, source);
    const result = install();
    expect(result.exitCode).not.toBe(0);
    expect(readFileSync(config, "utf8")).toBe(source);
    expect(existsSync(join(agentDir, "extensions"))).toBe(false);
  });
}
