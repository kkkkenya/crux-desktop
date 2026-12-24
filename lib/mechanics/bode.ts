/**
 * Electrical figure `bode`: H = K * prod(1 + s/z) / prod(1 + s/p) for real, positive corner values. Magnitude (dB) and
 * phase (degrees) share one log-frequency axis; straight-line asymptotes are dashed, the exact curve is solid, corners
 * are marked and the -3 dB point is found numerically on the exact curve.
 */
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, str } from "./util.ts";
import type { Raw } from "./util.ts";
import { freqWord, minus, styledLine, styledPath } from "./plot.ts";

export interface BodeSpec {
	kind: "bode";
	gain: number;
	zeros: number[];
	poles: number[];
	unit: string;
}

function corners(raw: Raw, key: string): number[] {
	const v = raw[key];
	if (v === undefined || v === null) return [];
	if (!Array.isArray(v)) throw new SpecError(`"${key}" must be a list of positive corner frequencies, like [100, 1000].`);
	if (v.length > 6) throw new SpecError(`"${key}" has ${v.length} entries; at most 6 are drawn.`);
	return v.map((x, i) => {
		const n = typeof x === "string" && x.trim() !== "" ? Number(x) : x;
		if (isObj(x) || typeof n !== "number" || !Number.isFinite(n)) throw new SpecError(`"${key}"[${i}] must be a number.`);
		if (n <= 0) throw new SpecError(`"${key}"[${i}] = ${n}: corner frequencies must be greater than 0 (real poles and zeros in the left half-plane).`);
		return n;
	});
}

export function parseBode(raw: Raw): BodeSpec {
	return { kind: "bode", gain: num(raw, "gain", { min: 0, open: true }), zeros: corners(raw, "zeros"), poles: corners(raw, "poles"), unit: str(raw, "unit", "rad/s") };
}

const magDb = (s: BodeSpec, f: number) => 20 * Math.log10(s.gain) + s.zeros.reduce((a, z) => a + 10 * Math.log10(1 + (f / z) ** 2), 0) - s.poles.reduce((a, p) => a + 10 * Math.log10(1 + (f / p) ** 2), 0);
const phaseDeg = (s: BodeSpec, f: number) => (s.zeros.reduce((a, z) => a + Math.atan(f / z), 0) - s.poles.reduce((a, p) => a + Math.atan(f / p), 0)) * (180 / Math.PI);
const magAsym = (s: BodeSpec, f: number) => 20 * Math.log10(s.gain) + s.zeros.reduce((a, z) => a + 20 * Math.log10(Math.max(1, f / z)), 0) - s.poles.reduce((a, p) => a + 20 * Math.log10(Math.max(1, f / p)), 0);
const ramp = (f: number, c: number) => Math.min(1, Math.max(0, (Math.log10(f / c) + 1) / 2));
const phaseAsym = (s: BodeSpec, f: number) => s.zeros.reduce((a, z) => a + 90 * ramp(f, z), 0) - s.poles.reduce((a, p) => a + 90 * ramp(f, p), 0);

function range(s: BodeSpec): { lo: number; hi: number } {
	const all = [...s.zeros, ...s.poles];
	if (!all.length) return { lo: 0.1, hi: 1000 };
	let lo = Math.floor(Math.log10(Math.min(...all))) - 1;
	let hi = Math.ceil(Math.log10(Math.max(...all))) + 1;
	while (hi - lo < 3) hi++;
	return { lo: 10 ** lo, hi: 10 ** hi };
}

/** First frequency where the exact magnitude has fallen to half power (3.01 dB) below the DC value. */
const HALF_POWER_DB = 10 * Math.log10(2);

function f3db(s: BodeSpec): number | undefined {
	const { lo, hi } = range(s);
	const target = 20 * Math.log10(s.gain) - HALF_POWER_DB;
	const N = 4000;
	const l0 = Math.log10(lo);
	const l1 = Math.log10(hi);
	let prev = l0;
	for (let i = 1; i <= N; i++) {
		const l = l0 + ((l1 - l0) * i) / N;
		if (magDb(s, 10 ** l) <= target) {
			let a = prev;
			let b = l;
			for (let k = 0; k < 60; k++) {
				const m = (a + b) / 2;
				if (magDb(s, 10 ** m) <= target) b = m;
				else a = m;
			}
			return 10 ** ((a + b) / 2);
		}
		prev = l;
	}
	return undefined;
}

export function solveBode(s: BodeSpec): Solution {
	const dc = 20 * Math.log10(s.gain);
	const slope = 20 * (s.zeros.length - s.poles.length);
	const values: Record<string, number> = { dc_db: dc, slope_db_dec: slope };
	const warnings: string[] = [];
	const fac = (c: number[]) => c.map((x) => `(1 + s/${sig(x)})`).join("");
	const num_ = s.zeros.length ? `${sig(s.gain)} × ${fac(s.zeros)}` : sig(s.gain);
	const den = s.poles.length ? (s.poles.length > 1 ? `[${fac(s.poles)}]` : fac(s.poles)) : "";
	const lines = [`H(s) = ${num_}${den ? " / " + den : ""}, corners in ${s.unit}`, `low-frequency gain ${sig(dc)} dB; high-frequency slope ${sig(slope)} dB/decade`];
	const f = f3db(s);
	if (f !== undefined) {
		values.f3db = f;
		values.phase_f3db = phaseDeg(s, f);
		lines.push(`−3 dB (${sig(dc - HALF_POWER_DB)} dB) at ${sig(f)} ${s.unit}, phase ${sig(values.phase_f3db)}°`);
	} else warnings.push(`The magnitude never falls 3 dB below its low-frequency value (${sig(dc)} dB), so there is no −3 dB point.`);
	return { values, lines, warnings };
}

export function drawBode(s: BodeSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const { lo, hi } = range(s);
	const l0 = Math.log10(lo);
	const l1 = Math.log10(hi);
	const x0 = 90;
	const W = 410;
	const x1 = x0 + W;
	const X = (f: number) => x0 + ((Math.log10(f) - l0) / (l1 - l0)) * W;
	const yM = 62;
	const hM = 170;
	const yP = yM + hM + 46;
	const hP = 130;
	const yEnd = yP + hP;

	// sample the exact curves and the asymptotes
	const N = 300;
	const fs: number[] = [];
	for (let i = 0; i <= N; i++) fs.push(10 ** (l0 + ((l1 - l0) * i) / N));
	const verts = [...new Set([lo, hi, ...s.zeros, ...s.poles, ...s.zeros.map((c) => c / 10), ...s.poles.map((c) => c / 10), ...s.zeros.map((c) => c * 10), ...s.poles.map((c) => c * 10)].filter((v) => v >= lo && v <= hi))].sort((a, b) => a - b);
	const mags = fs.map((f) => magDb(s, f));
	const phs = fs.map((f) => phaseDeg(s, f));
	const aM = verts.map((f) => magAsym(s, f));
	const aP = verts.map((f) => phaseAsym(s, f));

	// vertical ranges
	const stepM = [5, 10, 20, 40, 50, 100, 200].find((v) => v >= (Math.max(...mags, ...aM) - Math.min(...mags, ...aM)) / 6) ?? 200;
	const mLo = Math.floor((Math.min(...mags, ...aM) - 1) / stepM) * stepM;
	const mHi = Math.ceil((Math.max(...mags, ...aM) + 1) / stepM) * stepM;
	let pLo = Math.floor(Math.min(0, ...phs, ...aP) / 45) * 45;
	let pHi = Math.ceil(Math.max(0, ...phs, ...aP) / 45) * 45;
	if (pLo === pHi) {
		pLo -= 45;
		pHi += 45;
	}
	const stepP = pHi - pLo > 270 ? 90 : 45;
	pLo = Math.floor(pLo / stepP) * stepP;
	pHi = Math.ceil(pHi / stepP) * stepP;
	const YM = (d: number) => yM + hM - ((d - mLo) / (mHi - mLo)) * hM;
	const YP = (d: number) => yP + hP - ((d - pLo) / (pHi - pLo)) * hP;

	// frames and grid
	sc.rect(x0, yM, W, hM, "axis");
	sc.rect(x0, yP, W, hP, "axis");
	const dotted = "stroke-width:1;stroke-dasharray:1 5";
	for (let d = mLo; d <= mHi + 1e-9; d += stepM) {
		if (d > mLo && d < mHi) styledLine(sc, x0, YM(d), x1, YM(d), "ghost", dotted);
		sc.text(x0 - 8, YM(d), minus(String(d)), { anchor: "end", small: true });
	}
	for (let d = pLo; d <= pHi + 1e-9; d += stepP) {
		if (d > pLo && d < pHi) styledLine(sc, x0, YP(d), x1, YP(d), "ghost", dotted);
		sc.text(x0 - 8, YP(d), minus(`${d}°`), { anchor: "end", small: true });
	}
	for (let e = Math.ceil(l0 - 1e-9); e <= l1 + 1e-9; e++) {
		const x = X(10 ** e);
		if (e > l0 + 1e-9 && e < l1 - 1e-9) {
			styledLine(sc, x, yM, x, yM + hM, "ghost", dotted);
			styledLine(sc, x, yP, x, yP + hP, "ghost", dotted);
		}
		sc.line(x, yEnd, x, yEnd + 5, "axis");
		sc.text(x, yEnd + 19, freqWord(10 ** e), { small: true });
	}
	sc.text(x0, 16, "Magnitude (dB)", { anchor: "start", small: true });
	sc.text(x0, yP - 14, "Phase (°)", { anchor: "start", small: true });
	sc.text((x0 + x1) / 2, yEnd + 42, `frequency (${s.unit}), log scale`, { small: true });

	// corner markers with staggered labels above the magnitude panel
	const marks = [...s.zeros.map((f) => ({ f, t: "z" })), ...s.poles.map((f) => ({ f, t: "p" }))].sort((a, b) => a.f - b.f);
	const rowEnd = [-1e9, -1e9];
	for (const m of marks) {
		const x = X(m.f);
		styledLine(sc, x, yM, x, yEnd, "ghost", "stroke-width:1;stroke-dasharray:4 3");
		const txt = `${m.t} ${freqWord(m.f)}`;
		const w = txt.length * 8.3;
		const row = rowEnd[0]! < x - w / 2 - 6 ? 0 : rowEnd[1]! < x - w / 2 - 6 ? 1 : 1;
		rowEnd[row] = x + w / 2;
		sc.text(x, yM - 12 - row * 17 - 0, txt, { small: true, accent: true });
		sc.dot(x, YM(magAsym(s, m.f)), 3.5);
	}

	// asymptotes (dashed) then exact curves (solid)
	styledPath(sc, verts.map((f, i) => [X(f), YM(aM[i]!)] as [number, number]), "ghost", "stroke-width:1.6");
	styledPath(sc, verts.map((f, i) => [X(f), YP(aP[i]!)] as [number, number]), "ghost", "stroke-width:1.6");
	styledPath(sc, fs.map((f, i) => [X(f), YM(mags[i]!)] as [number, number]), "curve", "stroke-width:2.4");
	styledPath(sc, fs.map((f, i) => [X(f), YP(phs[i]!)] as [number, number]), "curve", "stroke-width:2.4");

	// the -3 dB point
	const f3 = sol.values.f3db;
	if (f3 !== undefined) {
		const x = X(f3);
		const y = YM(sol.values.dc_db! - HALF_POWER_DB);
		sc.dot(x, y, 4.5);
		sc.text(x - 8, y + 18, `−3 dB at ${sig(f3)} ${s.unit}`, { anchor: "end", small: true });
		const yp = YP(sol.values.phase_f3db!);
		sc.dot(x, yp, 4.5);
		sc.text(x + 9, yp - 16, minus(`${sig(sol.values.phase_f3db!)}°`), { anchor: "start", small: true });
	}
	sc.text((x0 + x1) / 2, yEnd + 64, "dashed: straight-line asymptotes; solid: exact response", { small: true });
	return sc.finish(theme, id);
}

export function bodeControls(s: BodeSpec): Control[] {
	const db = 20 * Math.log10(Math.abs(s.gain));
	const out: Control[] = [{ key: "gain_db", label: "Gain", min: Math.floor(db - 20), max: Math.ceil(db + 20), step: 1, value: Number(db.toFixed(4)), unit: "dB" }];
	const corner = (key: string, label: string, w: number) => out.push({ key, label, min: w / 10, max: w * 10, step: w / 50, value: w, unit: s.unit, log: true });
	if (s.poles.length) corner("pole_at", "First pole at", s.poles[0]!);
	else if (s.zeros.length) corner("zero_at", "First zero at", s.zeros[0]!);
	return out;
}

export function applyBode(s: BodeSpec, key: string, v: number): BodeSpec {
	if (key === "gain_db") return { ...s, gain: Math.sign(s.gain) * 10 ** (v / 20) };
	if (!(v > 0)) return s;
	if (key === "pole_at" && s.poles.length) return { ...s, poles: s.poles.map((p, i) => (i === 0 ? v : p)) };
	if (key === "zero_at" && s.zeros.length) return { ...s, zeros: s.zeros.map((z, i) => (i === 0 ? v : z)) };
	if (key === "gain") return { ...s, gain: s.gain * v };
	if (key === "pole" && s.poles.length) return { ...s, poles: s.poles.map((p, i) => (i === 0 ? p * v : p)) };
	if (key === "zero" && s.zeros.length) return { ...s, zeros: s.zeros.map((z, i) => (i === 0 ? z * v : z)) };
	return s;
}

export const bodeDef: KindDef<BodeSpec> = {
	kind: "bode",
	parse: parseBode,
	solve: solveBode,
	draw: drawBode,
	controls: bodeControls,
	apply: applyBode,
	summary: "bode: magnitude and phase Bode plot with asymptotes, corners, and -3 dB point",
	valueNames: ["dc_db", "slope_db_dec", "f3db", "phase_f3db"],
	topics: ["Bode plot", "frequency response", "transfer function", "filters", "poles and zeros"],
};
