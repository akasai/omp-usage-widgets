import type { ExtensionAPI, ExtensionContext, Theme } from "@oh-my-pi/pi-coding-agent";
import { shimmerText } from "@oh-my-pi/pi-coding-agent/modes/theme/shimmer";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface SubagentEntry {
	agent: string;
	status: string;
	/** Initial task/prompt text given to the subagent (AgentProgress.task / SingleResult.task). */
	task: string;
	/** Short live "what it's doing right now" summary, when the agent has reported one. Preferred over `task` for display once set. */
	lastIntent?: string;
	durationMs: number;
}

const STALE_SWEEP_MS = 20_000;
const SKILL_FLASH_MS = 4_000;
const SHIMMER_FRAME_MS = 120;
/** Cap for the recent-history FIFOs (`recentAgents` and `recentSkills` in `agentModelWidget`). */
const RECENT_HISTORY_MAX = 3;
const TERMINAL_STATUSES = new Set(["completed", "failed", "aborted"]);

function readString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/** Skills have no dedicated activation event — the model loads one by
 *  calling the `read` tool against `skill://<name>[/...]`. Extract the name
 *  from that path, or `undefined` for any other read target. */
function extractSkillName(path: unknown): string | undefined {
	if (typeof path !== "string" || !path.startsWith("skill://")) return undefined;
	const rest = path.slice("skill://".length);
	const slashIndex = rest.indexOf("/");
	return slashIndex === -1 ? rest : rest.slice(0, slashIndex);
}

/** Collapses to one line and clips to `maxLen`, so a long task/intent string
 *  can't blow out the widget's single-line budget. */
function truncateText(text: string, maxLen: number): string {
	const flat = text.trim().replace(/\s+/g, " ");
	return flat.length <= maxLen ? flat : `${flat.slice(0, Math.max(0, maxLen - 1))}…`;
}

/** Short elapsed-time form for an active subagent row — "45s" / "2m15s" — distinct from the native `time_spent` segment's longer format, since this needs to stay compact next to a task summary. */
function formatDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`;
}

/** "1 agent" / "2 agents" — mirrors the native `subagents` segment's own
 *  singular/plural noun convention (`running-subagent-badge.ts`), so our
 *  count badges read the same way. */
function pluralize(count: number, noun: string): string {
	return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/**
 * Normalize one entry from the `task` tool's `TaskToolDetails.progress`
 * (live `AgentProgress`, has `status`) or `.results` (finalized
 * `SingleResult`, has `aborted`/`error` instead of `status`) into a common
 * shape. Returns `undefined` for anything missing `id`/`agent`.
 */
function normalizeRow(raw: unknown): ({ id: string } & SubagentEntry) | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const id = readString(record.id);
	const agent = readString(record.agent);
	if (!id || !agent) return undefined;
	const status =
		readString(record.status) ??
		(record.aborted === true ? "aborted" : typeof record.error === "string" ? "failed" : "completed");
	const task = readString(record.task) ?? "";
	const lastIntent = readString(record.lastIntent);
	const durationMs = typeof record.durationMs === "number" ? record.durationMs : 0;
	return { id, agent, status, task, lastIntent, durationMs };
}

function extractRows(partialResult: unknown): Array<{ id: string } & SubagentEntry> {
	if (typeof partialResult !== "object" || partialResult === null) return [];
	const details = (partialResult as Record<string, unknown>).details;
	if (typeof details !== "object" || details === null) return [];
	const detailsRecord = details as Record<string, unknown>;
	const progress = Array.isArray(detailsRecord.progress) ? detailsRecord.progress : [];
	const results = Array.isArray(detailsRecord.results) ? detailsRecord.results : [];
	return [...progress, ...results]
		.map(normalizeRow)
		.filter((row): row is { id: string } & SubagentEntry => row !== undefined);
}

// ── Live `statusLine.*` config, mirroring usage-widget/config.ts ──────────
// ExtensionContext has no accessor for native settings, so we read the same
// config.yml the Settings class persists to, straight off disk (project
// overrides user), instead of hardcoding separator/transparency assumptions.
const LEFT_INSET = 3;
const USER_CONFIG_FILE = join(homedir(), ".omp", "agent", "config.yml");
const NATIVE_DEFAULT_TRANSPARENT = false;
const NATIVE_DEFAULT_SEPARATOR: SeparatorStyle = "powerline-thin";

type SeparatorStyle = "powerline" | "powerline-thin" | "slash" | "pipe" | "block" | "none" | "ascii";
const SEPARATOR_STYLES: readonly SeparatorStyle[] = ["powerline", "powerline-thin", "slash", "pipe", "block", "none", "ascii"];

interface RawStatusLineConfig {
	transparent?: boolean;
	separator?: string;
}
interface RawConfigFile {
	statusLine?: RawStatusLineConfig;
}
interface StatusLineLikeConfig {
	transparent: boolean;
	separator: SeparatorStyle;
}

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

/** Re-resolved on every render so `/settings` changes and project overrides
 *  apply without a restart, same as usage-widget's `loadUsageWidgetConfig`. */
function loadStatusLineConfig(cwd?: string): StatusLineLikeConfig {
	const user = readYaml(USER_CONFIG_FILE);
	const project = cwd ? readYaml(join(cwd, ".omp", "config.yml")) : {};
	const statusLine: RawStatusLineConfig = { ...user.statusLine, ...project.statusLine };
	return {
		transparent: statusLine.transparent ?? NATIVE_DEFAULT_TRANSPARENT,
		separator: isSeparatorStyle(statusLine.separator) ? statusLine.separator : NATIVE_DEFAULT_SEPARATOR,
	};
}

/** Mirrors `getSeparator()` in status-line/separators.ts (not part of the
 *  public extension API, re-derived here): the inter-badge dot glyph, and the
 *  pill's end-cap glyph, which only powerline styles draw. */
function resolveSeparator(style: SeparatorStyle, theme: Theme): { dot: string; cap: string | null } {
	switch (style) {
		case "powerline":
			return { dot: theme.sep.powerlineLeft, cap: theme.sep.powerlineLeft };
		case "powerline-thin":
			return { dot: theme.sep.powerlineThinLeft, cap: theme.sep.powerlineLeft };
		case "slash":
			return { dot: theme.sep.slash.trim(), cap: null };
		case "pipe":
			return { dot: theme.sep.pipe.trim(), cap: null };
		case "block":
			return { dot: theme.sep.block, cap: null };
		case "none":
			return { dot: theme.sep.space, cap: null };
		case "ascii":
			return { dot: theme.sep.asciiLeft, cap: null };
		default:
			return { dot: theme.sep.powerlineThinLeft, cap: theme.sep.powerlineLeft };
	}
}

export default function agentModelWidget(pi: ExtensionAPI) {
	pi.setLabel("Agent/Model Widget");

	const WIDGET_KEY = "agent-model-widget";
	const jobs = new Map<string, SubagentEntry>();
	/** Skill name -> timestamp last read via `skill://`; entries expire after `SKILL_FLASH_MS`. */
	const skillReads = new Map<string, number>();
	/** Newest-first FIFO of the last `RECENT_HISTORY_MAX` agent names to
	 *  *finish* (any terminal status) — a history trail distinct from the
	 *  active-job rows above, populated in `tool_execution_update` on the
	 *  transition into a terminal status (not on every re-render of an
	 *  already-terminal row). */
	const recentAgents: string[] = [];
	/** Same idea as `recentAgents`, for skills: populated when a flash
	 *  expires (skills have no running/finished duality — the flash timeout
	 *  itself is the only "this skill's moment is over" signal available). */
	const recentSkills: string[] = [];
	let shimmerTimer: Timer | undefined;

	function anyAgentActive(): boolean {
		for (const job of jobs.values()) {
			if (!TERMINAL_STATUSES.has(job.status)) return true;
		}
		return false;
	}

	function activeJobCount(): number {
		let count = 0;
		for (const job of jobs.values()) {
			if (!TERMINAL_STATUSES.has(job.status)) count++;
		}
		return count;
	}

	function hasLiveActivity(): boolean {
		return anyAgentActive() || skillReads.size > 0;
	}

	/** Appends one recent-history group's rows: the rewind icon, then each
	 *  entry name with a recency-based dim gradient — the newest stays at
	 *  `muted` brightness, older entries fade to `dim`, so the group reads
	 *  at a glance without extra separators or labels. No elapsed-time text:
	 *  real usage showed a "finished Ns ago" clock added noise on a
	 *  single-line status bar without being actionable. */
	function pushRecentGroup(parts: string[], entries: string[], theme: Theme): void {
		if (entries.length === 0) return;
		parts.push(theme.fg("muted", theme.icon.rewind));
		entries.forEach((name, i) => {
			const role = i === 0 ? "muted" : "dim";
			parts.push(theme.fg(role, name));
		});
	}

	function render(ctx: ExtensionContext): string {
		const theme = ctx.ui.theme;
		const config = loadStatusLineConfig(ctx.cwd);
		const { dot: dotGlyph } = resolveSeparator(config.separator, theme);
		const dot = theme.fg("statusLineSep", dotGlyph);
		// Fixed chevron, independent of `config.separator` — marks a boundary
		// between semantically distinct groups (active agents / recent
		// history / skills), while `dot` keeps separating same-kind items
		// within one group. Double angle bracket reads as a clearly bolder
		// boundary than the inter-item `dot`.
		const chevron = theme.fg("statusLineSep", "》");

		// Subagent section: count badge is its own group (mirrors the native
		// `subagents` segment, including its `statusLineSubagents` color
		// role) — separate from the active-job rows group below it, since a
		// summary count and its detail list read as two distinct things.
		// The count cell is a permanent placeholder (dimmed at 0); only the
		// active-rows group appears/disappears with actual activity.
		const agentCountParts: string[] = [];
		const agentCount = activeJobCount();
		agentCountParts.push(theme.fg(agentCount > 0 ? "statusLineSubagents" : "muted", `${theme.icon.agents} ${pluralize(agentCount, "agent")}`));

		// One row per *active job* (not per agent type, so two concurrent
		// `explore` runs each get their own row) — agent name, a truncated
		// live intent/task summary, and elapsed time.
		const agentActiveParts: string[] = [];
		for (const job of jobs.values()) {
			if (TERMINAL_STATUSES.has(job.status)) continue;
			const label = shimmerText(job.agent, theme);
			const summary = truncateText(job.lastIntent || job.task, 32);
			const elapsed = theme.fg("muted", `(${formatDuration(job.durationMs)})`);
			agentActiveParts.push(summary ? `${label} ${theme.fg("muted", summary)} ${elapsed}` : `${label} ${elapsed}`);
		}

		// Recent-history trail: last few agents to *finish*, newest first —
		// its own group (chevron-bounded) rather than folded into the active
		// rows, since nothing in it is currently running.
		const recentParts: string[] = [];
		pushRecentGroup(recentParts, recentAgents, theme);

		// Skill section: same count-group + active-rows-group split as agents.
		const skillCountParts: string[] = [];
		const skillCount = skillReads.size;
		skillCountParts.push(theme.fg(skillCount > 0 ? "accent" : "muted", `${theme.icon.extensionSkill} ${pluralize(skillCount, "skill")}`));
		const skillActiveParts: string[] = [];
		for (const name of skillReads.keys()) skillActiveParts.push(shimmerText(name, theme));

		// Recent-skill-history trail — same shape as the agent one above,
		// populated when a flash expires instead of on a running/finished
		// transition (skills don't have one).
		const recentSkillParts: string[] = [];
		pushRecentGroup(recentSkillParts, recentSkills, theme);

		const groups = [agentCountParts, agentActiveParts, recentParts, skillCountParts, skillActiveParts, recentSkillParts]
			.filter(group => group.length > 0)
			.map(group => group.join(` ${dot} `));
		return `${" ".repeat(LEFT_INSET)}${groups.join(` ${chevron} `)}`;
	}

	function refresh(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		// A plain string[] forces a hardcoded 1-char left/right pad in the
		// harness (extension-ui-controller.ts: Text(line, 1, 0) per line) —
		// same discovery usage-widget made. The component-factory form skips
		// that wrapper so LEFT_INSET is the only left padding actually drawn.
		const line = render(ctx);
		ctx.ui.setWidget(WIDGET_KEY, () => ({ render: () => [line] }), { placement: "belowEditor" });
	}

	/** Start the shimmer redraw tick while any agent is active; stop it once
	 *  everything settles, so an idle session doesn't keep repainting forever. */
	function syncShimmerTimer(ctx: ExtensionContext) {
		if (hasLiveActivity()) {
			if (shimmerTimer) return;
			shimmerTimer = ctx.setInterval(() => refresh(ctx), SHIMMER_FRAME_MS);
		} else if (shimmerTimer) {
			ctx.clearTimer(shimmerTimer);
			shimmerTimer = undefined;
		}
	}

	pi.on("session_start", async (_event, ctx) => refresh(ctx));
	pi.on("agent_start", async (_event, ctx) => refresh(ctx));
	pi.on("turn_start", async (_event, ctx) => refresh(ctx));

	function flashSkill(name: string, ctx: ExtensionContext) {
		const readAt = Date.now();
		skillReads.set(name, readAt);
		syncShimmerTimer(ctx);
		refresh(ctx);
		ctx.setTimeout(() => {
			// A re-read before this timer fired would have overwritten the
			// map with a newer timestamp — in that case *that* flash's own
			// timeout owns cleanup, so skip here instead of deleting/logging
			// a still-live flash or double-adding to the FIFO.
			if (skillReads.get(name) !== readAt) return;
			skillReads.delete(name);
			recentSkills.unshift(name);
			recentSkills.length = Math.min(recentSkills.length, RECENT_HISTORY_MAX);
			syncShimmerTimer(ctx);
			refresh(ctx);
		}, SKILL_FLASH_MS);
	}

	pi.on("tool_execution_start", async (event, ctx) => {
		if (event.toolName !== "read") return;
		const args = event.args;
		const path = typeof args === "object" && args !== null ? (args as Record<string, unknown>).path : undefined;
		const skillName = extractSkillName(path);
		if (skillName) flashSkill(skillName, ctx);
	});

	// `/skill:<name>` bypasses the `read` tool entirely — the interactive
	// command reads the file itself and injects a `role: "custom"` message
	// with `customType: "skill-prompt"` (skill-command.ts). Catch that path
	// too so manually-invoked skills flash the same as model-read ones.
	pi.on("message_start", async (event, ctx) => {
		const message = event.message as Record<string, unknown>;
		if (message.role !== "custom" || message.customType !== "skill-prompt") return;
		const details = message.details as Record<string, unknown> | undefined;
		const name = details ? details.name : undefined;
		if (typeof name === "string") flashSkill(name, ctx);
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		if (event.toolName !== "task") return;
		for (const row of extractRows(event.partialResult)) {
			const { id, ...entry } = row;
			const previous = jobs.get(id);
			// Only the transition *into* a terminal status counts as "just
			// finished" — guards against the same finalized row arriving
			// again in a later partialResult and double-adding to the FIFO.
			const justFinished = TERMINAL_STATUSES.has(entry.status) && !(previous && TERMINAL_STATUSES.has(previous.status));
			jobs.set(id, entry);
			if (justFinished) {
				recentAgents.unshift(entry.agent);
				recentAgents.length = Math.min(recentAgents.length, RECENT_HISTORY_MAX);
			}
			if (TERMINAL_STATUSES.has(entry.status)) {
				ctx.setTimeout(() => {
					jobs.delete(id);
					refresh(ctx);
				}, STALE_SWEEP_MS);
			}
		}
		syncShimmerTimer(ctx);
		refresh(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (shimmerTimer) ctx.clearTimer(shimmerTimer);
		jobs.clear();
		skillReads.clear();
		recentAgents.length = 0;
		recentSkills.length = 0;
		if (ctx.hasUI) ctx.ui.setWidget(WIDGET_KEY, undefined);
	});
}
