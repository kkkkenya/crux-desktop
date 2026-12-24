import type { KindDef } from "./registry.ts";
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
	/** Cut the beam here and draw the left-hand part alone, with V and M on the cut face. */
	cut?: number;
	/** The paper's letters for the supports (pin then roller, or the wall), e.g. ["B","D"]. Default A, B. */
	names: string[];
	/** Other lettered points along the beam, e.g. {"A":0,"C":8}, drawn under the beam. */
	points: { name: string; x: number }[];
	/** Also draw the bending moment "in parts": each load's own moment, one end treated as fixed. */
	parts: boolean;
	/** Which end is treated as fixed for the bending moment in parts ("right" when parts is true). */
	partsEnd: "left" | "right";
	/** Flexural rigidity EI in forceUnit·unit² (e.g. kN·m²); enables deflection solve and elastic curve. */
	EI?: number;
	/** Optional working line method ("macaulay"). */
	working?: "macaulay";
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
	const nSup = support === "simple" ? 2 : 1;
	let names = ["A", "B"].slice(0, nSup);
	if (raw.names !== undefined) {
		if (!Array.isArray(raw.names) || raw.names.length !== nSup || !raw.names.every((n) => typeof n === "string" && /^[A-Za-z][A-Za-z0-9]{0,2}$/.test(n)) || new Set(raw.names).size !== nSup) {
			throw new SpecError(`"names" gives the support letters as on the paper: ${nSup === 2 ? `two different letters, pin first, like ["B","D"]` : `one letter for the wall, like ["A"]`}.`);
		}
		names = raw.names as string[];
	}
	const points: { name: string; x: number }[] = [];
	if (raw.points !== undefined) {
		if (!raw.points || typeof raw.points !== "object" || Array.isArray(raw.points)) throw new SpecError(`"points" names places on the beam, like {"A":0,"C":8}.`);
		for (const [name, v] of Object.entries(raw.points as Record<string, unknown>)) {
			if (typeof v !== "number" || !/^[A-Za-z][A-Za-z0-9]{0,2}$/.test(name)) throw new SpecError(`"points" names places on the beam, like {"A":0,"C":8}.`);
			points.push({ name, x: inBeam(v, `points.${name}`) });
		}
		if (points.length > 8) throw new SpecError(`"points" can name at most 8 places.`);
	}
	const sups =
		support === "simple"
			? [
					{ name: names[0] as string, x: a },
					{ name: names[1] as string, x: b },
				]
			: [{ name: names[0] as string, x: fixed === "left" ? 0 : length }];
	const partsErr = `"parts" must be true, false, or the letter of an end of the beam (x = 0 or x = ${length}).`;
	let parts = false;
	let partsEnd: "left" | "right" = "right";
	if (raw.parts === true) {
		parts = true;
	} else if (typeof raw.parts === "string") {
		const hit = [...sups, ...points].find((p) => p.name === raw.parts);
		if (!hit || (Math.abs(hit.x) > 1e-12 && Math.abs(hit.x - length) > 1e-12)) throw new SpecError(partsErr);
		parts = true;
		partsEnd = Math.abs(hit.x) <= 1e-12 ? "left" : "right";
	} else if (raw.parts !== undefined && raw.parts !== false) {
		throw new SpecError(partsErr);
	}
	const cut = optNum(raw, "cut");
	if (cut !== undefined && !(cut > 0 && cut < length)) throw new SpecError(`"cut" = ${cut} must be inside the beam (between 0 and ${length}).`);
	const eiRaw = optNum(raw, "EI", { min: 0, open: true });
	const eRaw = optNum(raw, "E", { min: 0, open: true });
	const iRaw = optNum(raw, "I", { min: 0, open: true });
	let EI: number | undefined;
	if (eiRaw !== undefined) {
		EI = eiRaw;
	} else if (eRaw !== undefined || iRaw !== undefined) {
		if (eRaw === undefined || iRaw === undefined) {
			throw new SpecError(`give both "E" and "I" (in ${forceUnit}/${unit}² and ${unit}⁴), or "EI" (in ${forceUnit}·${unit}²).`);
		}
		EI = eRaw * iRaw;
	}
	const working = raw.working === undefined || raw.working === null ? undefined : oneOf(raw, "working", ["macaulay"] as const);
	const spec: BeamSpec = { kind: "beam", length, unit, forceUnit, support, a, b, fixed, loads, section: parseSection(raw.section), material: parseMaterial(raw.material), diagrams, names, points, parts, partsEnd };
	if (cut !== undefined) spec.cut = cut;
	if (EI !== undefined) spec.EI = EI;
	if (working !== undefined) spec.working = working;
	return spec;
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
		return { ups: [{ x: s.a, f: Ay, name: s.names?.[0] ?? "A" }, { x: s.b, f: By, name: s.names?.[1] ?? "B" }], MR: 0, xr: s.a };
	}
	const xr = s.fixed === "left" ? 0 : s.length;
	for (const p of pts) mDown += p.P * (p.x - xr);
	return { ups: [{ x: xr, f: down, name: s.names?.[0] ?? "A" }], MR: mDown - mApplied, xr };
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

/** Every place the bending moment can peak: both sides of each breakpoint and where V crosses zero inside a udl. */
function momentCandidates(s: BeamSpec): { x: number; m: number }[] {
	const bp = breakpoints(s);
	const out: { x: number; m: number }[] = [];
	for (let i = 0; i < bp.length; i++) {
		const x = bp[i] as number;
		out.push({ x, m: momentAt(s, x, "-") }, { x, m: momentAt(s, x, "+") });
		const nx = bp[i + 1];
		if (nx === undefined) continue;
		const w = netW(s, x, nx);
		if (Math.abs(w) > 1e-12) {
			const xs = x + shearAt(s, x, "+") / w;
			if (xs > x && xs < nx) out.push({ x: xs, m: momentAt(s, xs, "+") });
		}
	}
	return out;
}

/** Largest sagging (positive) and hogging (negative) moments; undefined when the beam has none of that sign. */
export function signedPeaks(s: BeamSpec): { pos?: Extremum; neg?: Extremum } {
	let pos: Extremum | undefined;
	let neg: Extremum | undefined;
	for (const c of momentCandidates(s)) {
		if (c.m > 1e-9 && (!pos || c.m > pos.value + 1e-12)) pos = { value: c.m, x: c.x };
		if (c.m < -1e-9 && (!neg || c.m < neg.value - 1e-12)) neg = { value: c.m, x: c.x };
	}
	return { pos, neg };
}

/** Points of contraflexure: where M passes through zero inside the beam (a jump across zero at a couple is not one). */
export function contraflexure(s: BeamSpec): number[] {
	const out: number[] = [];
	const scale = Math.max(Math.abs(extremes(s).M.value), 1e-12);
	const n = 600;
	const f = (x: number) => momentAt(s, x, "+");
	let x0 = 0;
	let m0 = f(0);
	for (let k = 1; k <= n; k++) {
		const x1 = (s.length * k) / n;
		const m1 = k === n ? momentAt(s, x1, "-") : f(x1);
		if (Math.abs(m0) > 1e-9 * scale && Math.abs(m1) > 1e-9 * scale && m0 * m1 < 0) {
			let lo = x0, hi = x1, flo = m0;
			for (let i = 0; i < 60; i++) {
				const mid = (lo + hi) / 2;
				const fm = f(mid);
				if (fm * flo > 0) { lo = mid; flo = fm; } else hi = mid;
			}
			const r = (lo + hi) / 2;
			if (Math.abs(f(r)) < 1e-6 * scale && r > 1e-9 && r < s.length - 1e-9) out.push(r);
		}
		x0 = x1;
		m0 = m1;
	}
	return out;
}

/** Every lettered place on the beam (supports and points), sorted by x. */
function letteredPlaces(s: BeamSpec): { name: string; x: number }[] {
	const sups =
		s.support === "simple"
			? [
					{ name: s.names?.[0] ?? "A", x: s.a },
					{ name: s.names?.[1] ?? "B", x: s.b },
				]
			: [{ name: s.names?.[0] ?? "A", x: s.fixed === "left" ? 0 : s.length }];
	const out = [...sups];
	for (const p of s.points ?? []) if (!out.some((q) => q.name === p.name)) out.push(p);
	return out.sort((p, q) => p.x - q.x);
}

function fixedEndName(s: BeamSpec): string {
	const xEnd = s.partsEnd === "left" ? 0 : s.length;
	const found = letteredPlaces(s).find((p) => Math.abs(p.x - xEnd) < 1e-9);
	if (found) return found.name;
	return s.partsEnd === "left" ? (s.names?.[0] ?? "A") : (s.names?.[s.names.length - 1] ?? "B");
}

function signedSig(v: number): string {
	return Math.abs(v) < 1e-9 ? "0" : `${v > 0 ? "+" : ""}${sig(v)}`;
}

/** The bending moment in parts: each load's own moment at x, summed from the free end toward the fixed end.
 *  With partsEnd "right" (default) it sums from the left (adds to momentAt(s, x, "+"));
 *  with partsEnd "left" it sums from the right (adds to momentAt(s, x, "-")). */
export function momentParts(s: BeamSpec, x: number): { label: string; m: number }[] {
	const r = reactions(s);
	const eps = 1e-12;
	const out: { label: string; m: number }[] = [];
	if (s.partsEnd === "left") {
		for (const u of r.ups) if (u.x > eps) out.push({ label: `R_${u.name}`, m: u.x >= x - eps ? u.f * (u.x - x) : 0 });
		if (s.support === "cantilever" && r.xr > eps) out.push({ label: `M_${r.ups[0]?.name ?? "A"}`, m: r.xr >= x - eps ? r.MR : 0 });
		for (const l of s.loads) {
			if (l.type === "point") out.push({ label: l.label, m: l.x >= x - eps ? -l.value * (l.x - x) : 0 });
			else if (l.type === "moment") out.push({ label: l.label, m: l.x >= x - eps ? l.value : 0 });
			else {
				const len = Math.max(0, l.to - Math.max(x, l.from));
				out.push({ label: l.label, m: len > 0 ? -l.w * len * (l.to - len / 2 - x) : 0 });
			}
		}
		return out;
	}
	for (const u of r.ups) if (u.x < s.length - eps) out.push({ label: `R_${u.name}`, m: u.x <= x + eps ? u.f * (x - u.x) : 0 });
	if (s.support === "cantilever" && r.xr < s.length - eps) out.push({ label: `M_${r.ups[0]?.name ?? "A"}`, m: r.xr <= x + eps ? -r.MR : 0 });
	for (const l of s.loads) {
		if (l.type === "point") out.push({ label: l.label, m: l.x <= x + eps ? -l.value * (x - l.x) : 0 });
		else if (l.type === "moment") out.push({ label: l.label, m: l.x <= x + eps ? -l.value : 0 });
		else {
			const len = Math.max(0, Math.min(x, l.to) - l.from);
			out.push({ label: l.label, m: len > 0 ? -l.w * len * (x - l.from - len / 2) : 0 });
		}
	}
	return out;
}

interface MacaulayTerm {
	/** Coefficient of ⟨x - x0⟩^p in EI·δ''(x) = -M(x) */
	c: number;
	x0: number;
	p: number;
}

export interface Deflection {
	/** Deflection at the point of largest |δ(x)| (positive downward, in beam unit) */
	dmax: number;
	/** Position x of dmax (in beam unit) */
	dmax_x: number;
	/** Constants in EI·δ'(x) = f1(x) + C1 and EI·δ(x) = f2(x) + C1·x + C2 */
	C1: number;
	C2: number;
	/** Deflection δ(x) in beam unit (positive downward) */
	delta(x: number): number;
	/** Slope θ(x) = dδ/dx in rad (positive sloping downward to the right) */
	theta(x: number): number;
	/** Macaulay working line */
	macaulayLine: string;
}

const SUP = ["⁰", "¹", "²", "³", "⁴"];

function macaulayTerms(s: BeamSpec): MacaulayTerm[] {
	const r = reactions(s);
	const eps = 1e-12;
	const raw: MacaulayTerm[] = [];
	const push = (c: number, x0: number, p: number) => {
		if (Math.abs(c) <= eps || x0 >= s.length - eps) return;
		raw.push({ c, x0: Math.abs(x0) <= eps ? 0 : x0, p });
	};
	// EI·δ''(x) = -M(x), with M(x) sagging positive and δ positive downward
	for (const u of r.ups) push(-u.f, u.x, 1);
	if (s.support === "cantilever") push(r.MR, r.xr, 0);
	for (const l of s.loads) {
		if (l.type === "point") push(l.value, l.x, 1);
		else if (l.type === "moment") push(l.value, l.x, 0);
		else {
			push(l.w / 2, l.from, 2);
			push(-l.w / 2, l.to, 2);
		}
	}
	const combined: MacaulayTerm[] = [];
	for (const t of raw) {
		const hit = combined.find((u) => Math.abs(u.x0 - t.x0) <= 1e-9 && u.p === t.p);
		if (hit) hit.c += t.c;
		else combined.push({ ...t });
	}
	return combined
		.filter((t) => Math.abs(t.c) > eps)
		.sort((a, b) => (Math.abs(a.x0 - b.x0) > 1e-9 ? a.x0 - b.x0 : a.p - b.p));
}

function integrateTerms(terms: MacaulayTerm[]): MacaulayTerm[] {
	return terms.map((t) => ({ c: t.c / (t.p + 1), x0: t.x0, p: t.p + 1 }));
}

function evalTerms(terms: MacaulayTerm[], x: number): number {
	let sum = 0;
	for (const t of terms) {
		const d = x - t.x0;
		if (t.p === 0) {
			if (d > -1e-12) sum += t.c;
		} else if (d > 0) {
			sum += t.c * d ** t.p;
		}
	}
	return sum;
}

function formatMacaulay(terms: MacaulayTerm[], tail = ""): string {
	let out = "";
	for (const t of terms) {
		if (Math.abs(t.c) <= 1e-12) continue;
		const a = Math.abs(t.c);
		const sign = out ? (t.c < 0 ? " - " : " + ") : t.c < 0 ? "-" : "";
		const coeff = t.p > 0 && Math.abs(a - 1) < 1e-9 ? "" : sig(a);
		let factor = "";
		if (t.x0 === 0) {
			if (t.p === 1) factor = "x";
			else if (t.p >= 2) factor = `x${SUP[t.p] ?? `^${t.p}`}`;
		} else {
			const br = `⟨x - ${sig(t.x0)}⟩`;
			factor = t.p === 1 ? br : `${br}${SUP[t.p] ?? `^${t.p}`}`;
		}
		out += `${sign}${coeff}${factor}`;
	}
	if (!out) out = "0";
	return tail ? `${out}${tail}` : out;
}

/** Exact double integration of M(x) (EI·δ'' = -M, δ positive downward) with constants from the supports. */
export function deflection(s: BeamSpec, EI: number): Deflection {
	const t0 = macaulayTerms(s);
	const t1 = integrateTerms(t0);
	const t2 = integrateTerms(t1);
	let C1 = 0;
	let C2 = 0;
	let bcText = "";
	if (s.support === "simple") {
		const f2a = evalTerms(t2, s.a);
		const f2b = evalTerms(t2, s.b);
		C1 = -(f2b - f2a) / (s.b - s.a);
		C2 = -f2a - C1 * s.a;
		bcText = `δ(${sig(s.a)}) = 0, δ(${sig(s.b)}) = 0`;
	} else {
		const xr = s.fixed === "left" ? 0 : s.length;
		const f1r = evalTerms(t1, xr);
		const f2r = evalTerms(t2, xr);
		C1 = -f1r;
		C2 = -f2r - C1 * xr;
		bcText = `δ(${sig(xr)}) = 0, θ(${sig(xr)}) = 0`;
	}
	const eiThetaRaw = (x: number) => evalTerms(t1, x) + C1;
	const eiDeltaRaw = (x: number) => evalTerms(t2, x) + C1 * x + C2;
	const t1Scale = Math.max(Math.abs(C1), t1.reduce((a, t) => a + Math.abs(t.c) * Math.max(0, s.length - t.x0) ** t.p, 0));
	const t2Scale = Math.max(Math.abs(C1) * s.length, Math.abs(C2), t2.reduce((a, t) => a + Math.abs(t.c) * Math.max(0, s.length - t.x0) ** t.p, 0));
	const zeroT1 = (v: number) => (Math.abs(v) <= 1e-12 * t1Scale ? 0 : v);
	const zeroT2 = (v: number) => (Math.abs(v) <= 1e-12 * t2Scale ? 0 : v);
	const theta = (x: number) => zeroT1(eiThetaRaw(x)) / EI;
	const delta = (x: number) => zeroT2(eiDeltaRaw(x)) / EI;

	// Exact extrema: endpoints/breakpoints plus every root of θ(x) = 0.
	// On each segment between breakpoints, M(x) is at most quadratic, so splitting at M = 0 makes θ monotonic.
	const bp = breakpoints(s);
	const cands: number[] = [...bp];
	for (let i = 0; i < bp.length - 1; i++) {
		const x0 = bp[i] as number;
		const x1 = bp[i + 1] as number;
		const dt = x1 - x0;
		if (dt <= 1e-12) continue;
		const a = -netW(s, x0, x1) / 2;
		const b = shearAt(s, x0, "+");
		const c = momentAt(s, x0, "+");
		const splits = [x0, x1];
		if (Math.abs(a) <= 1e-12) {
			if (Math.abs(b) > 1e-12) {
				const t = -c / b;
				if (t > 1e-12 && t < dt - 1e-12) splits.push(x0 + t);
			}
		} else {
			const disc = b * b - 4 * a * c;
			if (disc >= 0) {
				const sq = Math.sqrt(disc);
				for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
					if (t > 1e-12 && t < dt - 1e-12) splits.push(x0 + t);
				}
			}
		}
		splits.sort((p, q) => p - q);
		for (let j = 0; j < splits.length - 1; j++) {
			let lo = splits[j] as number;
			let hi = splits[j + 1] as number;
			let flo = eiThetaRaw(lo);
			const fhi = eiThetaRaw(hi);
			if (flo * fhi < 0) {
				for (let k = 0; k < 60; k++) {
					const mid = (lo + hi) / 2;
					const fm = eiThetaRaw(mid);
					if (fm * flo > 0) {
						lo = mid;
						flo = fm;
					} else {
						hi = mid;
					}
				}
				cands.push((lo + hi) / 2);
			}
		}
	}
	cands.sort((p, q) => p - q);
	let bestVal = 0;
	let bestX = 0;
	for (const x of cands) {
		const v = zeroT2(eiDeltaRaw(x));
		if (Math.abs(v) > Math.abs(bestVal) + 1e-12 * Math.max(t2Scale, Math.abs(bestVal))) {
			bestVal = v;
			bestX = x;
		}
	}
	const dmax = bestVal / EI;
	const dmax_x = bestVal === 0 ? 0 : bestX;
	const c1Clean = zeroT1(C1);
	const c2Clean = zeroT2(C2);
	const c1u = `${s.forceUnit}·${s.unit}²`;
	const c2u = `${s.forceUnit}·${s.unit}³`;
	const macaulayLine = `Macaulay (δ downward +): EI·δ'' = ${formatMacaulay(t0)}; EI·δ' = ${formatMacaulay(t1, " + C₁")}; EI·δ = ${formatMacaulay(t2, " + C₁x + C₂")}; BCs ${bcText} → C₁ = ${sig(c1Clean)} ${c1u}, C₂ = ${sig(c2Clean)} ${c2u}`;
	return { dmax, dmax_x, C1: c1Clean, C2: c2Clean, delta, theta, macaulayLine };
}

export function solveBeam(s: BeamSpec): Solution {
	const r = reactions(s);
	const { M, V } = extremes(s);
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;
	const values: Record<string, number> = { Ax: 0, Mmax: Math.abs(M.value), Mmax_signed: M.value, Mmax_x: M.x, Vmax: Math.abs(V.value) };
	const lines: string[] = [];
	// reaction values are keyed by the support's letter: Ay and By by default, By and Dy for names ["B","D"]
	const [n1, n2] = r.ups.map((u) => u.name);
	if (s.support === "simple") {
		values[`${n1}y`] = (r.ups[0] as { f: number }).f;
		values[`${n2}y`] = (r.ups[1] as { f: number }).f;
		lines.push(`${n1}ᵧ = ${sig(values[`${n1}y`] as number)} ${fu}, ${n2}ᵧ = ${sig(values[`${n2}y`] as number)} ${fu} (${n1}ₓ = 0)`);
	} else {
		values[`${n1}y`] = (r.ups[0] as { f: number }).f;
		values[`M${n1}`] = r.MR;
		if (n1 !== "A") values.MA = r.MR;
		lines.push(`${n1}ᵧ = ${sig(values[`${n1}y`] as number)} ${fu}, M_${n1} = ${sig(Math.abs(r.MR))} ${mu} ${r.MR >= 0 ? "counter-clockwise" : "clockwise"} (${n1}ₓ = 0)`);
	}
	if (s.diagrams) {
		lines.push(`max |M| = ${sig(Math.abs(M.value))} ${mu} at x = ${sig(M.x)} ${s.unit}, max |V| = ${sig(Math.abs(V.value))} ${fu}`);
		const { pos, neg } = signedPeaks(s);
		if (pos && neg) {
			values.Mmax_pos = pos.value;
			values.Mmax_pos_x = pos.x;
			values.Mmax_neg = neg.value;
			values.Mmax_neg_x = neg.x;
			lines.push(`largest sagging M = ${sig(pos.value)} ${mu} at x = ${sig(pos.x)} ${s.unit}, largest hogging M = ${sig(neg.value)} ${mu} at x = ${sig(neg.x)} ${s.unit}`);
		}
		const cf = contraflexure(s);
		cf.forEach((x, i) => { values[`contra_${i + 1}`] = x; });
		if (cf.length) lines.push(`M = 0 (contraflexure) at x = ${cf.map((x) => sig(x)).join(", ")} ${s.unit}`);
	}
	if (s.parts) {
		const end = fixedEndName(s);
		const xFixed = s.partsEnd === "left" ? 0 : s.length;
		const ps = momentParts(s, xFixed);
		for (const p of ps) values[`part_${p.label}`] = p.m;
		const sumFixed = ps.reduce((a, p) => a + p.m, 0);
		lines.push(`M in parts, ${end} (x = ${sig(xFixed)} ${s.unit}) taken as fixed: ${ps.map((p) => `${p.label} ${signedSig(p.m)}`).join(", ")} ${mu} at ${end}; sum = ${sig(Math.abs(sumFixed) < 1e-9 ? 0 : sumFixed)}`);
		for (const pl of letteredPlaces(s)) {
			if (Math.abs(pl.x - xFixed) < 1e-9) continue;
			const at = momentParts(s, pl.x);
			const tot = at.reduce((a, p) => a + p.m, 0);
			lines.push(`${pl.name} (x = ${sig(pl.x)} ${s.unit}): ${at.map((p) => `${p.label} ${signedSig(p.m)}`).join(", ")} → M = ${sig(tot)}`);
		}
	}
	if (s.cut !== undefined) {
		values.V_cut = shearAt(s, s.cut, "-");
		values.M_cut = momentAt(s, s.cut, "-");
		if (s.diagrams) lines.push(`at the cut x = ${sig(s.cut)} ${s.unit}: V = ${sig(values.V_cut)} ${fu}, M = ${sig(values.M_cut)} ${mu}`);
	}
	if (s.EI !== undefined) {
		const defl = deflection(s, s.EI);
		const mmPerUnit = toMm(s.unit);
		const dmaxMm = defl.dmax * mmPerUnit;
		values.dmax = defl.dmax;
		values.dmax_x = defl.dmax_x;
		let slopeParts: string[];
		if (s.support === "simple") {
			const th1 = defl.theta(s.a);
			const th2 = defl.theta(s.b);
			values[`theta_${n1}`] = th1;
			values[`theta_${n2}`] = th2;
			slopeParts = [`θ_${n1} = ${sig(th1)} rad`, `θ_${n2} = ${sig(th2)} rad`];
		} else {
			const xr = s.fixed === "left" ? 0 : s.length;
			const xFree = s.fixed === "left" ? s.length : 0;
			const freePt = (s.points ?? []).find((p) => Math.abs(p.x - xFree) < 1e-9);
			const freeName = freePt?.name ?? (n1 === "B" ? "A" : "B");
			const thWall = defl.theta(xr);
			const thFree = defl.theta(xFree);
			values[`theta_${n1}`] = thWall;
			values[`theta_${freeName}`] = thFree;
			slopeParts = [`θ_${n1} = ${sig(thWall)} rad`, `θ_${freeName} = ${sig(thFree)} rad`];
		}
		const ptParts: string[] = [];
		for (const p of s.points ?? []) {
			const dp = defl.delta(p.x);
			values[`d_at_${p.name}`] = dp;
			ptParts.push(`δ_${p.name} = ${sig(dp * mmPerUnit)} mm`);
		}
		if (s.diagrams) {
			const dStr = s.unit === "mm" ? `${sig(dmaxMm)} mm` : `${sig(dmaxMm)} mm (${sig(defl.dmax)} ${s.unit})`;
			lines.push(`max deflection dmax = ${dStr} at x = ${sig(defl.dmax_x)} ${s.unit} (positive downward), ${slopeParts.join(", ")}`);
			if (ptParts.length) lines.push(`deflection at points: ${ptParts.join(", ")}`);
		}
		if (s.working === "macaulay") lines.push(defl.macaulayLine);
	} else if (s.working === "macaulay") {
		lines.push(deflection(s, 1).macaulayLine);
	}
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

const S = 360; // pixels for the beam length (360, not 440: on a phone the figure scales down and its labels stay readable)

/**
 * The left-hand part of a cut beam on its own: the loads and reactions on it, and V and M on the cut face
 * drawn in their positive directions (V down, M counter-clockwise: sagging positive). A negative value
 * means the real force or moment acts the other way. With diagrams false the face shows "V" and "M" only.
 */
function drawSection(s: BeamSpec, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const L = s.cut as number;
	const eps = 1e-9;
	// near the full length the V and M labels need the room to the right of the face
	const W = Math.min(S - 60, Math.max(240, (S * L) / s.length));
	const X = (x: number) => (W * x) / L;
	const th = 12;
	const top = -th / 2;
	const bot = th / 2;
	const xc = X(L);
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;
	sc.rect(0, top, xc, th, "body");
	sc.line(xc, top - 16, xc, bot + 16, "ghost");
	const points = s.loads.filter((l): l is Extract<BeamLoad, { type: "point" }> => l.type === "point" && l.x < L - eps).sort((p, q) => p.x - q.x);
	points.forEach((l, i) => {
		const len = 62 + 24 * (i % 2);
		const x = X(l.x);
		if (l.value >= 0) {
			sc.arrow(x, top - len, x, top - 1, "force");
			sc.text(x, top - len - 14, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`);
		} else {
			sc.arrow(x, bot + len, x, bot + 1, "force");
			sc.text(x, bot + len + 14, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`);
		}
	});
	let lane = 0;
	for (const l of s.loads) {
		if (l.type !== "udl" || l.from >= L - eps) continue;
		const to = Math.min(l.to, L);
		const x1 = X(l.from);
		const x2 = X(to);
		const h = 34 + 6 * lane++;
		const n = Math.max(2, Math.round((x2 - x1) / 38));
		sc.line(x1, top - h, x2, top - h, "body");
		for (let i = 0; i <= n; i++) sc.arrow(x1 + ((x2 - x1) * i) / n, top - h, x1 + ((x2 - x1) * i) / n, top - 1, "force");
		// a load running up to the cut face: its label ends at the face, clear of the V label to the right of the face
		const atFace = xc - x2 < 2;
		sc.text(atFace ? x2 : (x1 + x2) / 2, top - h - 14, `${l.label} = ${sig(Math.abs(l.w))} ${fu}/${s.unit} over ${sig(to - l.from)} ${s.unit}`, atFace ? { small: true, anchor: "end" } : { small: true });
	}
	for (const l of s.loads) {
		if (l.type !== "moment" || l.x >= L - eps) continue;
		const ccw = l.value >= 0;
		sc.arc(X(l.x), 0, 24, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
		sc.text(X(l.x), bot + 44, `${l.label} = ${sig(Math.abs(l.value))} ${mu}`, { small: true });
	}
	const r = reactions(s);
	for (const u of r.ups) {
		if (u.x > L - eps) continue;
		const x = X(u.x);
		if (u.f >= 0) sc.arrow(x, bot + 62, x, bot + 1, "reaction");
		else sc.arrow(x, bot, x, bot + 62, "reaction");
		sc.text(x, bot + 76, `${u.name}ᵧ = ${sig(Math.abs(u.f))} ${fu}`, { accent: true });
		sc.text(x - 14, bot + 18, u.name, { anchor: "end" });
	}
	if (s.support === "cantilever" && r.xr < L - eps) {
		const ccw = r.MR >= 0;
		sc.arc(X(r.xr), 0, 26, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
		sc.text(X(r.xr) - 34, 0, `M_${r.ups[0]?.name ?? "A"} = ${sig(Math.abs(r.MR))} ${mu}`, { anchor: "end", small: true, accent: true });
	}
	// the internal forces on the cut face, in their positive directions
	const V = shearAt(s, L, "-");
	const M = momentAt(s, L, "-");
	sc.arrow(xc + 12, top - 58, xc + 12, top - 1, "reaction");
	sc.text(xc + 14, top - 72, s.diagrams ? `V = ${sig(V)} ${fu}` : "V", { anchor: "start", accent: true });
	sc.arc(xc, 0, 30, -130, 130, "curve", true);
	sc.text(xc + 40, bot + 34, s.diagrams ? `M = ${sig(M)} ${mu}` : "M", { anchor: "start", accent: true });
	// dimensions from A to the cut
	const marks = new Set<number>([0, L]);
	for (const l of s.loads) {
		if (l.type === "udl") {
			if (l.from < L - eps) marks.add(l.from);
			if (l.to < L - eps) marks.add(l.to);
		} else if (l.x < L - eps) marks.add(l.x);
	}
	for (const u of r.ups) if (u.x < L - eps) marks.add(u.x);
	const ms = [...marks].sort((p, q) => p - q);
	const yd = bot + 112;
	for (let i = 0; i < ms.length - 1; i++) {
		const a = X(ms[i] as number);
		const b = X(ms[i + 1] as number);
		if (b - a < 4) continue;
		sc.dim(a, yd, b, yd);
		// short spans (1 m on a 10 m beam) still get their length: on a second row when the first would crowd
		if (b - a >= 26) sc.text((a + b) / 2, b - a >= 52 ? yd - 12 : yd - 12 - (i % 2) * 14, `${sig((ms[i + 1] as number) - (ms[i] as number))} ${s.unit}`, { small: true });
	}
	for (const m of ms) sc.line(X(m), yd - 8, X(m), yd + 8, "thin");
	// two short lines: one long caption would set the figure's width and shrink everything on a phone
	sc.text(xc / 2, yd + 30, `Left part, cut at x = ${sig(L)} ${s.unit}.`, { small: true });
	sc.text(xc / 2, yd + 48, "V down, M counter-clockwise: positive.", { small: true });
	return sc.finish(theme, id);
}

export function drawBeam(s: BeamSpec, _sol: Solution, theme: Theme, id: string): Figure {
	if (s.cut !== undefined) return drawSection(s, theme, id);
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
		if (i === 0) sc.text(x + dx, bot + len + 34, `${u.name}ₓ = 0`, { anchor, small: true, accent: true });
		const letterLeft = s.support === "simple" ? i === 0 : r.xr === 0;
		if (s.support === "simple") sc.text(x + (letterLeft ? -14 : 14), bot + 18, u.name, { anchor: letterLeft ? "end" : "start" });
	});
	for (const p of s.points ?? []) {
		if (r.ups.some((u) => u.name === p.name)) continue;
		sc.text(X(p.x), bot + 18, p.name);
	}
	if (s.support === "cantilever") {
		const x = X(r.xr);
		const ccw = r.MR >= 0;
		sc.arc(x, yb, 26, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
		sc.text(x + (r.xr === 0 ? -34 : 34), yb, `M_${r.ups[0]?.name ?? "A"} = ${sig(Math.abs(r.MR))} ${mu}`, { anchor: r.xr === 0 ? "end" : "start", small: true, accent: true });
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
		// short spans (1 m on a 10 m beam) still get their length: on a second row when the first would crowd
		if (b - a >= 26) sc.text((a + b) / 2, b - a >= 52 ? yd - 12 : yd - 12 - (i % 2) * 14, `${sig((ms[i + 1] as number) - (ms[i] as number))} ${s.unit}`, { small: true });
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
	// every value an exam asks for is labelled: a jump at one x reads "220 / 120", and labels closer than 44 px
	// step out to a second row instead of being dropped
	const place = (lab: { x: number; v: number }[], base: number, maxv: number) => {
		const groups: { x: number; vs: number[] }[] = [];
		for (const p of lab) {
			const g = groups[groups.length - 1];
			if (g && Math.abs(g.x - p.x) < 1e-9) { if (!g.vs.some((v) => Math.abs(v - p.v) < 1e-9)) g.vs.push(p.v); }
			else groups.push({ x: p.x, vs: [p.v] });
		}
		let lastX = -1e9;
		let row = 0;
		let lastV = NaN;
		for (const g of groups) {
			const px = X(g.x);
			const v = g.vs.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
			if (g.vs.length === 1 && Math.abs(v - lastV) < 1e-9 && Math.abs(px - lastX) < 44) continue; // a flat run: one label
			row = Math.abs(px - lastX) < 44 ? row + 1 : 0;
			lastX = px;
			lastV = g.vs[g.vs.length - 1] as number;
			const y = base - (v / maxv) * A;
			const off = (v >= 0 ? -13 : 15) + (v >= 0 ? -14 : 14) * (row % 2);
			sc.text(px, y + off, g.vs.map((n) => sig(n)).join(" / "), { small: true });
		}
	};
	place(vlab, yV, vmax);
	place(mlab.filter((p) => Math.abs(Math.abs(p.v) - Math.abs(ext.M.value)) > 1e-9 || Math.abs(p.x - ext.M.x) > 1e-9), yM, mmax);
	const my = yM - (ext.M.value / mmax) * A;
	sc.dot(X(ext.M.x), my);
	// the peak's value sits by its dot; the full sentence goes under the diagram, where no other label is
	sc.text(X(ext.M.x), my + (ext.M.value >= 0 ? -14 : 16), sig(ext.M.value), { small: true, accent: true });
	sc.text(S / 2, yM + A + 36, `max |M| = ${sig(Math.abs(ext.M.value))} ${mu} at x = ${sig(ext.M.x)} ${s.unit}`, { small: true, accent: true });
	// the largest moment of the other sign (hogging over a support, sagging in a span), and the points of contraflexure
	const { pos, neg } = signedPeaks(s);
	const other = ext.M.value >= 0 ? neg : pos;
	if (other && Math.abs(other.value) > 0.02 * mmax) {
		const oy = yM - (other.value / mmax) * A;
		sc.dot(X(other.x), oy);
		const oa = other.x > s.length * 0.6 ? "end" : "start";
		sc.text(X(other.x) + (oa === "start" ? 8 : -8), oy + (other.value >= 0 ? -22 : 22), `${sig(other.value)} at x = ${sig(other.x)} ${s.unit}`, { anchor: oa, small: true, accent: true });
	}
	for (const cx of contraflexure(s)) {
		sc.dot(X(cx), yM);
		sc.text(X(cx), yM + (pos && neg && cx < s.length / 2 ? 16 : -14), `M = 0 at ${sig(cx)}`, { small: true });
	}
	sc.text(S / 2, yM + A + 58, "V up positive, M sagging positive", { small: true });
	let yNext = yM + A + 98;
	if (s.EI !== undefined) yNext = drawDeflection(sc, s, X, yM + A + 92);
	if (s.parts) drawParts(sc, s, X, yNext);
	return sc.finish(theme, id);
}

/** Elastic curve under the BMD when EI is given: downward deflection positive (drawn downward), dmax labelled at its x. */
function drawDeflection(sc: Scene, s: BeamSpec, X: (x: number) => number, y0: number): number {
	const defl = deflection(s, s.EI as number);
	const mmPerUnit = toMm(s.unit);
	const n = 80;
	const xs = new Set<number>([0, s.length, defl.dmax_x, ...breakpoints(s)]);
	for (let i = 1; i < n; i++) xs.add((s.length * i) / n);
	const sortedX = [...xs].sort((p, q) => p - q);
	const samples = sortedX.map((x) => ({ x, d: defl.delta(x) }));
	let minD = 0;
	let maxD = 0;
	for (const p of samples) {
		if (p.d < minD) minD = p.d;
		if (p.d > maxD) maxD = p.d;
	}
	const scaleMax = Math.max(Math.abs(minD), Math.abs(maxD), Math.abs(defl.dmax), 0);
	const AD = 38;
	const hasUp = scaleMax > 0 && minD < -1e-9 * scaleMax;
	const hasDown = scaleMax > 0 && maxD > 1e-9 * scaleMax;
	const yD = hasUp ? y0 + AD + 42 : y0 + 28;
	const Y = (d: number) => (scaleMax > 0 ? yD + (d / scaleMax) * AD : yD);

	sc.text(S / 2, y0, "Deflection (elastic curve)", { small: true, accent: true });
	sc.line(0, yD, S, yD, "ghost");
	if (s.support === "simple") {
		sc.line(X(s.a), yD - 4, X(s.a), yD + 4, "thin");
		sc.line(X(s.b), yD - 4, X(s.b), yD + 4, "thin");
	} else {
		const xr = s.fixed === "left" ? 0 : s.length;
		sc.line(X(xr), yD - 6, X(xr), yD + 6, "thin");
	}
	sc.poly(samples.map((p) => [X(p.x), Y(p.d)] as [number, number]), "curve");
	sc.text(-10, yD, "δ", { anchor: "end", accent: true });
	sc.text(S + 10, yD, "(mm)", { anchor: "start", small: true });

	const px = X(defl.dmax_x);
	const py = Y(defl.dmax);
	if (Math.abs(py - yD) > 4) sc.line(px, yD, px, py, "ghost");
	sc.dot(px, py);
	const dmaxMm = defl.dmax * mmPerUnit;
	const anchor = px < 70 ? "start" : px > S - 70 ? "end" : "middle";
	const offY = defl.dmax < 0 ? -15 : 16;
	sc.text(px, py + offY, `${sig(dmaxMm)} mm`, { anchor, small: true, accent: true });

	const yCurveBot = hasDown ? yD + AD : yD;
	const yCap = yCurveBot + 40;
	sc.text(S / 2, yCap, `dmax = ${sig(dmaxMm)} mm at x = ${sig(defl.dmax_x)} ${s.unit} (downward +)`, { small: true, accent: true });
	return yCap + 36;
}

/** The bending moment in parts: one line per load from where it acts to the fixed end, its value there labelled. */
function drawParts(sc: Scene, s: BeamSpec, X: (x: number) => number, y0: number) {
	const mu = `${s.forceUnit}·${s.unit}`;
	const left = s.partsEnd === "left";
	const xFixed = left ? 0 : s.length;
	const end = fixedEndName(s);
	const endParts = momentParts(s, xFixed);
	const k = 60;
	const curves = endParts.map(({ label, m: mEnd }) => {
		const pts: { x: number; m: number }[] = [];
		for (let i = 0; i <= k; i++) {
			const x = (s.length * i) / k;
			pts.push({ x, m: (momentParts(s, x).find((p) => p.label === label) as { m: number }).m });
		}
		// a couple's part jumps where it acts: add the step so the line is vertical there
		const l = s.loads.find((q) => q.label === label);
		if (l && l.type === "moment") {
			if (left) {
				if (l.x < s.length) pts.push({ x: l.x, m: l.value }, { x: Math.min(s.length, l.x + 1e-9), m: 0 });
			} else {
				if (l.x > 0) pts.push({ x: Math.max(0, l.x - 1e-9), m: 0 }, { x: l.x, m: -l.value });
			}
		}
		pts.sort((a, b) => a.x - b.x);
		return { label, mEnd, pts };
	});
	const big = Math.max(1e-12, ...curves.flatMap((c) => c.pts.map((p) => Math.abs(p.m))));
	const hasPos = curves.some((c) => c.pts.some((p) => p.m > 1e-9));
	const hasNeg = curves.some((c) => c.pts.some((p) => p.m < -1e-9));
	const H = 70;
	const yAxis = y0 + (hasPos ? H : 0) + 14;
	const Y = (m: number) => yAxis - (m / big) * H;
	sc.text(S / 2, y0, `Bending moment in parts (${end} taken as fixed)`, { small: true, accent: true });
	sc.line(0, yAxis, S, yAxis, "thin");
	sc.text(left ? S + 10 : -10, yAxis, "M", { anchor: left ? "start" : "end", accent: true });
	const used: number[] = [];
	for (const c of curves) {
		sc.poly(c.pts.map((p) => [X(p.x), Y(p.m)] as [number, number]), "curve");
		let ly = Y(c.mEnd);
		while (used.some((u) => Math.abs(u - ly) < 15)) ly += c.mEnd >= 0 ? -15 : 15;
		used.push(ly);
		sc.text(left ? -8 : S + 8, ly, `${c.label}: ${signedSig(c.mEnd)}`, { anchor: left ? "end" : "start", small: true });
	}
	sc.text(left ? S + 10 : -10, yAxis + 16, `(${mu})`, { anchor: left ? "start" : "end", small: true });
	const yb = yAxis + (hasNeg ? H : 0) + 26;
	sc.text(S / 2, yb, `Each part is one load's moment; the parts add to 0 at ${end}.`, { small: true });
}

export function beamControls(s: BeamSpec): Control[] {
	const out: Control[] = [];
	const step = Number((s.length / 100).toPrecision(1));
	const p = s.loads.find((l) => l.type === "point");
	if (p && p.type === "point") out.push({ key: "pos", label: `Position of ${p.label}`, min: 0, max: s.length, step, value: p.x, unit: s.unit });
	// The cut teaches V and M, so it comes with the diagrams; while they are hidden only the tutor's own cut can move.
	// Bending moment in parts is its own figure and has no cut.
	const cut: Control = { key: "cut", label: "Cut the beam at", min: s.length / 100, max: s.length * 0.99, step, value: s.cut ?? s.length / 2, unit: s.unit };
	if (s.cut !== undefined) out.unshift(cut);
	else if (s.diagrams && !s.parts) out.push(cut);
	if (s.material && s.section) out.push({ key: "scale", label: "All loads", min: 0.1, max: 2.5, step: 0.05, value: 1, unit: "x", multiplier: true });
	return out;
}

export function applyBeam(s: BeamSpec, key: string, v: number): BeamSpec {
	if (key === "scale") {
		return {
			...s,
			loads: s.loads.map((l) => (l.type === "udl" ? { ...l, w: l.w * v } : { ...l, value: l.value * v })),
		};
	}
	if (key === "cut") return { ...s, cut: Math.min(s.length * 0.99, Math.max(s.length / 100, v)) };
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

export const beamDef: KindDef<BeamSpec> = {
	kind: "beam",
	parse: parseBeam,
	solve: solveBeam,
	draw: drawBeam,
	controls: beamControls,
	apply: applyBeam,
	summary: "beam: SFD and BMD, cuts, BMD in parts, reactions, bending stress",
	valueNames: ["Ax", "Ay", "By", "MA", "Vmax", "Mmax", "Mmax_signed", "Mmax_x", "Mmax_pos", "Mmax_pos_x", "Mmax_neg", "Mmax_neg_x", "contra_*", "part_*", "V_cut", "M_cut", "dmax", "dmax_x", "theta_A", "theta_B", "theta_*", "d_at_*", "sigma", "fos", "breakingScale"],
	topics: ["shear force", "bending moment", "beams", "cantilever", "bending stress", "deflection"],
};
