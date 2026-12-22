import type { KindDef } from "./registry.ts";
import { Scene, rad, sig, tipLabel } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { G, isObj, makeStress, num, oneOf, optNum, parseMaterial, scaleLen } from "./util.ts";
import type { Material, Raw } from "./util.ts";

export type PulleyCase = "atwood" | "table" | "two-cable" | "incline" | "double-incline" | "two-hanging" | "movable";

export interface PulleySpec {
	kind: "pulley";
	case: PulleyCase;
	/** kg; atwood: left mass, table/incline/double-incline/two-hanging/movable: first mass */
	m1: number;
	/** kg; hanging or right-slope mass */
	m2: number;
	/** kg; two-hanging: left hanging mass */
	m3: number;
	/** two-cable: the hung mass */
	mass: number;
	mu_s?: number;
	mu_k?: number;
	/** incline: slope angle from horizontal, degrees */
	angle: number;
	/** two-cable / double-incline angles from horizontal, degrees */
	alpha: number;
	beta: number;
	/** heavy pulley moment of inertia (kg·m2) and radius (m) */
	pulley?: { I: number; r: number };
	/** cable cross-section in mm2 */
	area?: number;
	material?: Material;
	g: number;
}

const HEAVY_CASES: readonly PulleyCase[] = ["atwood", "table", "incline"];

export function parsePulley(raw: Raw): PulleySpec {
	const kase = oneOf(raw, "case", ["atwood", "table", "two-cable", "incline", "double-incline", "two-hanging", "movable"] as const);
	const g = num(raw, "g", { min: 0, open: true, def: G });
	let area: number | undefined;
	if (raw.cable !== undefined && raw.cable !== null) {
		if (!isObj(raw.cable)) throw new SpecError(`"cable" must be an object like {"d":4} (mm) or {"area":12.6} (mm2).`);
		const d = optNum(raw.cable, "d", { min: 0, open: true });
		const a = optNum(raw.cable, "area", { min: 0, open: true });
		if (a !== undefined) area = a;
		else if (d !== undefined) area = (Math.PI * d * d) / 4;
		else throw new SpecError(`"cable" needs "d" (mm) or "area" (mm2).`);
	}
	let pulley: { I: number; r: number } | undefined;
	if (raw.pulley !== undefined && raw.pulley !== null) {
		if (!HEAVY_CASES.includes(kase)) throw new SpecError(`"pulley" is only allowed on atwood, table and incline cases.`);
		if (!isObj(raw.pulley)) throw new SpecError(`"pulley" must be an object like {"I":0.02,"r":0.1} or {"mass":4,"r":0.1}.`);
		const r = num(raw.pulley, "r", { min: 0, open: true });
		const Ival = optNum(raw.pulley, "I", { min: 0, open: true });
		const pmass = optNum(raw.pulley, "mass", { min: 0, open: true });
		if (Ival !== undefined) pulley = { I: Ival, r };
		else if (pmass !== undefined) pulley = { I: (pmass * r * r) / 2, r };
		else throw new SpecError(`"pulley" needs "I" (kg·m2) or "mass" (kg) along with "r" (m).`);
	}
	const material = parseMaterial(raw.material);
	const mu = optNum(raw, "mu", { min: 0 });
	const base = {
		kind: "pulley" as const,
		case: kase,
		area,
		material,
		pulley,
		g,
		m1: 0,
		m2: 0,
		m3: 0,
		mass: 0,
		angle: 30,
		alpha: 45,
		beta: 45,
		mu_s: optNum(raw, "mu_s", { min: 0 }) ?? mu,
		mu_k: optNum(raw, "mu_k", { min: 0 }),
	};
	if (base.mu_s !== undefined && base.mu_k !== undefined && base.mu_k > base.mu_s) throw new SpecError(`"mu_k" (${base.mu_k}) cannot exceed "mu_s" (${base.mu_s}).`);
	if (kase === "two-cable") {
		const mass = num(raw, "mass", { min: 0, open: true });
		const alpha = num(raw, "alpha", { min: 0, max: 90, open: true });
		const beta = num(raw, "beta", { min: 0, max: 90, open: true });
		return { ...base, mass, alpha, beta };
	}
	const m1 = num(raw, "m1", { min: 0, open: true });
	const m2 = num(raw, "m2", { min: 0, open: true });
	if (kase === "incline") {
		const angle = num(raw, "angle", { min: 0, max: 90, open: true });
		return { ...base, m1, m2, angle };
	}
	if (kase === "double-incline") {
		const alpha = num(raw, "alpha", { min: 0, max: 90, open: true });
		const beta = num(raw, "beta", { min: 0, max: 90, open: true });
		return { ...base, m1, m2, alpha, beta };
	}
	if (kase === "two-hanging") {
		const m3 = num(raw, "m3", { min: 0, open: true });
		return { ...base, m1, m2, m3 };
	}
	return { ...base, m1, m2 };
}

function solveFriction(drive: number, Ntot: number, M: number, mus: number | undefined, muk: number | undefined) {
	if (mus === undefined || muk === undefined) return { aSigned: drive / M, f: 0, atRest: Math.abs(drive) < 1e-12 };
	if (Math.abs(drive) <= mus * Ntot + 1e-9) return { aSigned: 0, f: Math.abs(drive), atRest: true };
	const f = muk * Ntot;
	return { aSigned: (drive - Math.sign(drive) * f) / M, f, atRest: false };
}

/** The factor on every mass that brings the largest cable tension to `limit` (N). */
function massScaleFor(s: PulleySpec, limit: number): number {
	const tension = (k: number) => {
		const v = solvePulley({ ...s, m1: s.m1 * k, m2: s.m2 * k, m3: s.m3 * k, area: undefined }).values;
		return Math.max(v.T ?? 0, v.T1 ?? 0, v.T2 ?? 0, v.T3 ?? 0);
	};
	let lo = 0;
	let hi = 1;
	while (tension(hi) < limit && hi < 1e12) [lo, hi] = [hi, hi * 2];
	for (let i = 0; i < 80; i++) {
		const mid = (lo + hi) / 2;
		if (tension(mid) < limit) lo = mid;
		else hi = mid;
	}
	return hi;
}

export function solvePulley(s: PulleySpec): Solution {
	const g = s.g;
	const values: Record<string, number> = {};
	const lines: string[] = [];
	const warnings: string[] = [];
	let Tmax = 0;
	const Mp = s.pulley ? s.pulley.I / (s.pulley.r * s.pulley.r) : 0;
	const mus = s.mu_s ?? s.mu_k;
	const muk = s.mu_k ?? s.mu_s;

	if (s.case === "atwood") {
		const a = ((s.m2 - s.m1) * g) / (s.m1 + s.m2 + Mp);
		if (s.pulley) {
			const T1 = s.m1 * (g + a);
			const T2 = s.m2 * (g - a);
			Object.assign(values, { T1, T2, a: Math.abs(a), a_signed: a });
			lines.push(`T₁ = ${sig(T1)} N, T₂ = ${sig(T2)} N, a = ${sig(Math.abs(a))} m/s2 (${a >= 0 ? "m₂" : "m₁"} goes down)`);
			Tmax = Math.max(T1, T2);
		} else {
			const T = (2 * s.m1 * s.m2 * g) / (s.m1 + s.m2);
			Object.assign(values, { T, a: Math.abs(a), a_signed: a });
			lines.push(`T = 2m₁m₂g/(m₁+m₂) = ${sig(T)} N, a = ${sig(Math.abs(a))} m/s2 (${a >= 0 ? "m₂" : "m₁"} goes down)`);
			Tmax = T;
		}
	} else if (s.case === "table") {
		const N = s.m1 * g;
		const drive = s.m2 * g;
		const M = s.m1 + s.m2 + Mp;
		let a: number;
		let f = 0;
		if (mus === undefined || muk === undefined) a = drive / M;
		else if (drive <= mus * N + 1e-9) {
			a = 0;
			f = drive;
		} else {
			f = muk * N;
			a = (drive - f) / M;
		}
		if (s.pulley) {
			const T1 = s.m1 * a + f;
			const T2 = s.m2 * (g - a);
			Object.assign(values, { T1, T2, a, f, N });
			lines.push(a === 0 ? `at rest: T₁ = T₂ = m₂g = ${sig(T2)} N, friction = ${sig(f)} N` : `a = ${sig(a)} m/s2, T₁ = ${sig(T1)} N, T₂ = ${sig(T2)} N${f ? `, friction = ${sig(f)} N` : ""}`);
			Tmax = Math.max(T1, T2);
		} else {
			const T = s.m2 * (g - a);
			Object.assign(values, { T, a, f, N });
			lines.push(a === 0 ? `at rest: T = m₂g = ${sig(T)} N, friction = ${sig(f)} N` : `a = ${sig(a)} m/s2, T = m₂(g − a) = ${sig(T)} N${f ? `, friction = ${sig(f)} N` : ""}`);
			Tmax = T;
		}
	} else if (s.case === "incline") {
		const th = rad(s.angle);
		const N = s.m1 * g * Math.cos(th);
		const drive = s.m2 * g - s.m1 * g * Math.sin(th);
		const M = s.m1 + s.m2 + Mp;
		const { aSigned, f, atRest } = solveFriction(drive, N, M, mus, muk);
		const sgn = Math.sign(drive);
		if (s.pulley) {
			const T1 = s.m1 * (aSigned + g * Math.sin(th)) + sgn * f;
			const T2 = s.m2 * (g - aSigned);
			Object.assign(values, { T1, T2, a: Math.abs(aSigned), a_signed: aSigned, f, N });
			lines.push(
				atRest
					? `at rest: T₁ = T₂ = m₂g = ${sig(T2)} N, friction = ${sig(f)} N`
					: `a = ${sig(Math.abs(aSigned))} m/s2 (${aSigned >= 0 ? "m₂ goes down" : "m₁ slides down"}), T₁ = ${sig(T1)} N, T₂ = ${sig(T2)} N${f ? `, friction = ${sig(f)} N` : ""}`,
			);
			Tmax = Math.max(T1, T2);
		} else {
			const T = s.m2 * (g - aSigned);
			Object.assign(values, { T, a: Math.abs(aSigned), a_signed: aSigned, f, N });
			lines.push(
				atRest
					? `at rest: T = m₂g = ${sig(T)} N, friction = ${sig(f)} N`
					: `a = ${sig(Math.abs(aSigned))} m/s2 (${aSigned >= 0 ? "m₂ goes down" : "m₁ slides down"}), T = m₂(g − a) = ${sig(T)} N${f ? `, friction = ${sig(f)} N` : ""}`,
			);
			Tmax = T;
		}
	} else if (s.case === "double-incline") {
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const N1 = s.m1 * g * Math.cos(a);
		const N2 = s.m2 * g * Math.cos(b);
		const drive = s.m2 * g * Math.sin(b) - s.m1 * g * Math.sin(a);
		const M = s.m1 + s.m2;
		const { aSigned, f, atRest } = solveFriction(drive, N1 + N2, M, mus, muk);
		const f1 = (f * N1) / (N1 + N2);
		const f2 = (f * N2) / (N1 + N2);
		const sgn = Math.sign(drive);
		const T = s.m1 * (aSigned + g * Math.sin(a)) + sgn * f1;
		Object.assign(values, { T, a: Math.abs(aSigned), a_signed: aSigned, f, f1, f2, N1, N2 });
		if (atRest && mus !== undefined) {
			warnings.push("at rest the friction is shared between the blocks in proportion to their normal forces; the real split is not fixed by statics");
		}
		lines.push(
			atRest
				? `at rest: T = ${sig(T)} N, friction = ${sig(f)} N (f₁ = ${sig(f1)} N, f₂ = ${sig(f2)} N)`
				: `a = ${sig(Math.abs(aSigned))} m/s2 (${aSigned >= 0 ? "m₂" : "m₁"} slides down), T = ${sig(T)} N${f ? `, friction = ${sig(f)} N` : ""}`,
		);
		Tmax = T;
	} else if (s.case === "two-hanging") {
		const N = s.m1 * g;
		const drive = (s.m2 - s.m3) * g;
		const M = s.m1 + s.m2 + s.m3;
		const { aSigned, f, atRest } = solveFriction(drive, N, M, mus, muk);
		const T2 = s.m2 * (g - aSigned);
		const T3 = s.m3 * (g + aSigned);
		Object.assign(values, { T2, T3, a: Math.abs(aSigned), a_signed: aSigned, f, N });
		lines.push(
			atRest
				? `at rest: T₂ = m₂g = ${sig(T2)} N, T₃ = m₃g = ${sig(T3)} N, friction = ${sig(f)} N`
				: `a = ${sig(Math.abs(aSigned))} m/s2 (${aSigned >= 0 ? "m₂" : "m₃"} goes down), T₂ = ${sig(T2)} N, T₃ = ${sig(T3)} N${f ? `, friction = ${sig(f)} N` : ""}`,
		);
		Tmax = Math.max(T2, T3);
	} else if (s.case === "movable") {
		const N = s.m1 * g;
		let a1: number;
		let a2: number;
		let T: number;
		let f = 0;
		if (mus !== undefined && muk !== undefined && (s.m2 * g) / 2 <= mus * N + 1e-9) {
			a1 = 0;
			a2 = 0;
			T = (s.m2 * g) / 2;
			f = T;
		} else {
			f = muk !== undefined ? muk * N : 0;
			a2 = (s.m2 * g - 2 * f) / (s.m2 + 4 * s.m1);
			a1 = 2 * a2;
			T = s.m1 * a1 + f;
		}
		Object.assign(values, { T, a1, a2, f, N });
		lines.push(
			a2 === 0
				? `at rest: T = m₂g/2 = ${sig(T)} N, friction = ${sig(f)} N`
				: `a₁ = 2a₂ = ${sig(a1)} m/s2, a₂ = ${sig(a2)} m/s2, T = ${sig(T)} N${f ? `, friction = ${sig(f)} N` : ""}`,
		);
		Tmax = T;
	} else {
		const W = s.mass * g;
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const T1 = (W * Math.cos(b)) / Math.sin(a + b);
		const T2 = (W * Math.cos(a)) / Math.sin(a + b);
		Object.assign(values, { W, T1, T2 });
		lines.push(`W = ${sig(W)} N, T₁ = ${sig(T1)} N, T₂ = ${sig(T2)} N`);
		Tmax = Math.max(T1, T2);
	}
	const sol: Solution = { values, lines, warnings };
	if (s.area !== undefined && s.material) {
		const st = makeStress("σ = T/A", Tmax / s.area, s.material);
		sol.stress = st;
		values.sigma = st.working;
		values.fos = st.fos;
		lines.push(`cable stress = T/A = ${sig(st.working)} MPa against ${s.material.kind} ${sig(s.material.value)} MPa: FoS = ${sig(st.fos)}`);
		// A heavy pulley's inertia does not grow with the masses, so tension is not proportional to them.
		const k = s.pulley ? massScaleFor(s, st.fos * Tmax) : st.fos;
		const ms =
			s.case === "two-cable"
				? `m = ${sig(s.mass * k)} kg`
				: s.case === "two-hanging"
					? `m₁ = ${sig(s.m1 * k)} kg, m₂ = ${sig(s.m2 * k)} kg, m₃ = ${sig(s.m3 * k)} kg`
					: `m₁ = ${sig(s.m1 * k)} kg, m₂ = ${sig(s.m2 * k)} kg`;
		sol.breaking = `FoS = 1 when every mass is x${sig(k)}: ${ms} (cable tension ${sig(Tmax * k)} N)`;
		values.breakingScale = st.breakingScale = k;
	} else if (s.area !== undefined || s.material) {
		sol.warnings.push(`give both "cable" and "material" to get the factor of safety.`);
	}
	return sol;
}

type Seg = [number, number, number, number];
type Box = { x0: number; y0: number; x1: number; y1: number };

function boxOf(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = str.length * size * 0.64;
	const h = size * 1.3;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - 2, y0: y - h / 2 - 2, x1: left + w + 2, y1: y + h / 2 + 2 };
}

function segBoxOf(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = str.length * size * 0.58;
	const h = size + 2;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left, y0: y - h / 2, x1: left + w, y1: y + h / 2 };
}

const hitsSeg = (b: Box, [x1, y1, x2, y2]: Seg) => {
	const n = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 2));
	for (let i = 0; i <= n; i++) {
		const x = x1 + ((x2 - x1) * i) / n;
		const y = y1 + ((y2 - y1) * i) / n;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
};
const hitsBox = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function makePlacer(sc: Scene, xMin = -255, xMax = 255) {
	const segs: Seg[] = [];
	const placed: Box[] = [];
	const line = (x1: number, y1: number, x2: number, y2: number, cls: "ghost" | "body" = "body") => {
		sc.line(x1, y1, x2, y2, cls);
		segs.push([x1, y1, x2, y2]);
	};
	const arrow = (x1: number, y1: number, x2: number, y2: number, cls: "force" | "reaction" | "axis") => {
		sc.arrow(x1, y1, x2, y2, cls);
		segs.push([x1, y1, x2, y2]);
	};
	const arc = (cx: number, cy: number, r: number, a0: number, a1: number, cls: "curve" = "curve", head = false) => {
		sc.arc(cx, cy, r, a0, a1, cls, head);
		for (let i = 0; i < 16; i++) {
			const p = (a: number): [number, number] => [cx + r * Math.cos(rad(a)), cy - r * Math.sin(rad(a))];
			const [x1, y1] = p(a0 + ((a1 - a0) * i) / 16);
			const [x2, y2] = p(a0 + ((a1 - a0) * (i + 1)) / 16);
			segs.push([x1, y1, x2, y2]);
		}
	};
	const circle = (cx: number, cy: number, r: number, cls: "body" = "body") => {
		sc.circle(cx, cy, r, cls);
		for (let i = 0; i < 16; i++) {
			const a0 = (i * Math.PI * 2) / 16;
			const a1 = ((i + 1) * Math.PI * 2) / 16;
			segs.push([cx + r * Math.cos(a0), cy + r * Math.sin(a0), cx + r * Math.cos(a1), cy + r * Math.sin(a1)]);
		}
	};
	const poly = (pts: [number, number][], cls: "body" = "body", close = true) => {
		sc.poly(pts, cls, close);
		for (let i = 0; i < pts.length; i++) {
			const p = pts[i] as [number, number];
			const q = pts[(i + 1) % pts.length] as [number, number];
			if (close || i + 1 < pts.length) segs.push([p[0], p[1], q[0], q[1]]);
		}
	};
	const rect = (x: number, y: number, w: number, h: number, cls: "body" = "body") => {
		sc.rect(x, y, w, h, cls);
		segs.push([x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]);
	};
	const label = (px: number, py: number, dx: number, dy: number, str: string, radii: number[], o: { small?: boolean; accent?: boolean } = {}) => {
		const base = Math.atan2(dy, dx);
		const allRadii = [...radii, 85, 110, 140];
		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;
		search: for (let ri = 0; ri < allRadii.length; ri++) {
			const r = allRadii[ri] as number;
			for (const off of [0, 35, -35, 70, -70, 110, -110, 150, -150, 180]) {
				const a = base + rad(off);
				const cx = Math.cos(a);
				const cy = Math.sin(a);
				const pref: "start" | "middle" | "end" = r === 0 ? "middle" : cx > 0.35 ? "start" : cx < -0.35 ? "end" : "middle";
				const anchors: ("start" | "middle" | "end")[] = pref === "middle" ? ["middle", "start", "end"] : [pref, "middle", pref === "start" ? "end" : "start"];
				for (let ai = 0; ai < anchors.length; ai++) {
					const anchor = anchors[ai] as "start" | "middle" | "end";
					const x = px + cx * r + (anchor === "start" ? 4 : anchor === "end" ? -4 : 0);
					const y = py + cy * r;
					const box = boxOf(x, y, str, anchor, !!o.small);
					const boxHits = placed.filter((q) => hitsBox(box, q)).length;
					const segHits = segs.filter((g) => hitsSeg(box, g)).length;
					const outX = Math.max(0, xMin - box.x0) + Math.max(0, box.x1 - xMax);
					const score = boxHits * 10000 + outX * 20 + segHits * 5 + ri * 2 + ai * 3;
					if (score < bestScore) {
						bestScore = score;
						best = { x, y, anchor, box };
					}
					if (boxHits === 0 && segHits === 0 && outX === 0 && ai === 0) break search;
				}
			}
		}
		const c = best as NonNullable<typeof best>;
		placed.push(c.box);
		sc.text(c.x, c.y, str, { anchor: c.anchor, small: o.small, accent: o.accent });
	};
	const angleLabel = (fx: number, fy: number, dir: 1 | -1, deg: number, ra: number, str: string) => {
		const mid = Math.max(deg / 2, 10);
		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;
		const radii = [ra + 12, ra + 18, ra + 26, ra + 34];
		const offs = [0, 8, -8, 16, -16, 25];
		const anchors: ("start" | "middle" | "end")[] = dir > 0 ? ["start", "middle"] : ["end", "middle"];
		for (let ri = 0; ri < radii.length; ri++) {
			const r = radii[ri] as number;
			for (const off of offs) {
				const ang = Math.max(6, Math.min(84, mid + off));
				const a = rad(ang);
				const x0 = fx + dir * r * Math.cos(a);
				const y = Math.min(fy - 9, fy - r * Math.sin(a));
				for (let ai = 0; ai < anchors.length; ai++) {
					const anchor = anchors[ai] as "start" | "middle" | "end";
					const x = x0 + (anchor === "start" ? 2 : anchor === "end" ? -2 : 0);
					const box = boxOf(x, y, str, anchor, true);
					const boxHits = placed.filter((q) => hitsBox(box, q)).length;
					const segHits = segs.filter((g) => hitsSeg(box, g)).length;
					const outX = Math.max(0, xMin - box.x0) + Math.max(0, box.x1 - xMax);
					const outsideAngle = ang > deg ? (ang - deg) * 2 : 0;
					const score = boxHits * 10000 + outX * 20 + segHits * 8 + outsideAngle + ri * 3 + ai * 2 + Math.abs(off) * 0.2;
					if (score < bestScore) {
						bestScore = score;
						best = { x, y, anchor, box };
					}
				}
			}
		}
		const c = best as NonNullable<typeof best>;
		placed.push(c.box);
		sc.text(c.x, c.y, str, { anchor: c.anchor, small: true });
	};
	const frictionLabel = (tx: number, ty: number, ux: number, uy: number, nx: number, ny: number, str: string) => {
		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;
		const dns = [15, 18, 22, 26, 30, -15, -18, -22, -26];
		const dus = [0, 8, -8, 16, -16, 24, -24, -34, 34, -44, 44];
		const anchors: ("start" | "middle" | "end")[] = ["end", "start", "middle"];
		for (const dn of dns) {
			for (const du of dus) {
				const x = tx + nx * dn + ux * du;
				const y = ty + ny * dn + uy * du;
				for (const anchor of anchors) {
					const box = boxOf(x, y, str, anchor, false);
					const sbox = segBoxOf(x, y, str, anchor, false);
					const boxHits = placed.filter((q) => hitsBox(box, q)).length;
					const segHits = segs.filter((g) => hitsSeg(sbox, g)).length;
					const outX = Math.max(0, xMin - box.x0) + Math.max(0, box.x1 - xMax);
					const dist = Math.hypot(Math.max(sbox.x0 - tx, 0, tx - sbox.x1), Math.max(sbox.y0 - ty, 0, ty - sbox.y1));
					const farPen = dist > 26 ? (dist - 26) * 500 : 0;
					const sidePen = dn < 0 ? 400 : 0;
					const score = boxHits * 100000 + segHits * 10000 + farPen + outX * 50 + sidePen + dist * 2 + Math.abs(du) * 0.15;
					if (score < bestScore) {
						bestScore = score;
						best = { x, y, anchor, box };
					}
				}
			}
		}
		const c = best as NonNullable<typeof best>;
		placed.push(c.box);
		sc.text(c.x, c.y, str, { anchor: c.anchor, accent: true });
	};
	return { line, arrow, arc, circle, poly, rect, label, angleLabel, frictionLabel };
}

function block(sc: Scene, cx: number, top: number, w: number, h: number) {
	sc.rect(cx - w / 2, top, w, h, "body");
	return [cx, top + h / 2] as const;
}

export function drawPulley(s: PulleySpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const v = sol.values;
	const kg = (n: number) => `${sig(n)} kg`;
	if (s.case === "atwood") {
		const T1 = (s.pulley ? v.T1 : v.T) as number;
		const T2 = (s.pulley ? v.T2 : v.T) as number;
		const aS = v.a_signed as number;
		const r = 46;
		sc.circle(0, 0, r, "body");
		sc.dot(0, 0, 3);
		sc.arc(0, 0, 24, aS >= 0 ? 150 : 30, aS >= 0 ? 30 : 150, "curve", true);
		sc.text(0, -r - 18, `a = ${sig(Math.abs(aS))} m/s²`, { accent: true });
		if (s.pulley) sc.text(r + 10, -8, `I = ${sig(s.pulley.I)} kg·m²`, { anchor: "start", small: true });
		const shift = 34 * (aS / s.g);
		const items = [
			{ cx: -r, m: s.m1, top: 130 - shift, side: -1, name: "m₁", T: T1, tName: s.pulley ? "T₁" : "T" },
			{ cx: r, m: s.m2, top: 130 + shift, side: 1, name: "m₂", T: T2, tName: s.pulley ? "T₂" : "T" },
		];
		const maxMag = Math.max(T1, T2, s.m1 * s.g, s.m2 * s.g);
		for (const it of items) {
			sc.line(it.cx, 0, it.cx, it.top, "body");
			const [gx, gy] = block(sc, it.cx, it.top, 84, 50);
			const lt = scaleLen(it.T, maxMag, 52, 96);
			const lw = scaleLen(it.m * s.g, maxMag, 52, 96);
			sc.arrow(gx, gy, gx, gy - lt, "reaction");
			sc.arrow(gx, gy, gx, gy + lw, "force");
			const anchor = it.side < 0 ? "end" : "start";
			sc.text(gx + it.side * 10, gy - lt, `${it.tName} = ${sig(it.T)} N`, { anchor, accent: true });
			sc.text(gx + it.side * 10, gy + lw, `W = ${sig(it.m * s.g)} N`, { anchor });
			sc.text(gx + it.side * 52, gy, `${it.name} = ${kg(it.m)}`, { anchor, small: true });
			sc.dot(gx, gy, 3);
		}
	} else if (s.case === "table") {
		const T1 = (s.pulley ? v.T1 : v.T) as number;
		const T2 = (s.pulley ? v.T2 : v.T) as number;
		const a = v.a as number;
		const f = v.f as number;
		const N = v.N as number;
		const W2 = s.m2 * s.g;
		const maxMag = Math.max(T1, T2, f, N, W2);
		sc.line(-300, 0, 0, 0, "ghost");
		sc.circle(24, 2, 24, "body");
		sc.dot(24, 2, 2.5);
		if (s.pulley) sc.text(50, -24, `I = ${sig(s.pulley.I)} kg·m²`, { anchor: "start", small: true });
		sc.line(-70, -22, 24, -22, "body");
		sc.line(48, 2, 48, 80, "body");
		const [x1, y1] = block(sc, -120, -44, 100, 44);
		const forces: { gx: number; gy: number; dx: number; dy: number; mag: number; text: string; cls: "force" | "reaction" }[] = [
			{ gx: x1, gy: y1, dx: 0, dy: -1, mag: N, text: `N = ${sig(N)} N`, cls: "reaction" },
			{ gx: x1, gy: y1, dx: 0, dy: 1, mag: s.m1 * s.g, text: `W = ${sig(s.m1 * s.g)} N`, cls: "force" },
			{ gx: x1, gy: y1, dx: 1, dy: 0, mag: T1, text: `${s.pulley ? "T₁" : "T"} = ${sig(T1)} N`, cls: "reaction" },
		];
		if (f > 1e-9) forces.push({ gx: x1, gy: 0, dx: -1, dy: 0, mag: f, text: `f = ${sig(f)} N`, cls: "reaction" });
		for (const fc of forces) {
			const len = scaleLen(fc.mag, maxMag, 46, 90);
			const ex = fc.gx + fc.dx * len;
			const ey = fc.gy + fc.dy * len;
			sc.arrow(fc.gx, fc.gy, ex, ey, fc.cls);
			if (fc.dx === 1) sc.text(-25, -62, fc.text, { accent: true });
			else if (fc.dx === -1) sc.text(ex, 16, fc.text, { anchor: "end", accent: true });
			else tipLabel(sc, ex, ey, fc.dx, fc.dy, fc.text, { accent: fc.cls === "reaction" });
		}
		sc.dot(x1, y1, 3);
		sc.text(-176, -56, `m₁ = ${kg(s.m1)}`, { anchor: "end", small: true });
		const [x2, y2] = block(sc, 48, 80, 70, 50);
		const lt = scaleLen(T2, maxMag, 52, 90);
		const lw = scaleLen(W2, maxMag, 52, 90);
		sc.arrow(x2, y2, x2, y2 - lt, "reaction");
		sc.arrow(x2, y2, x2, y2 + lw, "force");
		sc.text(x2 + 10, y2 - lt - 2, `${s.pulley ? "T₂" : "T"} = ${sig(T2)} N`, { anchor: "start", accent: true });
		sc.text(x2 + 10, y2 + lw, `W = ${sig(W2)} N`, { anchor: "start" });
		sc.text(x2 + 46, y2, `m₂ = ${kg(s.m2)}`, { anchor: "start", small: true });
		sc.dot(x2, y2, 3);
		if (a > 1e-9) sc.text(-12, 40, `a = ${sig(a)} m/s²`, { accent: true });
	} else if (s.case === "incline") {
		const T1 = (s.pulley ? v.T1 : v.T) as number;
		const T2 = (s.pulley ? v.T2 : v.T) as number;
		const aS = v.a_signed as number;
		const f = v.f as number;
		const N = v.N as number;
		const W1 = s.m1 * s.g;
		const W2 = s.m2 * s.g;
		const th = rad(s.angle);
		const L = 210;
		const u: [number, number] = [Math.cos(th), -Math.sin(th)];
		const n: [number, number] = [-Math.sin(th), -Math.cos(th)];
		const A: [number, number] = [u[0] * L, u[1] * L];
		const bw = 66;
		const bh = 38;
		const rp = 24;
		const w2 = 52;
		const h2 = 42;
		const tP = Math.min(22, Math.max(14, (16 - (rp - bh / 2) * Math.sin(th)) / Math.max(0.15, Math.cos(th))));
		const P: [number, number] = [A[0] + n[0] * (bh / 2 - rp) + u[0] * tP, A[1] + n[1] * (bh / 2 - rp) + u[1] * tP];
		const x2 = P[0] + rp;
		const midX = (0 + x2) / 2;
		const pl = makePlacer(sc, midX - 248, midX + 248);

		// Slope triangle
		pl.line(0, 0, A[0], A[1], "ghost");
		pl.line(0, 0, Math.max(A[0], 95), 0, "ghost");
		pl.line(A[0], 0, A[0], A[1], "ghost");
		const ra = Math.min(34, Math.max(18, A[0] * 0.55));
		pl.arc(0, 0, ra, 0, s.angle);

		// Block m1 on slope
		const c0: [number, number] = [A[0] * 0.5, A[1] * 0.5];
		const corner = (a: number, b: number): [number, number] => [c0[0] + u[0] * a + n[0] * b, c0[1] + u[1] * a + n[1] * b];
		const blk = [corner(-bw / 2, 0), corner(bw / 2, 0), corner(bw / 2, bh), corner(-bw / 2, bh)];
		pl.poly(blk, "body", true);
		const g1: [number, number] = [c0[0] + (n[0] * bh) / 2, c0[1] + (n[1] * bh) / 2];

		// Pulley and ropes
		pl.circle(P[0], P[1], rp, "body");
		sc.dot(P[0], P[1], 2.5);
		pl.line(g1[0] + (u[0] * bw) / 2, g1[1] + (u[1] * bw) / 2, P[0] + n[0] * rp, P[1] + n[1] * rp, "body");
		const top2 = P[1] + 82;
		pl.line(x2, P[1], x2, top2, "body");
		pl.rect(x2 - w2 / 2, top2, w2, h2, "body");
		const g2: [number, number] = [x2, top2 + h2 / 2];

		// Forces on m1 and m2
		const drive = W2 - W1 * Math.sin(th);
		const maxMag = Math.max(T1, T2, W1, W2, N, f);
		type Arr = { gx: number; gy: number; dx: number; dy: number; ldx?: number; ldy?: number; fNorm?: [number, number]; mag: number; text: string; cls: "force" | "reaction" };
		const arrs: Arr[] = [
			{ gx: g1[0], gy: g1[1], dx: 0, dy: 1, mag: W1, text: `W = ${sig(W1)} N`, cls: "force" },
			{ gx: g1[0], gy: g1[1], dx: n[0], dy: n[1], mag: N, text: `N = ${sig(N)} N`, cls: "reaction" },
			{ gx: g1[0], gy: g1[1], dx: u[0], dy: u[1], mag: T1, text: `${s.pulley ? "T₁" : "T"} = ${sig(T1)} N`, cls: "reaction" },
		];
		if (f > 1e-9 && drive !== 0) {
			const fd = drive > 0 ? -1 : 1;
			arrs.push({ gx: c0[0], gy: c0[1], dx: u[0] * fd, dy: u[1] * fd, fNorm: [-n[0], -n[1]], mag: f, text: `f = ${sig(f)} N`, cls: "reaction" });
		}
		arrs.push(
			{ gx: g2[0], gy: g2[1], dx: 0, dy: -1, mag: T2, text: `${s.pulley ? "T₂" : "T"} = ${sig(T2)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: 1, mag: W2, text: `W = ${sig(W2)} N`, cls: "force" },
		);
		const tips: [Arr, number, number][] = [];
		for (const ar of arrs) {
			const len = scaleLen(ar.mag, maxMag, 40, 82);
			const ex = ar.gx + ar.dx * len;
			const ey = ar.gy + ar.dy * len;
			pl.arrow(ar.gx, ar.gy, ex, ey, ar.cls);
			tips.push([ar, ex, ey]);
		}
		sc.dot(g1[0], g1[1], 3);
		sc.dot(g2[0], g2[1], 3);

		// Labels last
		for (const [ar, ex, ey] of tips) if (ar.fNorm) pl.frictionLabel(ex, ey, ar.dx, ar.dy, ar.fNorm[0], ar.fNorm[1], ar.text);
		for (const [ar, ex, ey] of tips) if (!ar.fNorm) pl.label(ex, ey, ar.ldx ?? ar.dx, ar.ldy ?? ar.dy, ar.text, [14, 22, 32, 48, 64], { accent: ar.cls === "reaction" });
		pl.angleLabel(0, 0, 1, s.angle, ra, `${sig(s.angle)}°`);
		pl.label(g1[0] - u[0] * 40, g1[1] - u[1] * 40, -u[0], -u[1], `m₁ = ${kg(s.m1)}`, [14, 30, 48, 68], { small: true });
		pl.label(g2[0] + w2 / 2, g2[1], 1, 0, `m₂ = ${kg(s.m2)}`, [12, 26, 44, 62], { small: true });
		if (s.pulley) pl.label(P[0], P[1] - rp, 0.6, -0.8, `I = ${sig(s.pulley.I)} kg·m²`, [16, 30, 46], { small: true });
		if (Math.abs(aS) > 1e-9) pl.label(P[0], P[1] - rp - 18, -0.5, -0.86, `a = ${sig(Math.abs(aS))} m/s²`, [14, 28, 46, 66], { accent: true });
	} else if (s.case === "double-incline") {
		const T = v.T as number;
		const aS = v.a_signed as number;
		const f1 = v.f1 as number;
		const f2 = v.f2 as number;
		const N1 = v.N1 as number;
		const N2 = v.N2 as number;
		const W1 = s.m1 * s.g;
		const W2 = s.m2 * s.g;
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const cotSum = 1 / Math.tan(a) + 1 / Math.tan(b);
		const H = Math.min(130, 320 / cotSum);
		const u1: [number, number] = [Math.cos(a), -Math.sin(a)];
		const n1: [number, number] = [-Math.sin(a), -Math.cos(a)];
		const u2: [number, number] = [-Math.cos(b), -Math.sin(b)];
		const n2: [number, number] = [Math.sin(b), -Math.cos(b)];
		const F1: [number, number] = [-H / Math.tan(a), H];
		const F2: [number, number] = [H / Math.tan(b), H];
		const L1 = H / Math.sin(a);
		const L2 = H / Math.sin(b);
		const baseW = F2[0] - F1[0];
		const midX = (F1[0] + F2[0]) / 2;
		const pl = makePlacer(sc, midX - 248, midX + 248);

		// One triangle: apex at (0, 0), both feet on horizontal ground y = H
		pl.line(F1[0], F1[1], 0, 0, "ghost");
		pl.line(F2[0], F2[1], 0, 0, "ghost");
		pl.line(F1[0], H, F2[0], H, "ghost");
		const ra1 = Math.min(32, Math.max(16, Math.min(L1 * 0.25, baseW * 0.3)));
		const ra2 = Math.min(32, Math.max(16, Math.min(L2 * 0.25, baseW * 0.3)));
		pl.arc(F1[0], F1[1], ra1, 0, s.alpha);
		pl.arc(F2[0], F2[1], ra2, 180 - s.beta, 180);

		const bw = Math.min(56, Math.max(36, Math.min(L1, L2) * 0.45));
		const bh = 34;
		const rp = bh / 2;
		const P: [number, number] = [0, 0];
		pl.circle(P[0], P[1], rp, "body");
		sc.dot(P[0], P[1], 2.5);

		const mkBlock = (foot: [number, number], u: [number, number], n: [number, number]) => {
			const c0: [number, number] = [foot[0] * 0.54, foot[1] * 0.54];
			const corner = (x: number, y: number): [number, number] => [c0[0] + u[0] * x + n[0] * y, c0[1] + u[1] * x + n[1] * y];
			pl.poly([corner(-bw / 2, 0), corner(bw / 2, 0), corner(bw / 2, bh), corner(-bw / 2, bh)], "body", true);
			const g: [number, number] = [c0[0] + (n[0] * bh) / 2, c0[1] + (n[1] * bh) / 2];
			pl.line(g[0] + (u[0] * bw) / 2, g[1] + (u[1] * bw) / 2, P[0] + n[0] * rp, P[1] + n[1] * rp, "body");
			return { c: c0, g };
		};
		const b1 = mkBlock(F1, u1, n1);
		const b2 = mkBlock(F2, u2, n2);
		const g1 = b1.g;
		const g2 = b2.g;

		const drive = W2 * Math.sin(b) - W1 * Math.sin(a);
		const maxMag = Math.max(T, W1, W2, N1, N2, f1, f2);
		type Arr = { gx: number; gy: number; dx: number; dy: number; ldx?: number; ldy?: number; fNorm?: [number, number]; mag: number; text: string; cls: "force" | "reaction" };
		const arrs: Arr[] = [
			{ gx: g1[0], gy: g1[1], dx: 0, dy: 1, mag: W1, text: `W₁ = ${sig(W1)} N`, cls: "force" },
			{ gx: g1[0], gy: g1[1], dx: n1[0], dy: n1[1], mag: N1, text: `N₁ = ${sig(N1)} N`, cls: "reaction" },
			{ gx: g1[0], gy: g1[1], dx: u1[0], dy: u1[1], ldx: n1[0], ldy: n1[1], mag: T, text: `T = ${sig(T)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: 1, mag: W2, text: `W₂ = ${sig(W2)} N`, cls: "force" },
			{ gx: g2[0], gy: g2[1], dx: n2[0], dy: n2[1], mag: N2, text: `N₂ = ${sig(N2)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: u2[0], dy: u2[1], ldx: n2[0], ldy: n2[1], mag: T, text: `T = ${sig(T)} N`, cls: "reaction" },
		];
		if (f1 > 1e-9 && drive !== 0) {
			const s1 = drive > 0 ? -1 : 1;
			arrs.push({ gx: b1.c[0], gy: b1.c[1], dx: u1[0] * s1, dy: u1[1] * s1, fNorm: [-n1[0], -n1[1]], mag: f1, text: `f₁ = ${sig(f1)} N`, cls: "reaction" });
		}
		if (f2 > 1e-9 && drive !== 0) {
			const s2 = drive > 0 ? 1 : -1;
			arrs.push({ gx: b2.c[0], gy: b2.c[1], dx: u2[0] * s2, dy: u2[1] * s2, fNorm: [-n2[0], -n2[1]], mag: f2, text: `f₂ = ${sig(f2)} N`, cls: "reaction" });
		}
		const tips: [Arr, number, number][] = [];
		for (const ar of arrs) {
			const len = scaleLen(ar.mag, maxMag, 38, 72);
			const ex = ar.gx + ar.dx * len;
			const ey = ar.gy + ar.dy * len;
			pl.arrow(ar.gx, ar.gy, ex, ey, ar.cls);
			tips.push([ar, ex, ey]);
		}
		sc.dot(g1[0], g1[1], 3);
		sc.dot(g2[0], g2[1], 3);

		for (const [ar, ex, ey] of tips) if (ar.fNorm) pl.frictionLabel(ex, ey, ar.dx, ar.dy, ar.fNorm[0], ar.fNorm[1], ar.text);
		for (const [ar, ex, ey] of tips) if (!ar.fNorm) pl.label(ex, ey, ar.ldx ?? ar.dx, ar.ldy ?? ar.dy, ar.text, [12, 24, 38, 56], { accent: ar.cls === "reaction" });
		pl.angleLabel(F1[0], F1[1], 1, s.alpha, ra1, `${sig(s.alpha)}°`);
		pl.angleLabel(F2[0], F2[1], -1, s.beta, ra2, `${sig(s.beta)}°`);
		pl.label(g1[0] - u1[0] * 34, g1[1] - u1[1] * 34, -u1[0], -u1[1], `m₁ = ${kg(s.m1)}`, [14, 28, 46], { small: true });
		pl.label(g2[0] - u2[0] * 34, g2[1] - u2[1] * 34, -u2[0], -u2[1], `m₂ = ${kg(s.m2)}`, [14, 28, 46], { small: true });
		if (Math.abs(aS) > 1e-9) pl.label(P[0], P[1] - rp - 16, 0, -1, `a = ${sig(Math.abs(aS))} m/s²`, [12, 26, 44], { accent: true });
	} else if (s.case === "two-hanging") {
		const T2 = v.T2 as number;
		const T3 = v.T3 as number;
		const aS = v.a_signed as number;
		const f = v.f as number;
		const N = v.N as number;
		const W1 = s.m1 * s.g;
		const W2 = s.m2 * s.g;
		const W3 = s.m3 * s.g;
		const pl = makePlacer(sc, -252, 252);

		// Table and two corner pulleys
		const rp = 17;
		const px = 132;
		pl.line(-px + rp, 0, px - rp, 0, "ghost");
		pl.circle(-px, 2, rp, "body");
		pl.circle(px, 2, rp, "body");
		sc.dot(-px, 2, 2.5);
		sc.dot(px, 2, 2.5);

		// Block m1 on table
		const w1 = 76;
		const h1 = 40;
		pl.rect(-w1 / 2, -h1, w1, h1, "body");
		const g1: [number, number] = [0, -h1 / 2];

		// Ropes and hanging blocks m3 (left) and m2 (right)
		const hx = px + rp;
		pl.line(-w1 / 2, -rp + 2, -px, -rp + 2, "body");
		pl.line(w1 / 2, -rp + 2, px, -rp + 2, "body");
		pl.line(-hx, 2, -hx, 74, "body");
		pl.line(hx, 2, hx, 74, "body");
		const wh = 56;
		const hh = 42;
		pl.rect(-hx - wh / 2, 74, wh, hh, "body");
		pl.rect(hx - wh / 2, 74, wh, hh, "body");
		const g3: [number, number] = [-hx, 74 + hh / 2];
		const g2: [number, number] = [hx, 74 + hh / 2];

		const drive = W2 - W3;
		const maxMag = Math.max(T2, T3, W1, W2, W3, N, f);
		type Arr = { gx: number; gy: number; dx: number; dy: number; ldx?: number; ldy?: number; fNorm?: [number, number]; mag: number; text: string; cls: "force" | "reaction" };
		const arrs: Arr[] = [
			{ gx: g1[0], gy: g1[1], dx: 0, dy: -1, mag: N, text: `N = ${sig(N)} N`, cls: "reaction" },
			{ gx: g1[0], gy: g1[1], dx: 0, dy: 1, mag: W1, text: `W₁ = ${sig(W1)} N`, cls: "force" },
			{ gx: g1[0], gy: g1[1], dx: 1, dy: 0, mag: T2, text: `T₂ = ${sig(T2)} N`, cls: "reaction" },
			{ gx: g1[0], gy: g1[1], dx: -1, dy: 0, mag: T3, text: `T₃ = ${sig(T3)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: -1, mag: T2, text: `T₂ = ${sig(T2)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: 1, mag: W2, text: `W₂ = ${sig(W2)} N`, cls: "force" },
			{ gx: g3[0], gy: g3[1], dx: 0, dy: -1, mag: T3, text: `T₃ = ${sig(T3)} N`, cls: "reaction" },
			{ gx: g3[0], gy: g3[1], dx: 0, dy: 1, mag: W3, text: `W₃ = ${sig(W3)} N`, cls: "force" },
		];
		if (f > 1e-9 && drive !== 0) {
			const fd = drive > 0 ? -1 : 1;
			arrs.push({ gx: g1[0], gy: 0, dx: fd, dy: 0, fNorm: [0, 1], mag: f, text: `f = ${sig(f)} N`, cls: "reaction" });
		}
		const tips: [Arr, number, number][] = [];
		for (const ar of arrs) {
			const len = scaleLen(ar.mag, maxMag, 38, 72);
			const ex = ar.gx + ar.dx * len;
			const ey = ar.gy + ar.dy * len;
			pl.arrow(ar.gx, ar.gy, ex, ey, ar.cls);
			tips.push([ar, ex, ey]);
		}
		sc.dot(g1[0], g1[1], 3);
		sc.dot(g2[0], g2[1], 3);
		sc.dot(g3[0], g3[1], 3);

		for (const [ar, ex, ey] of tips) if (ar.fNorm) pl.frictionLabel(ex, ey, ar.dx, ar.dy, ar.fNorm[0], ar.fNorm[1], ar.text);
		for (const [ar, ex, ey] of tips) if (!ar.fNorm) pl.label(ex, ey, ar.ldx ?? ar.dx, ar.ldy ?? ar.dy, ar.text, [14, 28, 44, 62], { accent: ar.cls === "reaction" });
		pl.label(g1[0], g1[1] - h1 / 2 - 4, -0.7, -0.7, `m₁ = ${kg(s.m1)}`, [20, 36, 54], { small: true });
		pl.label(g2[0] + wh / 2, g2[1], 1, 0, `m₂ = ${kg(s.m2)}`, [10, 24, 42], { small: true });
		pl.label(g3[0] - wh / 2, g3[1], -1, 0, `m₃ = ${kg(s.m3)}`, [10, 24, 42], { small: true });
		if (Math.abs(aS) > 1e-9) pl.label(0, 88, 0, 1, `a = ${sig(Math.abs(aS))} m/s²`, [0, 18, 36], { accent: true });
	} else if (s.case === "movable") {
		const T = v.T as number;
		const a1 = v.a1 as number;
		const a2 = v.a2 as number;
		const f = v.f as number;
		const N = v.N as number;
		const W1 = s.m1 * s.g;
		const W2 = s.m2 * s.g;
		const pl = makePlacer(sc, -252, 252);

		// Table and fixed edge pulley
		const r1 = 19;
		pl.line(-200, 0, 0, 0, "ghost");
		pl.circle(19, 2, r1, "body");
		sc.dot(19, 2, 2.5);

		// Block m1 on table
		const w1 = 80;
		const h1 = 42;
		pl.rect(-95 - w1 / 2, -h1, w1, h1, "body");
		const g1: [number, number] = [-95, -h1 / 2];

		// Rope over fixed pulley, down around movable pulley, up to fixed bracket
		const r2 = 21;
		const mp: [number, number] = [38 + r2, 84];
		pl.line(-95 + w1 / 2, -r1 + 2, 19, -r1 + 2, "body");
		pl.line(38, 2, 38, mp[1], "body");
		pl.circle(mp[0], mp[1], r2, "body");
		sc.dot(mp[0], mp[1], 2.5);
		const fx = mp[0] + r2;
		pl.line(fx, mp[1], fx, -36, "body");
		pl.line(fx - 18, -36, fx + 18, -36, "body");
		sc.dot(fx, -36, 3);

		// Hanging block m2 below movable pulley
		const top2 = mp[1] + r2 + 26;
		pl.line(mp[0], mp[1], mp[0], top2, "body");
		const w2 = 64;
		const h2 = 42;
		pl.rect(mp[0] - w2 / 2, top2, w2, h2, "body");
		const g2: [number, number] = [mp[0], top2 + h2 / 2];

		const maxMag = Math.max(2 * T, W1, W2, N, f);
		type Arr = { gx: number; gy: number; dx: number; dy: number; fNorm?: [number, number]; mag: number; text: string; cls: "force" | "reaction" };
		const arrs: Arr[] = [
			{ gx: g1[0], gy: g1[1], dx: 0, dy: -1, mag: N, text: `N = ${sig(N)} N`, cls: "reaction" },
			{ gx: g1[0], gy: g1[1], dx: 0, dy: 1, mag: W1, text: `W₁ = ${sig(W1)} N`, cls: "force" },
			{ gx: g1[0], gy: g1[1], dx: 1, dy: 0, mag: T, text: `T = ${sig(T)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: -1, mag: 2 * T, text: `2T = ${sig(2 * T)} N`, cls: "reaction" },
			{ gx: g2[0], gy: g2[1], dx: 0, dy: 1, mag: W2, text: `W₂ = ${sig(W2)} N`, cls: "force" },
		];
		if (f > 1e-9) arrs.push({ gx: g1[0], gy: 0, dx: -1, dy: 0, fNorm: [0, 1], mag: f, text: `f = ${sig(f)} N`, cls: "reaction" });
		const tips: [Arr, number, number][] = [];
		for (const ar of arrs) {
			const len = scaleLen(ar.mag, maxMag, 40, 76);
			const ex = ar.gx + ar.dx * len;
			const ey = ar.gy + ar.dy * len;
			pl.arrow(ar.gx, ar.gy, ex, ey, ar.cls);
			tips.push([ar, ex, ey]);
		}
		sc.dot(g1[0], g1[1], 3);
		sc.dot(g2[0], g2[1], 3);

		for (const [ar, ex, ey] of tips) if (ar.fNorm) pl.frictionLabel(ex, ey, ar.dx, ar.dy, ar.fNorm[0], ar.fNorm[1], ar.text);
		for (const [ar, ex, ey] of tips) if (!ar.fNorm) pl.label(ex, ey, ar.dx, ar.dy, ar.text, [14, 28, 44, 62], { accent: ar.cls === "reaction" });
		pl.label(g1[0] - w1 / 2, g1[1] - h1 / 2, -0.7, -0.7, `m₁ = ${kg(s.m1)}`, [18, 34, 52], { small: true });
		pl.label(g2[0] + w2 / 2, g2[1], 1, 0, `m₂ = ${kg(s.m2)}`, [12, 26, 44], { small: true });
		if (a2 > 1e-9) {
			pl.label(g1[0], 78, 0, 1, `a₁ = ${sig(a1)} m/s²`, [0, 18, 36], { accent: true });
			pl.label(g2[0] + w2 / 2 + 12, g2[1] + 24, 1, 0.4, `a₂ = ${sig(a2)} m/s²`, [12, 28, 46], { accent: true });
		}
	} else {
		const W = v.W as number;
		const T1 = v.T1 as number;
		const T2 = v.T2 as number;
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const Lc = 150;
		const A: [number, number] = [-Lc * Math.cos(a), -Lc * Math.sin(a)];
		const B: [number, number] = [Lc * Math.cos(b), -Lc * Math.sin(b)];
		sc.line(0, 0, A[0], A[1], "ghost");
		sc.line(0, 0, B[0], B[1], "ghost");
		sc.line(-100, 0, 100, 0, "ghost");
		const maxMag = Math.max(W, T1, T2);
		const l1 = scaleLen(T1, maxMag, 60, 120);
		const l2 = scaleLen(T2, maxMag, 60, 120);
		const lw = scaleLen(W, maxMag, 60, 120);
		sc.arrow(0, 0, -l1 * Math.cos(a), -l1 * Math.sin(a), "reaction");
		sc.arrow(0, 0, l2 * Math.cos(b), -l2 * Math.sin(b), "reaction");
		sc.arrow(0, 0, 0, lw, "force");
		tipLabel(sc, -l1 * Math.cos(a), -l1 * Math.sin(a), -Math.cos(a), -Math.sin(a), `T₁ = ${sig(T1)} N`, { accent: true });
		tipLabel(sc, l2 * Math.cos(b), -l2 * Math.sin(b), Math.cos(b), -Math.sin(b), `T₂ = ${sig(T2)} N`, { accent: true });
		tipLabel(sc, 0, lw, 0, 1, `W = mg = ${sig(W)} N`);
		sc.dot(0, 0, 4);
		const ra = 44;
		sc.arc(0, 0, ra, 180 - s.alpha, 180, "curve");
		sc.arc(0, 0, ra + 8, 0, s.beta, "curve");
		const am = rad(180 - s.alpha / 2);
		const bm = rad(s.beta / 2);
		sc.text((ra + 26) * Math.cos(am), -(ra + 26) * Math.sin(am) + 4, `${sig(s.alpha)}°`, { small: true });
		sc.text((ra + 34) * Math.cos(bm), -(ra + 34) * Math.sin(bm) + 4, `${sig(s.beta)}°`, { small: true });
		sc.dot(A[0], A[1], 4);
		sc.dot(B[0], B[1], 4);
	}
	return sc.finish(theme, id);
}

const around = (v: number) => ({ min: Number((v * 0.2).toPrecision(2)), max: Number((v * 3).toPrecision(2)), step: Number((v / 50).toPrecision(1)) });

export function pulleyControls(s: PulleySpec): Control[] {
	if (s.case === "two-cable") {
		return [
			{ key: "alpha", label: "Left angle α", min: 5, max: 85, step: 1, value: Math.round(s.alpha), unit: "°" },
			{ key: "beta", label: "Right angle β", min: 5, max: 85, step: 1, value: Math.round(s.beta), unit: "°" },
			{ key: "mass", label: "Mass", ...around(s.mass), value: s.mass, unit: "kg" },
		];
	}
	const out: Control[] = [
		{ key: "m1", label: "m₁", ...around(s.m1), value: s.m1, unit: "kg" },
		{ key: "m2", label: "m₂", ...around(s.m2), value: s.m2, unit: "kg" },
	];
	if (s.case === "incline") out.push({ key: "angle", label: "Angle θ", min: 5, max: 80, step: 1, value: Math.round(s.angle), unit: "°" });
	if (s.case === "double-incline") {
		out.push(
			{ key: "alpha", label: "Left angle α", min: 5, max: 80, step: 1, value: Math.round(s.alpha), unit: "°" },
			{ key: "beta", label: "Right angle β", min: 5, max: 80, step: 1, value: Math.round(s.beta), unit: "°" },
		);
	}
	if (s.case === "two-hanging") out.push({ key: "m3", label: "m₃", ...around(s.m3), value: s.m3, unit: "kg" });
	if (s.case !== "atwood" && (s.mu_s ?? s.mu_k) !== undefined) {
		out.push({ key: "mu", label: "μ", min: 0, max: 1.2, step: 0.01, value: (s.mu_s ?? s.mu_k) as number, unit: "" });
	}
	return out;
}

export function applyPulley(s: PulleySpec, key: string, v: number): PulleySpec {
	if (key === "m1" || key === "m2" || key === "m3" || key === "mass") return { ...s, [key]: Math.max(1e-6, v) };
	if (key === "angle" || key === "alpha" || key === "beta") return { ...s, [key]: Math.min(89, Math.max(1, v)) };
	if (key === "mu") return { ...s, mu_s: v, mu_k: s.mu_k !== undefined ? Math.min(s.mu_k, v) : undefined };
	return s;
}

export const pulleyDef: KindDef<PulleySpec> = {
	kind: "pulley",
	parse: parsePulley,
	solve: solvePulley,
	draw: drawPulley,
	controls: pulleyControls,
	apply: applyPulley,
	summary: "pulley: Atwood, table, incline, double-incline, two-hanging, movable, heavy pulley, cables",
	valueNames: ["T", "a", "a_signed", "f", "N", "W", "T1", "T2", "T3", "N1", "N2", "f1", "f2", "a1", "a2", "sigma", "fos", "breakingScale"],
	topics: ["pulley", "Atwood machine", "tension", "connected masses", "cables", "inclined plane", "movable pulley", "moment of inertia"],
};
