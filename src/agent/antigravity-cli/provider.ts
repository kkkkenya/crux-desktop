import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { externalCliEnv } from "../../core/auth-env.ts";
import { getAgyBinary } from "./binary.ts";
import { ANTIGRAVITY_CLI_API, ANTIGRAVITY_CLI_PROVIDER } from "./constants.ts";

export type AgyEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgyModelRow {
	slug: string;
	label: string;
}

type ThinkingLevelMap = Model<Api>["thinkingLevelMap"];

const NO_THINKING_MAP: ThinkingLevelMap = {
	off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null,
};

function thinkingMapFor(levels: ReadonlySet<AgyEffort>): ThinkingLevelMap {
	return {
		off: null,
		minimal: null,
		low: levels.has("low") ? "low" : null,
		medium: levels.has("medium") ? "medium" : null,
		high: levels.has("high") ? "high" : null,
		xhigh: levels.has("xhigh") ? "xhigh" : null,
		max: levels.has("max") ? "max" : null,
	};
}

function buildModel(id: string, name: string, levels: ReadonlySet<AgyEffort> | null): Model<Api> {
	const hasLevels = levels !== null && levels.size > 0;
	return {
		id,
		name,
		api: ANTIGRAVITY_CLI_API,
		provider: ANTIGRAVITY_CLI_PROVIDER,
		baseUrl: "",
		input: ["text", "image"],
		// Pi-required placeholders, not prices: Antigravity CLI controls routing and billing.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: hasLevels,
		thinkingLevelMap: hasLevels ? thinkingMapFor(levels) : NO_THINKING_MAP,
		contextWindow: 1_000_000,
		maxTokens: 128_000,
	};
}

/** Fallback static catalog when `agy` is installed and enabled before `agy models`
 *  completes (or offline in unit tests), keeping saved pins resolvable. */
export const DEFAULT_ANTIGRAVITY_CLI_MODELS: readonly Model<Api>[] = [
	buildModel("gemini-4-neon", "Gemini 4 Neon", new Set<AgyEffort>(["low", "medium", "high", "xhigh"])),
	buildModel("gemini-4-carbon", "Gemini 4 Carbon", new Set<AgyEffort>(["low", "medium", "high"])),
	buildModel("gemini-4-hydrogen", "Gemini 4 Hydrogen", new Set<AgyEffort>(["low", "medium", "high", "xhigh"])),
	buildModel("claude-opus-5-5", "Claude Opus 5.5", new Set<AgyEffort>(["low", "medium", "high"])),
	buildModel("claude-sonnet-5-5", "Claude Sonnet 5.5", new Set<AgyEffort>(["low", "medium", "high"])),
];

const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;
const LABEL_EFFORT_SUFFIX = /\s*\((?:Low|Medium|High|XHigh|Extra(?:\s+High)?|Max)\)\s*$/i;

function isOrchestratorRow(slug: string, label: string): boolean {
	return slug.toLowerCase().includes("orchestrator") || /^orchestrator\b/i.test(label);
}

/** Parse stdout of `agy models` into raw {slug, label} rows. */
export function parseAgyModelsOutput(stdout: string): AgyModelRow[] {
	const rows: AgyModelRow[] = [];
	for (const raw of stdout.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const match = /^([a-z0-9][a-z0-9._-]*)\s+(.+)$/i.exec(line);
		if (!match) continue;
		rows.push({ slug: match[1]!, label: match[2]!.trim() });
	}
	return rows;
}

/** Deduplicate effort-suffixed `agy models` rows into base models paired with
 *  their actual supported thinking levels, while preserving Orchestrator rows
 *  as standalone non-effort entries (Orchestrator rejects `--effort`). */
export function toAntigravityCliModels(rows: readonly AgyModelRow[]): Model<Api>[] {
	interface Entry { id: string; name: string; levels: Set<AgyEffort> | null }
	const grouped = new Map<string, Entry>();

	for (const { slug, label } of rows) {
		if (!slug || !label) continue;
		if (isOrchestratorRow(slug, label)) {
			if (!grouped.has(slug)) grouped.set(slug, { id: slug, name: label, levels: null });
			continue;
		}
		const match = EFFORT_SUFFIX.exec(slug);
		if (match) {
			const baseId = match[1]!;
			const effort = match[2] as AgyEffort;
			const baseName = label.replace(LABEL_EFFORT_SUFFIX, "").trim() || baseId;
			let entry = grouped.get(baseId);
			if (!entry) {
				entry = { id: baseId, name: baseName, levels: new Set<AgyEffort>() };
				grouped.set(baseId, entry);
			}
			entry.levels?.add(effort);
		} else if (!grouped.has(slug)) {
			grouped.set(slug, { id: slug, name: label, levels: new Set<AgyEffort>(["low", "medium", "high"]) });
		}
	}

	return [...grouped.values()].map((entry) => buildModel(entry.id, entry.name, entry.levels));
}

const REFRESH_MS = 5 * 60_000;

let dynamicModels: readonly Model<Api>[] | null = null;
let fetchedAt = 0;
let inFlight: Promise<void> | null = null;

export type ReadAgyModels = (binary: string) => Promise<string>;

export const readAgyModels: ReadAgyModels = (binary) => new Promise((resolve, reject) => {
	execFile(binary, ["models"], {
		cwd: tmpdir(), env: externalCliEnv(), windowsHide: true,
		timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
	}, (error, stdout) => error ? reject(error) : resolve(stdout));
});

export function currentAntigravityCliModels(): readonly Model<Api>[] {
	return dynamicModels && dynamicModels.length > 0 ? dynamicModels : DEFAULT_ANTIGRAVITY_CLI_MODELS;
}

export function antigravityCliFingerprint(): string {
	return currentAntigravityCliModels()
		.map((m) => `${m.id}:${m.reasoning ? Object.entries(m.thinkingLevelMap ?? {}).filter(([, v]) => v).map(([k]) => k).join("+") : "fixed"}`)
		.join(",");
}

/** Query `agy models` for the signed-in account and update the dynamic catalog.
 *  Never throws: offline or unauthenticated sessions retain the fallback catalog. */
export function refreshAntigravityCliModels(
	options: {
		force?: boolean;
		findBinary?: () => string | null;
		readModels?: ReadAgyModels;
	} = {},
): Promise<void> {
	const { force = false, findBinary = getAgyBinary, readModels = readAgyModels } = options;
	const binary = findBinary();
	if (!binary) return Promise.resolve();
	if (!force && dynamicModels !== null && Date.now() - fetchedAt < REFRESH_MS) return Promise.resolve();
	if (inFlight) return inFlight;
	inFlight = (async () => {
		try {
			const stdout = await readModels(binary);
			const parsed = toAntigravityCliModels(parseAgyModelsOutput(stdout));
			if (parsed.length > 0) {
				dynamicModels = parsed;
				fetchedAt = Date.now();
			}
		} catch {
			// Keep previous snapshot or default catalog if offline / signed out.
		} finally {
			inFlight = null;
		}
	})();
	return inFlight;
}

/** Test seam. */
export function setAntigravityCliModelsForTest(models: readonly Model<Api>[] | null): void {
	dynamicModels = models;
	fetchedAt = models ? Date.now() : 0;
}

export function createAntigravityCliProvider(
	streamSimple: StreamFunction<Api, SimpleStreamOptions>,
	models: readonly Model<Api>[] = currentAntigravityCliModels(),
): Provider {
	return createProvider({
		id: ANTIGRAVITY_CLI_PROVIDER,
		name: "Antigravity CLI",
		auth: { apiKey: { name: "Antigravity CLI", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models,
		api: { stream: streamSimple, streamSimple },
	});
}
