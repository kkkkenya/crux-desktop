/**
 * Figure `mohr`: 2D Mohr's circle for plane stress, plane strain, and Mohr–Coulomb
 * soil shear strength. Closed-form principal values, inclined-plane stresses/strains,
 * failure envelope, FoS, and collision-free SVG with stress/strain elements.
 */
import { clipPolyline, scale, tickLabel, ticks } from "./axes.ts";
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, oneOf, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

export type NormalConvention = "tension_positive" | "compression_positive";
export type ShearConvention = "clockwise_positive" | "counterclockwise_positive";

export interface MohrEnvelope {
	/** Cohesion intercept c (same unit as stress, >= 0). */
	c: number;
	/** Friction angle φ in degrees (0 <= phi < 90). */
	phi: number;
}

export type MohrInputMode = "stress_xy" | "strain_xy" | "principal" | "s3_fail";

export interface MohrSpec {
	kind: "mohr";
	inputMode: MohrInputMode;
	/** True for 2D strain transformation (ex, ey, gxy). */
	strain: boolean;
	/** Normal stress σx or normal strain εx (in principal/s3_fail modes, σ1). */
	sx: number;
	/** Normal stress σy or normal strain εy (in principal/s3_fail modes, σ3). */
	sy: number;
	/** Shear stress τxy (or engineering shear strain γxy when strain is true). */
	txy: number;
	/** Minor principal stress σ3 when specified via principal / envelope modes. */
	s3?: number;
	/** Major principal stress σ1 when explicitly specified. */
	s1?: number;
	/** True when Mohr–Coulomb circle is solved at failure from s3. */
	fail: boolean;
	/** Optional Mohr–Coulomb failure envelope for soils. */
	envelope?: MohrEnvelope;
	/** Optional inclined plane angle θ in degrees (CCW from x-face). */
	theta?: number;
	/** Stress or strain display unit. */
	unit: string;
	convention: NormalConvention;
	shear: ShearConvention;
}

const HYDRO_TOL = 1e-9;
const ANGLE_TOL = 1e-9;
const MAX_PHI_DEG = 89.5;
const BOX_CHAR_W = 0.64;
const BOX_TEXT_H = 1.3;
const BOX_PAD = 3;

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

type Seg = [number, number, number, number];

interface MohrState {
	C: number;
	R: number;
	/** Half normal difference (sx - sy) / 2. */
	D: number;
	/** Vertical coordinate of point X on Mohr's circle (τxy for stress, γxy/2 for strain). */
	vX: number;
	/** Major principal value (σ1 or ε1). */
	p1: number;
	/** Minor principal value (σ2, σ3, or ε2). */
	p2: number;
	/** Principal angle θp in degrees, in (-90, 90]. */
	thetap: number;
	/** Normal value on θ plane (σn or εn). */
	vn: number;
	/** Shear value on θ plane (τn for stress, engineering γn for strain). */
	tn: number;
	/** Vertical coordinate of N on Mohr's circle (τn for stress, γn/2 for strain). */
	vN: number;
	/** Active θ in degrees (s.theta ?? 0). */
	theta: number;
	/** Failure major principal stress σ1f when envelope is given. */
	s1f?: number;
	/** Failure plane angle 45 + φ/2 in degrees when envelope is given. */
	failAngle?: number;
	/** Perpendicular distance from centre (C, 0) to the envelope line. */
	rEnv?: number;
	/** Factor of safety R_env / R when envelope is given. */
	fos?: number;
	/** Normal stress on failure plane (C - R sin φ) when envelope is given. */
	sf?: number;
	/** Shear stress on failure plane (R cos φ) when envelope is given. */
	tf?: number;
}

function cleanZero(n: number, tol = ANGLE_TOL): number {
	return Math.abs(n) < tol ? 0 : n;
}

function normAngle180(degVal: number): number {
	const w = ((degVal % 180) + 180) % 180;
	return Math.abs(w) < ANGLE_TOL || Math.abs(w - 180) < ANGLE_TOL ? 0 : w;
}

function failureS1(s3: number, env: MohrEnvelope): number {
	const tanA = Math.tan(rad(45 + env.phi / 2));
	return s3 * tanA * tanA + 2 * env.c * tanA;
}

function checkNonHydrostatic(R: number, C: number, strain: boolean) {
	if (!(R > HYDRO_TOL * Math.max(1, Math.abs(C)))) {
		throw new SpecError(
			strain
				? "This is a hydrostatic strain state (R = 0, strain is the same in every direction), so Mohr's circle reduces to a single point."
				: "This is a hydrostatic stress state (R = 0, stress is the same in every direction), so Mohr's circle reduces to a single point.",
		);
	}
}

export function parseMohr(raw: Raw): MohrSpec {
	if (raw.strain !== undefined && typeof raw.strain !== "boolean") {
		throw new SpecError(`"strain" must be true or false.`);
	}
	const strain = raw.strain === true;

	if (raw.fail !== undefined && typeof raw.fail !== "boolean") {
		throw new SpecError(`"fail" must be true or false.`);
	}
	const failFlag = raw.fail === true;

	let envelope: MohrEnvelope | undefined;
	if (raw.envelope !== undefined && raw.envelope !== null) {
		if (strain) throw new SpecError(`"envelope" is for soils and cannot be combined with "strain": true.`);
		if (!isObj(raw.envelope)) throw new SpecError(`"envelope" must be an object like {"c":10,"phi":30}.`);
		const c = num(raw.envelope, "c", { min: 0 });
		const phi = num(raw.envelope, "phi", { min: 0 });
		if (phi >= 90) throw new SpecError(`"envelope.phi" must be less than 90 degrees, got ${phi}.`);
		if (phi > MAX_PHI_DEG) throw new SpecError(`"envelope.phi" must be at most ${MAX_PHI_DEG} degrees, got ${phi}.`);
		if (c === 0 && phi === 0) throw new SpecError(`"envelope" needs cohesion "c" > 0 or friction angle "phi" > 0.`);
		envelope = { c, phi };
	}

	const defaultConv: NormalConvention = envelope ? "compression_positive" : "tension_positive";
	const convention = oneOf(raw, "convention", ["tension_positive", "compression_positive"] as const, defaultConv);
	const shear = oneOf(raw, "shear", ["clockwise_positive", "counterclockwise_positive"] as const, "clockwise_positive");
	const defaultUnit = strain ? "με" : envelope ? "kPa" : "MPa";
	const unit = str(raw, "unit", defaultUnit);
	const theta = optNum(raw, "theta");

	if (strain) {
		const ex = optNum(raw, "ex");
		const ey = optNum(raw, "ey");
		const gxy = num(raw, "gxy", { def: 0 });
		if (ex === undefined && ey === undefined) {
			throw new SpecError(`Strain mode needs both "ex" and "ey" (and optional "gxy").`);
		}
		if (ex === undefined) throw new SpecError(`"ex" is missing (give both "ex" and "ey" in strain mode).`);
		if (ey === undefined) throw new SpecError(`"ey" is missing (give both "ex" and "ey" in strain mode).`);
		const C = (ex + ey) / 2;
		const R = Math.hypot((ex - ey) / 2, gxy / 2);
		checkNonHydrostatic(R, C, true);
		return {
			kind: "mohr",
			inputMode: "strain_xy",
			strain: true,
			sx: ex,
			sy: ey,
			txy: gxy,
			fail: false,
			...(theta !== undefined ? { theta } : {}),
			unit,
			convention,
			shear,
		};
	}

	const sx = optNum(raw, "sx");
	const sy = optNum(raw, "sy");
	const txy = optNum(raw, "txy");
	const s1 = optNum(raw, "s1");
	const s3 = optNum(raw, "s3");

	const hasXY = sx !== undefined || sy !== undefined;
	const hasPrincipal = s1 !== undefined || s3 !== undefined;

	if (hasXY && hasPrincipal) {
		throw new SpecError(`Give either "sx" and "sy" or principal stresses "s1" and "s3", not both.`);
	}

	if (envelope && convention === "tension_positive") {
		throw new SpecError(`"envelope" needs "convention": "compression_positive" (the soil default).`);
	}

	if (hasXY) {
		if (sx === undefined) throw new SpecError(`"sx" is missing (give both "sx" and "sy").`);
		if (sy === undefined) throw new SpecError(`"sy" is missing (give both "sx" and "sy").`);
		const tau = txy ?? 0;
		const C = (sx + sy) / 2;
		const R = Math.hypot((sx - sy) / 2, tau);
		checkNonHydrostatic(R, C, false);
		return {
			kind: "mohr",
			inputMode: "stress_xy",
			strain: false,
			sx,
			sy,
			txy: tau,
			fail: false,
			...(envelope ? { envelope } : {}),
			...(theta !== undefined ? { theta } : {}),
			unit,
			convention,
			shear,
		};
	}

	if (hasPrincipal) {
		if (txy !== undefined) {
			throw new SpecError(`"txy" goes with "sx" and "sy"; principal stresses "s1" and "s3" have zero shear.`);
		}
		if (s3 === undefined) {
			throw new SpecError(`"s3" is missing (give both "s1" and "s3", or "s3" with an "envelope").`);
		}
		if (envelope && (s1 === undefined || failFlag)) {
			const s1f = failureS1(s3, envelope);
			const C = (s1f + s3) / 2;
			const R = (s1f - s3) / 2;
			if (!(R > HYDRO_TOL * Math.max(1, Math.abs(C)))) {
				throw new SpecError(`"s3" (${sig(s3)}) lies at or beyond the envelope tension cutoff, so no failure circle exists.`);
			}
			return {
				kind: "mohr",
				inputMode: "s3_fail",
				strain: false,
				sx: s1f,
				sy: s3,
				txy: 0,
				s3,
				fail: true,
				envelope,
				...(theta !== undefined ? { theta } : {}),
				unit,
				convention,
				shear,
			};
		}
		if (s1 === undefined) {
			throw new SpecError(`"s1" is missing (give both "s1" and "s3", or add an "envelope" to solve failure from "s3").`);
		}
		if (s1 < s3 - HYDRO_TOL * Math.max(1, Math.abs(s1), Math.abs(s3))) {
			throw new SpecError(`"s1" (${sig(s1)}) must be greater than "s3" (${sig(s3)}).`);
		}
		const C = (s1 + s3) / 2;
		const R = (s1 - s3) / 2;
		checkNonHydrostatic(R, C, false);
		return {
			kind: "mohr",
			inputMode: "principal",
			strain: false,
			sx: s1,
			sy: s3,
			txy: 0,
			s1,
			s3,
			fail: false,
			...(envelope ? { envelope } : {}),
			...(theta !== undefined ? { theta } : {}),
			unit,
			convention,
			shear,
		};
	}

	throw new SpecError(`Give a stress pair: "sx" and "sy" (with optional "txy"), "s1" and "s3", or "s3" with an "envelope".`);
}

function computeState(s: MohrSpec): MohrState {
	let sx = s.sx;
	let sy = s.sy;
	const txy = s.txy;

	if (s.inputMode === "s3_fail" && s.envelope && s.s3 !== undefined) {
		sy = s.s3;
		sx = failureS1(s.s3, s.envelope);
	}

	const C = (sx + sy) / 2;
	const D = (sx - sy) / 2;
	const vX = s.strain ? txy / 2 : txy;
	const R = Math.hypot(D, vX);
	checkNonHydrostatic(R, C, s.strain);

	const p1 = C + R;
	const p2 = C - R;
	let thetap = cleanZero(0.5 * deg(Math.atan2(2 * vX, sx - sy)));
	if (Math.abs(thetap + 90) < ANGLE_TOL) thetap = 90;

	const theta = s.theta ?? 0;
	const a2 = rad(2 * theta);
	const vn = cleanZero(C + D * Math.cos(a2) + vX * Math.sin(a2), HYDRO_TOL * Math.max(1, R));
	const vN = cleanZero(-D * Math.sin(a2) + vX * Math.cos(a2), HYDRO_TOL * Math.max(1, R));
	const tn = s.strain ? 2 * vN : vN;

	const state: MohrState = { C, R, D, vX, p1, p2, thetap, vn, tn, vN, theta };

	if (s.envelope) {
		const { c, phi } = s.envelope;
		const failAngle = 45 + phi / 2;
		const s3Val = s.inputMode === "s3_fail" || s.inputMode === "principal" ? sy : p2;
		const s1f = failureS1(s3Val, s.envelope);
		const rEnv = c * Math.cos(rad(phi)) + C * Math.sin(rad(phi));
		const fos = rEnv > 0 ? rEnv / R : 0;
		const sf = C - R * Math.sin(rad(phi));
		const tf = R * Math.cos(rad(phi));
		state.s1f = s1f;
		state.failAngle = failAngle;
		state.rEnv = rEnv;
		state.fos = fos;
		state.sf = sf;
		state.tf = tf;
	}

	return state;
}

function unitSuffix(u: string): string {
	return u ? ` ${u}` : "";
}

const tauAxisDown = (s: MohrSpec) => !s.envelope && s.shear === "clockwise_positive";

function signSummary(s: MohrSpec): string {
	const norm =
		s.convention === "tension_positive"
			? s.strain
				? "tension/extension positive"
				: "tension positive"
			: "compression positive";
	// "shear" only chooses which way the circle's vertical axis points; the input's sign follows the element.
	const shear = `${s.strain ? "γxy" : "τxy"} positive as ${s.convention === "tension_positive" ? "+y" : "-y"} on the +x face`;
	const axis = `circle ${s.strain ? "γ/2" : "τ"} axis drawn ${tauAxisDown(s) ? "downward" : "upward"}`;
	return `Sign: ${norm}, ${shear}; ${axis}.`;
}

export function solveMohr(s: MohrSpec): Solution {
	const st = computeState(s);
	const u = unitSuffix(s.unit);
	const values: Record<string, number> = { C: st.C, R: st.R, thetap: st.thetap };
	const lines: string[] = [];

	if (s.strain) {
		const gmax = 2 * st.R;
		values.e1 = st.p1;
		values.e2 = st.p2;
		values.gmax = gmax;
		values.en = st.vn;
		values.gn = st.tn;
		lines.push(`C = ${minus(sig(st.C))}${u}, R = ${sig(st.R)}${u}`);
		lines.push(`ε₁ = ${minus(sig(st.p1))}${u}, ε₂ = ${minus(sig(st.p2))}${u}, γmax = ${sig(gmax)}${u}, θp = ${minus(sig(st.thetap))}°`);
		if (s.theta !== undefined) {
			lines.push(`At θ = ${minus(sig(s.theta))}°: εn = ${minus(sig(st.vn))}${u}, γn = ${minus(sig(st.tn))}${u}`);
		}
		lines.push(signSummary(s));
		return { values, lines, warnings: [] };
	}

	values.s1 = st.p1;
	values.s2 = st.p2;
	values.tmax = st.R;
	values.sn = st.vn;
	values.tn = st.tn;

	if (s.envelope && st.s1f !== undefined && st.failAngle !== undefined && st.fos !== undefined && st.sf !== undefined && st.tf !== undefined) {
		values.s3 = st.p2;
		values.s1f = st.s1f;
		values.fail_angle = st.failAngle;
		values.fos = st.fos;
		values.sf = st.sf;
		values.tf = st.tf;
		lines.push(`C = ${minus(sig(st.C))}${u}, R = ${sig(st.R)}${u}, σ₁ = ${minus(sig(st.p1))}${u}, σ₃ = ${minus(sig(st.p2))}${u}`);
		lines.push(`Envelope (c = ${sig(s.envelope.c)}${u}, φ = ${sig(s.envelope.phi)}°): σ₁f = ${minus(sig(st.s1f))}${u}, αf = ${sig(st.failAngle)}°`);
		if (Math.abs(st.fos - 1) < 1e-3) {
			lines.push(`At failure (FoS = 1): σf = ${minus(sig(st.sf))}${u}, τf = ${sig(st.tf)}${u}`);
		} else {
			lines.push(`FoS = R_env / R = ${sig(st.fos)} (${st.fos < 1 ? "exceeds envelope" : "safe"})`);
		}
		if (s.theta !== undefined) {
			lines.push(`At θ = ${minus(sig(s.theta))}°: σn = ${minus(sig(st.vn))}${u}, τn = ${minus(sig(st.tn))}${u}`);
		}
		lines.push(signSummary(s));
		return { values, lines, warnings: [] };
	}

	lines.push(`C = ${minus(sig(st.C))}${u}, R = ${sig(st.R)}${u}`);
	lines.push(`σ₁ = ${minus(sig(st.p1))}${u}, σ₂ = ${minus(sig(st.p2))}${u}, in-plane τmax = ${sig(st.R)}${u}, θp = ${minus(sig(st.thetap))}°`);
	if (s.theta !== undefined) {
		lines.push(`At θ = ${minus(sig(s.theta))}°: σn = ${minus(sig(st.vn))}${u}, τn = ${minus(sig(st.tn))}${u}`);
	}
	lines.push(signSummary(s));
	return { values, lines, warnings: [] };
}

// ─── collision-aware label placement ───

function boxOf(x: number, y: number, text: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = text.length * size * BOX_CHAR_W;
	const h = size * BOX_TEXT_H;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return {
		x0: left - BOX_PAD,
		y0: y - h / 2 - BOX_PAD,
		x1: left + w + BOX_PAD,
		y1: y + h / 2 + BOX_PAD,
	};
}

function boxOverlapArea(a: Box, b: Box): number {
	const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
	const dy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
	return dx > 0 && dy > 0 ? dx * dy : 0;
}

function hitsSeg(b: Box, [x1, y1, x2, y2]: Seg): boolean {
	const n = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 5));
	for (let i = 0; i <= n; i++) {
		const x = x1 + ((x2 - x1) * i) / n;
		const y = y1 + ((y2 - y1) * i) / n;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
}

function hitsCircleStroke(b: Box, cx: number, cy: number, r: number): boolean {
	const nx = Math.max(b.x0, Math.min(cx, b.x1));
	const ny = Math.max(b.y0, Math.min(cy, b.y1));
	const dMin = Math.hypot(nx - cx, ny - cy);
	const corners: [number, number][] = [
		[b.x0, b.y0],
		[b.x1, b.y0],
		[b.x0, b.y1],
		[b.x1, b.y1],
	];
	let dMax = 0;
	for (const [qx, qy] of corners) dMax = Math.max(dMax, Math.hypot(qx - cx, qy - cy));
	return dMin <= r + 2 && dMax >= r - 2;
}

interface PlaceOpts {
	small?: boolean;
	accent?: boolean;
	minX?: number;
	maxX?: number;
	minY?: number;
	maxY?: number;
	preferAnchor?: "start" | "middle" | "end";
	avoidCircle?: { cx: number; cy: number; r: number };
}

function makePlacer(sc: Scene, segs: Seg[], placed: Box[]) {
	const recordText = (x: number, y: number, text: string, o: { anchor?: "start" | "middle" | "end"; small?: boolean; accent?: boolean } = {}) => {
		const anchor = o.anchor ?? "middle";
		sc.text(x, y, text, o);
		placed.push(boxOf(x, y, text, anchor, !!o.small));
	};

	const placeNear = (
		px: number,
		py: number,
		dx: number,
		dy: number,
		text: string,
		radii: number[],
		o: PlaceOpts = {},
	) => {
		const minX = o.minX ?? 8;
		const maxX = o.maxX ?? 508;
		const minY = o.minY ?? -Infinity;
		const maxY = o.maxY ?? Infinity;
		const small = o.small ?? true;
		const base = Math.atan2(dy, dx);
		const offsets = [0, 22, -22, 45, -45, 72, -72, 100, -100, 135, -135, 165, -165, 180];

		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;

		outer: for (let ri = 0; ri < radii.length; ri++) {
			const r = radii[ri]!;
			for (let ai = 0; ai < offsets.length; ai++) {
				const a = base + rad(offsets[ai]!);
				const ux = Math.cos(a);
				const uy = Math.sin(a);
				const anchor = o.preferAnchor ?? (r === 0 ? "middle" : ux > 0.3 ? "start" : ux < -0.3 ? "end" : "middle");
				const x = px + ux * r + (anchor === "start" ? 2 : anchor === "end" ? -2 : 0);
				const y = py + uy * r;
				const box = boxOf(x, y, text, anchor, small);

				let score = ri * 3 + ai * 0.4;
				for (const q of placed) {
					const ov = boxOverlapArea(box, q);
					if (ov > 0) score += 10000 + ov * 10;
				}
				if (box.x0 < minX) score += 4000 + (minX - box.x0) * 20;
				if (box.x1 > maxX) score += 4000 + (box.x1 - maxX) * 20;
				if (box.y0 < minY) score += 4000 + (minY - box.y0) * 20;
				if (box.y1 > maxY) score += 4000 + (box.y1 - maxY) * 20;
				for (const g of segs) {
					if (hitsSeg(box, g)) score += 14;
				}
				if (o.avoidCircle && hitsCircleStroke(box, o.avoidCircle.cx, o.avoidCircle.cy, o.avoidCircle.r)) {
					score += 18;
				}
				if (score < bestScore) {
					bestScore = score;
					best = { x, y, anchor, box };
					if (score < 4) break outer;
				}
			}
		}

		// Guaranteed fallback: step vertically into clear space if everything near was busy
		if (best && bestScore >= 10000) {
			const anchor = o.preferAnchor ?? "middle";
			for (let step = 1; step <= 14; step++) {
				for (const dir of [1, -1]) {
					const y = py + dir * step * 18;
					const x = Math.max(minX + 40, Math.min(maxX - 40, px));
					const box = boxOf(x, y, text, anchor, small);
					if (box.x0 < minX || box.x1 > maxX || box.y0 < minY || box.y1 > maxY) continue;
					if (placed.every((q) => boxOverlapArea(box, q) === 0)) {
						best = { x, y, anchor, box };
						bestScore = 50;
						break;
					}
				}
				if (bestScore < 10000) break;
			}
		}

		if (best) {
			sc.text(best.x, best.y, text, { anchor: best.anchor, small, accent: o.accent });
			placed.push(best.box);
		}
	};

	return { recordText, placeNear };
}

// ─── stress / strain element helpers ───

function drawElement(
	sc: Scene,
	segs: Seg[],
	cx: number,
	cy: number,
	angleDeg: number,
	nx: number,
	ny: number,
	shearVal: number,
	conv: NormalConvention,
	accentNormal: boolean,
	halfSide: number,
): {
	xTip: [number, number];
	yTip: [number, number];
	ux: number;
	uy: number;
	vx: number;
	vy: number;
} {
	const a = rad(angleDeg);
	const ux = Math.cos(a);
	const uy = -Math.sin(a);
	const vx = -Math.sin(a);
	const vy = -Math.cos(a);
	const h = halfSide;

	const pt = (s: number, t: number): [number, number] => [cx + s * ux + t * vx, cy + s * uy + t * vy];
	const cTR = pt(h, h);
	const cTL = pt(-h, h);
	const cBL = pt(-h, -h);
	const cBR = pt(h, -h);
	sc.poly([cTR, cTL, cBL, cBR], "body", true);
	segs.push([cTR[0], cTR[1], cTL[0], cTL[1]], [cTL[0], cTL[1], cBL[0], cBL[1]], [cBL[0], cBL[1], cBR[0], cBR[1]], [cBR[0], cBR[1], cTR[0], cTR[1]]);

	const outSign = conv === "tension_positive" ? 1 : -1;
	const aLen = 20;
	const gap = 3;
	const cls = accentNormal ? "reaction" : "force";

	const drawNormalPair = (val: number, dx: number, dy: number) => {
		if (Math.abs(val) < HYDRO_TOL) return;
		const outward = val * outSign > 0;
		for (const side of [1, -1]) {
			const sx0 = cx + side * (h + gap) * dx;
			const sy0 = cy + side * (h + gap) * dy;
			const sx1 = cx + side * (h + gap + aLen) * dx;
			const sy1 = cy + side * (h + gap + aLen) * dy;
			if (outward) {
				sc.arrow(sx0, sy0, sx1, sy1, cls);
				segs.push([sx0, sy0, sx1, sy1]);
			} else {
				sc.arrow(sx1, sy1, sx0, sy0, cls);
				segs.push([sx1, sy1, sx0, sy0]);
			}
		}
	};

	drawNormalPair(nx, ux, uy);
	drawNormalPair(ny, vx, vy);

	if (Math.abs(shearVal) > HYDRO_TOL) {
		// Compression positive flips the whole tensor, shear included.
		const sg = (shearVal > 0 ? 1 : -1) * outSign;
		const off = h + 6;
		const sHalf = 11;
		const shArrow = (x1: number, y1: number, x2: number, y2: number) => {
			sc.arrow(x1, y1, x2, y2, "force");
			segs.push([x1, y1, x2, y2]);
		};
		// +x' face: along +sg * v; -x' face: along -sg * v
		shArrow(cx + off * ux - sHalf * sg * vx, cy + off * uy - sHalf * sg * vy, cx + off * ux + sHalf * sg * vx, cy + off * uy + sHalf * sg * vy);
		shArrow(cx - off * ux + sHalf * sg * vx, cy - off * uy + sHalf * sg * vy, cx - off * ux - sHalf * sg * vx, cy - off * uy - sHalf * sg * vy);
		// +y' face: along +sg * u; -y' face: along -sg * u
		shArrow(cx + off * vx - sHalf * sg * ux, cy + off * vy - sHalf * sg * uy, cx + off * vx + sHalf * sg * ux, cy + off * vy + sHalf * sg * uy);
		shArrow(cx - off * vx + sHalf * sg * ux, cy - off * vy + sHalf * sg * uy, cx - off * vx - sHalf * sg * ux, cy - off * vy - sHalf * sg * uy);
	}

	return {
		xTip: [cx + (h + gap + aLen) * ux, cy + (h + gap + aLen) * uy],
		yTip: [cx + (h + gap + aLen) * vx, cy + (h + gap + aLen) * vy],
		ux,
		uy,
		vx,
		vy,
	};
}

function drawFailureWedge(
	sc: Scene,
	segs: Seg[],
	cx: number,
	cy: number,
	failAngleDeg: number,
	halfSide: number,
): { nTip: [number, number]; tTip: [number, number]; nx: number; ny: number; tx: number; ty: number } {
	const h = halfSide;
	// Draw the soil element outline and the failure plane at αf from horizontal
	sc.rect(cx - h, cy - h, 2 * h, 2 * h, "ghost");
	const a = rad(failAngleDeg);
	// Tangent along the failure plane going up-right
	const tx = Math.cos(a);
	const ty = -Math.sin(a);
	// Outward normal pointing up-left from the plane
	const nx = -Math.sin(a);
	const ny = -Math.cos(a);
	// Clip the line through (cx, cy) along (tx, ty) to the square [-h, h]^2
	const tMax = Math.min(Math.abs(tx) > 1e-6 ? h / Math.abs(tx) : Infinity, Math.abs(ty) > 1e-6 ? h / Math.abs(ty) : Infinity);
	const p0: [number, number] = [cx - tMax * tx, cy - tMax * ty];
	const p1: [number, number] = [cx + tMax * tx, cy + tMax * ty];
	sc.line(p0[0], p0[1], p1[0], p1[1], "curve");
	segs.push([p0[0], p0[1], p1[0], p1[1]]);

	// Horizontal reference line from bottom-left of plane and angle arc αf
	const refLen = 22;
	sc.line(p0[0], p0[1], p0[0] + refLen, p0[1], "thin");
	sc.arc(p0[0], p0[1], 14, 0, failAngleDeg, "curve");

	// Normal stress σf (compressive, pointing into the plane from up-left)
	const aLen = 20;
	const nTail: [number, number] = [cx + (aLen + 3) * nx, cy + (aLen + 3) * ny];
	const nHead: [number, number] = [cx + 3 * nx, cy + 3 * ny];
	sc.arrow(nTail[0], nTail[1], nHead[0], nHead[1], "reaction");
	segs.push([nTail[0], nTail[1], nHead[0], nHead[1]]);

	// Shear stress τf acting along the plane (offset slightly to the up-left side)
	const tOff = 7;
	const tTail: [number, number] = [cx + tOff * nx - 11 * tx, cy + tOff * ny - 11 * ty];
	const tHead: [number, number] = [cx + tOff * nx + 11 * tx, cy + tOff * ny + 11 * ty];
	sc.arrow(tTail[0], tTail[1], tHead[0], tHead[1], "force");
	segs.push([tTail[0], tTail[1], tHead[0], tHead[1]]);

	return { nTip: nTail, tTip: tHead, nx, ny, tx, ty };
}

// ─── main draw ───

export function drawMohr(s: MohrSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const st = computeState(s);
	const sc = new Scene();
	const segs: Seg[] = [];
	const placed: Box[] = [];
	const { recordText, placeNear } = makePlacer(sc, segs, placed);

	const isSoil = !!s.envelope;
	const isSoilPrincipal = isSoil && (s.inputMode === "s3_fail" || s.inputMode === "principal");
	const tauDown = tauAxisDown(s);

	const symN = s.strain ? "ε" : "σ";
	const symT = s.strain ? "γ/2" : "τ";
	const u = unitSuffix(s.unit);
	const uParen = s.unit ? ` (${s.unit})` : "";

	// Plot frame
	const x0 = 64;
	const W = 340;
	const x1 = x0 + W;
	const H = 232;

	const yAxisHeader = `${symT}${uParen} ${tauDown ? "↓+" : "↑+"}`;
	const crHeader = `C = ${minus(sig(st.C))}, R = ${sig(st.R)}${u}`;
	const headerWide = (yAxisHeader.length + crHeader.length) * 13 * BOX_CHAR_W > W - 16;
	const yTop = headerWide ? 54 : 38;
	const yBot = yTop + H;

	// Header labels above the plot box
	recordText(x0, yTop - 13, yAxisHeader, { anchor: "start", small: true });
	if (headerWide) {
		recordText(x0, yTop - 31, crHeader, { anchor: "start", small: true, accent: true });
	} else {
		recordText(x1, yTop - 13, crHeader, { anchor: "end", small: true, accent: true });
	}

	// Isotropic data range so Mohr's circle is always a true geometric circle
	const includeZero = isSoil ? Math.abs(st.C) <= 8 * st.R : Math.abs(st.C) <= 2.2 * st.R;
	const dMinX = includeZero ? Math.min(0, st.C - st.R) : st.C - st.R;
	const dMaxX = includeZero ? Math.max(0, st.C + st.R) : st.C + st.R;
	const padL = includeZero && Math.abs(dMinX) < HYDRO_TOL ? 0.22 * st.R : 0.45 * st.R;
	const padR = 0.48 * st.R;
	const reqSpanX = dMaxX - dMinX + padL + padR;

	let tauTop = 1.45 * st.R;
	let tauBot = 1.45 * st.R;
	if (isSoil && s.envelope) {
		tauTop = Math.max(1.55 * st.R, s.envelope.c * 1.25);
		tauBot = 1.25 * st.R;
	}
	const reqSpanY = tauTop + tauBot;

	const pxPerUnit = Math.min(W / reqSpanX, H / reqSpanY);
	const midX = (dMinX - padL + (dMaxX + padR)) / 2;
	const xMin = midX - W / (2 * pxPerUnit);
	const xMax = midX + W / (2 * pxPerUnit);

	const midY = isSoil ? (tauTop - tauBot) / 2 : 0;
	const yMin = midY - H / (2 * pxPerUnit);
	const yMax = midY + H / (2 * pxPerUnit);

	const X = scale(xMin, xMax, x0, x1);
	const Y = tauDown ? scale(yMin, yMax, yTop, yBot) : scale(yMin, yMax, yBot, yTop);

	// Plot box, dotted gridlines, zero lines, and ticks
	sc.rect(x0, yTop, W, H, "axis");
	const dotted = "stroke-width:1;stroke-dasharray:1 5";

	const yStep = niceStep(yMax - yMin, 5);
	let lastTickY = -Infinity;
	const yTicks = ticks(yMin, yMax, 5).sort((a, b) => Y(a) - Y(b));
	for (const v of yTicks) {
		const py = Y(v);
		if (py < yTop + 2 || py > yBot - 2) continue;
		styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		if (py - lastTickY >= 17) {
			recordText(x0 - 8, py, tickLabel(v, yStep), { anchor: "end", small: true });
			lastTickY = py;
		}
	}

	const xStep = niceStep(xMax - xMin, 5);
	let lastTickRight = -Infinity;
	for (const v of ticks(xMin, xMax, 5)) {
		const px = X(v);
		if (px < x0 + 2 || px > x1 - 2) continue;
		styledLine(sc, px, yTop, px, yBot, "ghost", dotted);
		sc.line(px, yBot, px, yBot + 4, "axis");
		const txt = tickLabel(v, xStep);
		const halfW = (txt.length * 13 * BOX_CHAR_W) / 2 + 5;
		if (px - halfW >= lastTickRight + 4) {
			recordText(px, yBot + 16, txt, { small: true });
			lastTickRight = px + halfW;
		}
	}

	// Zero axes inside plot
	const cy = Y(0);
	if (cy > yTop && cy < yBot) {
		sc.line(x0, cy, x1, cy, "thin");
		segs.push([x0, cy, x1, cy]);
	}
	if (xMin < 0 && xMax > 0) {
		const zx = X(0);
		sc.line(zx, yTop, zx, yBot, "thin");
		segs.push([zx, yTop, zx, yBot]);
	}
	recordText((x0 + x1) / 2, yBot + 34, `${symN}${uParen}`, { small: true });

	// Mohr's circle
	const cx = X(st.C);
	const rPx = st.R * pxPerUnit;
	const circleAvoid = { cx, cy, r: rPx };
	sc.circle(cx, cy, rPx, "body");
	sc.dot(cx, cy, 3.2);

	const p1X = cx + rPx;
	const p2X = cx - rPx;
	sc.dot(p1X, cy, 3.6);
	sc.dot(p2X, cy, 3.6);

	const plotBounds = { minX: x0 + 4, maxX: 504, minY: yTop + 6, maxY: yBot - 6, avoidCircle: circleAvoid };

	// Mohr–Coulomb envelope lines (clipped to plot box)
	if (isSoil && s.envelope && st.failAngle !== undefined && st.fos !== undefined && st.sf !== undefined && st.tf !== undefined) {
		const { c, phi } = s.envelope;
		const tanPhi = Math.tan(rad(phi));
		const apexX = phi > 1e-6 ? -c / tanPhi : xMin;
		const envStart = Math.max(xMin, apexX);
		const envBox = { x0: xMin, y0: yMin, x1: xMax, y1: yMax };

		if (envStart < xMax) {
			const upPts: [number, number][] = [
				[envStart, c + envStart * tanPhi],
				[xMax, c + xMax * tanPhi],
			];
			for (const piece of clipPolyline(upPts, envBox)) {
				const scr = piece.map(([gx, gy]) => [X(gx), Y(gy)] as [number, number]);
				styledPath(sc, scr, "curve", "stroke-width:2");
				for (let i = 0; i < scr.length - 1; i++) segs.push([scr[i]![0], scr[i]![1], scr[i + 1]![0], scr[i + 1]![1]]);
			}

			const loPts: [number, number][] = [
				[envStart, -(c + envStart * tanPhi)],
				[xMax, -(c + xMax * tanPhi)],
			];
			for (const piece of clipPolyline(loPts, envBox)) {
				const scr = piece.map(([gx, gy]) => [X(gx), Y(gy)] as [number, number]);
				styledPath(sc, scr, "ghost", "stroke-width:1.3;stroke-dasharray:5 4");
			}
		}

		// Cohesion intercept dot at (0, c)
		if (c > 0 && xMin <= 0 && xMax >= 0 && c <= yMax) {
			sc.dot(X(0), Y(c), 3);
		}

		// Perpendicular from centre (C, 0) to the envelope line (shows R_env and tangency F)
		const atFail = Math.abs(st.fos - 1) < 1e-3;
		const fX = X(st.sf);
		const fY = Y(st.tf);
		sc.line(cx, cy, fX, fY, atFail ? "curve" : "thin");
		segs.push([cx, cy, fX, fY]);

		if (!atFail && st.rEnv !== undefined && st.rEnv > 0) {
			const eX = X(st.C - st.rEnv * Math.sin(rad(phi)));
			const eY = Y(st.rEnv * Math.cos(rad(phi)));
			if (eX >= x0 && eX <= x1 && eY >= yTop && eY <= yBot) {
				sc.line(fX, fY, eX, eY, "ghost");
				segs.push([fX, fY, eX, eY]);
				sc.dot(eX, eY, 3);
			}
		}
		sc.dot(fX, fY, 3.8);

		// Angle arc 2αf from σ1 (0°) CCW to failure radius (90 + φ)
		const rArcF = Math.max(18, Math.min(30, rPx * 0.34));
		sc.arc(cx, cy, rArcF, 0, 2 * st.failAngle, "curve", true);
		const midFAng = rad(st.failAngle);
		placeNear(
			cx + (rArcF + 14) * Math.cos(midFAng),
			cy - (rArcF + 14) * Math.sin(midFAng),
			Math.cos(midFAng),
			-Math.sin(midFAng),
			`2αf=${sig(2 * st.failAngle)}°`,
			[0, 10, 20, 32],
			plotBounds,
		);

		// Label failure point F
		const fnx = -Math.sin(rad(phi));
		const fny = -Math.cos(rad(phi));
		const fLabel = atFail ? `F(${minus(sig(st.sf))}, ${sig(st.tf)})` : `FoS=${sig(st.fos)}`;
		placeNear(fX, fY, fnx, fny, fLabel, [14, 24, 36, 48], { ...plotBounds, accent: true });

		// Envelope equation label placed cleanly in the open upper-left above the envelope
		const envEq =
			c > 0 && phi > 0
				? `τ = ${sig(c)} + σ tan ${sig(phi)}°`
				: phi > 0
					? `τ = σ tan ${sig(phi)}°`
					: `τ = ${sig(c)}`;
		placeNear(x0 + 8, yTop + 14, 1, 0, envEq, [0, 14, 28, 42], { ...plotBounds, preferAnchor: "start", accent: true });
	}

	// Diameter XY and points X, Y (for stress_xy and strain_xy modes)
	const xPx = X(s.sx);
	const xPy = Y(st.vX);
	const yPx = X(s.sy);
	const yPy = Y(-st.vX);
	const angX = deg(Math.atan2(cy - xPy, xPx - cx));

	if (!isSoilPrincipal) {
		sc.line(yPx, yPy, xPx, xPy, "curve");
		segs.push([yPx, yPy, xPx, xPy]);
		sc.dot(xPx, xPy, 3.6);
		sc.dot(yPx, yPy, 3.6);
	}

	// Principal point labels (always clearly placed with exact sig() values!)
	const p1Sym = s.strain ? "ε₁" : isSoil && s.fail ? "σ₁f" : "σ₁";
	const p2Sym = s.strain ? "ε₂" : isSoil ? "σ₃" : "σ₂";
	const xOnP1 = !isSoilPrincipal && Math.hypot(xPx - p1X, xPy - cy) < 12;
	const xOnP2 = !isSoilPrincipal && Math.hypot(xPx - p2X, xPy - cy) < 12;
	const yOnP1 = !isSoilPrincipal && Math.hypot(yPx - p1X, yPy - cy) < 12;
	const yOnP2 = !isSoilPrincipal && Math.hypot(yPx - p2X, yPy - cy) < 12;

	const p1Label = xOnP1 ? `${p1Sym},X=${minus(sig(st.p1))}` : yOnP1 ? `${p1Sym},Y=${minus(sig(st.p1))}` : `${p1Sym}=${minus(sig(st.p1))}`;
	const p2Label = xOnP2 ? `${p2Sym},X=${minus(sig(st.p2))}` : yOnP2 ? `${p2Sym},Y=${minus(sig(st.p2))}` : `${p2Sym}=${minus(sig(st.p2))}`;

	placeNear(p1X, cy, 1, -0.45, p1Label, [12, 22, 32, 44], { ...plotBounds, accent: true });
	placeNear(p2X, cy, -1, 0.45, p2Label, [12, 22, 32, 44], { ...plotBounds, accent: true });

	// Centre label C
	placeNear(cx, cy, 0, 1, "C", [14, 22, 30], plotBounds);

	// X and Y labels (when distinct from principal points)
	if (!isSoilPrincipal && !xOnP1 && !xOnP2) {
		const dx = (xPx - cx) / Math.max(1, rPx);
		const dy = (xPy - cy) / Math.max(1, rPx);
		placeNear(xPx, xPy, dx, dy, `X(${minus(sig(s.sx))},${minus(sig(st.vX))})`, [12, 22, 34, 46], plotBounds);
	}
	if (!isSoilPrincipal && !yOnP1 && !yOnP2) {
		const dx = (yPx - cx) / Math.max(1, rPx);
		const dy = (yPy - cy) / Math.max(1, rPx);
		placeNear(yPx, yPy, dx, dy, `Y(${minus(sig(s.sy))},${minus(sig(-st.vX))})`, [12, 22, 34, 46], plotBounds);
	}

	// 2θp arc (when X is not already on the principal axis)
	if (!isSoilPrincipal && Math.abs(st.thetap) > 3 && Math.abs(angX) < 177) {
		const rArcP = Math.max(16, Math.min(28, rPx * 0.32));
		sc.arc(cx, cy, rArcP, angX, 0, "curve", true);
		const midAng = rad(angX / 2);
		placeNear(
			cx + (rArcP + 13) * Math.cos(midAng),
			cy - (rArcP + 13) * Math.sin(midAng),
			Math.cos(midAng),
			-Math.sin(midAng),
			"2θp",
			[0, 10, 20, 32],
			{ ...plotBounds, accent: true },
		);
	}

	// Inclined plane point N and 2θ arc (when theta is specified or moved by slider)
	const tNorm = normAngle180(st.theta);
	const showPlane = s.theta !== undefined && tNorm > 1 && tNorm < 179;
	if (showPlane) {
		const nPx = X(st.vn);
		const nPy = Y(st.vN);
		const nOppPx = 2 * cx - nPx;
		const nOppPy = 2 * cy - nPy;
		sc.line(nOppPx, nOppPy, nPx, nPy, "ghost");
		segs.push([nOppPx, nOppPy, nPx, nPy]);
		sc.dot(nPx, nPy, 3.8);

		const nearExisting =
			Math.hypot(nPx - xPx, nPy - xPy) < 10 ||
			Math.hypot(nPx - yPx, nPy - yPy) < 10 ||
			Math.hypot(nPx - p1X, nPy - cy) < 10 ||
			Math.hypot(nPx - p2X, nPy - cy) < 10;

		if (!nearExisting) {
			const ndx = (nPx - cx) / Math.max(1, rPx);
			const ndy = (nPy - cy) / Math.max(1, rPx);
			placeNear(nPx, nPy, ndx, ndy, `N(${minus(sig(st.vn))},${minus(sig(st.vN))})`, [12, 22, 34, 48], { ...plotBounds, accent: true });
		}

		// 2θ arc from X to N
		const sweepDeg = 2 * tNorm;
		if (sweepDeg > 8 && sweepDeg < 352) {
			const aStart = isSoilPrincipal ? 0 : angX;
			const aEnd = tauDown ? aStart + sweepDeg : isSoilPrincipal ? aStart + sweepDeg : aStart - sweepDeg;
			const rArcT = Math.max(26, Math.min(42, rPx * 0.5));
			sc.arc(cx, cy, rArcT, aStart, aEnd, "ghost", true);
			const midT = rad((aStart + aEnd) / 2);
			placeNear(
				cx + (rArcT + 13) * Math.cos(midT),
				cy - (rArcT + 13) * Math.sin(midT),
				Math.cos(midT),
				-Math.sin(midT),
				"2θ",
				[0, 12, 22, 34],
				plotBounds,
			);
		}
	}

	// ─── Panel 2: Stress / Strain Elements ───
	const elY = yBot + 112;
	const el1X = 140;
	const el2X = 326;
	const elHalf = 20;
	const elMinY = yBot + 48;
	const elCapY = elY + 62;
	const elMaxY = elCapY - 14;

	if (isSoilPrincipal && st.failAngle !== undefined && st.sf !== undefined && st.tf !== undefined) {
		// Left element: soil triaxial principal stresses (σ1 vertical, σ3 horizontal) with dashed failure plane
		drawElement(sc, segs, el1X, elY, 0, st.p2, st.p1, 0, s.convention, false, elHalf);
		const aF = rad(st.failAngle);
		const tx = Math.cos(aF);
		const ty = -Math.sin(aF);
		const tLim = Math.min(Math.abs(tx) > 1e-6 ? elHalf / Math.abs(tx) : Infinity, Math.abs(ty) > 1e-6 ? elHalf / Math.abs(ty) : Infinity);
		sc.line(el1X - tLim * tx, elY - tLim * ty, el1X + tLim * tx, elY + tLim * ty, "curve");

		placeNear(el1X + elHalf + 26, elY, 1, 0, `σ₃=${minus(sig(st.p2))}`, [4, 12, 20], { minX: 8, maxX: 242, minY: elMinY, maxY: elMaxY });
		placeNear(el1X, elY - elHalf - 26, 0, -1, `${s.fail ? "σ₁f" : "σ₁"}=${minus(sig(st.p1))}`, [4, 12, 20], { minX: 8, maxX: 242, minY: elMinY, maxY: elMaxY, accent: true });
		recordText(el1X, elCapY, "Principal stresses", { small: true });

		// Right element: failure plane at αf = 45 + φ/2 with σf and τf
		const w = drawFailureWedge(sc, segs, el2X, elY, st.failAngle, elHalf);
		placeNear(w.nTip[0], w.nTip[1], w.nx, w.ny, `σf=${minus(sig(st.sf))}`, [10, 18, 28], { minX: 238, maxX: 506, minY: elMinY, maxY: elMaxY, accent: true });
		placeNear(w.tTip[0], w.tTip[1], w.tx, w.ty, `τf=${sig(st.tf)}`, [10, 18, 28], { minX: 238, maxX: 506, minY: elMinY, maxY: elMaxY });
		recordText(el2X, elCapY, `Failure plane (αf = ${sig(st.failAngle)}°)`, { small: true, accent: true });
	} else {
		// Left element: original state at θ = 0°
		drawElement(sc, segs, el1X, elY, 0, s.sx, s.sy, s.txy, s.convention, false, elHalf);
		placeNear(el1X + elHalf + 26, elY, 1, 0, `${symN}x=${minus(sig(s.sx))}`, [4, 12, 20], { minX: 8, maxX: 242, minY: elMinY, maxY: elMaxY });
		placeNear(el1X, elY - elHalf - 26, 0, -1, `${symN}y=${minus(sig(s.sy))}`, [4, 12, 20], { minX: 8, maxX: 242, minY: elMinY, maxY: elMaxY });
		if (Math.abs(s.txy) > HYDRO_TOL) {
			const shName = s.strain ? "γxy" : "τxy";
			placeNear(el1X - elHalf - 16, elY + elHalf + 10, -1, 0.4, `${shName}=${minus(sig(s.txy))}`, [4, 12, 22], { minX: 8, maxX: 242, minY: elMinY, maxY: elMaxY });
		}
		recordText(el1X, elCapY, "Element (θ = 0°)", { small: true });

		// Right element: principal state rotated CCW by θp
		const pEl = drawElement(sc, segs, el2X, elY, st.thetap, st.p1, st.p2, 0, s.convention, true, elHalf);
		if (Math.abs(st.thetap) > 2) {
			// Dashed horizontal reference through element centre and small θp arc
			sc.line(el2X + elHalf + 4, elY, el2X + elHalf + 30, elY, "ghost");
			sc.arc(el2X, elY, elHalf + 12, 0, st.thetap, "curve");
		}
		placeNear(pEl.xTip[0], pEl.xTip[1], pEl.ux, pEl.uy, `${p1Sym}=${minus(sig(st.p1))}`, [10, 18, 28], { minX: 238, maxX: 506, minY: elMinY, maxY: elMaxY, accent: true });
		placeNear(pEl.yTip[0], pEl.yTip[1], pEl.vx, pEl.vy, `${p2Sym}=${minus(sig(st.p2))}`, [10, 18, 28], { minX: 238, maxX: 506, minY: elMinY, maxY: elMaxY, accent: true });
		recordText(el2X, elCapY, `Principal (θp = ${minus(sig(st.thetap))}°)`, { small: true, accent: true });
	}

	// Footer readout for inclined plane θ or Mohr–Coulomb summary
	const footY = elCapY + 22;
	if (s.theta !== undefined) {
		const shOut = s.strain ? "γn" : "τn";
		recordText((x0 + x1) / 2, footY, `θ = ${minus(sig(s.theta))}°: ${symN}n = ${minus(sig(st.vn))}, ${shOut} = ${minus(sig(st.tn))}${u}`, { small: true, accent: true });
	} else if (isSoil && st.s1f !== undefined && st.failAngle !== undefined && st.fos !== undefined) {
		const foot =
			Math.abs(st.fos - 1) < 1e-3
				? `Failure: σ₁f = ${minus(sig(st.s1f))}${u}, αf = ${sig(st.failAngle)}°`
				: `FoS = ${sig(st.fos)}, σ₁f = ${minus(sig(st.s1f))}${u}, αf = ${sig(st.failAngle)}°`;
		recordText((x0 + x1) / 2, footY, foot, { small: true, accent: true });
	}

	return sc.finish(theme, id);
}

// ─── interactive controls ───

function shearControl(val: number, diff: number, key: "txy" | "gxy", label: string, unit: string): Control {
	if (Math.abs(diff) > HYDRO_TOL * Math.max(1, Math.abs(val))) {
		const rawMax = Math.max(Math.abs(val) * 2, Math.abs(diff), 10);
		const step = niceStep(2 * rawMax, 40);
		const hi = Math.max(Math.abs(val), Math.ceil(rawMax / step) * step);
		return { key, label, min: -hi, max: hi, step, value: val, unit };
	}
	// sx === sy: keep shear strictly away from 0 so R never collapses to 0
	const abs = Math.abs(val);
	const sign = val >= 0 ? 1 : -1;
	const step = niceStep(abs * 2, 30);
	const hi = Math.max(abs, Math.ceil((abs * 2) / step) * step);
	const lo = Math.min(abs, Math.max(step, Math.floor((abs * 0.2) / step) * step));
	return {
		key,
		label,
		min: sign > 0 ? lo : -hi,
		max: sign > 0 ? hi : -lo,
		step,
		value: val,
		unit,
	};
}

export function mohrControls(s: MohrSpec): Control[] {
	const thVal = s.theta !== undefined ? (Math.abs(s.theta - 180) < ANGLE_TOL ? 180 : Math.round(normAngle180(s.theta))) : 0;
	const out: Control[] = [
		{ key: "theta", label: "Plane angle θ", min: 0, max: 180, step: 1, value: thVal, unit: "°", play: true },
	];

	if (s.inputMode === "s3_fail" && s.envelope && s.s3 !== undefined) {
		if (s.s3 > HYDRO_TOL) {
			out.push({ key: "s3", label: "Confining stress σ₃", min: s.s3 * 0.2, max: s.s3 * 2.5, step: niceStep(s.s3 * 2.3, 50), value: s.s3, unit: s.unit });
		} else if (s.s3 < -HYDRO_TOL) {
			out.push({ key: "s3", label: "Confining stress σ₃", min: s.s3, max: s.s3 * 0.1, step: niceStep(Math.abs(s.s3) * 0.9, 30), value: s.s3, unit: s.unit });
		} else {
			const hi = Math.max(100, Math.ceil(4 * s.envelope.c));
			out.push({ key: "s3", label: "Confining stress σ₃", min: 0, max: hi, step: niceStep(hi, 40), value: 0, unit: s.unit });
		}
		return out;
	}

	if (s.inputMode === "principal" && s.s1 !== undefined && s.s3 !== undefined) {
		if (s.s3 > HYDRO_TOL) {
			const maxScale = Math.min(2.5, Math.floor(((s.s1 * 0.92) / s.s3) * 20) / 20);
			if (maxScale > 1.05) {
				out.push({ key: "s3", label: "Smaller stress σ₃", min: s.s3 * 0.2, max: s.s3 * maxScale, step: niceStep(s.s3 * (maxScale - 0.2), 50), value: s.s3, unit: s.unit });
				return out;
			}
		}
		const lo = Math.min(s.s3, s.s3 - Math.abs(s.s1 - s.s3));
		const hi = s.s3 + 0.85 * (s.s1 - s.s3);
		out.push({ key: "s3", label: "Smaller stress σ₃", min: lo, max: hi, step: niceStep(hi - lo, 30), value: s.s3, unit: s.unit });
		return out;
	}

	if (s.strain) {
		out.push(shearControl(s.txy, s.sx - s.sy, "gxy", "Shear strain γxy", s.unit));
	} else {
		out.push(shearControl(s.txy, s.sx - s.sy, "txy", "Shear stress τxy", s.unit));
	}
	return out;
}

export function applyMohr(s: MohrSpec, key: string, v: number): MohrSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "theta") {
		return { ...s, theta: Math.max(0, Math.min(180, v)) };
	}
	if ((key === "txy" || key === "gxy") && (s.inputMode === "stress_xy" || s.inputMode === "strain_xy")) {
		const nextR = Math.hypot((s.sx - s.sy) / 2, s.strain ? v / 2 : v);
		if (!(nextR > HYDRO_TOL * Math.max(1, Math.abs((s.sx + s.sy) / 2)))) return s;
		return { ...s, txy: v };
	}
	if (key === "s3_scale" && v > 0 && s.s3 !== undefined) {
		const nextS3 = s.s3 * v;
		if (s.inputMode === "s3_fail" && s.envelope) {
			const nextS1 = failureS1(nextS3, s.envelope);
			if (!(nextS1 - nextS3 > HYDRO_TOL * Math.max(1, Math.abs(nextS1)))) return s;
			return { ...s, s3: nextS3, sy: nextS3, sx: nextS1 };
		}
		if (s.inputMode === "principal" && s.s1 !== undefined) {
			if (!(s.s1 - nextS3 > HYDRO_TOL * Math.max(1, Math.abs(s.s1)))) return s;
			return { ...s, s3: nextS3, sy: nextS3 };
		}
	}
	if (key === "s3" && s.s3 !== undefined) {
		if (s.inputMode === "s3_fail" && s.envelope) {
			const nextS1 = failureS1(v, s.envelope);
			if (!(nextS1 - v > HYDRO_TOL * Math.max(1, Math.abs(nextS1)))) return s;
			return { ...s, s3: v, sy: v, sx: nextS1 };
		}
		if (s.inputMode === "principal" && s.s1 !== undefined) {
			if (!(s.s1 - v > HYDRO_TOL * Math.max(1, Math.abs(s.s1)))) return s;
			return { ...s, s3: v, sy: v };
		}
	}
	return s;
}

export const mohrDef: KindDef<MohrSpec> = {
	kind: "mohr",
	parse: parseMohr,
	solve: solveMohr,
	draw: drawMohr,
	controls: mohrControls,
	apply: applyMohr,
	summary: "mohr: Mohr's circle for 2D stress/strain transformation and Mohr-Coulomb soils",
	valueNames: ["C", "R", "s1", "s2", "s3", "tmax", "thetap", "sn", "tn", "e1", "e2", "gmax", "en", "gn", "s1f", "fail_angle", "fos", "sf", "tf"],
	topics: ["mohr circle", "plane stress", "principal stresses", "plane strain", "mohr-coulomb", "soil mechanics"],
};
