/**
 * Planar linkage figures (`mechanism`): slider-crank and four-bar linkages solved
 * exactly by vector loop closure, drawn to scale above their velocity or
 * acceleration diagram from pole o.
 */
import { dashedArrow, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { num, oneOf, optNum } from "./util.ts";
import type { Raw } from "./util.ts";

export type DiagramKind = "velocity" | "acceleration";
export type SpeedKind = "rpm" | "omega";

interface MechanismBase {
	kind: "mechanism";
	/** Crank angle in degrees, counter-clockwise from +x. */
	theta: number;
	speedKind: SpeedKind;
	/** Raw speed in rpm (when speedKind === "rpm") or rad/s (when speedKind === "omega"). */
	speed: number;
	diagram: DiagramKind;
}

export interface SliderCrankSpec extends MechanismBase {
	type: "slider_crank";
	/** Crank OA length (m). */
	r: number;
	/** Connecting rod AB length (m). */
	l: number;
	/** Vertical offset of the piston line of stroke from O (m). */
	offset: number;
}

export interface FourBarSpec extends MechanismBase {
	type: "four_bar";
	/** Ground O2O4 along +x (m). */
	r1: number;
	/** Crank O2A (m). */
	r2: number;
	/** Coupler AB (m). */
	r3: number;
	/** Rocker O4B (m). */
	r4: number;
}

export type MechanismSpec = SliderCrankSpec | FourBarSpec;

type Pt = [number, number];
type Seg = [number, number, number, number];
interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

function checkSliderCrank(r: number, l: number, offset: number) {
	const bound = r + Math.abs(offset);
	if (l <= bound) {
		if (offset === 0) {
			throw new SpecError(`the connecting rod l (${sig(l)} m) must be longer than the crank r (${sig(r)} m).`);
		}
		throw new SpecError(`the connecting rod l (${sig(l)} m) must be longer than r + |offset| (${sig(bound)} m).`);
	}
}

function parseSpeed(raw: Raw): { speedKind: SpeedKind; speed: number } {
	const rpm = optNum(raw, "rpm", { min: 0, open: true });
	const omega = optNum(raw, "omega");
	if (rpm === undefined && omega === undefined) {
		throw new SpecError(`give either "rpm" or "omega" (rad/s) for the crank speed.`);
	}
	if (omega !== undefined) {
		if (omega === 0) throw new SpecError(`"omega" must be non-zero.`);
		return { speedKind: "omega", speed: omega };
	}
	return { speedKind: "rpm", speed: rpm! };
}

export function parseMechanism(raw: Raw): MechanismSpec {
	const type = oneOf(raw, "type", ["slider_crank", "four_bar"] as const);
	const theta = num(raw, "theta");
	const { speedKind, speed } = parseSpeed(raw);
	const diagram = oneOf(raw, "diagram", ["velocity", "acceleration"] as const, "velocity");
	if (type === "slider_crank") {
		const r = num(raw, "r", { min: 0, open: true });
		const l = num(raw, "l", { min: 0, open: true });
		const offset = num(raw, "offset", { def: 0 });
		checkSliderCrank(r, l, offset);
		return { kind: "mechanism", type, r, l, offset, theta, speedKind, speed, diagram };
	}
	const r1 = num(raw, "r1", { min: 0, open: true });
	const r2 = num(raw, "r2", { min: 0, open: true });
	const r3 = num(raw, "r3", { min: 0, open: true });
	const r4 = num(raw, "r4", { min: 0, open: true });
	return { kind: "mechanism", type, r1, r2, r3, r4, theta, speedKind, speed, diagram };
}

const omegaOf = (s: MechanismSpec): number => (s.speedKind === "rpm" ? (s.speed * 2 * Math.PI) / 60 : s.speed);
const norm360 = (d: number): number => {
	const w = ((d % 360) + 360) % 360;
	return Math.abs(w) < 1e-9 || Math.abs(w - 360) < 1e-9 ? 0 : w;
};

interface SliderCrankState {
	type: "slider_crank";
	O: Pt;
	A: Pt;
	B: Pt;
	thetaRad: number;
	t3: number;
	omega: number;
	omega3: number;
	alpha3: number;
	vA: Pt;
	vBA: Pt;
	vB: Pt;
	aA: Pt;
	aBA_c: Pt;
	aBA_t: Pt;
	aBA: Pt;
	aB: Pt;
	OB: number;
}

interface FourBarState {
	type: "four_bar";
	O2: Pt;
	O4: Pt;
	A: Pt;
	B: Pt;
	thetaRad: number;
	t3: number;
	t4: number;
	omega2: number;
	omega3: number;
	omega4: number;
	alpha3: number;
	alpha4: number;
	mu: number;
	vA: Pt;
	vBA: Pt;
	vB: Pt;
	aA: Pt;
	aBA_c: Pt;
	aBA_t: Pt;
	aBA: Pt;
	aB_c: Pt;
	aB_t: Pt;
	aB: Pt;
	grashof: string;
}

type MechState = SliderCrankState | FourBarState;

/** Exact vector-loop solution for the slider-crank at constant crank speed. */
function solveSliderCrankState(s: SliderCrankSpec): SliderCrankState {
	checkSliderCrank(s.r, s.l, s.offset);
	const th = rad(s.theta);
	const w = omegaOf(s);
	const c2 = Math.cos(th);
	const s2 = Math.sin(th);
	const ax = s.r * c2;
	const ay = s.r * s2;
	const sin3 = (s.offset - ay) / s.l;
	const cos3 = Math.sqrt(Math.max(0, 1 - sin3 * sin3));
	const t3 = Math.atan2(sin3, cos3);
	const bx = ax + s.l * cos3;
	const by = s.offset;

	// Velocity loop: r*w*(-s2, c2) + l*w3*(-sin3, cos3) = (xB_dot, 0)
	const vAx = -s.r * w * s2;
	const vAy = s.r * w * c2;
	const omega3 = -(s.r * w * c2) / (s.l * cos3);
	const vBAx = -s.l * omega3 * sin3;
	const vBAy = s.l * omega3 * cos3;
	const vBx = vAx + vBAx;

	// Acceleration loop (alpha_2 = 0):
	// (-r*w^2*c2, -r*w^2*s2) + (-l*w3^2*cos3, -l*w3^2*sin3) + (-l*alpha3*sin3, l*alpha3*cos3) = (xB_ddot, 0)
	const aAx = -s.r * w * w * c2;
	const aAy = -s.r * w * w * s2;
	const aBAcx = -s.l * omega3 * omega3 * cos3;
	const aBAcy = -s.l * omega3 * omega3 * sin3;
	const alpha3 = (s.r * w * w * s2 + s.l * omega3 * omega3 * sin3) / (s.l * cos3);
	const aBAtx = -s.l * alpha3 * sin3;
	const aBAty = s.l * alpha3 * cos3;
	const aBAx = aBAcx + aBAtx;
	const aBAy = aBAcy + aBAty;
	const aBx = aAx + aBAx;

	return {
		type: "slider_crank",
		O: [0, 0],
		A: [ax, ay],
		B: [bx, by],
		thetaRad: th,
		t3,
		omega: w,
		omega3,
		alpha3,
		vA: [vAx, vAy],
		vBA: [vBAx, vBAy],
		vB: [vBx, 0],
		aA: [aAx, aAy],
		aBA_c: [aBAcx, aBAcy],
		aBA_t: [aBAtx, aBAty],
		aBA: [aBAx, aBAy],
		aB: [aBx, 0],
		OB: bx,
	};
}

function grashofClass(r1: number, r2: number, r3: number, r4: number): string {
	const [s, p, q, l] = [r1, r2, r3, r4].sort((a, b) => a - b) as [number, number, number, number];
	const eps = 1e-9 * (s + p + q + l);
	if (s + l > p + q + eps) return "non-Grashof: triple rocker (s + l > p + q)";
	if (Math.abs(s + l - (p + q)) <= eps) return "Grashof: change-point (s + l = p + q)";
	if (r1 <= s + eps) return "Grashof: double-crank (s + l <= p + q)";
	if (r2 <= s + eps) return "Grashof: crank-rocker (s + l <= p + q)";
	if (r4 <= s + eps) return "Grashof: rocker-crank (s + l <= p + q)";
	return "Grashof: double-rocker (s + l <= p + q)";
}

/** Open-circuit position (B on the left of A -> O4, above the ground line when ax < r1). */
function fourBarPos(r1: number, r2: number, r3: number, r4: number, t2: number): { A: Pt; B: Pt; d: number; t3: number; t4: number } | null {
	const ax = r2 * Math.cos(t2);
	const ay = r2 * Math.sin(t2);
	const dx = r1 - ax;
	const dy = -ay;
	const d = Math.hypot(dx, dy);
	if (d < 1e-12) return null;
	if (d > r3 + r4 + 1e-12 || d < Math.abs(r3 - r4) - 1e-12) return null;
	const a = (r3 * r3 - r4 * r4 + d * d) / (2 * d);
	const hSq = r3 * r3 - a * a;
	if (hSq < -1e-12) return null;
	const h = Math.sqrt(Math.max(0, hSq));
	const bx = ax + (a * dx) / d - (h * dy) / d;
	const by = ay + (a * dy) / d + (h * dx) / d;
	const t3 = Math.atan2(by - ay, bx - ax);
	const t4 = Math.atan2(by, bx - r1);
	return { A: [ax, ay], B: [bx, by], d, t3, t4 };
}

/** Exact vector-loop solution for the open-circuit four-bar at constant crank speed. */
function solveFourBarState(s: FourBarSpec): FourBarState {
	const { r1, r2, r3, r4 } = s;
	const t2 = rad(s.theta);
	const ax = r2 * Math.cos(t2);
	const ay = r2 * Math.sin(t2);
	const d = Math.hypot(r1 - ax, -ay);
	if (d < 1e-12) {
		throw new SpecError(`the links cannot close uniquely at θ = ${sig(s.theta)}° because A coincides with O₄.`);
	}
	if (d > r3 + r4 + 1e-9) {
		throw new SpecError(`the links cannot close at θ = ${sig(s.theta)}° because A and O₄ are ${sig(d)} m apart while r3 + r4 is ${sig(r3 + r4)} m.`);
	}
	if (d < Math.abs(r3 - r4) - 1e-9) {
		throw new SpecError(`the links cannot close at θ = ${sig(s.theta)}° because A and O₄ are ${sig(d)} m apart while |r3 − r4| is ${sig(Math.abs(r3 - r4))} m.`);
	}
	const pos = fourBarPos(r1, r2, r3, r4, t2);
	if (!pos) {
		throw new SpecError(`the links cannot close at θ = ${sig(s.theta)}° because the coupler and rocker cannot reach.`);
	}
	const { A, B, t3, t4 } = pos;
	const sin34 = Math.sin(t3 - t4);
	if (Math.abs(sin34) < 1e-9) {
		throw new SpecError(`the linkage cannot close cleanly at θ = ${sig(s.theta)}° because the coupler and rocker are collinear (toggle position).`);
	}

	const w2 = omegaOf(s);
	const w3 = (r2 * w2 * Math.sin(t4 - t2)) / (r3 * sin34);
	const w4 = (r2 * w2 * Math.sin(t3 - t2)) / (r4 * sin34);

	const c2 = Math.cos(t2), s2 = Math.sin(t2);
	const c3 = Math.cos(t3), s3 = Math.sin(t3);
	const c4 = Math.cos(t4), s4 = Math.sin(t4);

	const vA: Pt = [-r2 * w2 * s2, r2 * w2 * c2];
	const vBA: Pt = [-r3 * w3 * s3, r3 * w3 * c3];
	const vB: Pt = [-r4 * w4 * s4, r4 * w4 * c4];

	const aA: Pt = [-r2 * w2 * w2 * c2, -r2 * w2 * w2 * s2];
	const aBA_c: Pt = [-r3 * w3 * w3 * c3, -r3 * w3 * w3 * s3];
	const aB_c: Pt = [-r4 * w4 * w4 * c4, -r4 * w4 * w4 * s4];

	const cx = aA[0] + aBA_c[0] - aB_c[0];
	const cy = aA[1] + aBA_c[1] - aB_c[1];
	const alpha3 = (cx * c4 + cy * s4) / (r3 * sin34);
	const alpha4 = (cx * c3 + cy * s3) / (r4 * sin34);

	const aBA_t: Pt = [-r3 * alpha3 * s3, r3 * alpha3 * c3];
	const aB_t: Pt = [-r4 * alpha4 * s4, r4 * alpha4 * c4];
	const aBA: Pt = [aBA_c[0] + aBA_t[0], aBA_c[1] + aBA_t[1]];
	const aB: Pt = [aB_c[0] + aB_t[0], aB_c[1] + aB_t[1]];

	const cosMu = Math.max(-1, Math.min(1, (r3 * r3 + r4 * r4 - d * d) / (2 * r3 * r4)));
	const mu = deg(Math.acos(cosMu));

	return {
		type: "four_bar",
		O2: [0, 0],
		O4: [r1, 0],
		A,
		B,
		thetaRad: t2,
		t3,
		t4,
		omega2: w2,
		omega3: w3,
		omega4: w4,
		alpha3,
		alpha4,
		mu,
		vA,
		vBA,
		vB,
		aA,
		aBA_c,
		aBA_t,
		aBA,
		aB_c,
		aB_t,
		aB,
		grashof: grashofClass(r1, r2, r3, r4),
	};
}

function solveState(s: MechanismSpec): MechState {
	return s.type === "slider_crank" ? solveSliderCrankState(s) : solveFourBarState(s);
}

const mag = (p: Pt) => Math.hypot(p[0], p[1]);

export function solveMechanism(s: MechanismSpec): Solution {
	const st = solveState(s);
	if (st.type === "slider_crank") {
		const vA = mag(st.vA);
		const vB = mag(st.vB);
		const vBA = mag(st.vBA);
		const omega_AB = Math.abs(st.omega3);
		const alpha_AB = Math.abs(st.alpha3);
		const aB = mag(st.aB);
		const aA = mag(st.aA);
		const aBA = mag(st.aBA);
		const OB = st.OB;
		const values: Record<string, number> = {
			vA,
			vB,
			vBA,
			omega_AB,
			alpha_AB,
			aB,
			OB,
			aA,
			aBA,
			omega: Math.abs(st.omega),
		};
		const lines = [
			`vA = ${sig(vA)} m/s, vB = ${sig(vB)} m/s, vBA = ${sig(vBA)} m/s, ωAB = ${sig(omega_AB)} rad/s`,
			`aB = ${sig(aB)} m/s², αAB = ${sig(alpha_AB)} rad/s², OB = ${sig(OB)} m`,
		];
		return { values, lines, warnings: [] };
	}
	const vA = mag(st.vA);
	const vB = mag(st.vB);
	const vBA = mag(st.vBA);
	const omega3 = Math.abs(st.omega3);
	const omega4 = Math.abs(st.omega4);
	const alpha3 = Math.abs(st.alpha3);
	const alpha4 = Math.abs(st.alpha4);
	const aB = mag(st.aB);
	const aA = mag(st.aA);
	const aBA = mag(st.aBA);
	const values: Record<string, number> = {
		omega3,
		omega4,
		vA,
		vB,
		vBA,
		alpha3,
		alpha4,
		aB,
		mu: st.mu,
		aA,
		aBA,
		omega2: Math.abs(st.omega2),
	};
	const lines = [
		`vA = ${sig(vA)} m/s, vB = ${sig(vB)} m/s, ω₃ = ${sig(omega3)} rad/s, ω₄ = ${sig(omega4)} rad/s`,
		`aB = ${sig(aB)} m/s², α₃ = ${sig(alpha3)} rad/s², α₄ = ${sig(alpha4)} rad/s², μ = ${sig(st.mu)}°`,
		st.grashof,
	];
	return { values, lines, warnings: [] };
}

// ─── collision-aware label placement (same text-box model as Scene.text) ───

function boxOf(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = str.length * size * 0.64;
	const h = size * 1.3;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - 2, y0: y - h / 2 - 2, x1: left + w + 2, y1: y + h / 2 + 2 };
}

function hitsSeg(b: Box, [x1, y1, x2, y2]: Seg): boolean {
	const n = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 3));
	for (let i = 0; i <= n; i++) {
		const x = x1 + ((x2 - x1) * i) / n;
		const y = y1 + ((y2 - y1) * i) / n;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
}

const hitsBox = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function makePlacer(sc: Scene, segs: Seg[], placed: Box[], minX: number, maxX: number) {
	return (
		px: number,
		py: number,
		dx: number,
		dy: number,
		text: string,
		radii: number[],
		o: { small?: boolean; accent?: boolean; minY?: number; maxY?: number; preferAnchor?: "start" | "middle" | "end" } = {},
	): Box => {
		const base = Math.atan2(dy, dx);
		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;
		const angles = [0, 30, -30, 60, -60, 95, -95, 135, -135, 180];
		search: for (let ri = 0; ri < radii.length; ri++) {
			const r = radii[ri]!;
			for (let ai = 0; ai < angles.length; ai++) {
				const a = base + rad(angles[ai]!);
				const cx = Math.cos(a);
				const cy = Math.sin(a);
				const anchor = o.preferAnchor ?? (r === 0 ? "middle" : cx > 0.35 ? "start" : cx < -0.35 ? "end" : "middle");
				const x = px + cx * r + (anchor === "start" ? 3 : anchor === "end" ? -3 : 0);
				const y = py + cy * r;
				const box = boxOf(x, y, text, anchor, !!o.small);
				let score = 0;
				for (const g of segs) if (hitsSeg(box, g)) score += 10;
				for (const q of placed) if (hitsBox(box, q)) score += 25;
				if (box.x0 < minX) score += 15 + (minX - box.x0) * 0.2;
				if (box.x1 > maxX) score += 15 + (box.x1 - maxX) * 0.2;
				if (o.minY !== undefined && box.y0 < o.minY) score += 20 + (o.minY - box.y0) * 0.3;
				if (o.maxY !== undefined && box.y1 > o.maxY) score += 20 + (box.y1 - o.maxY) * 0.3;
				score += ri * 0.6 + ai * 0.15;
				if (score < bestScore) {
					bestScore = score;
					best = { x, y, anchor, box };
				}
				if (score < 0.01) break search;
			}
		}
		const c = best!;
		placed.push(c.box);
		sc.text(c.x, c.y, text, { anchor: c.anchor, small: o.small, accent: o.accent });
		return c.box;
	};
}

// ─── drawing helpers ───

function drawGroundPivot(sc: Scene, segs: Seg[], cx: number, cy: number): number {
	const bw = 10;
	const bh = 14;
	const yBase = cy + bh;
	sc.line(cx, cy, cx - bw, yBase, "thin");
	sc.line(cx, cy, cx + bw, yBase, "thin");
	sc.line(cx - bw - 4, yBase, cx + bw + 4, yBase, "axis");
	segs.push([cx - bw - 4, yBase, cx + bw + 4, yBase]);
	for (let i = 0; i < 5; i++) {
		const hx = cx - bw - 1 + i * 5.5;
		sc.line(hx, yBase, hx - 4.5, yBase + 6, "thin");
	}
	return yBase + 6;
}

function drawLink(sc: Scene, segs: Seg[], p1: Pt, p2: Pt, trim = 4.5) {
	const dx = p2[0] - p1[0];
	const dy = p2[1] - p1[1];
	const len = Math.hypot(dx, dy);
	if (len < 1e-6) return;
	const ux = dx / len;
	const uy = dy / len;
	const t = len > 2 * trim + 2 ? trim : 0;
	styledLine(sc, p1[0] + ux * t, p1[1] + uy * t, p2[0] - ux * t, p2[1] - uy * t, "body", "stroke-width:3.2;stroke-linecap:round");
	segs.push([p1[0], p1[1], p2[0], p2[1]]);
}

function drawJoint(sc: Scene, p: Pt, r = 4.5) {
	sc.circle(p[0], p[1], r, "body");
	sc.dot(p[0], p[1], 1.8);
}

function drawCrankCircle(sc: Scene, cx: number, cy: number, r: number) {
	if (r < 6) return;
	const pts: Pt[] = [];
	const N = 48;
	for (let i = 0; i <= N; i++) {
		const a = (i / N) * 2 * Math.PI;
		pts.push([cx + r * Math.cos(a), cy - r * Math.sin(a)]);
	}
	styledPath(sc, pts, "ghost", "stroke-width:1;stroke-dasharray:2 4");
}

function recordArcSegs(segs: Seg[], cx: number, cy: number, r: number, a0: number, a1: number) {
	const N = 12;
	for (let i = 0; i < N; i++) {
		const t0 = rad(a0 + ((a1 - a0) * i) / N);
		const t1 = rad(a0 + ((a1 - a0) * (i + 1)) / N);
		segs.push([cx + r * Math.cos(t0), cy - r * Math.sin(t0), cx + r * Math.cos(t1), cy - r * Math.sin(t1)]);
	}
}

function drawAngleAndOmega(
	sc: Scene,
	segs: Seg[],
	place: ReturnType<typeof makePlacer>,
	O: Pt,
	crankPx: number,
	thetaDeg: number,
	omega: number,
	minY: number,
) {
	const thArc = norm360(thetaDeg);
	const arcR = Math.max(13, Math.min(26, crankPx * 0.42));
	if (thArc > 3 && thArc < 357) {
		sc.arc(O[0], O[1], arcR, 0, thArc, "curve", false);
		recordArcSegs(segs, O[0], O[1], arcR, 0, thArc);
		const mid = rad(thArc / 2);
		place(O[0], O[1], Math.cos(mid), -Math.sin(mid), "θ", [arcR + 12, arcR + 22, arcR + 32], { small: true, accent: true, minY });
	}
	const wR = Math.max(20, Math.min(38, crankPx * 0.72));
	const ccw = omega >= 0;
	const a0 = ccw ? thArc + 12 : thArc - 12;
	const a1 = ccw ? thArc + 50 : thArc - 50;
	sc.arc(O[0], O[1], wR, a0, a1, "curve", true);
	recordArcSegs(segs, O[0], O[1], wR, a0, a1);
	const wMid = rad((a0 + a1) / 2);
	place(O[0], O[1], Math.cos(wMid), -Math.sin(wMid), "ω", [wR + 12, wR + 22, wR + 32], { small: true, accent: true, minY });
}

/** Envelope of the linkage over a full crank turn so the pivots stay steady when animating theta. */
function linkageEnvelope(s: MechanismSpec, st: MechState): { x0: number; x1: number; y0: number; y1: number } {
	let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
	const eat = ([x, y]: Pt) => {
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	};
	if (s.type === "slider_crank") {
		const dxB = Math.sqrt(Math.max(0, s.l * s.l - s.offset * s.offset));
		eat([-s.r, -s.r]);
		eat([s.r, s.r]);
		eat([s.r + dxB, s.offset]);
		eat([-s.r + dxB, s.offset]);
		const scSt = st as SliderCrankState;
		eat(scSt.A);
		eat(scSt.B);
	} else {
		const fbSt = st as FourBarState;
		eat(fbSt.O2);
		eat(fbSt.O4);
		eat(fbSt.A);
		eat(fbSt.B);
		for (let k = 0; k < 72; k++) {
			const pos = fourBarPos(s.r1, s.r2, s.r3, s.r4, (k / 72) * 2 * Math.PI);
			if (!pos) continue;
			eat(pos.A);
			eat(pos.B);
		}
	}
	return { x0, x1, y0, y1 };
}

export function drawMechanism(s: MechanismSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const st = solveState(s);
	const sc = new Scene();
	const segs: Seg[] = [];
	const placed: Box[] = [];
	const W = 432;
	const place = makePlacer(sc, segs, placed, 8, W - 8);

	// ─── Panel 1: Linkage to scale ───
	const title1 = s.type === "slider_crank" ? "Slider-crank linkage" : "Four-bar linkage";
	const speedWord = s.speedKind === "rpm" ? `${sig(s.speed)} rpm` : `ω = ${sig(s.speed)} rad/s`;
	const info1 = `θ = ${sig(norm360(s.theta))}°, ${speedWord}`;
	sc.text(12, 12, title1, { anchor: "start", small: true });
	placed.push(boxOf(12, 12, title1, "start", true));
	sc.text(W - 12, 12, info1, { anchor: "end", small: true });
	placed.push(boxOf(W - 12, 12, info1, "end", true));

	const env = linkageEnvelope(s, st);
	const boxX0 = 42;
	const boxX1 = W - 44;
	const boxY0 = 40;
	const boxY1 = 194;
	const boxW = boxX1 - boxX0;
	const boxH = boxY1 - boxY0;
	const spanX = Math.max(env.x1 - env.x0, 1e-6);
	const spanY = Math.max(env.y1 - env.y0, 1e-6);
	const lScale = Math.min(boxW / spanX, boxH / spanY);
	const midWx = (env.x0 + env.x1) / 2;
	const midWy = (env.y0 + env.y1) / 2;
	const midSx = (boxX0 + boxX1) / 2;
	const midSy = (boxY0 + boxY1) / 2;
	const toScreen = ([wx, wy]: Pt): Pt => [midSx + (wx - midWx) * lScale, midSy - (wy - midWy) * lScale];

	let panel1Bottom = boxY1;
	const bump1 = (y: number) => {
		if (y > panel1Bottom) panel1Bottom = y;
	};

	if (st.type === "slider_crank") {
		const spec = s as SliderCrankSpec;
		const O = toScreen(st.O);
		const A = toScreen(st.A);
		const B = toScreen(st.B);
		const crankPx = spec.r * lScale;
		const dxB = Math.sqrt(Math.max(0, spec.l * spec.l - spec.offset * spec.offset));
		const bMin = toScreen([-spec.r + dxB, spec.offset]);
		const bMax = toScreen([spec.r + dxB, spec.offset]);

		// Guide line, optional crank x-reference, crank path, ground hatch
		const gLeft = Math.min(O[0], bMin[0]) - 18;
		const gRight = bMax[0] + 28;
		sc.line(gLeft, B[1], gRight, B[1], "ghost");
		if (Math.abs(spec.offset) > 1e-9) {
			sc.line(O[0], O[1], O[0] + Math.max(36, crankPx * 1.1), O[1], "ghost");
		}
		drawCrankCircle(sc, O[0], O[1], crankPx);
		bump1(drawGroundPivot(sc, segs, O[0], O[1]));

		// Piston block and sliding guide rail hatch
		const pw = 34;
		const ph = 20;
		const railY = B[1] + ph / 2 + 2;
		sc.line(B[0] - 22, railY, B[0] + 22, railY, "axis");
		for (let i = 0; i < 6; i++) {
			const hx = B[0] - 18 + i * 7.2;
			sc.line(hx, railY, hx - 4.5, railY + 5.5, "thin");
		}
		bump1(railY + 6);
		sc.rect(B[0] - pw / 2, B[1] - ph / 2, pw, ph, "body");
		segs.push(
			[B[0] - pw / 2, B[1] - ph / 2, B[0] + pw / 2, B[1] - ph / 2],
			[B[0] + pw / 2, B[1] - ph / 2, B[0] + pw / 2, B[1] + ph / 2],
			[B[0] + pw / 2, B[1] + ph / 2, B[0] - pw / 2, B[1] + ph / 2],
			[B[0] - pw / 2, B[1] + ph / 2, B[0] - pw / 2, B[1] - ph / 2],
		);

		// Thick links & pin joints
		drawLink(sc, segs, O, A);
		drawLink(sc, segs, A, B);
		drawJoint(sc, O);
		drawJoint(sc, A);
		drawJoint(sc, B);

		// Angle arc & omega arrow
		drawAngleAndOmega(sc, segs, place, O, crankPx, s.theta, st.omega, 24);

		// Joint labels O, A, B
		const bO = place(O[0], O[1], -0.9, -0.45, "O", [14, 22, 30], { minY: 24 });
		const aDirX = A[0] - O[0];
		const aDirY = A[1] - O[1];
		const aLen = Math.hypot(aDirX, aDirY) || 1;
		const bA = place(A[0], A[1], aDirX / aLen, aDirY / aLen, "A", [15, 23, 31], { minY: 24 });
		const bB = place(B[0], B[1], 0, -1, "B", [22, 30, 38], { minY: 24 });
		bump1(Math.max(bO.y1, bA.y1, bB.y1));
	} else {
		const spec = s as FourBarSpec;
		const O2 = toScreen(st.O2);
		const O4 = toScreen(st.O4);
		const A = toScreen(st.A);
		const B = toScreen(st.B);
		const crankPx = spec.r2 * lScale;

		// Ground line, crank circle, fixed pivots
		sc.line(O2[0], O2[1], O4[0], O4[1], "ghost");
		segs.push([O2[0], O2[1], O4[0], O4[1]]);
		drawCrankCircle(sc, O2[0], O2[1], crankPx);
		bump1(drawGroundPivot(sc, segs, O2[0], O2[1]));
		bump1(drawGroundPivot(sc, segs, O4[0], O4[1]));

		// Thick links & pin joints
		drawLink(sc, segs, O2, A);
		drawLink(sc, segs, A, B);
		drawLink(sc, segs, O4, B);
		drawJoint(sc, O2);
		drawJoint(sc, O4);
		drawJoint(sc, A);
		drawJoint(sc, B);

		// Angle arc & omega arrow
		drawAngleAndOmega(sc, segs, place, O2, crankPx, s.theta, st.omega2, 24);

		// Joint labels O₂, O₄, A, B pushed away from the loop centroid
		const cx = (O2[0] + O4[0] + A[0] + B[0]) / 4;
		const cy = (O2[1] + O4[1] + A[1] + B[1]) / 4;
		const out = (p: Pt, fallback: Pt): Pt => {
			const dx = p[0] - cx;
			const dy = p[1] - cy;
			const d = Math.hypot(dx, dy);
			return d > 1 ? [dx / d, dy / d] : fallback;
		};
		const dA = out(A, [-0.7, -0.7]);
		const dB = out(B, [0.7, -0.7]);
		const bO2 = place(O2[0], O2[1], -0.9, 0.35, "O₂", [16, 24, 34], { minY: 24 });
		const bO4 = place(O4[0], O4[1], 0.9, 0.35, "O₄", [16, 24, 34], { minY: 24 });
		const bA = place(A[0], A[1], dA[0], dA[1], "A", [15, 23, 31], { minY: 24 });
		const bB = place(B[0], B[1], dB[0], dB[1], "B", [15, 23, 31], { minY: 24 });
		bump1(Math.max(bO2.y1, bO4.y1, bA.y1, bB.y1));
	}

	// ─── Panel divider ───
	const yDiv = Math.max(222, Math.ceil(panel1Bottom) + 16);
	styledLine(sc, 12, yDiv, W - 12, yDiv, "ghost", "stroke-width:1;stroke-dasharray:4 4");
	segs.push([12, yDiv, W - 12, yDiv]);

	// ─── Panel 2: Velocity or Acceleration diagram ───
	const isAcc = s.diagram === "acceleration";
	const unit = isAcc ? "m/s²" : "m/s";
	const yHead2 = yDiv + 20;
	const title2 = isAcc ? "Acceleration diagram" : "Velocity diagram";
	const hint2 = isAcc ? "m/s² · pole o (dashed: aᶜ, aᵗ)" : "m/s · pole o";
	sc.text(12, yHead2, title2, { anchor: "start", accent: true });
	placed.push(boxOf(12, yHead2, title2, "start", false));
	sc.text(W - 12, yHead2, hint2, { anchor: "end", small: true });
	placed.push(boxOf(W - 12, yHead2, hint2, "end", true));

	// Vector points in world coordinates (m/s or m/s²)
	const oW: Pt = [0, 0];
	const aW: Pt = isAcc ? st.aA : st.vA;
	const bW: Pt = isAcc ? st.aB : st.vB;
	const cW: Pt | null = isAcc ? [st.aA[0] + st.aBA_c[0], st.aA[1] + st.aBA_c[1]] : null;

	const polyW: Pt[] = cW ? [oW, aW, cW, bW] : [oW, aW, bW];
	let vx0 = Infinity, vx1 = -Infinity, vy0 = Infinity, vy1 = -Infinity;
	for (const [vx, vy] of polyW) {
		if (vx < vx0) vx0 = vx;
		if (vx > vx1) vx1 = vx;
		if (vy < vy0) vy0 = vy;
		if (vy > vy1) vy1 = vy;
	}
	const diagX0 = 70;
	const diagX1 = W - 70;
	const diagY0 = yDiv + 52;
	const diagY1 = yDiv + 216;
	const diagW = diagX1 - diagX0;
	const diagH = diagY1 - diagY0;
	const dSpanX = vx1 - vx0;
	const dSpanY = vy1 - vy0;
	const sxLim = dSpanX > 1e-12 ? diagW / dSpanX : Infinity;
	const syLim = dSpanY > 1e-12 ? diagH / dSpanY : Infinity;
	const dScale = Number.isFinite(Math.min(sxLim, syLim)) ? Math.min(sxLim, syLim) : 1;
	const dMidWx = (vx0 + vx1) / 2;
	const dMidWy = (vy0 + vy1) / 2;
	const dMidSx = (diagX0 + diagX1) / 2;
	const dMidSy = (diagY0 + diagY1) / 2;
	const toDiag = ([vx, vy]: Pt): Pt => [dMidSx + (vx - dMidWx) * dScale, dMidSy - (vy - dMidWy) * dScale];

	const oS = toDiag(oW);
	const aS = toDiag(aW);
	const bS = toDiag(bW);
	const cS = cW ? toDiag(cW) : null;

	const dist = (p: Pt, q: Pt) => Math.hypot(q[0] - p[0], q[1] - p[1]);
	const lenOA = dist(oS, aS);
	const lenAB = dist(aS, bS);
	const lenOB = dist(oS, bS);

	// Dashed centripetal & tangential components of ab in acceleration diagram
	const lenAC = cS ? dist(aS, cS) : 0;
	const lenCB = cS ? dist(cS, bS) : 0;
	const drawComp = isAcc && cS !== null && lenAC > 5 && lenCB > 5;
	if (drawComp && cS) {
		dashedArrow(sc, aS[0], aS[1], cS[0], cS[1]);
		dashedArrow(sc, cS[0], cS[1], bS[0], bS[1]);
		sc.dot(cS[0], cS[1], 2.2);
		segs.push([aS[0], aS[1], cS[0], cS[1]], [cS[0], cS[1], bS[0], bS[1]]);
	}

	// Solid vectors oa, ab, ob; slightly nudge coincident antiparallel/parallel pairs so both heads stay legible
	const shiftSeg = (p: Pt, q: Pt, off: number): [Pt, Pt] => {
		const d = dist(p, q);
		if (d < 1e-6 || off === 0) return [p, q];
		const nx = -(q[1] - p[1]) / d;
		const ny = (q[0] - p[0]) / d;
		return [
			[p[0] + nx * off, p[1] + ny * off],
			[q[0] + nx * off, q[1] + ny * off],
		];
	};
	const bAtO = lenOB <= 5 && lenOA > 5;
	const bAtA = lenAB <= 5 && lenOA > 5;
	const [oa1, oa2] = bAtO ? shiftSeg(oS, aS, -2.5) : bAtA ? shiftSeg(oS, aS, -2.5) : [oS, aS];
	const [ab1, ab2] = bAtO ? shiftSeg(aS, bS, -2.5) : [aS, bS];
	const [ob1, ob2] = bAtA ? shiftSeg(oS, bS, 2.5) : [oS, bS];

	if (lenOA > 5) {
		sc.arrow(oa1[0], oa1[1], oa2[0], oa2[1], "force");
		segs.push([oa1[0], oa1[1], oa2[0], oa2[1]]);
	}
	if (lenAB > 5) {
		sc.arrow(ab1[0], ab1[1], ab2[0], ab2[1], "force");
		segs.push([ab1[0], ab1[1], ab2[0], ab2[1]]);
	}
	if (lenOB > 5) {
		sc.arrow(ob1[0], ob1[1], ob2[0], ob2[1], "reaction");
		segs.push([ob1[0], ob1[1], ob2[0], ob2[1]]);
	}

	sc.dot(oS[0], oS[1], 3);
	sc.dot(aS[0], aS[1], 3);
	sc.dot(bS[0], bS[1], 3);

	// Separate point labels o, a, b
	const centX = (oS[0] + aS[0] + bS[0]) / 3;
	const centY = (oS[1] + aS[1] + bS[1]) / 3;
	const awayFrom = (p: Pt, fallback: Pt): Pt => {
		const dx = p[0] - centX;
		const dy = p[1] - centY;
		const d = Math.hypot(dx, dy);
		return d > 4 ? [dx / d, dy / d] : fallback;
	};
	const minDiagY = yHead2 + 16;
	const oDir = bAtO ? ([-1, 0.2] as Pt) : awayFrom(oS, [-0.8, 0.6]);
	const aDir = bAtA ? ([0, -1] as Pt) : awayFrom(aS, [0, -1]);
	const bDir = bAtO ? ([1, 0.2] as Pt) : bAtA ? ([0, 1] as Pt) : awayFrom(bS, [0.8, 0.6]);

	const boBox = place(oS[0], oS[1], oDir[0], oDir[1], "o", [13, 20, 28], { minY: minDiagY });
	const baBox = place(aS[0], aS[1], aDir[0], aDir[1], "a", [13, 20, 28], { minY: minDiagY });
	const bbBox = place(bS[0], bS[1], bDir[0], bDir[1], "b", [13, 20, 28], { minY: minDiagY, accent: true });

	// Vector magnitude labels outside the triangle
	const vecLabel = (p: Pt, q: Pt, value: number, accent: boolean, awayPt?: Pt, forceSide?: number) => {
		const d = dist(p, q);
		if (d <= 8) return null;
		const mx = (p[0] + q[0]) / 2;
		const my = (p[1] + q[1]) / 2;
		let nx = -(q[1] - p[1]) / d;
		let ny = (q[0] - p[0]) / d;
		if (forceSide !== undefined) {
			nx *= forceSide;
			ny *= forceSide;
		} else {
			const refX = awayPt ? awayPt[0] : centX;
			const refY = awayPt ? awayPt[1] : centY;
			if (nx * (mx - refX) + ny * (my - refY) < 0) {
				nx = -nx;
				ny = -ny;
			}
		}
		return place(mx, my, nx, ny, `${sig(value)} ${unit}`, [13, 22, 32, 44], { small: true, accent, minY: minDiagY });
	};

	const magA = mag(aW);
	const magBA = mag(isAcc ? st.aBA : st.vBA);
	const magB = mag(bW);

	let diagBottom = Math.max(diagY1, oS[1], aS[1], bS[1], cS ? cS[1] : 0, boBox.y1, baBox.y1, bbBox.y1);
	const eatBox = (b: Box | null) => {
		if (b && b.y1 > diagBottom) diagBottom = b.y1;
	};
	eatBox(vecLabel(oa1, oa2, magA, false, undefined, bAtO || bAtA ? -1 : undefined));
	eatBox(vecLabel(ab1, ab2, magBA, false, drawComp && cS ? cS : undefined, bAtO ? -1 : undefined));
	eatBox(vecLabel(ob1, ob2, magB, true, undefined, bAtA ? 1 : undefined));

	// Component tags for dashed acceleration segments, placed outside right triangle a-c-b
	if (drawComp && cS) {
		if (lenAC > 24) {
			const mx = (aS[0] + cS[0]) / 2;
			const my = (aS[1] + cS[1]) / 2;
			let nx = -(cS[1] - aS[1]) / lenAC;
			let ny = (cS[0] - aS[0]) / lenAC;
			if (nx * (mx - bS[0]) + ny * (my - bS[1]) < 0) {
				nx = -nx;
				ny = -ny;
			}
			eatBox(place(mx, my, nx, ny, "aᶜ", [12, 20], { small: true, accent: true, minY: minDiagY }));
		}
		if (lenCB > 24) {
			const mx = (cS[0] + bS[0]) / 2;
			const my = (cS[1] + bS[1]) / 2;
			let nx = -(bS[1] - cS[1]) / lenCB;
			let ny = (bS[0] - cS[0]) / lenCB;
			if (nx * (mx - aS[0]) + ny * (my - aS[1]) < 0) {
				nx = -nx;
				ny = -ny;
			}
			eatBox(place(mx, my, nx, ny, "aᵗ", [12, 20], { small: true, accent: true, minY: minDiagY }));
		}
	}

	// Short footer caption summarising the 3 vector magnitudes
	const sym = isAcc ? "a" : "v";
	const footer = `${sym}A = ${sig(magA)}, ${sym}B = ${sig(magB)}, ${sym}BA = ${sig(magBA)} ${unit}`;
	sc.text(W / 2, Math.ceil(diagBottom) + 18, footer, { small: true });

	return sc.finish(theme, id);
}

// ─── interactive controls ───

function speedControl(s: MechanismSpec): Control {
	const abs = Math.abs(s.speed);
	const sign = s.speed < 0 ? -1 : 1;
	const hi = Math.max(abs * 2, abs + 1e-6);
	const step = niceStep(hi, 40);
	const maxPos = Math.max(abs, Math.ceil(hi / step) * step);
	const minPos = Math.min(abs, Math.max(step, Math.floor((abs * 0.2) / step) * step));
	const min = sign > 0 ? minPos : -maxPos;
	const max = sign > 0 ? maxPos : -minPos;
	return {
		key: s.speedKind,
		label: s.speedKind === "rpm" ? "Crank speed" : "Crank ω",
		min,
		max,
		step,
		value: s.speed,
		unit: s.speedKind === "rpm" ? "rpm" : "rad/s",
	};
}

export function mechanismControls(s: MechanismSpec): Control[] {
	const thVal = Math.abs(s.theta - 360) < 1e-9 ? 360 : Math.round(norm360(s.theta));
	const out: Control[] = [
		{ key: "theta", label: "Crank angle", min: 0, max: 360, step: 1, value: thVal, unit: "°", play: true },
	];
	// On a velocity diagram the speed only changes the scale.
	if (s.diagram === "acceleration") out.push(speedControl(s));
	if (s.type === "slider_crank") {
		const minRatio = ((s.r + Math.abs(s.offset)) * 1.05) / s.l;
		const minScale = Math.min(1, Math.max(0.5, minRatio));
		out.push({ key: "l", label: "Rod length", min: s.l * minScale, max: s.l * 2, step: niceStep(s.l, 40), value: s.l, unit: "m" });
	}
	return out;
}

export function applyMechanism(s: MechanismSpec, key: string, v: number): MechanismSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "theta") return { ...s, theta: v };
	if (key === "rpm" && v > 0) return { ...s, speedKind: "rpm", speed: v };
	if (key === "omega" && v !== 0) return { ...s, speedKind: "omega", speed: v };
	if (s.type === "slider_crank") {
		if (key === "l_scale" && v > 0) return { ...s, l: s.l * v };
		if (key === "l" && v > 0) return { ...s, l: v };
	}
	return s;
}

export const mechanismDef: KindDef<MechanismSpec> = {
	kind: "mechanism",
	parse: parseMechanism,
	solve: solveMechanism,
	draw: drawMechanism,
	controls: mechanismControls,
	apply: applyMechanism,
	summary: "mechanism: slider-crank and four-bar linkages with velocity/acceleration diagrams",
	valueNames: ["vA", "vB", "vBA", "aA", "aB", "aBA", "omega", "omega_AB", "alpha_AB", "OB", "omega2", "omega3", "omega4", "alpha3", "alpha4", "mu"],
	topics: ["mechanisms", "slider-crank", "four-bar linkage", "velocity diagram", "acceleration diagram"],
};
