import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { list, makeStress, num, oneOf, optNum, parseMaterial, parseSection, str, toMm, toN } from "./util.ts";
import type { Material, Raw, Section } from "./util.ts";

export type BeamLoad =
	| { type: "point"; x: number; value: number; label: string }
	| { type: "udl"; from: number; to: number; w: number; label: string }
	| { type: "moment"; x: number; value: number; label: string };

export interface BeamSpec {
	kind: "beam";
	length: number;
	unit: string;
	forceUnit: string;
	support: "simple" | "cantilever";
	/** simple: pin at a, roller at b */
	a: number;
	b: number;
	fixed: "left" | "right";
	loads: BeamLoad[];
	section?: Section;
	material?: Material;
	/** false: the loaded beam and its reactions only, no shear or moment diagram and no V or M values
	 *  (practice, while the student is still finding V and M). Default true. */
	diagrams: boolean;
}

export function parseBeam(raw: Raw): BeamSpec {
	const length = num(raw, "length", { min: 0, open: true });
	const unit = str(raw, "unit", "m");
	toMm(unit);
	const forceUnit = str(raw, "force_unit", "kN");
	toN(forceUnit);
	const support = oneOf(raw, "support", ["simple", "cantilever"] as const, "simple");
	const a = support === "simple" ? num(raw, "a", { min: 0, max: length, def: 0 }) : 0;
	const b = support === "simple" ? num(raw, "b", { min: 0, max: length, def: length }) : length;
	if (support === "simple" && !(b > a)) throw new SpecError(`"b" must be greater than "a" (pin at a, roller at b).`);
	const fixed = oneOf(raw, "fixed", ["left", "right"] as const, "left");
	if (raw.diagrams !== undefined && typeof raw.diagrams !== "boolean") throw new SpecError(`"diagrams" must be true or false.`);
	const diagrams = raw.diagrams !== false;
	const loads: BeamLoad[] = [];
	const inBeam = (v: number, k: string) => {
		if (v < -1e-12 || v > length + 1e-12) throw new SpecError(`"${k}" = ${v} is outside the beam (0 to ${length}).`);
		return v;
	};
	const counts = { P: 0, M: 0 };
	list(raw, "loads", 10).forEach((l) => {
		const type = oneOf(l, "type", ["point", "udl", "moment"] as const, "point");
		if (type === "point") loads.push({ type, x: inBeam(num(l, "x"), "x"), value: num(l, "value"), label: str(l, "label", loadName(counts.P++, "P")) });
		else if (type === "moment") loads.push({ type, x: inBeam(num(l, "x"), "x"), value: num(l, "value"), label: str(l, "label", loadName(counts.M++, "M")) });
		else {
			const from = inBeam(num(l, "from", { def: 0 }), "from");
			const to = inBeam(num(l, "to", { def: length }), "to");
			if (!(to > from)) throw new SpecError(`a udl needs "to" greater than "from".`);
			loads.push({ type, from, to, w: num(l, "w"), label: str(l, "label", "w") });
		}
	});
	const sw = optNum(raw, "self_weight");
	if (sw !== undefined && sw !== 0) loads.push({ type: "udl", from: 0, to: length, w: sw, label: "w (self-weight)" });
	if (!loads.length) throw new SpecError(`the beam has no loads (add point loads, a udl or a moment).`);
	return { kind: "beam", length, unit, forceUnit, support, a, b, fixed, loads, section: parseSection(raw.section), material: parseMaterial(raw.material), diagrams };
}

function loadName(i: number, base: string) {
	return i === 0 ? base : `${base}${i + 1}`;
}

export interface Reactions {
	/** upward forces at positions */
	ups: { x: number; f: number; name: string }[];
	/** reaction moment at the wall, counter-clockwise positive */
	MR: number;
	xr: number;
}

export function reactions(s: BeamSpec): Reactions {
	let down = 0; // total downward load
	let mDown = 0; // sum of P * (x - ref) later
	let mApplied = 0;
	const pts: { x: number; P: number }[] = [];
	for (const l of s.loads) {
		if (l.type === "point") pts.push({ x: l.x, P: l.value });
		else if (l.type === "udl") pts.push({ x: (l.from + l.to) / 2, P: l.w * (l.to - l.from) });
		else mApplied += l.value;
	}
	for (const p of pts) down += p.P;
	if (s.support === "simple") {
		for (const p of pts) mDown += p.P * (p.x - s.a);
		const By = (mDown - mApplied) / (s.b - s.a);
		const Ay = down - By;
		return { ups: [{ x: s.a, f: Ay, name: "A" }, { x: s.b, f: By, name: "B" }], MR: 0, xr: s.a };
	}
	const xr = s.fixed === "left" ? 0 : s.length;
	for (const p of pts) mDown += p.P * (p.x - xr);
	return { ups: [{ x: xr, f: down, name: "A" }], MR: mDown - mApplied, xr };
}

/** Shear (up positive) just left (side "-") or right (side "+") of x. */
export function shearAt(s: BeamSpec, x: number, side: "-" | "+" = "+"): number {
	const r = reactions(s);
	const eps = 1e-12;
	const passed = (xi: number) => (side === "+" ? xi <= x + eps : xi < x - eps);
	let v = 0;
	for (const u of r.ups) if (passed(u.x)) v += u.f;
	for (const l of s.loads) {
		if (l.type === "point" && passed(l.x)) v -= l.value;
		else if (l.type === "udl") v -= l.w * Math.max(0, Math.min(x, l.to) - l.from);
	}
	return v;
}

/** Bending moment (sagging positive), just left or right of x. */
export function momentAt(s: BeamSpec, x: number, side: "-" | "+" = "+"): number {
	const r = reactions(s);
	const eps = 1e-12;
	const passed = (xi: number) => (side === "+" ? xi <= x + eps : xi < x - eps);
	let m = 0;
	for (const u of r.ups) if (passed(u.x)) m += u.f * (x - u.x);
	if (passed(r.xr)) m -= r.MR;
	for (const l of s.loads) {
		if (l.type === "point" && passed(l.x)) m -= l.value * (x - l.x);
		else if (l.type === "moment" && passed(l.x)) m -= l.value;
		else if (l.type === "udl" && x > l.from) {
			const len = Math.min(x, l.to) - l.from;
			m -= l.w * len * (x - l.from - len / 2);
		}
	}
	return m;
}

function breakpoints(s: BeamSpec): number[] {
	const xs = new Set<number>([0, s.length]);
	for (const l of s.loads) {
		if (l.type === "udl") {
			xs.add(l.from);
			xs.add(l.to);
		} else xs.add(l.x);
	}
	if (s.support === "simple") {
		xs.add(s.a);
		xs.add(s.b);
	}
	return [...xs].sort((p, q) => p - q);
}

/** Net downward intensity on a segment (udl pieces covering it). */
function netW(s: BeamSpec, x0: number, x1: number): number {
	const mid = (x0 + x1) / 2;
	let w = 0;
	for (const l of s.loads) if (l.type === "udl" && mid > l.from && mid < l.to) w += l.w;
	return w;
}

export interface Extremum {
	value: number;
	x: number;
}

/** Largest |M| and |V| exactly: ends of every segment and where V crosses zero. */
export function extremes(s: BeamSpec): { M: Extremum; V: Extremum } {
	const bp = breakpoints(s);
	let M: Extremum = { value: 0, x: 0 };
	let V: Extremum = { value: 0, x: 0 };
	const takeM = (x: number, side: "-" | "+") => {
		const m = momentAt(s, x, side);
		if (Math.abs(m) > Math.abs(M.value) + 1e-12) M = { value: m, x };
	};
	const takeV = (x: number, side: "-" | "+") => {
		const v = shearAt(s, x, side);
		if (Math.abs(v) > Math.abs(V.value) + 1e-12) V = { value: v, x };
	};
	for (let i = 0; i < bp.length; i++) {
		const x = bp[i] as number;
		takeM(x, "-");
		takeM(x, "+");
		takeV(x, "-");
		takeV(x, "+");
		const nx = bp[i + 1];
		if (nx === undefined) continue;
		const w = netW(s, x, nx);
		if (Math.abs(w) > 1e-12) {
			const v0 = shearAt(s, x, "+");
			const xs = x + v0 / w;
			if (xs > x && xs < nx) takeM(xs, "+");
		}
	}
	return { M, V };
}

export function solveBeam(s: BeamSpec): Solution {
	const r = reactions(s);
	const { M, V } = extremes(s);
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;
	const values: Record<string, number> = { Ax: 0, Mmax: Math.abs(M.value), Mmax_signed: M.value, Mmax_x: M.x, Vmax: Math.abs(V.value) };
	const lines: string[] = [];
	if (s.support === "simple") {
		values.Ay = (r.ups[0] as { f: number }).f;
		values.By = (r.ups[1] as { f: number }).f;
		lines.push(`Aᵧ = ${sig(values.Ay)} ${fu}, Bᵧ = ${sig(values.By)} ${fu} (Aₓ = 0)`);
	} else {
		values.Ay = (r.ups[0] as { f: number }).f;
		values.MA = r.MR;
		lines.push(`Aᵧ = ${sig(values.Ay)} ${fu}, M_A = ${sig(Math.abs(r.MR))} ${mu} ${r.MR >= 0 ? "counter-clockwise" : "clockwise"} (Aₓ = 0)`);
	}
	if (s.diagrams) lines.push(`max |M| = ${sig(Math.abs(M.value))} ${mu} at x = ${sig(M.x)} ${s.unit}, max |V| = ${sig(Math.abs(V.value))} ${fu}`);
	const sol: Solution = { values, lines, warnings: [] };
	if (s.section && s.material) {
		const mNmm = Math.abs(M.value) * toN(fu) * toMm(s.unit);
		const sigma = (mNmm * s.section.c) / s.section.I;
		const st = makeStress("σ = Mc/I", sigma, s.material);
		sol.stress = st;
		values.sigma = sigma;
		values.fos = st.fos;
		lines.push(`σmax = Mc/I = ${sig(sigma)} MPa against ${s.material.kind} ${sig(s.material.value)} MPa: FoS = ${sig(st.fos)}`);
		const scaled = s.loads
			.filter((l) => l.type !== "udl")
			.slice(0, 3)
			.map((l) => `${l.label} = ${sig(Math.abs((l as { value: number }).value) * st.fos)} ${l.type === "moment" ? mu : fu}`);
		const udls = s.loads.filter((l) => l.type === "udl").slice(0, 2).map((l) => `${l.label} = ${sig(Math.abs((l as { w: number }).w) * st.fos)} ${fu}/${s.unit}`);
		sol.breaking = `FoS = 1 when every load is x${sig(st.fos)}: ${[...scaled, ...udls].join(", ")}`;
		values.breakingScale = st.fos;
	} else if (s.section || s.material) {
		sol.warnings.push(`give both "section" and "material" to get the factor of safety.`);
	}
	return sol;
}

const S = 440; // pixels for the beam length

export function drawBeam(s: BeamSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const X = (x: number) => (S * x) / s.length;
	const th = 12;
	const yb = 0;
	const top = yb - th / 2;
	const bot = yb + th / 2;
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;
	sc.rect(0, top, S, th, "body");
	// loads
	const points = s.loads.filter((l): l is Extract<BeamLoad, { type: "point" }> => l.type === "point").sort((p, q) => p.x - q.x);
	points.forEach((l, i) => {
		const lane = i % 2;
		const len = 62 + 24 * lane;
		const x = X(l.x);
		if (l.value >= 0) {
			sc.arrow(x, top - len, x, top - 1, "force");
			sc.text(x, top - len - 14, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`);
		} else {
			sc.arrow(x, bot + len, x, bot + 1, "force");
			sc.text(x, bot + len + 14, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`);
		}
	});
	let udlLane = 0;
	for (const l of s.loads) {
		if (l.type !== "udl") continue;
		const x1 = X(l.from);
		const x2 = X(l.to);
		const h = 34 + 6 * udlLane;
		const n = Math.max(2, Math.round((x2 - x1) / 38));
		sc.line(x1, top - h, x2, top - h, "body");
		for (let i = 0; i <= n; i++) {
			const x = x1 + ((x2 - x1) * i) / n;
			sc.arrow(x, top - h, x, top - 1, "force");
		}
		const tot = Math.abs(l.w) * (l.to - l.from);
		sc.text((x1 + x2) / 2, top - h - 14, `${l.label} = ${sig(Math.abs(l.w))} ${fu}/${s.unit}  (W = ${sig(tot)} ${fu})`, { small: true });
		udlLane++;
	}
	for (const l of s.loads) {
		if (l.type !== "moment") continue;
		const x = X(l.x);
		const ccw = l.value >= 0;
		sc.arc(x, yb, 24, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
		sc.text(x, bot + 44, `${l.label} = ${sig(Math.abs(l.value))} ${mu}`, { small: true });
	}
	// reactions
	const r = reactions(s);
	const wide = s.support === "simple" && X(s.b) - X(s.a) > 190;
	r.ups.forEach((u, i) => {
		const x = X(u.x);
		const up = u.f >= 0;
		const name = `${u.name}ᵧ`;
		const txt = `${name} = ${sig(Math.abs(u.f))} ${fu}`;
		const len = 62;
		if (up) sc.arrow(x, bot + len, x, bot + 1, "reaction");
		else sc.arrow(x, bot, x, bot + len, "reaction");
		const anchor = wide ? "middle" : s.support === "cantilever" ? (r.xr === 0 ? "start" : "end") : i === 0 ? "end" : "start";
		const dx = anchor === "middle" ? 0 : anchor === "start" ? 8 : -8;
		sc.text(x + dx, bot + len + 14, txt, { anchor, accent: true });
		sc.text(x + dx, bot + len + 34, `${u.name}ₓ = 0`, { anchor, small: true, accent: true });
		const letterLeft = s.support === "simple" ? i === 0 : r.xr === 0;
		if (s.support === "simple") sc.text(x + (letterLeft ? -14 : 14), bot + 18, u.name, { anchor: letterLeft ? "end" : "start" });
	});
	if (s.support === "cantilever") {
		const x = X(r.xr);
		const ccw = r.MR >= 0;
		sc.arc(x, yb, 26, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
		sc.text(x + (r.xr === 0 ? -34 : 34), yb, `M_A = ${sig(Math.abs(r.MR))} ${mu}`, { anchor: r.xr === 0 ? "end" : "start", small: true, accent: true });
		sc.line(x, top - 24, x, bot + 24, "ghost");
	}
	// chained dimension line
	const marks = new Set<number>([0, s.length]);
	for (const l of s.loads) {
		if (l.type === "udl") {
			marks.add(l.from);
			marks.add(l.to);
		} else marks.add(l.x);
	}
	if (s.support === "simple") {
		marks.add(s.a);
		marks.add(s.b);
	}
	const ms = [...marks].sort((p, q) => p - q);
	const yd = bot + 112;
	for (let i = 0; i < ms.length - 1; i++) {
		const a = X(ms[i] as number);
		const b = X(ms[i + 1] as number);
		if (b - a < 4) continue;
		sc.dim(a, yd, b, yd);
		if (b - a >= 52) sc.text((a + b) / 2, yd - 12, `${sig((ms[i + 1] as number) - (ms[i] as number))} ${s.unit}`, { small: true });
	}
	for (const m of ms) sc.line(X(m), yd - 8, X(m), yd + 8, "thin");
	if (!s.diagrams) return sc.finish(theme, id);
	// shear and moment diagrams on the same x axis
	const bp = [...ms];
	const A = 42;
	const yV = yd + 56 + A;
	const yM = yV + A + 70 + A;
	const ext = extremes(s);
	const vmax = Math.max(Math.abs(ext.V.value), 1e-12);
	const mmax = Math.max(Math.abs(ext.M.value), 1e-12);
	const guides = new Set<number>(ms);
	guides.add(ext.M.x);
	for (const g of guides) sc.line(X(g), yd + 10, X(g), yM + A + 8, "ghost");
	const vpts: [number, number][] = [];
	const vlab: { x: number; v: number }[] = [];
	const mpts: [number, number][] = [];
	const mlab: { x: number; v: number }[] = [];
	for (let i = 0; i < bp.length; i++) {
		const x = bp[i] as number;
		const nx = bp[i + 1];
		for (const side of ["-", "+"] as const) {
			if (i === 0 && side === "-") continue;
			if (nx === undefined && side === "+") continue;
			const v = shearAt(s, x, side);
			const m = momentAt(s, x, side);
			vpts.push([X(x), yV - (v / vmax) * A]);
			mpts.push([X(x), yM - (m / mmax) * A]);
			if (Math.abs(v) > 1e-9) vlab.push({ x, v });
			if (Math.abs(m) > 1e-9) mlab.push({ x, v: m });
		}
		if (nx !== undefined && Math.abs(netW(s, x, nx)) > 1e-12) {
			const k = 18;
			for (let j = 1; j < k; j++) {
				const xx = x + ((nx - x) * j) / k;
				mpts.push([X(xx), yM - (momentAt(s, xx, "+") / mmax) * A]);
			}
		}
	}
	// keep the moment polyline ordered by x (duplicate x at jumps keeps its input order)
	mpts.sort((p, q) => p[0] - q[0]);
	const area = (pts: [number, number][], y0: number): [number, number][] => [[0, y0], ...pts, [S, y0]];
	sc.poly(area(vpts, yV), "fill", true);
	sc.line(0, yV, S, yV, "thin");
	sc.poly(area(mpts, yM), "fill", true);
	sc.line(0, yM, S, yM, "thin");
	sc.text(-10, yV, "V", { anchor: "end", accent: true });
	sc.text(-10, yM, "M", { anchor: "end", accent: true });
	sc.text(S + 10, yV, `(${fu})`, { anchor: "start", small: true });
	sc.text(S + 10, yM, `(${mu})`, { anchor: "start", small: true });
	const place = (lab: { x: number; v: number }[], base: number, maxv: number) => {
		let lastX = -1e9;
		for (const p of lab) {
			const px = X(p.x);
			if (Math.abs(px - lastX) < 44) continue;
			lastX = px;
			const y = base - (p.v / maxv) * A;
			sc.text(px, y + (p.v >= 0 ? -13 : 15), sig(p.v), { small: true });
		}
	};
	place(vlab, yV, vmax);
	place(mlab.filter((p) => Math.abs(Math.abs(p.v) - Math.abs(ext.M.value)) > 1e-9 || Math.abs(p.x - ext.M.x) > 1e-9), yM, mmax);
	const my = yM - (ext.M.value / mmax) * A;
	sc.dot(X(ext.M.x), my);
	const mAnchor = ext.M.x > s.length * 0.6 ? "end" : "start";
	sc.text(X(ext.M.x) + (mAnchor === "start" ? 8 : -8), my + (ext.M.value >= 0 ? -22 : 22), `max |M| = ${sig(Math.abs(ext.M.value))} ${mu} at x = ${sig(ext.M.x)} ${s.unit}`, { anchor: mAnchor, small: true, accent: true });
	sc.text(S / 2, yM + A + 26, "V up positive, M sagging positive", { small: true });
	return sc.finish(theme, id);
}

export function beamControls(s: BeamSpec): Control[] {
	const out: Control[] = [{ key: "scale", label: "Load size", min: 0.1, max: 2.5, step: 0.05, value: 1, unit: "x", multiplier: true }];
	const p = s.loads.find((l) => l.type === "point");
	if (p && p.type === "point") out.push({ key: "pos", label: `${p.label} position`, min: 0, max: s.length, step: Number((s.length / 100).toPrecision(1)), value: p.x, unit: s.unit });
	return out;
}

export function applyBeam(s: BeamSpec, key: string, v: number): BeamSpec {
	if (key === "scale") {
		return {
			...s,
			loads: s.loads.map((l) => (l.type === "udl" ? { ...l, w: l.w * v } : { ...l, value: l.value * v })),
		};
	}
	if (key === "pos") {
		let done = false;
		return {
			...s,
			loads: s.loads.map((l) => {
				if (l.type === "point" && !done) {
					done = true;
					return { ...l, x: Math.min(s.length, Math.max(0, v)) };
				}
				return l;
			}),
		};
	}
	return s;
}
