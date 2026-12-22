/**
 * Electrical figure `power`: the power triangle. Any two of P, Q, S, pf give the rest; "correct_to" adds the capacitor
 * that lifts the power factor, with the corrected triangle dashed.
 */
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { oneOf, optNum } from "./util.ts";
import type { Raw } from "./util.ts";
import { dashedArrow, styledLine } from "./plot.ts";

export interface PowerSpec {
	kind: "power";
	P?: number;
	/** Reactive power magnitude; a negative value in the spec means leading. */
	Q?: number;
	S?: number;
	pf?: number;
	leading: boolean;
	/** The real-power unit: W, kW or MW. Q and S follow it. */
	unit: string;
	correct_to?: number;
}

const PREFIX: Record<string, string> = { W: "", kW: "k", MW: "M" };

export function parsePower(raw: Raw): PowerSpec {
	const unit = oneOf(raw, "unit", ["W", "kW", "MW"] as const, "kW");
	const P = optNum(raw, "P", { min: 0 });
	let Q = optNum(raw, "Q");
	const S = optNum(raw, "S", { min: 0, open: true });
	const pf = optNum(raw, "pf", { min: 0, max: 1 });
	if (raw.leading !== undefined && typeof raw.leading !== "boolean") throw new SpecError(`"leading" must be true or false.`);
	let leading = raw.leading === true;
	if (Q !== undefined && Q < 0) {
		leading = true;
		Q = -Q;
	}
	const given = [P, Q, S, pf].filter((v) => v !== undefined).length;
	if (given < 2) throw new SpecError(`give any two of "P", "Q", "S", "pf" (for example {"P":8,"Q":6,"unit":"kW"}).`);
	const correct_to = optNum(raw, "correct_to", { min: 0, max: 1 });
	if (correct_to === 0) throw new SpecError(`"correct_to" must be greater than 0.`);
	const spec: PowerSpec = { kind: "power", P, Q, S, pf, leading, unit, correct_to };
	derive(spec); // throws a SpecError when the pair cannot make a triangle
	return spec;
}

interface Tri {
	P: number;
	Q: number;
	S: number;
	pf: number;
	/** degrees, positive */
	phi: number;
}

function derive(s: PowerSpec): Tri {
	const { P, Q, S, pf } = s;
	let p: number, q: number, v: number;
	if (P !== undefined && Q !== undefined) {
		p = P;
		q = Q;
		v = Math.hypot(p, q);
	} else if (P !== undefined && S !== undefined) {
		if (P > S * (1 + 1e-9)) throw new SpecError(`P (${P}) cannot be larger than S (${S}).`);
		p = P;
		v = S;
		q = Math.sqrt(Math.max(0, S * S - P * P));
	} else if (P !== undefined && pf !== undefined) {
		if (pf === 0) throw new SpecError(`P and pf = 0 do not fit (a power factor of 0 means P = 0).`);
		p = P;
		v = P / pf;
		q = Math.sqrt(Math.max(0, v * v - p * p));
	} else if (Q !== undefined && S !== undefined) {
		if (Q > S * (1 + 1e-9)) throw new SpecError(`Q (${Q}) cannot be larger than S (${S}).`);
		q = Q;
		v = S;
		p = Math.sqrt(Math.max(0, S * S - Q * Q));
	} else if (Q !== undefined && pf !== undefined) {
		if (pf >= 1) throw new SpecError(`Q with pf = 1 do not fit (a power factor of 1 means Q = 0).`);
		q = Q;
		v = Q / Math.sqrt(1 - pf * pf);
		p = v * pf;
	} else if (S !== undefined && pf !== undefined) {
		v = S;
		p = S * pf;
		q = S * Math.sqrt(1 - pf * pf);
	} else throw new SpecError(`give any two of "P", "Q", "S", "pf".`);
	if (!(v > 0)) throw new SpecError(`the triangle has no size (S = 0).`);
	return { P: p, Q: q, S: v, pf: p / v, phi: deg(Math.atan2(q, p)) };
}

const units = (s: PowerSpec) => ({ p: s.unit, q: `${PREFIX[s.unit]}VAr`, s: `${PREFIX[s.unit]}VA` });

export function solvePower(s: PowerSpec): Solution {
	const t = derive(s);
	const u = units(s);
	const sg = s.leading ? -1 : 1;
	const values: Record<string, number> = { P: t.P, Q: sg * t.Q, S: t.S, pf: t.pf, angle_deg: sg * t.phi };
	const warnings: string[] = [];
	const lines = [`S = ${sig(t.S)} ${u.s}, P = ${sig(t.P)} ${u.p}, Q = ${sig(t.Q)} ${u.q}`, `pf = ${sig(t.pf)} ${s.leading ? "leading" : "lagging"}, φ = ${sig(t.phi)}°`];
	if (s.correct_to !== undefined) {
		const tan1 = sg * Math.tan(rad(t.phi));
		const tan2 = Math.tan(Math.acos(s.correct_to));
		const Qc = t.P * (tan1 - tan2);
		values.Qc = Qc;
		const needed = Qc > 1e-9 * t.S;
		if (needed) {
			values.Q_new = t.P * tan2;
			values.S_new = t.P / s.correct_to;
		}
		if (s.leading && t.pf < s.correct_to) warnings.push(`The load is leading, so a capacitor would lower the power factor further; it needs inductive compensation.`);
		else if (!needed) warnings.push(`The power factor already meets ${s.correct_to}; no capacitor is needed.`);
		else lines.push(`Qc = P(tanφ1 − tanφ2) = ${sig(Qc)} ${u.q} brings pf to ${s.correct_to}; S falls to ${sig(t.P / s.correct_to)} ${u.s}`);
	}
	return { values, lines, warnings };
}

export function drawPower(s: PowerSpec, sol: Solution, theme: Theme, id: string): Figure {
	const t = derive(s);
	const u = units(s);
	const sc = new Scene();
	const sgn = s.leading ? -1 : 1;
	const Qc = sol.values.Qc;
	const corrected = sol.values.Q_new !== undefined;
	const Q2 = corrected ? sol.values.Q_new! : 0;
	const k = Math.min(260 / Math.max(t.P, 1e-9), 230 / Math.max(t.Q, 1e-9));
	const x0 = 110;
	const y0 = sgn === 1 ? 270 : 90;
	const xp = x0 + t.P * k;
	const yq = y0 - sgn * t.Q * k;
	sc.line(x0, y0, xp, y0, "body");
	sc.line(xp, y0, xp, yq, "body");
	sc.line(x0, y0, xp, yq, "body");
	if (t.P * k > 24 && t.Q * k > 24) sc.poly([[xp - 10, y0], [xp - 10, y0 - sgn * 10], [xp, y0 - sgn * 10]], "thin");
	if (corrected) {
		const y2 = y0 - sgn * Q2 * k;
		styledLine(sc, x0, y0, xp, y2, "ghost", `stroke:${theme.accent}`);
		dashedArrow(sc, xp + 12, yq, xp + 12, y2);
		sc.text(xp + 26, yq, `Q = ${sig(t.Q)} ${u.q}`, { anchor: "start" });
		sc.text(xp + 26, (yq + y2) / 2, `Qc = ${sig(Qc!)} ${u.q}`, { anchor: "start", accent: true });
		sc.text(xp + 26, (y0 + y2) / 2, `Q₂ = ${sig(Q2)} ${u.q}`, { anchor: "start", small: true });
		sc.text((x0 + xp) / 2 + 6, (y0 + y2) / 2 + sgn * 22, `S₂ = ${sig(sol.values.S_new!)} ${u.s}`, { anchor: "start", small: true, accent: true });
	} else {
		sc.text(xp + 12, (y0 + yq) / 2, `Q = ${sig(t.Q)} ${u.q}`, { anchor: "start" });
	}
	sc.text((x0 + xp) / 2, y0 + sgn * 18, `P = ${sig(t.P)} ${u.p}`);
	// S label: outside the hypotenuse
	const len = Math.hypot(xp - x0, yq - y0) || 1;
	const nx = (sgn * (yq - y0)) / len;
	const ny = (-sgn * (xp - x0)) / len;
	sc.text((x0 + xp) / 2 + nx * 16 - 4, (y0 + yq) / 2 + ny * 16, `S = ${sig(t.S)} ${u.s}`, { anchor: "end" });
	// the angle
	if (t.Q * k > 4 && t.P * k > 4) sc.arc(x0, y0, Math.min(36, t.P * k * 0.4), 0, sgn * t.phi, "curve");
	sc.text(x0 - 10, y0 - sgn * 2, `φ = ${sig(t.phi)}°`, { anchor: "end" });
	sc.text((x0 + xp) / 2, y0 + sgn * 37, `pf ${sig(t.pf)} ${s.leading ? "leading" : "lagging"}`, { small: true });
	if (corrected) sc.text((x0 + xp) / 2, y0 + sgn * 55, `dashed: pf ${s.correct_to}`, { small: true, accent: true });
	return sc.finish(theme, id);
}

export function powerControls(s: PowerSpec): Control[] {
	const t = derive(s);
	const floor2 = Math.floor(t.pf * 100) / 100;
	const out: Control[] = [{ key: "pf", label: "Power factor", min: Math.min(0.3, floor2), max: 1, step: 0.01, value: Number(t.pf.toFixed(2)), unit: "" }];
	if (s.correct_to !== undefined) out.push({ key: "correct_to", label: "Corrected pf", min: Math.min(0.8, floor2), max: 1, step: 0.001, value: s.correct_to, unit: "" });
	return out;
}

export function applyPower(s: PowerSpec, key: string, v: number): PowerSpec {
	if (key === "correct_to") return { ...s, correct_to: Math.min(1, Math.max(0.01, v)) };
	if (key === "pf") {
		const t = derive(s);
		return { ...s, P: t.P, Q: undefined, S: undefined, pf: Math.min(1, Math.max(0.05, v)) };
	}
	return s;
}

export const powerDef: KindDef<PowerSpec> = {
	kind: "power",
	parse: parsePower,
	solve: solvePower,
	draw: drawPower,
	controls: powerControls,
	apply: applyPower,
	summary: "power: AC power triangle (P, Q, S, pf) with optional power factor correction",
	valueNames: ["P", "Q", "S", "pf", "angle_deg", "Qc", "Q_new", "S_new"],
	topics: ["power triangle", "power factor", "reactive power", "apparent power", "AC power"],
};
