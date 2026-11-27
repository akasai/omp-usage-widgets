import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve package contents independently of the installer's working directory.
const packageDir = dirname(fileURLToPath(import.meta.url));

// npm does not receive omp's --profile flag. Use an explicit target to install
// into a non-default profile; the running widget uses omp's own path resolver.
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".omp", "agent");
const extensionsDir = join(agentDir, "extensions");

const configPath = join(agentDir, "config.yml");
const snippet = readFileSync(join(packageDir, "config-snippet.yml"), "utf8");
const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : undefined;

function hasUsageConfig(source: string): boolean {
  const parsed: unknown = Bun.YAML.parse(source);
  if (parsed === null || parsed === undefined) return false;
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${configPath} must contain a YAML mapping; no files were changed.`);
  }
  return Object.hasOwn(parsed, "usageWidget");
}

// Parse only to detect keys and validate the append. Never reserialize the
// user's YAML: inline values, quoted keys, comments, and formatting survive.
let addition: string | undefined;
if (existing === undefined || !hasUsageConfig(existing)) {
  addition = existing === undefined ? snippet : `\n${snippet}`;
  if (!hasUsageConfig((existing ?? "") + addition)) {
    throw new Error(`Cannot append usageWidget settings to ${configPath}; no files were changed.`);
  }
}

mkdirSync(extensionsDir, { recursive: true });
for (const entry of ["agent-model-widget.ts", "usage-widget", "shared"]) {
  cpSync(join(packageDir, "extensions", entry), join(extensionsDir, entry), { recursive: true });
}
// The old per-widget settings loader moved into shared/config.ts.
rmSync(join(extensionsDir, "usage-widget", "config.ts"), { force: true });
console.log(`[omp-usage-widgets] installed extensions into ${extensionsDir}`);

if (addition !== undefined) {
  appendFileSync(configPath, addition);
  console.log(`[omp-usage-widgets] ${existing === undefined ? "created" : "appended defaults to"} ${configPath}`);
} else {
  console.log("[omp-usage-widgets] usageWidget config already present — leaving config.yml untouched.");
}

console.log("[omp-usage-widgets] done. Open a new omp session to see the widgets.");
