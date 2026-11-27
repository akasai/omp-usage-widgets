import { cpSync, existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// npm/bun run this from the *installed* package directory (node_modules/omp-usage-widgets
// or wherever it was extracted), so resolve everything relative to this file rather than cwd.
const packageDir = dirname(fileURLToPath(import.meta.url));

// Mirrors the agent-dir resolution documented in extension-loading.md: the
// active profile's agent directory via PI_CODING_AGENT_DIR, defaulting to
// ~/.omp/agent (or ~/.omp/profiles/<name>/agent under --profile).
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".omp", "agent");
const extensionsDir = join(agentDir, "extensions");

mkdirSync(extensionsDir, { recursive: true });

// Native auto-discovery scans ~/.omp/agent/extensions directly (see
// extension-loading.md) — no config.yml `extensions:` entry or CLI flag
// needed, so a plain file copy into place is the entire "install" step.
cpSync(join(packageDir, "extensions", "agent-model-widget.ts"), join(extensionsDir, "agent-model-widget.ts"));
cpSync(join(packageDir, "extensions", "usage-widget"), join(extensionsDir, "usage-widget"), { recursive: true });
console.log(`[omp-usage-widgets] installed extensions into ${extensionsDir}`);

// Config merge: NEVER round-trip the user's config.yml through
// Bun.YAML.parse()+stringify() — stringify emits single-line flow-style YAML
// ({a: 1, b: 2}), which would silently reformat the entire file. Instead,
// only touch the file when the `usageWidget:` block is missing, and append
// the recommended block as raw text — preserves 100% of existing formatting
// and comments; a top-level YAML mapping key can be added anywhere, so
// appending at EOF is always valid.
const configPath = join(agentDir, "config.yml");
const snippet = readFileSync(join(packageDir, "config-snippet.yml"), "utf8");

if (!existsSync(configPath)) {
  mkdirSync(agentDir, { recursive: true });
  appendFileSync(configPath, snippet);
  console.log(`[omp-usage-widgets] created ${configPath} with the default usageWidget config`);
} else if (/^usageWidget:\s*$/m.test(readFileSync(configPath, "utf8"))) {
  console.log("[omp-usage-widgets] usageWidget config already present in config.yml — leaving it untouched.");
} else {
  appendFileSync(configPath, `\n${snippet}`);
  console.log(`[omp-usage-widgets] appended default usageWidget config to ${configPath}`);
}

console.log("[omp-usage-widgets] done. Open a new omp session to see the widgets.");
