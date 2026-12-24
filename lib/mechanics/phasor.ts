/**
 * Electrical figure `phasor`: arrows from the origin on a polar background, scaled per unit group (volts and amps share
 * the drawing with separate scales), angle arcs from the 0 degree reference, and an optional dashed sum.
 */
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, str } from "./util.ts";
import type { Raw } from "./util.ts";
import { dashedArrow } from "./plot.ts";

export interface Phasor {
	label: string;
	mag: number;
	/** degrees from the reference */
	angle: number;
	unit: string;
}

export interface PhasorSpec {
	kind: "phasor";
	phasors: Phasor[];
	sum?: { label: string; of: string[] };
}

export function parsePhasor(raw: Raw): PhasorSpec {
	const rows = list(raw, "phasors", 6);
	if (!rows.length) throw new SpecError(`"phasors" needs at least one entry like {"label":"V","mag":230,"angle":0,"unit":"V"}.`);
	const phasors = rows.map((r, i) => ({ label: str(r, "label", `P${i + 1}`), mag: num(r, "mag", { min: 0 }), angle: num(r, "angle", { def: 0 }), unit: str(r, "unit", "") }));
	const seen = new Set<string>();
	for (const p of phasors) {
		if (seen.has(p.label)) throw new SpecError(`two phasors are called "${p.label}"; labels must differ.`);
		seen.add(p.label);
	}
	let sum: PhasorSpec["sum"];
	if (raw.sum !== undefined && raw.sum !== null) {
		if (!isObj(raw.sum)) throw new SpecError(`"sum" must be an object like {"label":"I","of":["I1","I2"]}.`);
		const label = str(raw.sum, "label", "Σ");
		const of = raw.sum.of;
		if (!Array.isArray(of) || of.length < 2 || of.some((x) => typeof x !== "string")) throw new SpecError(`"sum.of" must list at least two phasor labels.`);
		for (const o of of as string[]) if (!seen.has(o)) throw new SpecError(`"sum.of" names "${o}", which is not one of the phasors.`);
		if (seen.has(label)) throw new SpecError(`the sum label "${label}" is already a phasor; pick another.`);
		sum = { label, of: of as string[] };
	}
	return { kind: "phasor", phasors, sum };
}

const re = (p: Phasor) => p.mag * Math.cos(rad(p.angle));
const im = (p: Phasor) => p.mag * Math.sin(rad(p.angle));
const norm = (a: number) => {
	let x = ((a % 360) + 360) % 360;
	if (x > 180) x -= 360;
	return Math.abs(x) < 1e-9 ? 0 : x;
};
const ang = (a: number) => `${a < 0 ? "−" : ""}${sig(Math.abs(a))}°`;
const withUnit = (v: number, u: string) => (u ? `${sig(v)} ${u}` : sig(v));

function sumOf(s: PhasorSpec) {
	if (!s.sum) return undefined;
	const parts = s.sum.of.map((l) => s.phasors.find((p) => p.label === l)!);
	const x = parts.reduce((a, p) => a + re(p), 0);
	const y = parts.reduce((a, p) => a + im(p), 0);
	const biggest = Math.max(...parts.map((p) => p.mag), 1e-12);
	const mag = Math.hypot(x, y) < 1e-9 * biggest ? 0 : Math.hypot(x, y);
	return { x, y, mag, angle: mag === 0 ? 0 : norm(deg(Math.atan2(y, x))), unit: parts[0]!.unit };
}

export function solvePhasor(s: PhasorSpec): Solution {
	const values: Record<string, number> = {};
	const warnings: string[] = [];
	const lines: string[] = [];
	const rect = (x: number, y: number, u: string) => `${sig(x)} ${y < 0 ? "−" : "+"} j${sig(Math.abs(y))}${u ? " " + u : ""}`;
	for (const p of s.phasors) {
		values[`${p.label}_re`] = re(p);
		values[`${p.label}_im`] = im(p);
		lines.push(`${p.label} = ${withUnit(p.mag, p.unit)} ∠${ang(norm(p.angle))} = ${rect(re(p), im(p), p.unit)}`);
	}
	const sm = sumOf(s);
	if (sm && s.sum) {
		values[`${s.sum.label}_mag`] = sm.mag;
		values[`${s.sum.label}_angle`] = sm.angle;
		values[`${s.sum.label}_re`] = sm.x;
		values[`${s.sum.label}_im`] = sm.y;
		lines.push(sm.mag === 0 ? `${s.sum.label} = ${s.sum.of.join(" + ")} = 0 (the phasors cancel)` : `${s.sum.label} = ${s.sum.of.join(" + ")} = ${withUnit(sm.mag, sm.unit)} ∠${ang(sm.angle)}`);
	}
	const units = new Set(s.phasors.map((p) => p.unit));
	if (units.size > 1) warnings.push("Phasors in different units are drawn to separate scales.");
	if (s.sum && new Set(s.sum.of.map((l) => s.phasors.find((p) => p.label === l)!.unit)).size > 1) warnings.push("The sum adds phasors with different units.");
	return { values, lines, warnings };
}

interface Box {
	x0: number;
	x1: number;
	y0: number;
	y1: number;
}
const hit = (a: Box, b: Box) => a.x0 < b.x1 + 4 && b.x0 < a.x1 + 4 && a.y0 < b.y1 + 2 && b.y0 < a.y1 + 2;

export function drawPhasor(s: PhasorSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const R = 150;
	const cx = 300;
	const cy = 210;
	const sm = sumOf(s);
	// one scale per unit group; the sum shares its first member's group
	const groupMax = new Map<string, number>();
	const bump = (u: string, m: number) => groupMax.set(u, Math.max(groupMax.get(u) ?? 0, m));
	for (const p of s.phasors) bump(p.unit, p.mag);
	if (sm) bump(sm.unit, sm.mag);
	const lenOf = (u: string, m: number) => {
		const mx = groupMax.get(u) ?? 0;
		return mx > 0 ? (m / mx) * R : 0;
	};

	// polar background
	sc.circle(cx, cy, R, "ghost");
	sc.line(cx - R - 14, cy, cx + R + 14, cy, "thin");
	sc.line(cx, cy - R - 14, cx, cy + R + 14, "thin");

	const boxes: Box[] = [];
	const place = (tx: number, ty: number, dx: number, dy: number, name: string, value: string, accent: boolean) => {
		const anchor = dx > 0.35 || Math.abs(dx) <= 0.35 ? "start" : "end";
		const px = tx + dx * 14 + (anchor === "start" ? 4 : -4) + (Math.abs(dx) <= 0.35 ? 6 : 0);
		let py = ty + dy * 14;
		const w = Math.max(name.length * 9.6, value.length * 8.3);
		const off = dy > 0.35 ? [4, 20] : dy < -0.35 ? [-20, -4] : [-8, 8];
		const box = (y: number): Box => {
			const l = anchor === "start" ? px : anchor === "end" ? px - w : px - w / 2;
			return { x0: l, x1: l + w, y0: y + off[0]! - 10, y1: y + off[1]! + 9 };
		};
		for (let i = 0; i < 8 && boxes.some((b) => hit(b, box(py))); i++) py += dy >= 0 ? 20 : -20;
		boxes.push(box(py));
		sc.text(px, py + off[0]!, name, { anchor, accent });
		sc.text(px, py + off[1]!, value, { anchor, small: true, accent });
	};

	let arcIdx = 0;
	for (const p of s.phasors) {
		const a = norm(p.angle);
		const L = lenOf(p.unit, p.mag);
		const dx = Math.cos(rad(a));
		const dy = -Math.sin(rad(a));
		if (a !== 0 && L > 0) sc.arc(cx, cy, 26 + 8 * arcIdx++, 0, a, "curve");
		if (L > 1) sc.arrow(cx, cy, cx + dx * L, cy + dy * L, "force");
		place(cx + dx * L, cy + dy * L, dx, dy, p.label, `${withUnit(p.mag, p.unit)} ∠${ang(a)}`, false);
	}
	if (sm && s.sum && sm.mag > 0) {
		const L = lenOf(sm.unit, sm.mag);
		const dx = Math.cos(rad(sm.angle));
		const dy = -Math.sin(rad(sm.angle));
		if (L > 2) dashedArrow(sc, cx, cy, cx + dx * L, cy + dy * L);
		place(cx + dx * L, cy + dy * L, dx, dy, s.sum.label, `${withUnit(sm.mag, sm.unit)} ∠${ang(sm.angle)}`, true);
	}
	sc.dot(cx, cy, 3);

	const scales = [...groupMax.entries()].map(([u, m]) => withUnit(m, u));
	sc.text(cx, cy + R + 36, groupMax.size > 1 ? `Separate scale per unit: outer ring = ${scales.join(" and ")}` : `Outer ring = ${scales[0]}`, { small: true });
	if (sm && s.sum && sm.mag === 0) sc.text(cx, cy + R + 56, `${s.sum.label} = 0: the phasors cancel`, { small: true, accent: true });
	return sc.finish(theme, id);
}

export function phasorControls(s: PhasorSpec): Control[] {
	const p = s.phasors[s.phasors.length - 1]!;
	return [{ key: "angle", label: `Angle of ${p.label}`, min: -180, max: 180, step: 1, value: Math.round(norm(p.angle)), unit: "°" }];
}

export function applyPhasor(s: PhasorSpec, key: string, v: number): PhasorSpec {
	if (key !== "angle") return s;
	const last = s.phasors.length - 1;
	return { ...s, phasors: s.phasors.map((p, i) => (i === last ? { ...p, angle: v } : p)) };
}

export const phasorDef: KindDef<PhasorSpec> = {
	kind: "phasor",
	parse: parsePhasor,
	solve: solvePhasor,
	draw: drawPhasor,
	controls: phasorControls,
	apply: applyPhasor,
	summary: "phasor: AC phasor diagram on polar axes with rectangular components and sum",
	valueNames: ["*_re", "*_im", "*_mag", "*_angle", "*"],
	topics: ["phasors", "AC circuits", "complex numbers", "vector addition"],
};
