import type { KindDef } from "./registry.ts";
import { Scene, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { G, num, oneOf, optNum, scaleLen, str } from "./util.ts";
import type { Raw } from "./util.ts";
import { isObj } from "./util.ts";

export interface InclineSpec {
	kind: "incline";
	angle: number;
	/** kg */
	mass?: number;
	/** N, when the question gives the weight instead */
	weight?: number;
	mu_s?: number;
	mu_k?: number;
	applied?: { value: number; dir: "up-slope" | "down-slope" | "horizontal"; label: string };
	g: number;
}

const RESERVED_LABELS = ["W", "N", "a", "a_up", "Fmax", "D", "m", "F_f"];
/** The friction force's name on the figure; "F_f" when the applied force is the one called "F". */
const frictionName = (s: InclineSpec) => (s.applied?.label === "F" ? "F_f" : "F");

export function parseIncline(raw: Raw): InclineSpec {
	const angle = num(raw, "angle", { min: 0, max: 90, open: true });
	const mass = raw.mass === undefined ? undefined : num(raw, "mass", { min: 0, open: true });
	const weight = raw.weight === undefined ? undefined : num(raw, "weight", { min: 0, open: true });
	if (mass === undefined && weight === undefined) throw new SpecError(`give "mass" (kg) or "weight" (N).`);
	let mu_s = optNum(raw, "mu_s", { min: 0 });
	const mu_k = optNum(raw, "mu_k", { min: 0 });
	const mu = optNum(raw, "mu", { min: 0 });
	if (mu !== undefined && mu_s === undefined) mu_s = mu;
	if (mu_s !== undefined && mu_k !== undefined && mu_k > mu_s) throw new SpecError(`"mu_k" (${mu_k}) cannot exceed "mu_s" (${mu_s}).`);
	let applied: InclineSpec["applied"];
	if (raw.applied !== undefined && raw.applied !== null) {
		if (!isObj(raw.applied)) throw new SpecError(`"applied" must be an object like {"value":20,"dir":"up-slope"}.`);
		applied = {
			value: num(raw.applied, "value", { min: 0 }),
			dir: oneOf(raw.applied, "dir", ["up-slope", "down-slope", "horizontal"] as const, "up-slope"),
			label: str(raw.applied, "label", "P"),
		};
		if (RESERVED_LABELS.includes(applied.label)) throw new SpecError(`"applied.label" cannot be "${applied.label}", which names a solved value. Use "P" or "F".`);
	}
	return { kind: "incline", angle, mass, weight, mu_s, mu_k, applied, g: num(raw, "g", { min: 0, open: true, def: G }) };
}

const weightOf = (s: InclineSpec) => s.weight ?? (s.mass as number) * s.g;

export function solveIncline(s: InclineSpec): Solution {
	const th = rad(s.angle);
	const W = weightOf(s);
	const m = W / s.g;
	const P = s.applied?.value ?? 0;
	// Components of the applied force: along the slope (up is +) and into the surface.
	let along = 0;
	let into = 0;
	if (s.applied?.dir === "up-slope") along = P;
	else if (s.applied?.dir === "down-slope") along = -P;
	else if (s.applied?.dir === "horizontal") {
		// pushes toward the slope (to the right on the page, the slope rising to the right)
		along = P * Math.cos(th);
		into = P * Math.sin(th);
	}
	const N = W * Math.cos(th) + into;
	const D = along - W * Math.sin(th); // net push along the slope if there were no friction (up is +)
	const mus = s.mu_s ?? s.mu_k;
	const muk = s.mu_k ?? s.mu_s;
	let F = 0;
	let a = 0;
	let slips = false;
	let Fmax = 0;
	if (mus === undefined || muk === undefined) {
		a = D / m;
		slips = Math.abs(D) > 1e-9;
	} else {
		Fmax = mus * N;
		if (Math.abs(D) <= Fmax + 1e-9) {
			F = Math.abs(D);
		} else {
			slips = true;
			F = muk * N;
			a = (D - Math.sign(D) * F) / m;
		}
	}
	// friction opposes the (likely) motion: the sign of D
	const fUp = D === 0 ? 0 : -Math.sign(D) * F;
	const values: Record<string, number> = { W, N, F, a: Math.abs(a), a_up: a, Fmax, D, m };
	const Ff = frictionName(s);
	values[Ff] = F;
	if (s.applied && !(s.applied.label in values)) values[s.applied.label] = P;
	const lines: string[] = [`W = ${sig(W)} N, N = ${sig(N)} N`];
	if (mus === undefined) {
		lines.push(slips ? `smooth surface: a = ${sig(Math.abs(a))} m/s2 ${a > 0 ? "up" : "down"} the slope` : "balanced along the slope");
	} else if (!slips) {
		lines.push(`friction needed ${sig(F)} N <= available ${sig(Fmax)} N: stays at rest, ${Ff} = ${sig(F)} N ${fUp > 0 ? "up" : "down"} the slope`);
	} else {
		lines.push(`friction needed exceeds available ${sig(Fmax)} N: slips ${a > 0 ? "up" : "down"} the slope, ${Ff} = ${sig(F)} N, a = ${sig(Math.abs(a))} m/s2`);
	}
	return { values, lines, warnings: [] };
}

type Seg = [number, number, number, number];
type Box = { x0: number; y0: number; x1: number; y1: number };

/** Estimated text box, the same estimate Scene.text uses. */
function boxOf(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = str.length * size * 0.64;
	const h = size * 1.3;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - 2, y0: y - h / 2 - 2, x1: left + w + 2, y1: y + h / 2 + 2 };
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

export function drawIncline(s: InclineSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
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
	const arc = (cx: number, cy: number, r: number, a0: number, a1: number) => {
		sc.arc(cx, cy, r, a0, a1, "curve");
		for (let i = 0; i < 16; i++) {
			const p = (a: number): [number, number] => [cx + r * Math.cos(rad(a)), cy - r * Math.sin(rad(a))];
			const [x1, y1] = p(a0 + ((a1 - a0) * i) / 16);
			const [x2, y2] = p(a0 + ((a1 - a0) * (i + 1)) / 16);
			segs.push([x1, y1, x2, y2]);
		}
	};
	/** Put a single- or multi-line label at the first candidate (along the direction, then to either side, then further out) that clears every line, arc, block edge and earlier label. */
	const label = (px: number, py: number, dx: number, dy: number, str: string | string[], radii: number[], o: { small?: boolean; accent?: boolean } = {}) => {
		const lines = Array.isArray(str) ? str : [str];
		const step = o.small ? 18 : 20;
		const base = Math.atan2(dy, dx);
		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; boxes: Box[] } | null = null;
		let bestHits = Infinity;
		search: for (const r of radii) {
			for (const off of [0, 35, -35, 70, -70, 110, -110, 150, -150, 180]) {
				const a = base + rad(off);
				const cx = Math.cos(a);
				const cy = Math.sin(a);
				const anchor = r === 0 ? "middle" : cx > 0.35 ? "start" : cx < -0.35 ? "end" : "middle";
				const x = px + cx * r + (anchor === "start" ? 4 : anchor === "end" ? -4 : 0);
				const y = py + cy * r;
				const boxes = lines.map((l, i) => boxOf(x, y + i * step, l, anchor, !!o.small));
				const hits = boxes.reduce((acc, box) => acc + segs.filter((g) => hitsSeg(box, g)).length + placed.filter((q) => hitsBox(box, q)).length, 0);
				if (hits < bestHits) {
					bestHits = hits;
					best = { x, y, anchor, boxes };
				}
				if (hits === 0) break search;
			}
		}
		const c = best as NonNullable<typeof best>;
		for (const b of c.boxes) placed.push(b);
		lines.forEach((l, i) => sc.text(c.x, c.y + i * step, l, { anchor: c.anchor, small: o.small, accent: o.accent }));
	};

	const th = rad(s.angle);
	const L = 300;
	const u: [number, number] = [Math.cos(th), -Math.sin(th)]; // up the slope, screen coordinates
	const n: [number, number] = [-Math.sin(th), -Math.cos(th)]; // away from the surface
	const T: [number, number] = [u[0] * L, u[1] * L];
	// The body only: the slope is a dashed reference line.
	line(0, 0, T[0], T[1], "ghost");
	line(0, 0, 130, 0, "ghost");
	const ra = 52;
	arc(0, 0, ra, 0, s.angle);
	// block on the slope at 55% of its length
	const bw = 110;
	const bh = 70;
	const c0: [number, number] = [T[0] * 0.55, T[1] * 0.55];
	const corner = (a: number, b: number): [number, number] => [c0[0] + u[0] * a + n[0] * b, c0[1] + u[1] * a + n[1] * b];
	const blk = [corner(-bw / 2, 0), corner(bw / 2, 0), corner(bw / 2, bh), corner(-bw / 2, bh)];
	sc.poly(blk, "body", true);
	blk.forEach((p, i) => {
		const q = blk[(i + 1) % 4] as [number, number];
		segs.push([p[0], p[1], q[0], q[1]]);
	});
	const g: [number, number] = [c0[0] + (n[0] * bh) / 2, c0[1] + (n[1] * bh) / 2];
	// forces, every one starting at G
	const W = sol.values.W as number;
	const N = sol.values.N as number;
	const F = sol.values.F as number;
	const fUp = (sol.values.D as number) === 0 ? 0 : -Math.sign(sol.values.D as number) * F;
	const P = s.applied?.value ?? 0;
	const maxMag = Math.max(W, N, F, P);
	type Arrow = { dx: number; dy: number; mag: number; text: string; cls: "force" | "reaction" };
	const arrows: Arrow[] = [{ dx: 0, dy: 1, mag: W, text: s.weight !== undefined ? `W = ${sig(W)} N` : `W = mg = ${sig(W)} N`, cls: "force" }];
	arrows.push({ dx: n[0], dy: n[1], mag: N, text: `N = ${sig(N)} N`, cls: "reaction" });
	if (F > 1e-9 && fUp !== 0) arrows.push({ dx: u[0] * Math.sign(fUp), dy: u[1] * Math.sign(fUp), mag: F, text: `${frictionName(s)} = ${sig(F)} N`, cls: "reaction" });
	if (s.applied && P > 0) {
		const d = s.applied.dir === "up-slope" ? u : s.applied.dir === "down-slope" ? ([-u[0], -u[1]] as [number, number]) : ([1, 0] as [number, number]);
		arrows.push({ dx: d[0], dy: d[1], mag: P, text: `${s.applied.label} = ${sig(P)} N`, cls: "force" });
	}
	const tips: [Arrow, number, number][] = [];
	for (const a of arrows) {
		const len = scaleLen(a.mag, maxMag, 46, 120);
		const ex = g[0] + a.dx * len;
		const ey = g[1] + a.dy * len;
		arrow(g[0], g[1], ex, ey, a.cls);
		tips.push([a, ex, ey]);
	}
	// theta between W and the y' axis (the line through G opposite to N)
	const mn: [number, number] = [-n[0], -n[1]];
	line(g[0], g[1], g[0] + mn[0] * 88, g[1] + mn[1] * 88, "ghost");
	const rg = 38;
	const aW = -90; // W points straight down
	const aN = -90 + s.angle; // -n is W rotated by theta toward the slope's downhill side
	arc(g[0], g[1], rg, aW, aN);
	sc.dot(g[0], g[1]);
	// rotated axes at the left of the foot of the slope
	const q: [number, number] = [-86, -12];
	const ax = 42;
	arrow(q[0], q[1], q[0] + u[0] * ax, q[1] + u[1] * ax, "axis");
	arrow(q[0], q[1], q[0] + n[0] * ax, q[1] + n[1] * ax, "axis");
	// labels last, once every line is known
	for (const [a, ex, ey] of tips) label(ex, ey, a.dx, a.dy, a.text, [14, 28, 44, 62], { accent: a.cls === "reaction" });
	const ma = rad(Math.max(s.angle / 2, 14));
	label(0, 0, Math.cos(ma), -Math.sin(ma), `${sig(s.angle)}°`, [ra + 18, ra + 34, ra + 52, ra + 72], { small: true });
	const mid = rad((aW + aN) / 2);
	label(g[0], g[1], Math.cos(mid), -Math.sin(mid), `${sig(s.angle)}°`, [rg + 14, rg + 30, rg + 48], { small: true });
	label(g[0], g[1], -0.65, 0.76, "G", [18, 30, 44]);
	label(q[0] + u[0] * ax, q[1] + u[1] * ax, u[0], u[1], "x′", [18, 32]);
	label(q[0] + n[0] * ax, q[1] + n[1] * ax, n[0], n[1], "y′", [18, 32]);
	if (s.mu_s !== undefined || s.mu_k !== undefined) {
		const txt = s.mu_s !== undefined && s.mu_k !== undefined ? [`μs = ${sig(s.mu_s)}`, `μk = ${sig(s.mu_k)}`] : `μ = ${sig((s.mu_s ?? s.mu_k) as number)}`;
		const t = 0.86;
		label(T[0] * t - n[0] * 24, T[1] * t - n[1] * 24, -n[0], -n[1], txt, [0, 24, 44, 66, 90], { small: true });
	}
	return sc.finish(theme, id);
}

export function inclineControls(s: InclineSpec): Control[] {
	const out: Control[] = [{ key: "angle", label: "Slope angle", min: 1, max: 89, step: 1, value: Math.round(s.angle), unit: "°" }];
	const mu = s.mu_s ?? s.mu_k;
	if (mu !== undefined) out.push({ key: "mu", label: "Friction μ", min: 0, max: 1.2, step: 0.01, value: mu, unit: "" });
	if (s.applied) {
		const top = Math.max(s.applied.value * 2.5, 1);
		out.push({ key: "applied", label: `Force ${s.applied.label}`, min: 0, max: Number(top.toPrecision(2)), step: Number((top / 200).toPrecision(1)), value: s.applied.value, unit: "N" });
	}
	return out;
}

export function applyIncline(s: InclineSpec, key: string, v: number): InclineSpec {
	if (key === "angle") return { ...s, angle: Math.min(89, Math.max(1, v)) };
	if (key === "mu") {
		return { ...s, mu_s: v, mu_k: s.mu_k !== undefined ? Math.min(s.mu_k, v) : undefined };
	}
	if (key === "applied" && s.applied) return { ...s, applied: { ...s.applied, value: Math.max(0, v) } };
	return s;
}

export const inclineDef: KindDef<InclineSpec> = {
	kind: "incline",
	parse: parseIncline,
	solve: solveIncline,
	draw: drawIncline,
	controls: inclineControls,
	apply: applyIncline,
	summary: "incline: block on a slope with weight, normal, friction, and applied force",
	valueNames: ["W", "N", "F", "a", "a_up", "Fmax", "D", "m", "P"],
	topics: ["inclined plane", "friction", "free body diagram", "Newton's laws"],
};
