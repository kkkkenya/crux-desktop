/**
 * Mechanics figures: parse a ```fbd JSON spec, solve the statics, draw the SVG.
 * Pure functions; the chat block (components/fbd-block.tsx) and the solution
 * page (src/agent/tools/solution.ts) both call runFbd.
 */

import { REGISTRY, kindDef } from "./registry.ts";
import type { Spec } from "./registry.ts";
import { LIGHT_THEME, SpecError } from "./types.ts";
import type { Control, Figure, Kind, Mismatch, Solution, Theme } from "./types.ts";
import { hash, isObj } from "./util.ts";

export type { Control, Figure, Kind, Mismatch, Solution, Theme } from "./types.ts";
export { LIGHT_THEME, SpecError } from "./types.ts";
export type { Spec } from "./registry.ts";

export interface Parsed {
	spec: Spec;
	/** Numbers the answer's text states, to compare against the solver. */
	claimed: Record<string, number>;
}

export const KINDS: readonly Kind[] = REGISTRY.map((d) => d.kind);

export type ParseResult = { ok: true; parsed: Parsed } | { ok: false; error: string };

function requireDef(kind: string) {
	const def = kindDef(kind);
	if (!def) throw new SpecError(`"kind" must be one of ${KINDS.join(", ")}.`);
	return def;
}

export function parseFbd(text: string): ParseResult {
	const src = text.trim();
	if (!src) return { ok: false, error: "The figure spec is empty." };
	let raw: unknown;
	try {
		raw = JSON.parse(src);
	} catch (e) {
		return { ok: false, error: `The spec is not valid JSON (${e instanceof Error ? e.message : String(e)}).` };
	}
	if (!isObj(raw)) return { ok: false, error: "The spec must be a JSON object." };
	const kind = raw.kind;
	const def = typeof kind === "string" ? kindDef(kind) : undefined;
	if (!def) {
		return { ok: false, error: `"kind" must be one of ${KINDS.join(", ")}.` };
	}
	try {
		const spec = def.parse(raw) as Spec;
		const claimed: Record<string, number> = {};
		if (raw.claimed !== undefined && raw.claimed !== null) {
			if (!isObj(raw.claimed)) throw new SpecError(`"claimed" must be an object of numbers, like {"N":42.5}.`);
			for (const [k, v] of Object.entries(raw.claimed)) {
				const n = typeof v === "string" ? Number(v) : v;
				if (typeof n !== "number" || !Number.isFinite(n)) throw new SpecError(`"claimed.${k}" must be a number.`);
				claimed[k] = n;
			}
		}
		return { ok: true, parsed: { spec, claimed } };
	} catch (e) {
		if (e instanceof SpecError) return { ok: false, error: `${kind}: ${e.message}` };
		return { ok: false, error: `${kind}: ${e instanceof Error ? e.message : String(e)}` };
	}
}

export function solve(spec: Spec): Solution {
	return requireDef(spec.kind).solve(spec);
}

export function draw(spec: Spec, solution: Solution, theme: Theme = LIGHT_THEME, idPrefix = "f"): Figure {
	return requireDef(spec.kind).draw(spec, solution, theme, idPrefix);
}

export function controlsFor(spec: Spec): Control[] {
	return requireDef(spec.kind).controls(spec);
}

/** Apply slider values (by control key) to the original spec. */
export function applyControls(spec: Spec, values: Record<string, number>): Spec {
	let out: Spec = spec;
	for (const [key, v] of Object.entries(values)) {
		out = requireDef(out.kind).apply(out, key, v) as Spec;
	}
	return out;
}

/** Claimed numbers the solver disagrees with (0.6% tolerance: 3 significant figures round). */
export function compareClaimed(claimed: Record<string, number>, solution: Solution): Mismatch[] {
	const out: Mismatch[] = [];
	for (const [key, c] of Object.entries(claimed)) {
		const v = solution.values[key];
		if (v === undefined) continue;
		// Signed: compression for tension, or a reaction the wrong way, is a wrong answer.
		const ok = Math.abs(c - v) <= Math.max(0.006 * Math.abs(v), 1e-9);
		if (!ok) out.push({ key, claimed: c, solved: v });
	}
	return out;
}

export interface Analysis {
	spec: Spec;
	solution: Solution;
	figure: Figure;
	mismatches: Mismatch[];
}

export function analyze(parsed: Parsed, theme: Theme = LIGHT_THEME, idPrefix = "f", compare = true): Analysis {
	const solution = solve(parsed.spec);
	const figure = draw(parsed.spec, solution, theme, idPrefix);
	return { spec: parsed.spec, solution, figure, mismatches: compare ? compareClaimed(parsed.claimed, solution) : [] };
}

export type FbdResult = ({ ok: true } & Analysis) | { ok: false; error: string };

/** Spec text in, SVG and solved values out; a bad spec comes back as a short error, never a throw. */
export function runFbd(text: string, theme: Theme = LIGHT_THEME): FbdResult {
	const r = parseFbd(text);
	if (!r.ok) return r;
	try {
		return { ok: true, ...analyze(r.parsed, theme, `fbd${hash(text)}`) };
	} catch (e) {
		return { ok: false, error: `${r.parsed.spec.kind}: ${e instanceof Error ? e.message : String(e)}` };
	}
}
