import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { resolveSeparator } from "./shared/appearance";
import { loadStatusLineConfig } from "./shared/config";

interface SubagentEntry {
	agent: string;
	status: string;
	task: string;
	/** Live summary, preferred over the initial task. */
	lastIntent?: string;
	durationMs: number;
}

const LEFT_INSET = 3;
const STALE_SWEEP_MS = 20_000;
const SKILL_FLASH_MS = 4_000;
const SHIMMER_FRAME_MS = 120;
const RECENT_HISTORY_MAX = 3;
const TERMINAL_STATUSES = new Set(["completed", "failed", "aborted"]);

// Keep the animation independent of OMP's internal theme modules.
function shimmerText(text: string, theme: Theme): string {
	const characters = Array.from(text);
	const highlight = Math.floor(Date.now() / SHIMMER_FRAME_MS) % (characters.length + 3);
	let result = "";
	let index = 0;
	for (const character of characters) {
		result += theme.fg(Math.abs(index - highlight) <= 1 ? "accent" : "muted", character);
		index++;
	}
	return result;
}

function readString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

// Model-initiated skills are loaded through read("skill://...").
function extractSkillName(path: unknown): string | undefined {
	if (typeof path !== "string" || !path.startsWith("skill://")) return undefined;
	const rest = path.slice("skill://".length);
	const slashIndex = rest.indexOf("/");
	return slashIndex === -1 ? rest : rest.slice(0, slashIndex);
}

function truncateText(text: string, maxLen: number): string {
	const flat = text.trim().replace(/\s+/g, " ");
	return flat.length <= maxLen ? flat : `${flat.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`;
}

function pluralize(count: number, noun: string): string {
	return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

// Live task rows report a status; finalized rows report an abort or error.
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

export default function agentModelWidget(pi: ExtensionAPI) {
	pi.setLabel("Agent/Model Widget");

	const WIDGET_KEY = "agent-model-widget";
	const jobs = new Map<string, SubagentEntry>();
	// Latest invocation timestamp for each flashing skill.
	const skillReads = new Map<string, number>();
	// Newest-first history, recorded on completion or flash expiry.
	const recentAgents: string[] = [];
	const recentSkills: string[] = [];
	let shimmerTimer: Timer | undefined;

	function anyAgentActive(): boolean {
		for (const job of jobs.values()) {
			if (!TERMINAL_STATUSES.has(job.status)) return true;
		}
		return false;
	}

	function hasLiveActivity(): boolean {
		return skillReads.size > 0 || anyAgentActive();
	}

	// Keep the newest entry brighter than older history.
	function pushRecentGroup(parts: string[], entries: string[], theme: Theme): void {
		if (entries.length === 0) return;
		parts.push(theme.fg("muted", theme.symbols.icon("rewind")));
		entries.forEach((name, i) => {
			const role = i === 0 ? "muted" : "dim";
			parts.push(theme.fg(role, name));
		});
	}

	function render(ctx: ExtensionContext): string {
		const theme = ctx.ui.theme;
		const { separator } = loadStatusLineConfig(ctx.cwd);
		const { dot: dotGlyph } = resolveSeparator(separator, theme);
		const dot = theme.fg("statusLineSep", dotGlyph);
		// Separate groups with a fixed glyph, regardless of the item separator.
		const chevron = theme.fg("statusLineSep", "》");

		// Each active job gets a row, even when multiple jobs share an agent name.
		const agentActiveParts: string[] = [];
		for (const job of jobs.values()) {
			if (TERMINAL_STATUSES.has(job.status)) continue;
			const label = shimmerText(job.agent, theme);
			const summary = truncateText(job.lastIntent || job.task, 32);
			const elapsed = theme.fg("muted", `(${formatDuration(job.durationMs)})`);
			agentActiveParts.push(summary ? `${label} ${theme.fg("muted", summary)} ${elapsed}` : `${label} ${elapsed}`);
		}

		const agentCount = agentActiveParts.length;
		const agentCountParts = [
			theme.fg(agentCount > 0 ? "statusLineSubagents" : "muted", `${theme.symbols.icon("agents")} ${pluralize(agentCount, "agent")}`),
		];

		const recentParts: string[] = [];
		pushRecentGroup(recentParts, recentAgents, theme);

		const skillCount = skillReads.size;
		const skillCountParts = [
			theme.fg(skillCount > 0 ? "accent" : "muted", `${theme.symbols.icon("extensionSkill")} ${pluralize(skillCount, "skill")}`),
		];
		const skillActiveParts: string[] = [];
		for (const name of skillReads.keys()) skillActiveParts.push(shimmerText(name, theme));

		const recentSkillParts: string[] = [];
		pushRecentGroup(recentSkillParts, recentSkills, theme);

		const groups = [agentCountParts, agentActiveParts, recentParts, skillCountParts, skillActiveParts, recentSkillParts]
			.filter(group => group.length > 0)
			.map(group => group.join(` ${dot} `));
		return `${" ".repeat(LEFT_INSET)}${groups.join(` ${chevron} `)}`;
	}

	function refresh(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		// Use a factory to avoid the extra padding applied to string-array widgets.
		const line = render(ctx);
		ctx.ui.setWidget(WIDGET_KEY, () => ({ render: () => [line] }), { placement: "belowEditor" });
	}

	// Stop repainting as soon as there are no active jobs or flashes.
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
			// A newer invocation owns cleanup if this flash was superseded.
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

	// Interactive /skill commands emit a message instead of calling read.
	pi.on("message_start", async (event, ctx) => {
		const message = event.message;
		if (message.role !== "custom" || message.customType !== "skill-prompt") return;
		const details: unknown = message.details;
		if (typeof details === "object" && details !== null && "name" in details && typeof details.name === "string") {
			flashSkill(details.name, ctx);
		}
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		if (event.toolName !== "task") return;
		for (const row of extractRows(event.partialResult)) {
			const { id, ...entry } = row;
			const previous = jobs.get(id);
			// Repeated terminal updates must not add duplicate history entries.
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
