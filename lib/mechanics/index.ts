/**
 * Mechanics figures: parse a ```fbd JSON spec, solve the statics, draw the SVG.
 * Pure functions; the chat block (components/fbd-block.tsx) and the solution
 * page (src/agent/tools/solution.ts) both call runFbd.
 */

import { applyBeam, beamControls, drawBeam, parseBeam, solveBeam } from "./beam.ts";
import type { BeamSpec } from "./beam.ts";
import { applyIncline, drawIncline, inclineControls, parseIncline, solveIncline } from "./incline.ts";
import type { InclineSpec } from "./incline.ts";
import { applyJoint, drawJoint, jointControls, parseJoint, solveJoint } from "./joint.ts";
import type { JointSpec } from "./joint.ts";
import { applyPulley, drawPulley, parsePulley, pulleyControls, solvePulley } from "./pulley.ts";
import type { PulleySpec } from "./pulley.ts";
import { applyShaft, drawShaft, parseShaft, shaftControls, solveShaft } from "./shaft.ts";
import type { ShaftSpec } from "./shaft.ts";
import { applyPhasor, drawPhasor, phasorControls, parsePhasor, solvePhasor } from "./phasor.ts";
import type { PhasorSpec } from "./phasor.ts";
import { applyWaveform, drawWaveform, waveformControls, parseWaveform, solveWaveform } from "./waveform.ts";
import type { WaveformSpec } from "./waveform.ts";
import { applyPower, drawPower, powerControls, parsePower, solvePower } from "./power.ts";
import type { PowerSpec } from "./power.ts";
import { applyBode, drawBode, bodeControls, parseBode, solveBode } from "./bode.ts";
import type { BodeSpec } from "./bode.ts";
import { applyCircuit, drawCircuit, circuitControls, parseCircuit, solveCircuit } from "./circuit.ts";
import type { CircuitSpec } from "./circuit.ts";
import { applyGraph, drawGraph, graphControls, parseGraph, solveGraph } from "./graph.ts";
import type { GraphSpec } from "./graph.ts";
import { applyMechanism, drawMechanism, mechanismControls, parseMechanism, solveMechanism } from "./mechanism.ts";
import type { MechanismSpec } from "./mechanism.ts";
import { LIGHT_THEME, SpecError } from "./types.ts";
import type { Control, Figure, Kind, Mismatch, Solution, Theme } from "./types.ts";
import { hash, isObj } from "./util.ts";

export type { Control, Figure, Kind, Mismatch, Solution, Theme } from "./types.ts";
export { LIGHT_THEME, SpecError } from "./types.ts";

export type Spec = InclineSpec | BeamSpec | PulleySpec | ShaftSpec | JointSpec | PhasorSpec | WaveformSpec | PowerSpec | BodeSpec | CircuitSpec | GraphSpec | MechanismSpec;

export interface Parsed {
	spec: Spec;
	/** Numbers the answer's text states, to compare against the solver. */
	claimed: Record<string, number>;
}

export const KINDS: readonly Kind[] = ["incline", "beam", "pulley", "shaft", "joint", "phasor", "waveform", "power", "bode", "circuit", "graph", "mechanism"];

export type ParseResult = { ok: true; parsed: Parsed } | { ok: false; error: string };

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
	if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) {
		return { ok: false, error: `"kind" must be one of ${KINDS.join(", ")}.` };
	}
	try {
		const spec = parseKind(kind as Kind, raw);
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

function parseKind(kind: Kind, raw: Record<string, unknown>): Spec {
	switch (kind) {
		case "incline":
			return parseIncline(raw);
		case "beam":
			return parseBeam(raw);
		case "pulley":
			return parsePulley(raw);
		case "shaft":
			return parseShaft(raw);
		case "joint":
			return parseJoint(raw);
		case "phasor":
			return parsePhasor(raw);
		case "waveform":
			return parseWaveform(raw);
		case "power":
			return parsePower(raw);
		case "bode":
			return parseBode(raw);
		case "circuit":
			return parseCircuit(raw);
		case "graph":
			return parseGraph(raw);
		case "mechanism":
			return parseMechanism(raw);
	}
}

export function solve(spec: Spec): Solution {
	switch (spec.kind) {
		case "incline":
			return solveIncline(spec);
		case "beam":
			return solveBeam(spec);
		case "pulley":
			return solvePulley(spec);
		case "shaft":
			return solveShaft(spec);
		case "joint":
			return solveJoint(spec);
		case "phasor":
			return solvePhasor(spec);
		case "waveform":
			return solveWaveform(spec);
		case "power":
			return solvePower(spec);
		case "bode":
			return solveBode(spec);
		case "circuit":
			return solveCircuit(spec);
		case "graph":
			return solveGraph(spec);
		case "mechanism":
			return solveMechanism(spec);
	}
}

export function draw(spec: Spec, solution: Solution, theme: Theme = LIGHT_THEME, idPrefix = "f"): Figure {
	switch (spec.kind) {
		case "incline":
			return drawIncline(spec, solution, theme, idPrefix);
		case "beam":
			return drawBeam(spec, solution, theme, idPrefix);
		case "pulley":
			return drawPulley(spec, solution, theme, idPrefix);
		case "shaft":
			return drawShaft(spec, solution, theme, idPrefix);
		case "joint":
			return drawJoint(spec, solution, theme, idPrefix);
		case "phasor":
			return drawPhasor(spec, solution, theme, idPrefix);
		case "waveform":
			return drawWaveform(spec, solution, theme, idPrefix);
		case "power":
			return drawPower(spec, solution, theme, idPrefix);
		case "bode":
			return drawBode(spec, solution, theme, idPrefix);
		case "circuit":
			return drawCircuit(spec, solution, theme, idPrefix);
		case "graph":
			return drawGraph(spec, solution, theme, idPrefix);
		case "mechanism":
			return drawMechanism(spec, solution, theme, idPrefix);
	}
}

export function controlsFor(spec: Spec): Control[] {
	switch (spec.kind) {
		case "incline":
			return inclineControls(spec);
		case "beam":
			return beamControls(spec);
		case "pulley":
			return pulleyControls(spec);
		case "shaft":
			return shaftControls(spec);
		case "joint":
			return jointControls(spec);
		case "phasor":
			return phasorControls(spec);
		case "waveform":
			return waveformControls(spec);
		case "power":
			return powerControls(spec);
		case "bode":
			return bodeControls(spec);
		case "circuit":
			return circuitControls(spec);
		case "graph":
			return graphControls(spec);
		case "mechanism":
			return mechanismControls(spec);
	}
}

/** Apply slider values (by control key) to the original spec. */
export function applyControls(spec: Spec, values: Record<string, number>): Spec {
	let out: Spec = spec;
	for (const [key, v] of Object.entries(values)) {
		switch (out.kind) {
			case "incline":
				out = applyIncline(out, key, v);
				break;
			case "beam":
				out = applyBeam(out, key, v);
				break;
			case "pulley":
				out = applyPulley(out, key, v);
				break;
			case "shaft":
				out = applyShaft(out, key, v);
				break;
			case "joint":
				out = applyJoint(out, key, v);
				break;
			case "phasor":
				out = applyPhasor(out, key, v);
				break;
			case "waveform":
				out = applyWaveform(out, key, v);
				break;
			case "power":
				out = applyPower(out, key, v);
				break;
			case "bode":
				out = applyBode(out, key, v);
				break;
			case "circuit":
				out = applyCircuit(out, key, v);
				break;
			case "graph":
				out = applyGraph(out, key, v);
				break;
			case "mechanism":
				out = applyMechanism(out, key, v);
				break;
		}
	}
	return out;
}

/** Claimed numbers the solver disagrees with (0.6% tolerance: 3 significant figures round). */
export function compareClaimed(claimed: Record<string, number>, solution: Solution): Mismatch[] {
	const out: Mismatch[] = [];
	for (const [key, c] of Object.entries(claimed)) {
		const v = solution.values[key];
		if (v === undefined) continue;
		const ok = Math.abs(c) === Math.abs(v) || Math.abs(Math.abs(c) - Math.abs(v)) <= Math.max(0.006 * Math.abs(v), 1e-9);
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
