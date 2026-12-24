/**
 * Control-systems figure `control`: root locus, Nyquist, step/impulse/ramp time responses,
 * pole-zero map, Bode plot with margins, and Routh-Hurwitz stability table for LTI feedback
 * systems with unity or general negative feedback H(s) and forward loop gain K.
 */
import { clipPolyline, logTicks, niceRange, scale, tickLabel, ticks } from "./axes.ts";
import { freqWord, minus, niceStep, styledLine, styledPath } from "./plot.ts";
import { polyAdd, polyDeriv, polyEval, polyMul, roots, routh } from "./poly.ts";
import type { Complex, RouthResult } from "./poly.ts";
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { TextOpts } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, oneOf, optNum } from "./util.ts";
import type { Raw } from "./util.ts";

export type ControlPlot = "rootlocus" | "nyquist" | "step" | "impulse" | "ramp" | "pz" | "bode" | "routh";

export interface TransferPoly {
	/** Descending powers of s, leading zeros stripped. */
	num: number[];
	/** Descending powers of s, leading zeros stripped, den[0] > 0. */
	den: number[];
}

export interface SecondOrderParams {
	zeta: number;
	wn: number;
}

export interface ControlSpec {
	kind: "control";
	G: TransferPoly;
	H: TransferPoly;
	unityFeedback: boolean;
	K: number;
	plot: ControlPlot;
	delay: number;
	t_max?: number;
	secondOrder?: SecondOrderParams;
}

// ─── Named tolerances and bounds ───

const MAX_POLY_DEGREE = 10;
const ZERO_TOL = 1e-12;
const REAL_IMAG_TOL = 1e-5;
const JW_REAL_TOL = 1e-5;
const ROOT_CLUSTER_TOL = 2e-3;
const CROSSING_RES_TOL = 1e-4;
const BREAKAWAY_K_TOL = 1e-4;
const SETTLE_BAND = 0.02;
const MAX_RK4_STEPS = 12000;
const IMPLICIT_STEPS = 2000;
const MAX_SIM_MAG = 1e12;
const NYQUIST_SAMPLES = 720;
const BODE_SAMPLES = 400;
const RL_GRID_SAMPLES = 200;
const BISECT_ITERS = 60;
const PLOT_W = 360;
const PLOT_H = 224;
const S_PLANE_H = 248;
const MAX_FIG_X = 480;
const MIN_FIG_X = 4;

const PLOT_OPTIONS = ["rootlocus", "nyquist", "step", "impulse", "ramp", "pz", "bode", "routh"] as const;

// ─── Polynomial & complex helpers ───

function cleanZero(x: number): number {
	return Math.abs(x) < ZERO_TOL ? 0 : x;
}

function stripLeading(p: readonly number[]): number[] {
	let i = 0;
	while (i < p.length - 1 && Math.abs(p[i]!) <= ZERO_TOL) i++;
	const out: number[] = [];
	for (let k = i; k < p.length; k++) out.push(p[k] === 0 ? 0 : p[k]!);
	return out;
}

function polyDeg(p: readonly number[]): number {
	const s = stripLeading(p);
	return s.length - 1;
}

function isZeroPoly(p: readonly number[]): boolean {
	const s = stripLeading(p);
	return s.length === 1 && Math.abs(s[0]!) <= ZERO_TOL;
}

function polyScale(p: readonly number[], c: number): number[] {
	if (Math.abs(c) <= ZERO_TOL) return [0];
	return stripLeading(p.map((v) => (v * c === 0 ? 0 : v * c)));
}

function polySub(a: readonly number[], b: readonly number[]): number[] {
	return polyAdd(a, polyScale(b, -1));
}

function cAbs(z: Complex): number {
	return Math.hypot(z.re, z.im);
}

function cDiv(a: Complex, b: Complex): Complex {
	if (Math.abs(b.re) >= Math.abs(b.im)) {
		const r = b.im / b.re;
		const d = b.re + b.im * r;
		return { re: (a.re + a.im * r) / d, im: (a.im - a.re * r) / d };
	}
	const r = b.re / b.im;
	const d = b.im + b.re * r;
	return { re: (a.re * r + a.im) / d, im: (a.im * r - a.re) / d };
}

function wrap180(degVal: number): number {
	let x = ((degVal % 360) + 360) % 360;
	if (x > 180) x -= 360;
	return Math.abs(x) < 1e-9 ? 0 : x;
}

/** Trailing zeros in descending-power polynomial (multiplicity of root at s = 0). */
function originMultiplicity(p: readonly number[]): number {
	let c = 0;
	for (let i = p.length - 1; i >= 0; i--) {
		if (Math.abs(p[i]!) <= ZERO_TOL) c++;
		else break;
	}
	return c;
}

/**
 * Decompose P(j*w) = even(u) + j*w*odd(u) where u = w^2.
 * Both returned polynomials are in descending powers of u.
 */
function splitEvenOdd(p: readonly number[]): { even: number[]; odd: number[] } {
	const s = stripLeading(p);
	const d = s.length - 1;
	const maxEven = Math.floor(d / 2);
	const even = new Array<number>(maxEven + 1).fill(0);
	for (let m = 0; m <= maxEven; m++) {
		const coeff = s[d - 2 * m]!;
		const val = m % 2 === 0 ? coeff : -coeff;
		even[maxEven - m] = val === 0 ? 0 : val;
	}
	const maxOdd = d >= 1 ? Math.floor((d - 1) / 2) : -1;
	const odd = maxOdd >= 0 ? new Array<number>(maxOdd + 1).fill(0) : [0];
	for (let m = 0; m <= maxOdd; m++) {
		const coeff = s[d - (2 * m + 1)]!;
		const val = m % 2 === 0 ? coeff : -coeff;
		odd[maxOdd - m] = val === 0 ? 0 : val;
	}
	return { even: stripLeading(even), odd: stripLeading(odd) };
}

function evalRealPoly(p: readonly number[], x: number): number {
	let acc = 0;
	for (let i = 0; i < p.length; i++) acc = acc * x + p[i]!;
	return acc;
}

/** Evaluate L(j*w) = K * (numL(j*w) / denL(j*w)) * exp(-j*w*delay). */
function evalLoopJw(numL: readonly number[], denL: readonly number[], K: number, w: number, delay: number): Complex {
	const s: Complex = { re: 0, im: w };
	const n = polyEval(numL, s);
	const d = polyEval(denL, s);
	if (cAbs(d) <= ZERO_TOL) return { re: NaN, im: NaN };
	const q = cDiv({ re: n.re * K, im: n.im * K }, d);
	if (delay === 0) return q;
	const ang = -w * delay;
	const ca = Math.cos(ang);
	const sa = Math.sin(ang);
	return { re: q.re * ca - q.im * sa, im: q.re * sa + q.im * ca };
}

// ─── Parsing ───

function parsePolyField(obj: Raw, key: string, label: string): number[] {
	const v = obj[key];
	if (!Array.isArray(v) || v.length === 0) {
		throw new SpecError(`"${label}" must be a non-empty list of polynomial coefficients in descending powers of s.`);
	}
	const out: number[] = [];
	for (let i = 0; i < v.length; i++) {
		const rawItem = v[i];
		const c = typeof rawItem === "string" && rawItem.trim() !== "" ? Number(rawItem) : rawItem;
		if (typeof c !== "number" || !Number.isFinite(c)) {
			throw new SpecError(`"${label}"[${i}] must be a finite number.`);
		}
		out.push(c);
	}
	const stripped = stripLeading(out);
	if (stripped.length === 1 && Math.abs(stripped[0]!) <= ZERO_TOL) {
		throw new SpecError(`"${label}" cannot have all-zero coefficients.`);
	}
	if (stripped.length - 1 > MAX_POLY_DEGREE) {
		throw new SpecError(`"${label}" has degree ${stripped.length - 1}, which exceeds the maximum of ${MAX_POLY_DEGREE}.`);
	}
	return stripped;
}

function parseRootList(rawVal: unknown, field: string): Complex[] {
	if (rawVal === undefined || rawVal === null) return [];
	if (!Array.isArray(rawVal)) {
		throw new SpecError(`"${field}" must be a list of numbers or complex [re, im] entries.`);
	}
	if (rawVal.length > MAX_POLY_DEGREE) {
		throw new SpecError(`"${field}" has ${rawVal.length} entries, which exceeds the maximum degree of ${MAX_POLY_DEGREE}.`);
	}
	return rawVal.map((item, i) => {
		if (typeof item === "number" && Number.isFinite(item)) return { re: item, im: 0 };
		if (typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item))) {
			return { re: Number(item), im: 0 };
		}
		if (Array.isArray(item) && item.length === 2) {
			const re = Number(item[0]);
			const im = Number(item[1]);
			if (Number.isFinite(re) && Number.isFinite(im)) return { re, im };
		}
		if (isObj(item)) {
			const re = num(item, "re");
			const im = num(item, "im", { def: 0 });
			return { re, im };
		}
		throw new SpecError(`"${field}"[${i}] must be a finite number or complex pair.`);
	});
}

function polyFromRoots(rs: readonly Complex[], field: string): number[] {
	let coeffs: Complex[] = [{ re: 1, im: 0 }];
	for (const r of rs) {
		const next = new Array<Complex>(coeffs.length + 1);
		for (let i = 0; i < next.length; i++) next[i] = { re: 0, im: 0 };
		for (let i = 0; i < coeffs.length; i++) {
			const c = coeffs[i]!;
			next[i]!.re += c.re;
			next[i]!.im += c.im;
			next[i + 1]!.re -= c.re * r.re - c.im * r.im;
			next[i + 1]!.im -= c.re * r.im + c.im * r.re;
		}
		coeffs = next;
	}
	let maxRe = 0;
	for (const c of coeffs) maxRe = Math.max(maxRe, Math.abs(c.re));
	const tol = 1e-6 * Math.max(1, maxRe);
	for (const c of coeffs) {
		if (Math.abs(c.im) > tol) {
			throw new SpecError(`Complex values in "${field}" must occur in conjugate pairs so coefficients stay real.`);
		}
	}
	return stripLeading(coeffs.map((c) => cleanZero(c.re)));
}

function normalizeTF(numP: number[], denP: number[]): TransferPoly {
	const n = stripLeading(numP);
	const d = stripLeading(denP);
	if (d[0]! < 0) {
		return { num: n.map((v) => -v), den: d.map((v) => -v) };
	}
	return { num: n, den: d };
}

export function parseControl(raw: Raw): ControlSpec {
	const plot = oneOf(raw, "plot", PLOT_OPTIONS, "rootlocus");
	const K = num(raw, "K", { min: 0, open: true, def: 1 });
	const delay = num(raw, "delay", { min: 0, def: 0 });
	if (delay > 0 && plot !== "nyquist") {
		throw new SpecError(`"delay" is only supported for the "nyquist" plot.`);
	}
	const t_max = optNum(raw, "t_max", { min: 0, open: true });

	const hasG = raw.G !== undefined && raw.G !== null;
	const hasPZ =
		(raw.poles !== undefined && raw.poles !== null) ||
		(raw.zeros !== undefined && raw.zeros !== null) ||
		(raw.gain !== undefined && raw.gain !== null);
	const hasSecond =
		(raw.zeta !== undefined && raw.zeta !== null) || (raw.wn !== undefined && raw.wn !== null);

	const modeCount = (hasG ? 1 : 0) + (hasPZ ? 1 : 0) + (hasSecond ? 1 : 0);
	if (modeCount === 0) {
		throw new SpecError(`Specify the transfer function using "G" ({"num":[...],"den":[...]}), "poles"/"zeros", or "zeta"/"wn".`);
	}
	if (modeCount > 1) {
		throw new SpecError(`Use only one plant form: "G", "poles"/"zeros", or "zeta"/"wn".`);
	}

	let G: TransferPoly;
	let secondOrder: SecondOrderParams | undefined;

	if (hasG) {
		if (!isObj(raw.G)) {
			throw new SpecError(`"G" must be an object like {"num":[1],"den":[1,3,2,0]}.`);
		}
		const gNum = parsePolyField(raw.G, "num", "G.num");
		const gDen = parsePolyField(raw.G, "den", "G.den");
		G = normalizeTF(gNum, gDen);
	} else if (hasPZ) {
		const zs = parseRootList(raw.zeros, "zeros");
		const ps = parseRootList(raw.poles, "poles");
		const gain = num(raw, "gain", { def: 1 });
		if (Math.abs(gain) <= ZERO_TOL) {
			throw new SpecError(`"gain" cannot be zero.`);
		}
		const gNum = polyScale(polyFromRoots(zs, "zeros"), gain);
		const gDen = polyFromRoots(ps, "poles");
		G = normalizeTF(gNum, gDen);
	} else {
		const zeta = num(raw, "zeta", { min: 0, max: 20 });
		const wn = num(raw, "wn", { min: 0, open: true });
		G = normalizeTF([wn * wn], [1, 2 * zeta * wn, 0]);
		secondOrder = { zeta, wn };
	}

	let H: TransferPoly = { num: [1], den: [1] };
	let unityFeedback = true;
	if (raw.H !== undefined && raw.H !== null) {
		if (typeof raw.H === "number" || (typeof raw.H === "string" && raw.H.trim() !== "" && Number.isFinite(Number(raw.H)))) {
			const hVal = Number(raw.H);
			if (!Number.isFinite(hVal) || Math.abs(hVal) <= ZERO_TOL) {
				throw new SpecError(`"H" must be a non-zero finite number or a {"num","den"} object.`);
			}
			H = { num: [hVal], den: [1] };
			unityFeedback = Math.abs(hVal - 1) <= ZERO_TOL;
		} else if (isObj(raw.H)) {
			const hNum = parsePolyField(raw.H, "num", "H.num");
			const hDen = parsePolyField(raw.H, "den", "H.den");
			H = normalizeTF(hNum, hDen);
			unityFeedback = H.num.length === 1 && H.den.length === 1 && Math.abs(H.num[0]! - H.den[0]!) <= ZERO_TOL;
		} else {
			throw new SpecError(`"H" must be a non-zero number or an object with "num" and "den" arrays.`);
		}
	}

	const numL = polyMul(G.num, H.num);
	const denL = polyMul(G.den, H.den);
	if (polyDeg(denL) > MAX_POLY_DEGREE || polyDeg(numL) > MAX_POLY_DEGREE) {
		throw new SpecError(`Combined loop transfer function G(s)H(s) exceeds the maximum degree of ${MAX_POLY_DEGREE}.`);
	}

	const numCl = polyScale(polyMul(G.num, H.den), K);
	const denCl = polyAdd(denL, polyScale(numL, K));
	if (isZeroPoly(denCl)) {
		throw new SpecError(`Closed-loop characteristic polynomial 1 + K·G(s)H(s) vanishes identically at K = ${K}.`);
	}

	if (plot === "nyquist" || plot === "step" || plot === "impulse" || plot === "ramp") {
		if (polyDeg(G.num) > polyDeg(G.den) || polyDeg(H.num) > polyDeg(H.den) || polyDeg(numL) > polyDeg(denL) || polyDeg(numCl) > polyDeg(denCl)) {
			throw new SpecError(`Transfer function is improper (more zeros than poles) and cannot be used for a "${plot}" plot.`);
		}
	}

	const spec: ControlSpec = { kind: "control", G, H, unityFeedback, K, plot, delay };
	if (t_max !== undefined) spec.t_max = t_max;
	if (secondOrder !== undefined) spec.secondOrder = secondOrder;
	return spec;
}

// ─── Exact algebraic jw-axis crossings & Routh stability range ───

interface JwCrossing {
	K: number;
	w: number;
}

interface StabilityInterval {
	lo: number;
	hi: number; // may be Infinity
}

interface BreakawayPt {
	s: Complex;
	K: number;
}

interface AngleInfo {
	pt: Complex;
	angleDeg: number;
}

interface FreqSample {
	w: number;
	re: number;
	im: number;
	magDb: number;
	phaseDeg: number;
}

interface MarginResult {
	samples: FreqSample[];
	wLo: number;
	wHi: number;
	wgc?: number;
	PM?: number;
	gAtWgc?: Complex;
	wpc?: number;
	GM_db?: number;
	gAtWpc?: Complex;
	nEnc: number;
	nOpenRhp: number;
	onMinusOne: boolean;
}

interface TimeResult {
	ts: number[];
	ys: number[];
	tPlot: number;
	y_ss?: number;
	ess?: number;
	OS?: number;
	tr?: number;
	tp?: number;
	ts2?: number;
	y_peak?: number;
	sysType: number;
	Kp: number;
	Kv: number;
	Ka: number;
	essStep: number;
	essRamp: number;
	essParab: number;
	stable: boolean;
	impulseDelta: number;
}

interface AuxInfo {
	zeroRowIndices: number[];
	auxPoly?: number[];
	auxDeg?: number;
}

interface ControlAnalysis {
	numL: number[];
	denL: number[];
	numCl: number[];
	denCl: number[];
	olPoles: Complex[];
	olZeros: Complex[];
	clPoles: Complex[];
	routhRes: RouthResult;
	auxInfo: AuxInfo;
	crossings: JwCrossing[];
	stabilityIntervals: StabilityInterval[];
	asymptotes?: { sigma: number; angles: number[] };
	breakaways: BreakawayPt[];
	departures: AngleInfo[];
	arrivals: AngleInfo[];
	branches: Complex[][];
	margins?: MarginResult;
	time?: TimeResult;
}

/**
 * Find all exact (K > 0, w > 0) where D_L(jw) + K N_L(jw) = 0, via the real-imaginary
 * resultant E(u) = R_D(u) I_N(u) - R_N(u) I_D(u) in u = w^2.
 */
function findExactJwCrossings(numL: readonly number[], denL: readonly number[]): JwCrossing[] {
	const { even: rD, odd: iD } = splitEvenOdd(denL);
	const { even: rN, odd: iN } = splitEvenOdd(numL);
	const E = polySub(polyMul(rD, iN), polyMul(rN, iD));
	if (isZeroPoly(E) || polyDeg(E) === 0) return [];

	const uRoots = roots(E);
	const found: JwCrossing[] = [];
	for (const u of uRoots) {
		if (Math.abs(u.im) > REAL_IMAG_TOL * Math.max(1, Math.abs(u.re))) continue;
		if (u.re <= ZERO_TOL) continue;
		const w = Math.sqrt(u.re);
		const vdR = evalRealPoly(rD, u.re);
		const vdI = evalRealPoly(iD, u.re);
		const vnR = evalRealPoly(rN, u.re);
		const vnI = evalRealPoly(iN, u.re);
		const denom = Math.max(Math.abs(vnR), Math.abs(vnI));
		if (denom <= ZERO_TOL) continue;
		const K = Math.abs(vnR) >= Math.abs(vnI) ? -vdR / vnR : -vdI / vnI;
		if (!Number.isFinite(K) || K <= ZERO_TOL) continue;
		const scaleRef = Math.abs(vdR) + Math.abs(vdI) + Math.abs(K) * (Math.abs(vnR) + Math.abs(vnI)) + 1;
		const res = Math.abs(vdR + K * vnR) + Math.abs(vdI + K * vnI);
		if (res > CROSSING_RES_TOL * scaleRef) continue;
		if (!found.some((c) => Math.abs(c.K - K) < 1e-4 * Math.max(1, K) && Math.abs(c.w - w) < 1e-4 * Math.max(1, w))) {
			found.push({ K, w });
		}
	}
	found.sort((a, b) => a.K - b.K || a.w - b.w);
	return found;
}

/** Exact open intervals in [0, +infty) where D_L(s) + K N_L(s) has all roots strictly in the LHP. */
function findStabilityIntervals(numL: readonly number[], denL: readonly number[], crossings: readonly JwCrossing[]): StabilityInterval[] {
	const crits = new Set<number>([0]);
	for (const c of crossings) if (c.K > ZERO_TOL) crits.add(c.K);
	// Constant term crossing (root at s = 0): D_L(0) + K N_L(0) = 0
	const d0 = denL[denL.length - 1]!;
	const n0 = numL[numL.length - 1]!;
	if (Math.abs(n0) > ZERO_TOL) {
		const k0 = -d0 / n0;
		if (Number.isFinite(k0) && k0 > ZERO_TOL) crits.add(k0);
	}
	// Leading-term cancellation if deg(numL) == deg(denL)
	if (polyDeg(numL) === polyDeg(denL) && Math.abs(numL[0]!) > ZERO_TOL) {
		const kLead = -denL[0]! / numL[0]!;
		if (Number.isFinite(kLead) && kLead > ZERO_TOL) crits.add(kLead);
	}

	const sorted = [...crits].sort((a, b) => a - b);
	const merged: number[] = [];
	for (const v of sorted) {
		if (!merged.length || v - merged[merged.length - 1]! > 1e-7 * Math.max(1, v)) merged.push(v);
	}

	const isStrictlyStableAt = (kTest: number): boolean => {
		const p = polyAdd(denL, polyScale(numL, kTest));
		if (isZeroPoly(p)) return false;
		if (polyDeg(p) === 0) return true;
		const r = routh(p);
		if (r.nRhp > 0 || r.nJw > 0) return false;
		// Cross-check with roots to guard against epsilon sensitivity near jw axis
		const rs = roots(p);
		return rs.every((z) => z.re < -1e-7 * Math.max(1, cAbs(z)));
	};

	const rawIntervals: StabilityInterval[] = [];
	for (let i = 0; i < merged.length; i++) {
		const lo = merged[i]!;
		const hi = i + 1 < merged.length ? merged[i + 1]! : Infinity;
		const mid = Number.isFinite(hi) ? (lo + hi) / 2 : lo > 0 ? lo * 2 + 1 : 1;
		if (isStrictlyStableAt(mid)) {
			const prev = rawIntervals[rawIntervals.length - 1];
			if (prev && Math.abs(prev.hi - lo) <= 1e-7) {
				prev.hi = hi;
			} else {
				rawIntervals.push({ lo, hi });
			}
		}
	}
	return rawIntervals;
}

/** Detect zero-row indices and the first auxiliary polynomial A(s) in a Routh array. */
function detectAuxInfo(poly: readonly number[], res: RouthResult): AuxInfo {
	if (res.special !== "zero-row") return { zeroRowIndices: [] };
	const coeffs = stripLeading(poly);
	const n = coeffs.length - 1;
	const zeroRowIndices: number[] = [];

	// Check row 1 directly from odd coefficients
	let row1AllZero = true;
	let maxCoeff = 0;
	for (const c of coeffs) maxCoeff = Math.max(maxCoeff, Math.abs(c));
	for (let j = 1; j < coeffs.length; j += 2) {
		if (Math.abs(coeffs[j]!) > 1e-12 * maxCoeff) {
			row1AllZero = false;
			break;
		}
	}
	if (row1AllZero) zeroRowIndices.push(1);

	for (let r = 2; r < res.rows.length; r++) {
		const prev2 = res.rows[r - 2]!;
		const prev1 = res.rows[r - 1]!;
		const pivot = prev1[0]!;
		if (Math.abs(pivot) <= ZERO_TOL) continue;
		const ratio = prev2[0]! / pivot;
		const len = Math.floor((n - r) / 2) + 1;
		let allZero = true;
		for (let j = 0; j < len; j++) {
			const a = prev2[j + 1] ?? 0;
			const b = prev1[j + 1] ?? 0;
			const t2 = ratio * b;
			const scaleRef = Math.abs(a) + Math.abs(t2);
			if (Math.abs(a - t2) > 1e-11 * Math.max(scaleRef, 1e-12)) {
				allZero = false;
				break;
			}
		}
		if (allZero) zeroRowIndices.push(r);
	}

	if (zeroRowIndices.length === 0) return { zeroRowIndices };
	const firstZero = zeroRowIndices[0]!;
	const prev = res.rows[firstZero - 1]!;
	const auxDeg = n - (firstZero - 1);
	const auxPoly = new Array<number>(auxDeg + 1).fill(0);
	for (let j = 0; j < prev.length; j++) {
		if (2 * j <= auxDeg) auxPoly[2 * j] = prev[j]!;
	}
	return { zeroRowIndices, auxPoly, auxDeg };
}

/** Find breakaway / break-in points from N*D' - N'*D = 0 kept if on the K > 0 locus. */
function findBreakaways(numL: readonly number[], denL: readonly number[]): BreakawayPt[] {
	const dD = polyDeriv(denL);
	const dN = polyDeriv(numL);
	const B = polySub(polyMul(numL, dD), polyMul(dN, denL));
	if (isZeroPoly(B) || polyDeg(B) === 0) return [];

	const cand = roots(B);
	const out: BreakawayPt[] = [];
	const seen = (pt: Complex) => out.some((b) => Math.hypot(b.s.re - pt.re, b.s.im - pt.im) < 1e-3);

	for (const z of cand) {
		const nz = polyEval(numL, z);
		const dz = polyEval(denL, z);
		if (cAbs(nz) <= ZERO_TOL) continue;
		const q = cDiv({ re: -dz.re, im: -dz.im }, nz);
		if (!Number.isFinite(q.re) || !Number.isFinite(q.im)) continue;
		if (Math.abs(q.im) > BREAKAWAY_K_TOL * Math.max(1, Math.abs(q.re))) continue;
		if (q.re < -1e-7) continue;
		// Keep K > 0 points, or K = 0 repeated real pole breakaways
		const kVal = Math.max(0, q.re);
		const snapped: Complex = {
			re: cleanZero(z.re),
			im: Math.abs(z.im) <= REAL_IMAG_TOL * Math.max(1, Math.abs(z.re)) ? 0 : z.im,
		};
		if (!seen(snapped)) out.push({ s: snapped, K: kVal });
	}
	// Prefer K > 0 real breakaways first, then smallest K
	out.sort((a, b) => {
		const aPos = a.K > 1e-7 ? 0 : 1;
		const bPos = b.K > 1e-7 ? 0 : 1;
		if (aPos !== bPos) return aPos - bPos;
		const aReal = a.s.im === 0 ? 0 : 1;
		const bReal = b.s.im === 0 ? 0 : 1;
		if (aReal !== bReal) return aReal - bReal;
		return a.K - b.K;
	});
	return out;
}

/** Cluster near-coincident complex roots (e.g. repeated poles or zeros). */
function clusterRoots(rs: readonly Complex[]): { pt: Complex; mult: number }[] {
	const groups: { sumRe: number; sumIm: number; mult: number }[] = [];
	for (const r of rs) {
		let hit = false;
		for (const g of groups) {
			const cx = g.sumRe / g.mult;
			const cy = g.sumIm / g.mult;
			if (Math.hypot(r.re - cx, r.im - cy) <= ROOT_CLUSTER_TOL * Math.max(1, Math.hypot(cx, cy))) {
				g.sumRe += r.re;
				g.sumIm += r.im;
				g.mult++;
				hit = true;
				break;
			}
		}
		if (!hit) groups.push({ sumRe: r.re, sumIm: r.im, mult: 1 });
	}
	return groups.map((g) => ({
		pt: {
			re: cleanZero(g.sumRe / g.mult),
			im: Math.abs(g.sumIm / g.mult) <= REAL_IMAG_TOL ? 0 : g.sumIm / g.mult,
		},
		mult: g.mult,
	}));
}

/** Departure angles from complex OL poles (Im > 0) and arrival angles at complex OL zeros (Im > 0). */
function computeDepartureArrival(
	olPoles: readonly Complex[],
	olZeros: readonly Complex[],
	positiveGain: boolean,
): { departures: AngleInfo[]; arrivals: AngleInfo[] } {
	const base = positiveGain ? 180 : 0;
	const pGroups = clusterRoots(olPoles);
	const zGroups = clusterRoots(olZeros);
	const departures: AngleInfo[] = [];
	const arrivals: AngleInfo[] = [];

	for (const pg of pGroups) {
		if (pg.pt.im <= REAL_IMAG_TOL) continue;
		let sumZ = 0;
		for (const z of olZeros) sumZ += deg(Math.atan2(pg.pt.im - z.im, pg.pt.re - z.re));
		let sumP = 0;
		for (const p of olPoles) {
			if (Math.hypot(pg.pt.re - p.re, pg.pt.im - p.im) <= ROOT_CLUSTER_TOL * Math.max(1, cAbs(pg.pt))) continue;
			sumP += deg(Math.atan2(pg.pt.im - p.im, pg.pt.re - p.re));
		}
		departures.push({ pt: pg.pt, angleDeg: wrap180((base + sumZ - sumP) / pg.mult) });
	}

	for (const zg of zGroups) {
		if (zg.pt.im <= REAL_IMAG_TOL) continue;
		let sumZ = 0;
		for (const z of olZeros) {
			if (Math.hypot(zg.pt.re - z.re, zg.pt.im - z.im) <= ROOT_CLUSTER_TOL * Math.max(1, cAbs(zg.pt))) continue;
			sumZ += deg(Math.atan2(zg.pt.im - z.im, zg.pt.re - z.re));
		}
		let sumP = 0;
		for (const p of olPoles) sumP += deg(Math.atan2(zg.pt.im - p.im, zg.pt.re - p.re));
		arrivals.push({ pt: zg.pt, angleDeg: wrap180((base - sumZ + sumP) / zg.mult) });
	}
	return { departures, arrivals };
}

/** Match new root vector to previous step using sorted greedy + 2-opt swap minimization (n <= 10). */
function matchRoots(prev: readonly Complex[], next: readonly Complex[]): Complex[] {
	const n = prev.length;
	if (next.length !== n) return [...next];
	// Initial greedy assignment by shortest pair distance
	const pairs: { i: number; j: number; d: number }[] = [];
	for (let i = 0; i < n; i++) {
		for (let j = 0; j < n; j++) {
			pairs.push({ i, j, d: Math.hypot(prev[i]!.re - next[j]!.re, prev[i]!.im - next[j]!.im) });
		}
	}
	pairs.sort((a, b) => a.d - b.d);
	const perm = new Array<number>(n).fill(-1);
	const usedJ = new Array<boolean>(n).fill(false);
	for (const p of pairs) {
		if (perm[p.i] === -1 && !usedJ[p.j]) {
			perm[p.i] = p.j;
			usedJ[p.j] = true;
		}
	}
	// 2-opt refinement (bounded)
	const dist = (i: number, j: number) => Math.hypot(prev[i]!.re - next[j]!.re, prev[i]!.im - next[j]!.im);
	for (let pass = 0; pass < 4; pass++) {
		let improved = false;
		for (let a = 0; a < n; a++) {
			for (let b = a + 1; b < n; b++) {
				const ja = perm[a]!;
				const jb = perm[b]!;
				if (dist(a, jb) + dist(b, ja) + 1e-12 < dist(a, ja) + dist(b, jb)) {
					perm[a] = jb;
					perm[b] = ja;
					improved = true;
				}
			}
		}
		if (!improved) break;
	}
	return perm.map((j) => next[j]!);
}

/** Trace root locus branches by sweeping K on a refined log grid and matching roots continuously. */
function traceRootLocus(
	numL: readonly number[],
	denL: readonly number[],
	olPoles: readonly Complex[],
	curK: number,
	breakaways: readonly BreakawayPt[],
	crossings: readonly JwCrossing[],
): Complex[][] {
	const nBranches = Math.max(polyDeg(denL), polyDeg(numL));
	if (nBranches === 0) return [];

	const ks: number[] = [];
	const keyKs = [curK, ...breakaways.map((b) => b.K), ...crossings.map((c) => c.K)].filter((k) => k > 1e-6);
	const kRef = keyKs.length ? Math.sqrt(Math.min(...keyKs) * Math.max(...keyKs)) : 1;
	const kMinLog = Math.log10(Math.min(kRef * 1e-4, curK * 1e-3, 1e-3));
	const kMaxLog = Math.log10(Math.max(kRef * 1e4, curK * 1e2, ...keyKs.map((k) => k * 30), 1e3));

	for (let i = 0; i <= RL_GRID_SAMPLES; i++) {
		ks.push(10 ** (kMinLog + ((kMaxLog - kMinLog) * i) / RL_GRID_SAMPLES));
	}
	// Refine around breakaways, jw crossings, and current K
	const deltas = [-0.2, -0.08, -0.03, -0.01, -0.002, 0, 0.002, 0.01, 0.03, 0.08, 0.2];
	for (const kb of [...breakaways.map((b) => b.K), ...crossings.map((c) => c.K)]) {
		if (kb <= 1e-8) continue;
		for (const d of deltas) {
			const val = kb * (1 + d);
			if (val > 0) ks.push(val);
		}
	}
	ks.push(curK);
	ks.sort((a, b) => a - b);

	const uniqueKs: number[] = [];
	for (const k of ks) {
		if (!uniqueKs.length || k > uniqueKs[uniqueKs.length - 1]! * (1 + 1e-6)) uniqueKs.push(k);
	}

	const branches: Complex[][] = Array.from({ length: nBranches }, () => []);
	let prev: Complex[] | undefined;

	if (olPoles.length === nBranches) {
		prev = [...olPoles];
		for (let i = 0; i < nBranches; i++) branches[i]!.push(prev[i]!);
	}

	for (const k of uniqueKs) {
		const p = polyAdd(denL, polyScale(numL, k));
		if (polyDeg(p) !== nBranches) continue;
		const rs = roots(p);
		if (rs.length !== nBranches) continue;
		const ordered = prev ? matchRoots(prev, rs) : rs;
		for (let i = 0; i < nBranches; i++) branches[i]!.push(ordered[i]!);
		prev = ordered;
	}
	return branches;
}

// ─── Frequency response: Nyquist, Bode, margins, winding number ───

function chooseFreqBounds(olPoles: readonly Complex[], olZeros: readonly Complex[], delay: number): { wLo: number; wHi: number } {
	const mags: number[] = [];
	for (const z of [...olPoles, ...olZeros]) {
		const m = cAbs(z);
		if (m > 1e-5) mags.push(m);
	}
	let loExp = mags.length ? Math.floor(Math.log10(Math.min(...mags))) - 2 : -2;
	let hiExp = mags.length ? Math.ceil(Math.log10(Math.max(...mags))) + 2 : 2;
	if (delay > 0) {
		hiExp = Math.max(hiExp, Math.ceil(Math.log10(25 / delay)));
	}
	loExp = Math.max(-4, Math.min(loExp, -1));
	hiExp = Math.min(6, Math.max(hiExp, loExp + 4));
	return { wLo: 10 ** loExp, wHi: 10 ** hiExp };
}

/** Low-frequency asymptotic unwrapped phase of L(j*w) as w -> 0+. */
function lowFreqPhaseDeg(numL: readonly number[], denL: readonly number[], K: number, w0: number, delay: number): number {
	const z0 = originMultiplicity(numL);
	const p0 = originMultiplicity(denL);
	const cNum = numL[numL.length - 1 - z0]!;
	const cDen = denL[denL.length - 1 - p0]!;
	const sign = (K * cNum) / cDen >= 0 ? 1 : -1;
	const base = (sign > 0 ? 0 : -180) + (z0 - p0) * 90 - deg(w0 * delay);
	const val = evalLoopJw(numL, denL, K, w0, delay);
	if (!Number.isFinite(val.re) || !Number.isFinite(val.im)) return base;
	const raw = deg(Math.atan2(val.im, val.re));
	return base + wrap180(raw - base);
}

function bisectLogW(f: (w: number) => number, l0: number, l1: number, f0: number): number {
	let a = l0;
	let b = l1;
	let fa = f0;
	for (let i = 0; i < BISECT_ITERS; i++) {
		const m = (a + b) / 2;
		const fm = f(10 ** m);
		if (!Number.isFinite(fm)) break;
		if (Math.abs(fm) <= ZERO_TOL) return 10 ** m;
		if ((fa < 0 && fm < 0) || (fa > 0 && fm > 0)) {
			a = m;
			fa = fm;
		} else {
			b = m;
		}
	}
	return 10 ** ((a + b) / 2);
}

function solveFrequency(
	numL: readonly number[],
	denL: readonly number[],
	K: number,
	delay: number,
	olPoles: readonly Complex[],
	olZeros: readonly Complex[],
	clRhp: number,
	clJw: number,
	sampleCount: number,
): MarginResult {
	const { wLo, wHi } = chooseFreqBounds(olPoles, olZeros, delay);
	const l0 = Math.log10(wLo);
	const l1 = Math.log10(wHi);
	const samples: FreqSample[] = [];
	let prevPhase = lowFreqPhaseDeg(numL, denL, K, wLo, delay);

	for (let i = 0; i <= sampleCount; i++) {
		const w = 10 ** (l0 + ((l1 - l0) * i) / sampleCount);
		const z = evalLoopJw(numL, denL, K, w, delay);
		const mag = cAbs(z);
		const magDb = mag > 1e-30 ? 20 * Math.log10(mag) : -600;
		const rawDeg = Number.isFinite(z.re) && Number.isFinite(z.im) ? deg(Math.atan2(z.im, z.re)) : prevPhase;
		const phaseDeg = i === 0 ? prevPhase : prevPhase + wrap180(rawDeg - prevPhase);
		prevPhase = phaseDeg;
		samples.push({ w, re: z.re, im: z.im, magDb, phaseDeg });
	}

	// Gain crossover (|L(jw)| = 1) -> Phase margin
	let wgc: number | undefined;
	let PM: number | undefined;
	let gAtWgc: Complex | undefined;
	const logMag = (w: number) => Math.log(Math.max(1e-30, cAbs(evalLoopJw(numL, denL, K, w, delay))));

	for (let i = 0; i < samples.length - 1; i++) {
		const a = samples[i]!;
		const b = samples[i + 1]!;
		const la = Math.log(Math.max(1e-30, Math.hypot(a.re, a.im)));
		const lb = Math.log(Math.max(1e-30, Math.hypot(b.re, b.im)));
		if (!Number.isFinite(la) || !Number.isFinite(lb)) continue;
		if ((la > 0 && lb <= 0) || (la < 0 && lb >= 0)) {
			const wc = bisectLogW(logMag, Math.log10(a.w), Math.log10(b.w), la);
			const zc = evalLoopJw(numL, denL, K, wc, delay);
			const ph = deg(Math.atan2(zc.im, zc.re));
			const pmCand = wrap180(180 + ph);
			// Several crossovers: the margin nearest zero, as MATLAB's margin() does.
			if (PM === undefined || Math.abs(pmCand) < Math.abs(PM)) {
				wgc = wc;
				PM = pmCand;
				gAtWgc = zc;
			}
		}
	}

	// Phase crossover (Im(L(jw)) = 0 and Re(L(jw)) < 0) -> Gain margin
	interface PcCand {
		w: number;
		z: Complex;
		gmDb: number;
	}
	const pcCands: PcCand[] = [];
	const pushPc = (wc: number) => {
		if (!Number.isFinite(wc) || wc <= ZERO_TOL) return;
		const z = evalLoopJw(numL, denL, K, wc, delay);
		if (!Number.isFinite(z.re) || !Number.isFinite(z.im) || z.re >= -1e-12) return;
		const mag = Math.abs(z.re);
		if (mag <= 1e-30) return;
		const gmDb = -20 * Math.log10(mag);
		if (!pcCands.some((c) => Math.abs(c.w - wc) < 1e-4 * Math.max(1, wc))) {
			pcCands.push({ w: wc, z: { re: z.re, im: 0 }, gmDb });
		}
	};

	if (delay === 0) {
		// Exact algebraic phase crossovers via E(u) = 0
		const { even: rD, odd: iD } = splitEvenOdd(denL);
		const { even: rN, odd: iN } = splitEvenOdd(numL);
		const E = polySub(polyMul(rD, iN), polyMul(rN, iD));
		if (!isZeroPoly(E) && polyDeg(E) > 0) {
			for (const u of roots(E)) {
				if (Math.abs(u.im) <= REAL_IMAG_TOL * Math.max(1, Math.abs(u.re)) && u.re > ZERO_TOL) {
					pushPc(Math.sqrt(u.re));
				}
			}
		}
	}

	// Also scan grid for Im(L(jw)) sign changes on negative real axis (essential for delay > 0)
	const imFn = (w: number) => evalLoopJw(numL, denL, K, w, delay).im;
	for (let i = 0; i < samples.length - 1; i++) {
		const a = samples[i]!;
		const b = samples[i + 1]!;
		if (!Number.isFinite(a.im) || !Number.isFinite(b.im)) continue;
		if (a.re >= 0 && b.re >= 0) continue;
		if (Math.abs(a.im) <= 1e-12 && a.re < 0) pushPc(a.w);
		else if ((a.im > 0 && b.im < 0) || (a.im < 0 && b.im > 0)) {
			const wc = bisectLogW(imFn, Math.log10(a.w), Math.log10(b.w), a.im);
			pushPc(wc);
		}
	}

	let wpc: number | undefined;
	let GM_db: number | undefined;
	let gAtWpc: Complex | undefined;
	if (pcCands.length > 0) {
		// The margin nearest 0 dB; a conditionally stable loop also has negative ones further away.
		pcCands.sort((a, b) => Math.abs(a.gmDb) - Math.abs(b.gmDb));
		wpc = pcCands[0]!.w;
		GM_db = pcCands[0]!.gmDb;
		gAtWpc = pcCands[0]!.z;
	}

	// Open-loop RHP poles P
	const nOpenRhp = olPoles.filter((p) => p.re > JW_REAL_TOL * Math.max(1, cAbs(p))).length;

	// Check whether Nyquist curve passes directly through (-1, 0)
	let onMinusOne = delay === 0 && clJw > 0 && pcCands.some((c) => Math.abs(c.z.re + 1) < 1e-4);
	if (!onMinusOne) {
		for (const pt of samples) {
			if (Math.hypot(pt.re + 1, pt.im) < 1e-4) {
				onMinusOne = true;
				break;
			}
		}
	}

	// Clockwise encirclements of (-1, 0): N_enc = Z - P for delay = 0; direct winding number for delay > 0
	let nEnc: number;
	if (delay === 0 && !onMinusOne) {
		nEnc = clRhp - nOpenRhp;
	} else {
		// Direct winding number of L(jw) + 1 over w: wLo -> wHi, doubled for negative w, plus origin indentation
		let dThetaPos = 0;
		for (let i = 0; i < samples.length - 1; i++) {
			const a = samples[i]!;
			const b = samples[i + 1]!;
			const ax = a.re + 1;
			const ay = a.im;
			const bx = b.re + 1;
			const by = b.im;
			if (Math.hypot(ax, ay) < 1e-10 || Math.hypot(bx, by) < 1e-10) continue;
			const cross = ax * by - ay * bx;
			const dot = ax * bx + ay * by;
			dThetaPos += Math.atan2(cross, dot);
		}
		// Mirror (-w) contributes identical CCW angle change as positive w
		let totalCcw = 2 * dThetaPos;
		// Close at low frequency: indentation around origin poles, or direct link (-wLo -> +wLo) when no origin poles
		const p0 = originMultiplicity(denL) - originMultiplicity(numL);
		const first = samples[0]!;
		const last = samples[samples.length - 1]!;
		if (p0 > 0) {
			totalCcw -= p0 * Math.PI;
		} else if (Number.isFinite(first.re) && Number.isFinite(first.im)) {
			// Segment from conj(first) = (first.re, -first.im) to first = (first.re, first.im) relative to (-1, 0)
			const ax = first.re + 1;
			const ay = -first.im;
			const bx = first.re + 1;
			const by = first.im;
			if (Math.hypot(ax, ay) > 1e-10) {
				totalCcw += Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
			}
		}
		// Close at high frequency: segment from last (+wHi) to conj(last) (-wHi) relative to (-1, 0)
		if (Number.isFinite(last.re) && Number.isFinite(last.im)) {
			const ax = last.re + 1;
			const ay = last.im;
			const bx = last.re + 1;
			const by = -last.im;
			if (Math.hypot(ax, ay) > 1e-10) {
				totalCcw += Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
			}
		}
		nEnc = -Math.round(totalCcw / (2 * Math.PI));
		if (Object.is(nEnc, -0)) nEnc = 0;
	}

	return { samples, wLo, wHi, wgc, PM, gAtWgc, wpc, GM_db, gAtWpc, nEnc, nOpenRhp, onMinusOne };
}

// ─── Time-domain simulation (controllable canonical form: RK4 + companion trapezoidal fallback) ───

function chooseTimeHorizon(clPoles: readonly Complex[], stable: boolean, nJw: number): number {
	let wMax = 0;
	let sigmaMin = Infinity;
	let sigmaMaxPos = 0;
	let wOsc = 0;
	for (const p of clPoles) {
		const m = cAbs(p);
		if (m > wMax) wMax = m;
		if (p.re < -JW_REAL_TOL && -p.re < sigmaMin) sigmaMin = -p.re;
		if (p.re > JW_REAL_TOL && p.re > sigmaMaxPos) sigmaMaxPos = p.re;
		if (Math.abs(p.im) > wOsc) wOsc = Math.abs(p.im);
	}
	if (clPoles.length === 0) return 5;
	let rawT: number;
	if (stable && Number.isFinite(sigmaMin)) {
		rawT = Math.max(6 / sigmaMin, wOsc > 1e-4 ? (3 * Math.PI) / wOsc : 0);
		rawT = Math.min(rawT, 20 / sigmaMin);
	} else if (!stable && sigmaMaxPos > JW_REAL_TOL) {
		rawT = Math.min(5 / sigmaMaxPos, 10 / Math.max(wMax, 0.1));
	} else if (nJw > 0 && wOsc > 1e-4) {
		rawT = (6 * Math.PI) / wOsc;
	} else {
		rawT = 10;
	}
	if (!Number.isFinite(rawT) || rawT <= 1e-6) rawT = 10;
	// Round up nicely so x-axis ends cleanly
	const step = niceStep(rawT, 5);
	return Math.max(step, Math.ceil(rawT / step) * step);
}

/**
 * Simulate proper closed-loop T(s) = numCl(s) / denCl(s) for step, impulse, or ramp
 * in controllable canonical state space (RK4, with A-stable companion-matrix trapezoidal fallback
 * for extreme stiffness).
 */
function simulateStateSpace(
	numCl: readonly number[],
	denCl: readonly number[],
	mode: "step" | "impulse" | "ramp",
	tEnd: number,
	wMax: number,
): { ts: number[]; ys: number[]; b0: number } {
	const d = stripLeading(denCl);
	const n = d.length - 1;
	const lead = d[0]!;
	const a = new Array<number>(n + 1);
	for (let i = 0; i <= n; i++) a[i] = d[i]! / lead;

	const b = new Array<number>(n + 1).fill(0);
	const nStrip = stripLeading(numCl);
	const off = n + 1 - nStrip.length;
	for (let i = 0; i < nStrip.length; i++) {
		if (off + i >= 0) b[off + i] = nStrip[i]! / lead;
	}
	const b0 = b[0]!;
	const bt = new Array<number>(n); // bt[i] multiplies state x[i], where x[i] = z^(i)
	for (let i = 0; i < n; i++) {
		bt[i] = b[n - i]! - b0 * a[n - i]!;
	}

	const uFn = (t: number): number => (mode === "step" ? 1 : mode === "ramp" ? t : 0);

	// Static gain (n = 0)
	if (n === 0) {
		const N = 200;
		const ts: number[] = [];
		const ys: number[] = [];
		for (let k = 0; k <= N; k++) {
			const t = (tEnd * k) / N;
			ts.push(t);
			ys.push(mode === "impulse" ? 0 : b0 * uFn(t));
		}
		return { ts, ys, b0 };
	}

	const outOf = (x: readonly number[], t: number): number => {
		let y = mode === "impulse" ? 0 : b0 * uFn(t);
		for (let i = 0; i < n; i++) y += bt[i]! * x[i]!;
		return y;
	};

	const x = new Array<number>(n).fill(0);
	if (mode === "impulse") x[n - 1] = 1; // x(0+) = B = [0, ..., 0, 1]^T

	const neededSteps = Math.max(600, Math.ceil((tEnd * Math.max(wMax, 1e-6)) / 0.15));
	const useImplicit = neededSteps > MAX_RK4_STEPS;
	const totalSteps = useImplicit ? IMPLICIT_STEPS : neededSteps;
	const h = tEnd / totalSteps;
	const stride = Math.max(1, Math.floor(totalSteps / 900));

	const ts: number[] = [0];
	const ys: number[] = [outOf(x, 0)];

	const deriv = (state: readonly number[], t: number, out: number[]) => {
		for (let i = 0; i < n - 1; i++) out[i] = state[i + 1]!;
		let acc = uFn(t);
		for (let i = 0; i < n; i++) acc -= a[n - i]! * state[i]!;
		out[n - 1] = acc;
	};

	if (!useImplicit) {
		const k1 = new Array<number>(n).fill(0);
		const k2 = new Array<number>(n).fill(0);
		const k3 = new Array<number>(n).fill(0);
		const k4 = new Array<number>(n).fill(0);
		const tmp = new Array<number>(n).fill(0);
		for (let step = 1; step <= totalSteps; step++) {
			const t = (step - 1) * h;
			deriv(x, t, k1);
			for (let i = 0; i < n; i++) tmp[i] = x[i]! + 0.5 * h * k1[i]!;
			deriv(tmp, t + 0.5 * h, k2);
			for (let i = 0; i < n; i++) tmp[i] = x[i]! + 0.5 * h * k2[i]!;
			deriv(tmp, t + 0.5 * h, k3);
			for (let i = 0; i < n; i++) tmp[i] = x[i]! + h * k3[i]!;
			deriv(tmp, t + h, k4);

			let ok = true;
			for (let i = 0; i < n; i++) {
				x[i] = x[i]! + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
				if (!Number.isFinite(x[i]!) || Math.abs(x[i]!) > MAX_SIM_MAG) ok = false;
			}
			const tNext = step * h;
			const yNext = ok ? outOf(x, tNext) : NaN;
			if (!ok || !Number.isFinite(yNext) || Math.abs(yNext) > MAX_SIM_MAG) {
				ts.push(tNext);
				ys.push(NaN);
				break;
			}
			if (step % stride === 0 || step === totalSteps) {
				ts.push(tNext);
				ys.push(yNext);
			}
		}
	} else {
		// Companion-matrix Crank-Nicolson (A-stable for any LHP stiffness, O(n) per step!)
		const half = 0.5 * h;
		// Solving (I - half*A) x_next = r:
		// x_i - half * x_{i+1} = r_i => x_{i+1} = (x_i - r_i) / half => x_i = alpha_i * x_0 + beta_i
		const alpha = new Array<number>(n).fill(0);
		alpha[0] = 1;
		for (let i = 1; i < n; i++) alpha[i] = alpha[i - 1]! / half;
		let denom0 = alpha[n - 1]!;
		for (let i = 0; i < n; i++) denom0 += half * a[n - i]! * alpha[i]!;

		const r = new Array<number>(n).fill(0);
		const beta = new Array<number>(n).fill(0);
		const dx = new Array<number>(n).fill(0);

		for (let step = 1; step <= totalSteps; step++) {
			const t0 = (step - 1) * h;
			const t1 = step * h;
			deriv(x, t0, dx);
			for (let i = 0; i < n; i++) r[i] = x[i]! + half * dx[i]!;
			r[n - 1] = r[n - 1]! + half * uFn(t1);

			beta[0] = 0;
			for (let i = 1; i < n; i++) beta[i] = (beta[i - 1]! - r[i - 1]!) / half;
			let num0 = r[n - 1]! - beta[n - 1]!;
			for (let i = 0; i < n; i++) num0 -= half * a[n - i]! * beta[i]!;

			const x0Next = Math.abs(denom0) > ZERO_TOL ? num0 / denom0 : NaN;
			let ok = Number.isFinite(x0Next);
			for (let i = 0; i < n; i++) {
				x[i] = alpha[i]! * x0Next + beta[i]!;
				if (!Number.isFinite(x[i]!) || Math.abs(x[i]!) > MAX_SIM_MAG) ok = false;
			}
			const yNext = ok ? outOf(x, t1) : NaN;
			if (!ok || !Number.isFinite(yNext) || Math.abs(yNext) > MAX_SIM_MAG) {
				ts.push(t1);
				ys.push(NaN);
				break;
			}
			ts.push(t1);
			ys.push(yNext);
		}
	}
	return { ts, ys, b0 };
}

function solveTime(
	s: ControlSpec,
	numL: readonly number[],
	denL: readonly number[],
	numCl: readonly number[],
	denCl: readonly number[],
	clPoles: readonly Complex[],
	routhRes: RouthResult,
): TimeResult {
	const stable = routhRes.nRhp === 0 && routhRes.nJw === 0 && clPoles.every((p) => p.re < -1e-7 * Math.max(1, cAbs(p)));
	const wMax = clPoles.reduce((m, p) => Math.max(m, cAbs(p)), 1);
	const autoT = chooseTimeHorizon(clPoles, stable, routhRes.nJw);
	const tPlot = s.t_max ?? autoT;
	// Ensure metric simulation extends long enough for settling time even if user specified a short t_max
	const tSim = stable ? Math.max(tPlot, autoT) : tPlot;

	const mode = s.plot === "impulse" ? "impulse" : s.plot === "ramp" ? "ramp" : "step";
	const sim = simulateStateSpace(numCl, denCl, mode, tSim, wMax);

	// System type & error constants for unity-feedback type table
	const p0 = originMultiplicity(denL);
	const z0 = originMultiplicity(numL);
	const sysType = Math.max(0, p0 - z0);
	const gain0 = (s.K * numL[numL.length - 1 - z0]!) / denL[denL.length - 1 - p0]!;
	const Kp = sysType === 0 ? (z0 > p0 ? 0 : gain0) : Infinity;
	const Kv = sysType === 0 ? 0 : sysType === 1 ? gain0 : Infinity;
	const Ka = sysType < 2 ? 0 : sysType === 2 ? gain0 : Infinity;

	const essStep = !stable ? Infinity : Number.isFinite(Kp) ? 1 / (1 + Kp) : 0;
	const essRamp = !stable ? Infinity : Kv === 0 ? Infinity : Number.isFinite(Kv) ? 1 / Kv : 0;
	const essParab = !stable ? Infinity : Ka === 0 ? Infinity : Number.isFinite(Ka) ? 1 / Ka : 0;

	// Trim plotted arrays to [0, tPlot]
	const ts: number[] = [];
	const ys: number[] = [];
	for (let i = 0; i < sim.ts.length; i++) {
		if (sim.ts[i]! <= tPlot + 1e-9) {
			ts.push(sim.ts[i]!);
			ys.push(sim.ys[i]!);
		}
	}

	const res: TimeResult = {
		ts,
		ys,
		tPlot,
		sysType,
		Kp,
		Kv,
		Ka,
		essStep,
		essRamp,
		essParab,
		stable,
		impulseDelta: mode === "impulse" ? sim.b0 : 0,
	};

	if (mode === "step" && stable) {
		const d0 = denCl[denCl.length - 1]!;
		const n0 = numCl[numCl.length - 1]!;
		const y_ss = Math.abs(d0) > ZERO_TOL ? n0 / d0 : 0;
		res.y_ss = cleanZero(y_ss);
		res.ess = cleanZero(1 - y_ss);

		if (Math.abs(y_ss) > 1e-9) {
			const sign = y_ss >= 0 ? 1 : -1;
			const r = sim.ys.map((y) => (Number.isFinite(y) ? (y * sign) / Math.abs(y_ss) : NaN));

			// Peak & overshoot with quadratic refinement
			let maxIdx = 0;
			let maxR = -Infinity;
			for (let i = 0; i < r.length; i++) {
				if (Number.isFinite(r[i]!) && r[i]! > maxR) {
					maxR = r[i]!;
					maxIdx = i;
				}
			}
			let peakT = sim.ts[maxIdx]!;
			let peakR = maxR;
			if (maxIdx > 0 && maxIdx < r.length - 1) {
				const r0 = r[maxIdx - 1]!;
				const r1 = r[maxIdx]!;
				const r2 = r[maxIdx + 1]!;
				const denom = r0 - 2 * r1 + r2;
				if (Number.isFinite(denom) && denom < -1e-14) {
					const dt = sim.ts[maxIdx]! - sim.ts[maxIdx - 1]!;
					const delta = (0.5 * (r0 - r2)) / denom;
					if (Math.abs(delta) <= 1) {
						peakT = sim.ts[maxIdx]! + delta * dt;
						peakR = r1 - 0.25 * (r0 - r2) * delta;
					}
				}
			}
			const os = Math.max(0, (peakR - 1) * 100);
			res.OS = os < 1e-4 ? 0 : os;
			res.y_peak = peakR * y_ss;
			if (os >= 1e-3 && peakT > 1e-6) {
				res.tp = peakT;
			}

			// Rise time tr (10% to 90%)
			let t10: number | undefined;
			let t90: number | undefined;
			for (let i = 1; i < r.length; i++) {
				const a = r[i - 1]!;
				const b = r[i]!;
				if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
				if (t10 === undefined && a < 0.1 && b >= 0.1) {
					t10 = sim.ts[i - 1]! + ((0.1 - a) / (b - a)) * (sim.ts[i]! - sim.ts[i - 1]!);
				}
				if (t90 === undefined && a < 0.9 && b >= 0.9) {
					t90 = sim.ts[i - 1]! + ((0.9 - a) / (b - a)) * (sim.ts[i]! - sim.ts[i - 1]!);
					break;
				}
			}
			if (t10 !== undefined && t90 !== undefined && t90 > t10) {
				res.tr = t90 - t10;
			}

			// Settling time ts (2% band): last exit outside [1 - 0.02, 1 + 0.02]
			let lastOut = -1;
			for (let i = r.length - 1; i >= 0; i--) {
				if (Number.isFinite(r[i]!) && Math.abs(r[i]! - 1) > SETTLE_BAND) {
					lastOut = i;
					break;
				}
			}
			if (lastOut >= 0 && lastOut < r.length - 1) {
				const e0 = Math.abs(r[lastOut]! - 1) - SETTLE_BAND;
				const e1 = Math.abs(r[lastOut + 1]! - 1) - SETTLE_BAND;
				const frac = e0 !== e1 ? e0 / (e0 - e1) : 0.5;
				res.ts2 = sim.ts[lastOut]! + Math.max(0, Math.min(1, frac)) * (sim.ts[lastOut + 1]! - sim.ts[lastOut]!);
			}
		}
	} else if (mode === "impulse") {
		if (stable) res.y_ss = 0;
		let maxIdx = 0;
		let maxAbs = -1;
		for (let i = 0; i < sim.ys.length; i++) {
			const v = Math.abs(sim.ys[i]!);
			if (Number.isFinite(v) && v > maxAbs) {
				maxAbs = v;
				maxIdx = i;
			}
		}
		if (maxAbs > 1e-9) {
			res.y_peak = sim.ys[maxIdx]!;
			if (sim.ts[maxIdx]! > 1e-6) res.tp = sim.ts[maxIdx]!;
		}
	} else if (mode === "ramp" && stable) {
		if (s.unityFeedback && Number.isFinite(essRamp)) {
			res.ess = cleanZero(essRamp);
		}
	}

	return res;
}

// ─── Full analysis coordinator ───

function analyzeControl(s: ControlSpec): ControlAnalysis {
	const numL = polyMul(s.G.num, s.H.num);
	const denL = polyMul(s.G.den, s.H.den);
	const numCl = polyScale(polyMul(s.G.num, s.H.den), s.K);
	const denCl = polyAdd(denL, polyScale(numL, s.K));

	const olPoles = polyDeg(denL) > 0 ? roots(denL) : [];
	const olZeros = polyDeg(numL) > 0 ? roots(numL) : [];
	const clPolesRaw = polyDeg(denCl) > 0 ? roots(denCl) : [];
	// Dominant closed-loop poles first (largest real part, then positive imaginary part)
	const clPoles = [...clPolesRaw].sort((a, b) => b.re - a.re || b.im - a.im);

	const routhRes = routh(denCl);
	const auxInfo = detectAuxInfo(denCl, routhRes);
	const crossings = findExactJwCrossings(numL, denL);
	const stabilityIntervals = findStabilityIntervals(numL, denL, crossings);

	const n = polyDeg(denL);
	const m = polyDeg(numL);
	const positiveGain = numL[0]! / denL[0]! >= 0;

	let asymptotes: { sigma: number; angles: number[] } | undefined;
	if (n > m) {
		const r = n - m;
		const sumP = olPoles.reduce((acc, p) => acc + p.re, 0);
		const sumZ = olZeros.reduce((acc, z) => acc + z.re, 0);
		const sigma = cleanZero((sumP - sumZ) / r);
		const angles: number[] = [];
		for (let q = 0; q < r; q++) {
			const ang = positiveGain ? ((2 * q + 1) * 180) / r : (2 * q * 180) / r;
			angles.push(wrap180(ang));
		}
		asymptotes = { sigma, angles };
	}

	const breakaways = s.plot === "rootlocus" ? findBreakaways(numL, denL) : [];
	const { departures, arrivals } =
		s.plot === "rootlocus" ? computeDepartureArrival(olPoles, olZeros, positiveGain) : { departures: [], arrivals: [] };
	const branches = s.plot === "rootlocus" ? traceRootLocus(numL, denL, olPoles, s.K, breakaways, crossings) : [];

	const margins =
		s.plot === "nyquist" || s.plot === "bode"
			? solveFrequency(
					numL,
					denL,
					s.K,
					s.delay,
					olPoles,
					olZeros,
					routhRes.nRhp,
					routhRes.nJw,
					s.plot === "nyquist" ? NYQUIST_SAMPLES : BODE_SAMPLES,
				)
			: undefined;

	const time =
		s.plot === "step" || s.plot === "impulse" || s.plot === "ramp"
			? solveTime(s, numL, denL, numCl, denCl, clPoles, routhRes)
			: undefined;

	return {
		numL,
		denL,
		numCl,
		denCl,
		olPoles,
		olZeros,
		clPoles,
		routhRes,
		auxInfo,
		crossings,
		stabilityIntervals,
		asymptotes,
		breakaways,
		departures,
		arrivals,
		branches,
		margins,
		time,
	};
}

// ─── Formatting helpers ───

const SUP = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];

function supDeg(n: number): string {
	return String(n)
		.split("")
		.map((ch) => SUP[Number(ch)] ?? ch)
		.join("");
}

function fmtComplex(z: Complex): string {
	const r = cleanZero(z.re);
	const im = Math.abs(z.im) <= REAL_IMAG_TOL ? 0 : z.im;
	if (im === 0) return minus(sig(r));
	if (r === 0) return `${im < 0 ? "−" : ""}j${sig(Math.abs(im))}`;
	return `${minus(sig(r))} ${im < 0 ? "−" : "+"} j${sig(Math.abs(im))}`;
}

function fmtPoly(p: readonly number[]): string {
	const s = stripLeading(p);
	const d = s.length - 1;
	const parts: string[] = [];
	for (let i = 0; i <= d; i++) {
		const c = s[i]!;
		if (Math.abs(c) <= ZERO_TOL) continue;
		const pow = d - i;
		const absC = Math.abs(c);
		const signStr = parts.length === 0 ? (c < 0 ? "−" : "") : c < 0 ? " − " : " + ";
		const coeffStr = pow === 0 || Math.abs(absC - 1) > 1e-9 ? sig(absC) : "";
		const varStr = pow === 0 ? "" : pow === 1 ? "s" : `s${supDeg(pow)}`;
		parts.push(`${signStr}${coeffStr}${varStr}`);
	}
	return parts.length ? parts.join("") : "0";
}

function fmtRange(intervals: readonly StabilityInterval[]): string {
	if (!intervals.length) return "unstable for all K > 0";
	return intervals
		.map((iv) => (Number.isFinite(iv.hi) ? `${sig(iv.lo)} < K < ${sig(iv.hi)}` : `K > ${sig(iv.lo)}`))
		.join(" or ");
}

function fmtPolesSummary(poles: readonly Complex[]): string {
	if (!poles.length) return "none";
	// Collapse conjugate pairs into a ± jb for brevity
	const out: string[] = [];
	const used = new Array<boolean>(poles.length).fill(false);
	for (let i = 0; i < poles.length; i++) {
		if (used[i]) continue;
		const p = poles[i]!;
		used[i] = true;
		if (Math.abs(p.im) > REAL_IMAG_TOL) {
			const conjIdx = poles.findIndex(
				(q, j) => !used[j] && Math.abs(q.re - p.re) < 1e-4 && Math.abs(q.im + p.im) < 1e-4,
			);
			if (conjIdx !== -1) {
				used[conjIdx] = true;
				const r = cleanZero(p.re);
				out.push(r === 0 ? `±j${sig(Math.abs(p.im))}` : `${minus(sig(r))} ± j${sig(Math.abs(p.im))}`);
				continue;
			}
		}
		out.push(fmtComplex(p));
	}
	return out.slice(0, 4).join(", ") + (out.length > 4 ? ", …" : "");
}

function fmtErrConst(v: number): string {
	return Number.isFinite(v) ? sig(v) : "∞";
}

// ─── Solver ───

export function solveControl(s: ControlSpec): Solution {
	const a = analyzeControl(s);
	const values: Record<string, number> = {};
	const lines: string[] = [];
	const warnings: string[] = [];

	// Always expose closed-loop poles and RHP count
	a.clPoles.forEach((p, idx) => {
		values[`poles_cl_${idx + 1}_re`] = cleanZero(p.re);
		values[`poles_cl_${idx + 1}_im`] = Math.abs(p.im) <= REAL_IMAG_TOL ? 0 : p.im;
	});
	if (s.delay === 0) {
		values.n_rhp = a.routhRes.nRhp;
		values.n_jw = a.routhRes.nJw;
	}

	// Primary stability range values (first stable interval in K >= 0)
	if (s.delay === 0 && a.stabilityIntervals.length > 0) {
		const iv = a.stabilityIntervals[0]!;
		values.K_min = iv.lo;
		if (Number.isFinite(iv.hi)) values.K_max = iv.hi;
	}

	// Primary jw crossing values (when algebraic crossings exist)
	if (s.delay === 0 && a.crossings.length > 0 && (s.plot === "rootlocus" || s.plot === "routh")) {
		values.K_cross = a.crossings[0]!.K;
		values.w_cross = a.crossings[0]!.w;
		for (let i = 1; i < Math.min(a.crossings.length, 4); i++) {
			values[`K_cross_${i + 1}`] = a.crossings[i]!.K;
			values[`w_cross_${i + 1}`] = a.crossings[i]!.w;
		}
	}

	if (s.plot === "rootlocus") {
		if (a.asymptotes) values.asymptote_sigma = a.asymptotes.sigma;
		if (a.breakaways.length > 0) {
			values.breakaway = a.breakaways[0]!.s.re;
			values.K_breakaway = a.breakaways[0]!.K;
			for (let i = 1; i < Math.min(a.breakaways.length, 4); i++) {
				values[`breakaway_${i + 1}`] = a.breakaways[i]!.s.re;
				values[`K_breakaway_${i + 1}`] = a.breakaways[i]!.K;
			}
		}
		a.departures.forEach((d, i) => {
			values[`dep_${i + 1}`] = d.angleDeg;
		});
		a.arrivals.forEach((ar, i) => {
			values[`arr_${i + 1}`] = ar.angleDeg;
		});

		lines.push(`Negative feedback 1 + K·G(s)H(s) = 0; at K = ${sig(s.K)}, CL poles: ${fmtPolesSummary(a.clPoles)}`);
		if (a.asymptotes) {
			lines.push(
				`Asymptotes: σa = ${minus(sig(a.asymptotes.sigma))}, angles ${a.asymptotes.angles.map((x) => `${minus(sig(x))}°`).join(", ")}`,
			);
		}
		if (a.breakaways.length > 0) {
			const b = a.breakaways[0]!;
			lines.push(`Breakaway at s = ${fmtComplex(b.s)} (K = ${sig(b.K)})`);
		}
		if (a.crossings.length > 0) {
			const c = a.crossings[0]!;
			lines.push(`jω crossing at ω = ${sig(c.w)} rad/s with K = ${sig(c.K)}`);
		}
		if (a.departures.length > 0) {
			lines.push(`Departure angle: ${a.departures.map((d) => `${minus(sig(d.angleDeg))}°`).join(", ")}`);
		}
		lines.push(`Stable for ${fmtRange(a.stabilityIntervals)} (RHP: Re(s) > 0, n_rhp = ${a.routhRes.nRhp})`);
	} else if (s.plot === "nyquist" || s.plot === "bode") {
		const m = a.margins!;
		if (m.GM_db !== undefined && m.wpc !== undefined) {
			values.GM_db = cleanZero(m.GM_db);
			values.wpc = m.wpc;
		}
		if (m.PM !== undefined && m.wgc !== undefined) {
			values.PM = cleanZero(m.PM);
			values.wgc = m.wgc;
		}
		if (s.plot === "nyquist") {
			values.N_enc = m.nEnc;
			if (s.delay > 0) {
				values.n_rhp = Math.max(0, m.nEnc + m.nOpenRhp);
			}
		}

		const fbNote = s.delay > 0 ? `L(jω) = K·G(jω)H(jω)e^(−jω·${sig(s.delay)})` : `Negative feedback L(s) = K·G(s)H(s), K = ${sig(s.K)}`;
		lines.push(fbNote);
		if (m.GM_db !== undefined && m.wpc !== undefined) {
			lines.push(`Gain margin GM = ${minus(sig(m.GM_db))} dB at ωpc = ${sig(m.wpc)} rad/s`);
		} else {
			lines.push(`Gain margin GM = ∞ (phase does not cross −180°)`);
		}
		if (m.PM !== undefined && m.wgc !== undefined) {
			lines.push(`Phase margin PM = ${minus(sig(m.PM))}° at ωgc = ${sig(m.wgc)} rad/s`);
		} else {
			lines.push(`Phase margin PM = ∞ (|L(jω)| stays below 0 dB)`);
		}
		if (s.plot === "nyquist") {
			const zCount = s.delay > 0 ? Math.max(0, m.nEnc + m.nOpenRhp) : a.routhRes.nRhp;
			lines.push(`Nyquist (CW N positive): N = ${minus(sig(m.nEnc))}, P = ${m.nOpenRhp} → Z = N + P = ${zCount} RHP poles`);
		} else {
			lines.push(`CL poles: ${fmtPolesSummary(a.clPoles)} (n_rhp = ${a.routhRes.nRhp})`);
		}
		if (m.onMinusOne) warnings.push(`The Nyquist curve passes through −1 + j0 (marginally stable).`);
	} else if (s.plot === "step" || s.plot === "impulse" || s.plot === "ramp") {
		const tm = a.time!;
		if (tm.y_ss !== undefined) values.y_ss = tm.y_ss;
		if (tm.ess !== undefined) values.ess = tm.ess;
		if (tm.OS !== undefined) values.OS = tm.OS;
		if (tm.tr !== undefined) values.tr = tm.tr;
		if (tm.tp !== undefined) values.tp = tm.tp;
		if (tm.ts2 !== undefined) values.ts = tm.ts2;
		if (tm.y_peak !== undefined && s.plot === "impulse") values.y_peak = tm.y_peak;
		if (s.unityFeedback) {
			if (Number.isFinite(tm.Kp)) values.Kp = tm.Kp;
			if (Number.isFinite(tm.Kv)) values.Kv = tm.Kv;
			if (Number.isFinite(tm.Ka)) values.Ka = tm.Ka;
		}

		lines.push(`Negative feedback (K = ${sig(s.K)}); CL poles: ${fmtPolesSummary(a.clPoles)}`);
		if (!tm.stable) {
			lines.push(`Closed loop is ${a.routhRes.nRhp > 0 ? `unstable (${a.routhRes.nRhp} RHP poles)` : `marginally stable (${a.routhRes.nJw} jω poles)`}`);
		} else if (s.plot === "step") {
			const parts: string[] = [];
			if (tm.OS !== undefined) parts.push(`OS = ${sig(tm.OS)}%`);
			if (tm.tp !== undefined) parts.push(`tp = ${sig(tm.tp)} s`);
			if (tm.tr !== undefined) parts.push(`tr = ${sig(tm.tr)} s`);
			if (tm.ts2 !== undefined) parts.push(`ts (2%) = ${sig(tm.ts2)} s`);
			if (parts.length) lines.push(parts.join(", "));
			if (tm.y_ss !== undefined && tm.ess !== undefined) {
				lines.push(`Steady state y_ss = ${minus(sig(tm.y_ss))}, e_ss = ${minus(sig(tm.ess))}`);
			}
		} else if (s.plot === "impulse") {
			if (tm.y_peak !== undefined) {
				lines.push(`Impulse peak ${minus(sig(tm.y_peak))}${tm.tp !== undefined ? ` at t = ${sig(tm.tp)} s` : ""}, y_ss = 0`);
			}
			if (Math.abs(tm.impulseDelta) > ZERO_TOL) {
				warnings.push(`Biproper closed loop adds an impulse ${minus(sig(tm.impulseDelta))}·δ(t) at t = 0.`);
			}
		} else {
			lines.push(`Unit ramp steady-state error e_ss = ${fmtErrConst(tm.essRamp)}`);
		}
		if (s.unityFeedback) {
			lines.push(
				`Type ${tm.sysType} e_ss table: step ${fmtErrConst(tm.essStep)} (Kp=${fmtErrConst(tm.Kp)}), ramp ${fmtErrConst(tm.essRamp)} (Kv=${fmtErrConst(tm.Kv)}), parabola ${fmtErrConst(tm.essParab)} (Ka=${fmtErrConst(tm.Ka)})`,
			);
		}
	} else if (s.plot === "pz") {
		lines.push(`Negative feedback (K = ${sig(s.K)}); RHP is Re(s) > 0`);
		lines.push(`OL poles: ${fmtPolesSummary(a.olPoles)}; OL zeros: ${fmtPolesSummary(a.olZeros)}`);
		lines.push(`CL poles: ${fmtPolesSummary(a.clPoles)} (n_rhp = ${a.routhRes.nRhp}, n_jw = ${a.routhRes.nJw})`);
	} else {
		// routh
		lines.push(`Characteristic polynomial (K = ${sig(s.K)}): ${fmtPoly(a.denCl)} = 0`);
		const firstCol = a.routhRes.rows.map((r) => minus(sig(r[0]!))).join(", ");
		lines.push(`First column: [${firstCol}] → ${a.routhRes.nRhp} RHP, ${a.routhRes.nJw} jω (RHP: Re(s) > 0)`);
		if (a.routhRes.special === "zero-row" && a.auxInfo.auxPoly) {
			lines.push(`Zero row: auxiliary A(s) = ${fmtPoly(a.auxInfo.auxPoly)}`);
		} else if (a.routhRes.special === "zero-first") {
			lines.push(`Zero first element replaced by ε > 0`);
		}
		lines.push(`Stable range (K > 0): ${fmtRange(a.stabilityIntervals)}`);
		if (a.crossings.length > 0) {
			lines.push(`jω crossing at K = ${sig(a.crossings[0]!.K)}, ω = ${sig(a.crossings[0]!.w)} rad/s`);
		}
	}

	return { values, lines: lines.slice(0, 6), warnings };
}

// ─── Collision-free label placer ───

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

class LabelPlacer {
	private boxes: Box[] = [];

	private makeBox(x: number, y: number, str: string, opts: TextOpts = {}): Box {
		const size = opts.small ? 13 : 15;
		const w = str.length * size * 0.63;
		const h = size + 3;
		const a = opts.anchor ?? "middle";
		const left = a === "start" ? x : a === "end" ? x - w : x - w / 2;
		return { x0: left - 2, y0: y - h / 2 - 1, x1: left + w + 2, y1: y + h / 2 + 1 };
	}

	private hits(b: Box): boolean {
		for (const o of this.boxes) {
			if (Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0) > 0 && Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0) > 0) {
				return true;
			}
		}
		return false;
	}

	add(sc: Scene, x: number, y: number, str: string, opts: TextOpts = {}): Box {
		const b = this.makeBox(x, y, str, opts);
		this.boxes.push(b);
		sc.text(x, y, str, opts);
		return b;
	}

	/** Place only if it does not collide with any existing label and stays inside [xLo, xHi]. */
	tryAdd(sc: Scene, x: number, y: number, str: string, opts: TextOpts = {}, xLo = MIN_FIG_X, xHi = MAX_FIG_X): boolean {
		const b = this.makeBox(x, y, str, opts);
		if (b.x0 < xLo || b.x1 > xHi || this.hits(b)) return false;
		this.boxes.push(b);
		sc.text(x, y, str, opts);
		return true;
	}

	/** Try offsets around (px, py) inside bounds; return true if placed nearby, false otherwise. */
	placeNear(
		sc: Scene,
		px: number,
		py: number,
		str: string,
		opts: TextOpts,
		bounds: { x0: number; y0: number; x1: number; y1: number },
		preferred?: [number, number, "start" | "middle" | "end"][],
	): boolean {
		const candidates: [number, number, "start" | "middle" | "end"][] = preferred ?? [
			[9, -12, "start"],
			[-9, -12, "end"],
			[9, 14, "start"],
			[-9, 14, "end"],
			[0, -16, "middle"],
			[0, 17, "middle"],
			[12, -26, "start"],
			[-12, -26, "end"],
			[12, 27, "start"],
			[-12, 27, "end"],
			[0, -32, "middle"],
			[0, 32, "middle"],
		];
		for (const [dx, dy, anchor] of candidates) {
			const cx = px + dx;
			const cy = py + dy;
			const o: TextOpts = { ...opts, anchor };
			const b = this.makeBox(cx, cy, str, o);
			if (b.x0 < bounds.x0 || b.x1 > bounds.x1 || b.y0 < bounds.y0 || b.y1 > bounds.y1) continue;
			if (!this.hits(b)) {
				this.boxes.push(b);
				sc.text(cx, cy, str, o);
				return true;
			}
		}
		return false;
	}

	/** Place a centered footer line below yStart, stepping downward if needed to avoid any collision. */
	addFooter(sc: Scene, cx: number, yStart: number, str: string, opts: TextOpts = {}): number {
		const o: TextOpts = { small: true, anchor: "middle", ...opts };
		let y = yStart;
		for (let step = 0; step < 12; step++) {
			const b = this.makeBox(cx, y, str, o);
			if (!this.hits(b)) {
				this.boxes.push(b);
				sc.text(cx, y, str, o);
				return y;
			}
			y += 17;
		}
		this.boxes.push(this.makeBox(cx, y, str, o));
		sc.text(cx, y, str, o);
		return y;
	}
}

// ─── Shared plot drawing helpers ───

function drawTitleRow(sc: Scene, lp: LabelPlacer, x0: number, x1: number, leftTitle: string, rightNote: string): number {
	lp.add(sc, x0, 14, leftTitle, { anchor: "start", accent: true });
	if (rightNote && !lp.tryAdd(sc, x1, 14, rightNote, { anchor: "end", small: true }, x0, x1 + 14)) {
		lp.add(sc, x0, 32, rightNote, { anchor: "start", small: true });
		return 50;
	}
	return 36;
}

function drawCartesianFrame(
	sc: Scene,
	lp: LabelPlacer,
	x0: number,
	yTop: number,
	W: number,
	H: number,
	xMin: number,
	xMax: number,
	yMin: number,
	yMax: number,
	xLabel: string,
	yLabel: string,
): { X: (v: number) => number; Y: (v: number) => number } {
	const x1 = x0 + W;
	const yBot = yTop + H;
	const X = scale(xMin, xMax, x0, x1);
	const Y = scale(yMin, yMax, yBot, yTop);
	const dotted = "stroke-width:1;stroke-dasharray:1 5";

	sc.rect(x0, yTop, W, H, "axis");

	const yStep = niceStep(yMax - yMin, 5);
	for (const v of ticks(yMin, yMax, 5)) {
		const py = Y(v);
		if (py > yTop + 1 && py < yBot - 1) styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		lp.tryAdd(sc, x0 - 7, py, tickLabel(v, yStep), { anchor: "end", small: true }, MIN_FIG_X, x0);
	}

	const xStep = niceStep(xMax - xMin, 5);
	for (const v of ticks(xMin, xMax, 5)) {
		const px = X(v);
		if (px > x0 + 1 && px < x1 - 1) styledLine(sc, px, yTop, px, yBot, "ghost", dotted);
		sc.line(px, yBot, px, yBot + 4, "axis");
		lp.tryAdd(sc, px, yBot + 16, tickLabel(v, xStep), { small: true }, MIN_FIG_X, MAX_FIG_X);
	}

	if (yMin < 0 && yMax > 0) sc.line(x0, Y(0), x1, Y(0), "thin");
	if (xMin < 0 && xMax > 0) sc.line(X(0), yTop, X(0), yBot, "thin");

	lp.add(sc, (x0 + x1) / 2, yBot + 34, xLabel, { small: true });
	lp.tryAdd(sc, x0, yTop - 12, yLabel, { anchor: "start", small: true }, MIN_FIG_X, x1);

	return { X, Y };
}

function drawPoleX(sc: Scene, x: number, y: number, r = 4.5) {
	sc.line(x - r, y - r, x + r, y + r, "body");
	sc.line(x - r, y + r, x + r, y - r, "body");
}

function drawZeroO(sc: Scene, x: number, y: number, r = 4.5) {
	sc.circle(x, y, r, "body");
}

function drawClPole(sc: Scene, x: number, y: number) {
	sc.circle(x, y, 4.8, "reaction");
	sc.dot(x, y, 2.3);
}

function drawClippedCurve(
	sc: Scene,
	pts: [number, number][],
	box: { x0: number; y0: number; x1: number; y1: number },
	X: (x: number) => number,
	Y: (y: number) => number,
	cls: "body" | "curve" | "ghost" | "thin",
	style: string,
	maxJumpY?: number,
) {
	const pieces = clipPolyline(pts, box, maxJumpY !== undefined ? { maxJumpY } : undefined);
	for (const piece of pieces) {
		const screen: [number, number][] = [];
		for (const [x, y] of piece) {
			const sx = X(x);
			const sy = Y(y);
			const prev = screen[screen.length - 1];
			if (prev && Math.abs(prev[0] - sx) < 0.08 && Math.abs(prev[1] - sy) < 0.08) continue;
			screen.push([sx, sy]);
		}
		if (screen.length >= 2) styledPath(sc, screen, cls, style);
	}
}

/** Choose equal-aspect s-plane limits (1 unit Re == 1 unit Im) covering key points. */
function computeSPlaneBounds(corePts: readonly Complex[], extraPts: readonly Complex[], W: number, H: number): { xMin: number; xMax: number; yMin: number; yMax: number } {
	let rLo = 0;
	let rHi = 0;
	let iMax = 0;
	for (const p of corePts) {
		rLo = Math.min(rLo, p.re);
		rHi = Math.max(rHi, p.re);
		iMax = Math.max(iMax, Math.abs(p.im));
	}
	const coreScale = Math.max(1.5, rHi - rLo, iMax);
	const limit = 10 * coreScale;
	for (const p of extraPts) {
		if (cAbs(p) <= limit) {
			rLo = Math.min(rLo, p.re);
			rHi = Math.max(rHi, p.re);
			iMax = Math.max(iMax, Math.abs(p.im));
		}
	}
	// Ensure some breathing room around features
	const xSpan0 = Math.max(2.4, (rHi - rLo) * 1.45);
	const yHalf0 = Math.max(1.6, iMax * 1.38);
	const aspect = W / H;
	let xSpan = xSpan0;
	let ySpan = 2 * yHalf0;
	if (xSpan / ySpan < aspect) xSpan = ySpan * aspect;
	else ySpan = xSpan / aspect;

	const xMid = (rLo + rHi) / 2;
	const xRange = niceRange(xMid - xSpan / 2, xMid + xSpan / 2, 5);
	const yHalf = Math.max(ySpan / 2, (xRange.hi - xRange.lo) / (2 * aspect));
	const yRange = niceRange(-yHalf, yHalf, 4);
	// Symmetric imaginary axis
	const yLim = Math.max(Math.abs(yRange.lo), Math.abs(yRange.hi));
	const finalXSpan = Math.max(xRange.hi - xRange.lo, 2 * yLim * aspect);
	const fxMid = (xRange.lo + xRange.hi) / 2;
	return {
		xMin: fxMid - finalXSpan / 2,
		xMax: fxMid + finalXSpan / 2,
		yMin: -yLim,
		yMax: yLim,
	};
}

// ─── 1. Root locus & Pole-zero renderers ───

function drawRootLocusOrPZ(s: ControlSpec, a: ControlAnalysis, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const lp = new LabelPlacer();
	const isRL = s.plot === "rootlocus";
	const x0 = 60;
	const W = PLOT_W;
	const x1 = x0 + W;
	const yTop = drawTitleRow(sc, lp, x0, x1, isRL ? "Root locus" : "Pole-zero map", `K = ${sig(s.K)}`);
	const H = S_PLANE_H;
	const yBot = yTop + H;

	const corePts: Complex[] = [...a.olPoles, ...a.olZeros, { re: 0, im: 0 }];
	for (const b of a.breakaways) corePts.push(b.s);
	for (const c of a.crossings) corePts.push({ re: 0, im: c.w }, { re: 0, im: -c.w });
	if (a.asymptotes && Math.abs(a.asymptotes.sigma) < 20) corePts.push({ re: a.asymptotes.sigma, im: 0 });
	const { xMin, xMax, yMin, yMax } = computeSPlaneBounds(corePts, a.clPoles, W, H);

	const { X, Y } = drawCartesianFrame(sc, lp, x0, yTop, W, H, xMin, xMax, yMin, yMax, "Re(s)", "Im(s)");
	const dataBox = { x0: xMin, y0: yMin, x1: xMax, y1: yMax };
	const pxBox = { x0: x0 + 3, y0: yTop + 10, x1: x1 - 3, y1: yBot - 10 };

	// Emphasize jw stability boundary slightly if inside view
	if (xMin < 0 && xMax > 0) {
		styledLine(sc, X(0), yTop, X(0), yBot, "body", "stroke-width:1.4");
	}

	// Asymptotes (dashed ghost rays from centroid)
	if (isRL && a.asymptotes) {
		const rayLen = Math.hypot(xMax - xMin, yMax - yMin) * 1.2;
		for (const ang of a.asymptotes.angles) {
			const dx = Math.cos(rad(ang)) * rayLen;
			const dy = Math.sin(rad(ang)) * rayLen;
			drawClippedCurve(
				sc,
				[
					[a.asymptotes.sigma, 0],
					[a.asymptotes.sigma + dx, dy],
				],
				dataBox,
				X,
				Y,
				"ghost",
				"stroke-width:1.3;stroke-dasharray:5 4",
			);
		}
		if (a.asymptotes.sigma >= xMin && a.asymptotes.sigma <= xMax) {
			sc.dot(X(a.asymptotes.sigma), Y(0), 2.5);
		}
	}

	// Root locus branches
	if (isRL) {
		for (const br of a.branches) {
			const pts: [number, number][] = br.map((z) => [z.re, z.im]);
			drawClippedCurve(sc, pts, dataBox, X, Y, "curve", "stroke-width:2.1");
		}
	}

	// Open-loop poles (x) and zeros (o)
	const olPGroups = clusterRoots(a.olPoles);
	const olZGroups = clusterRoots(a.olZeros);
	for (const g of olPGroups) {
		if (g.pt.re < xMin || g.pt.re > xMax || g.pt.im < yMin || g.pt.im > yMax) continue;
		const px = X(g.pt.re);
		const py = Y(g.pt.im);
		drawPoleX(sc, px, py, 4.6);
		if (g.mult > 1) {
			lp.placeNear(sc, px, py, `×${g.mult}`, { small: true }, pxBox);
		}
	}
	for (const g of olZGroups) {
		if (g.pt.re < xMin || g.pt.re > xMax || g.pt.im < yMin || g.pt.im > yMax) continue;
		const px = X(g.pt.re);
		const py = Y(g.pt.im);
		drawZeroO(sc, px, py, 4.6);
		if (g.mult > 1) {
			lp.placeNear(sc, px, py, `×${g.mult}`, { small: true }, pxBox);
		}
	}

	// Closed-loop poles at current K
	for (const p of a.clPoles) {
		if (p.re < xMin || p.re > xMax || p.im < yMin || p.im > yMax) continue;
		drawClPole(sc, X(p.re), Y(p.im));
	}

	// Key annotations (always placed collision-free, falling back to footer if crowded)
	const fallbacks: string[] = [];

	if (isRL && a.crossings.length > 0) {
		const c = a.crossings[0]!;
		const txt = `K = ${sig(c.K)}, ω = ${sig(c.w)}`;
		if (c.w <= yMax && 0 >= xMin && 0 <= xMax) {
			sc.dot(X(0), Y(c.w), 3.8);
			if (!lp.placeNear(sc, X(0), Y(c.w), txt, { small: true, accent: true }, pxBox)) {
				fallbacks.push(`jω crossing: ${txt}`);
			}
		} else {
			fallbacks.push(`jω crossing: ${txt}`);
		}
	}

	if (isRL && a.breakaways.length > 0) {
		const b = a.breakaways[0]!;
		const txt = `s = ${fmtComplex(b.s)} (K = ${sig(b.K)})`;
		if (b.s.re >= xMin && b.s.re <= xMax && b.s.im >= yMin && b.s.im <= yMax) {
			sc.dot(X(b.s.re), Y(b.s.im), 3.6);
			if (!lp.placeNear(sc, X(b.s.re), Y(b.s.im), txt, { small: true }, pxBox)) {
				fallbacks.push(`Breakaway: ${txt}`);
			}
		} else {
			fallbacks.push(`Breakaway: ${txt}`);
		}
	}

	if (!isRL && xMin < 0 && xMax > 0) {
		lp.tryAdd(sc, x0 + 8, yTop + 14, "LHP", { anchor: "start", small: true }, x0, x1);
		lp.tryAdd(sc, x1 - 8, yTop + 14, "RHP", { anchor: "end", small: true }, x0, x1);
	}

	let yFoot = yBot + 54;
	yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, "× OL pole · ○ OL zero · ● CL pole", { small: true });
	for (const line of fallbacks) {
		yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot + 17, line, { small: true, accent: true });
	}
	if (isRL && a.asymptotes) {
		lp.addFooter(sc, (x0 + x1) / 2, yFoot + 17, `dashed: asymptotes from σa = ${minus(sig(a.asymptotes.sigma))}`, {
			small: true,
		});
	}

	return sc.finish(theme, id);
}

// ─── 2. Nyquist renderer ───

function drawNyquist(s: ControlSpec, a: ControlAnalysis, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const lp = new LabelPlacer();
	const m = a.margins!;
	const x0 = 60;
	const W = PLOT_W;
	const x1 = x0 + W;
	const yTop = drawTitleRow(sc, lp, x0, x1, "Nyquist plot", s.delay > 0 ? `K = ${sig(s.K)}, τ = ${sig(s.delay)} s` : `K = ${sig(s.K)}`);
	const H = S_PLANE_H;
	const yBot = yTop + H;

	// Choose an informative zoom window around -1 and the unit circle
	const finitePts = m.samples.filter((pt) => Number.isFinite(pt.re) && Number.isFinite(pt.im));
	const maxR = finitePts.reduce((acc, pt) => Math.max(acc, Math.hypot(pt.re, pt.im)), 0);
	const wpcMag = m.gAtWpc ? Math.abs(m.gAtWpc.re) : 0;
	const zoomCap = Math.min(12, Math.max(2.6, wpcMag * 1.45, maxR <= 5.5 ? maxR * 1.2 : 2.6));

	let rLo = -1.35;
	let rHi = 1.25;
	let iMax = 1.2;
	let clipped = false;
	for (const pt of finitePts) {
		if (Math.hypot(pt.re, pt.im) <= zoomCap) {
			rLo = Math.min(rLo, pt.re);
			rHi = Math.max(rHi, pt.re);
			iMax = Math.max(iMax, Math.abs(pt.im));
		} else {
			clipped = true;
		}
	}
	if (m.gAtWpc && Math.abs(m.gAtWpc.re) <= zoomCap) {
		rLo = Math.min(rLo, m.gAtWpc.re);
	}

	const aspect = W / H;
	let xSpan = Math.max(2.6, (rHi - rLo) * 1.28);
	let ySpan = Math.max(2.4, iMax * 2.5);
	if (xSpan / ySpan < aspect) xSpan = ySpan * aspect;
	else ySpan = xSpan / aspect;

	const xMid = (rLo + rHi) / 2;
	const xNr = niceRange(xMid - xSpan / 2, xMid + xSpan / 2, 5);
	const yHalf = Math.max(ySpan / 2, (xNr.hi - xNr.lo) / (2 * aspect));
	const yNr = niceRange(-yHalf, yHalf, 4);
	const yLim = Math.max(Math.abs(yNr.lo), Math.abs(yNr.hi));
	const finalXSpan = Math.max(xNr.hi - xNr.lo, 2 * yLim * aspect);
	const fxMid = (xNr.lo + xNr.hi) / 2;
	const xMin = fxMid - finalXSpan / 2;
	const xMax = fxMid + finalXSpan / 2;
	const yMin = -yLim;
	const yMax = yLim;

	const { X, Y } = drawCartesianFrame(sc, lp, x0, yTop, W, H, xMin, xMax, yMin, yMax, "Re L(jω)", "Im L(jω)");
	const dataBox = { x0: xMin, y0: yMin, x1: xMax, y1: yMax };
	const pxBox = { x0: x0 + 3, y0: yTop + 10, x1: x1 - 3, y1: yBot - 10 };

	// Unit circle (dashed ghost)
	const ucPts: [number, number][] = [];
	for (let k = 0; k <= 96; k++) {
		const th = (2 * Math.PI * k) / 96;
		ucPts.push([Math.cos(th), Math.sin(th)]);
	}
	drawClippedCurve(sc, ucPts, dataBox, X, Y, "ghost", "stroke-width:1;stroke-dasharray:3 3");

	// Mirror curve (w < 0) dashed
	const negPts: [number, number][] = m.samples.map((pt) => [pt.re, -pt.im]);
	drawClippedCurve(sc, negPts, dataBox, X, Y, "ghost", "stroke-width:1.4;stroke-dasharray:5 4");

	// Positive frequency curve (w > 0) solid
	const posPts: [number, number][] = m.samples.map((pt) => [pt.re, pt.im]);
	drawClippedCurve(sc, posPts, dataBox, X, Y, "curve", "stroke-width:2.2");

	// Direction arrow on the visible w > 0 curve
	const visIdx: number[] = [];
	for (let i = 1; i < m.samples.length - 1; i++) {
		const pt = m.samples[i]!;
		if (pt.re > xMin + 0.08 * (xMax - xMin) && pt.re < xMax - 0.08 * (xMax - xMin) && pt.im > yMin + 0.08 * (yMax - yMin) && pt.im < yMax - 0.08 * (yMax - yMin)) {
			visIdx.push(i);
		}
	}
	if (visIdx.length > 4) {
		const k = visIdx[Math.floor(visIdx.length * 0.45)]!;
		const p0 = m.samples[k]!;
		const p1 = m.samples[Math.min(m.samples.length - 1, k + 2)]!;
		const dx = X(p1.re) - X(p0.re);
		const dy = Y(p1.im) - Y(p0.im);
		const d = Math.hypot(dx, dy);
		if (d > 1) {
			const ux = dx / d;
			const uy = dy / d;
			sc.arrow(X(p0.re) - ux * 6, Y(p0.im) - uy * 6, X(p0.re) + ux * 6, Y(p0.im) + uy * 6, "reaction");
		}
	}

	// Critical point (-1, 0)
	const mx = X(-1);
	const my = Y(0);
	sc.line(mx - 5, my, mx + 5, my, "reaction");
	sc.line(mx, my - 5, mx, my + 5, "reaction");
	lp.placeNear(sc, mx, my, "−1", { small: true, accent: true }, pxBox, [
		[-8, -12, "end"],
		[-8, 14, "end"],
		[8, -12, "start"],
		[8, 14, "start"],
	]);

	// Mark phase crossover (GM) and gain crossover (PM)
	const footerExtras: string[] = [];
	if (m.GM_db !== undefined && m.gAtWpc && m.gAtWpc.re >= xMin && m.gAtWpc.re <= xMax) {
		const px = X(m.gAtWpc.re);
		const py = Y(0);
		sc.dot(px, py, 3.6);
		const lbl = `GM ${minus(sig(m.GM_db))} dB`;
		if (!lp.placeNear(sc, px, py, lbl, { small: true }, pxBox)) {
			footerExtras.push(lbl);
		}
	}
	if (m.PM !== undefined && m.gAtWgc && m.gAtWgc.re >= xMin && m.gAtWgc.re <= xMax && m.gAtWgc.im >= yMin && m.gAtWgc.im <= yMax) {
		const px = X(m.gAtWgc.re);
		const py = Y(m.gAtWgc.im);
		sc.dot(px, py, 3.6);
		styledLine(sc, X(0), Y(0), px, py, "ghost", "stroke-width:1.1;stroke-dasharray:3 3");
		const lbl = `PM ${minus(sig(m.PM))}°`;
		if (!lp.placeNear(sc, px, py, lbl, { small: true, accent: true }, pxBox)) {
			footerExtras.push(lbl);
		}
	}

	let yFoot = yBot + 54;
	const gmPart = m.GM_db !== undefined ? `GM = ${minus(sig(m.GM_db))} dB` : "GM = ∞";
	const pmPart = m.PM !== undefined ? `PM = ${minus(sig(m.PM))}°` : "PM = ∞";
	yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, `${gmPart} · ${pmPart} · N = ${minus(sig(m.nEnc))} CW`, { small: true, accent: true });
	const leg = clipped ? "solid: ω > 0 · dashed: ω < 0 (clipped to view)" : "solid: ω > 0 · dashed: ω < 0 · circle: |L| = 1";
	lp.addFooter(sc, (x0 + x1) / 2, yFoot + 17, leg, { small: true });
	void footerExtras;

	return sc.finish(theme, id);
}

// ─── 3. Time response renderer (step / impulse / ramp) ───

function drawTimeResponse(s: ControlSpec, a: ControlAnalysis, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const lp = new LabelPlacer();
	const tm = a.time!;
	const x0 = 60;
	const W = PLOT_W;
	const x1 = x0 + W;
	const title = s.plot === "step" ? "Unit step response" : s.plot === "impulse" ? "Unit impulse response" : "Unit ramp response";
	const rightNote = s.secondOrder
		? `ζ = ${sig(s.secondOrder.zeta)}, ωn = ${sig(s.secondOrder.wn)}`
		: `K = ${sig(s.K)}`;
	const yTop = drawTitleRow(sc, lp, x0, x1, title, rightNote);
	const H = PLOT_H;
	const yBot = yTop + H;

	const finiteYs = tm.ys.filter((y) => Number.isFinite(y));
	let yLo = finiteYs.length ? Math.min(0, ...finiteYs) : -1;
	let yHi = finiteYs.length ? Math.max(0, ...finiteYs) : 1;
	if (s.plot === "step" && tm.y_ss !== undefined) {
		yLo = Math.min(yLo, tm.y_ss * 0.96);
		yHi = Math.max(yHi, tm.y_ss * 1.12);
	}
	if (s.plot === "ramp") {
		yHi = Math.max(yHi, tm.tPlot);
	}
	// Fence extreme unstable blow-up so axis stays readable
	if (finiteYs.length >= 20 && !tm.stable) {
		const sorted = [...finiteYs].sort((p, q) => p - q);
		const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
		const p05 = sorted[Math.floor(sorted.length * 0.05)]!;
		const span = Math.max(p95 - p05, 1);
		yHi = Math.min(yHi, p95 + 1.5 * span);
		yLo = Math.max(yLo, p05 - 1.5 * span);
	}
	const yNr = niceRange(yLo, yHi, 5);
	const yMin = yNr.lo;
	const yMax = yNr.hi;
	const xMin = 0;
	const xMax = tm.tPlot;

	const { X, Y } = drawCartesianFrame(sc, lp, x0, yTop, W, H, xMin, xMax, yMin, yMax, "time t (s)", "y(t)");
	const dataBox = { x0: xMin, y0: yMin, x1: xMax, y1: yMax };
	const pxBox = { x0: x0 + 3, y0: yTop + 10, x1: x1 - 3, y1: yBot - 10 };

	// Step: shade 2% settling band and steady-state line
	if (s.plot === "step" && tm.stable && tm.y_ss !== undefined && Math.abs(tm.y_ss) > 1e-9) {
		const bandHalf = SETTLE_BAND * Math.abs(tm.y_ss);
		const bHi = Math.min(yMax, tm.y_ss + bandHalf);
		const bLo = Math.max(yMin, tm.y_ss - bandHalf);
		if (bHi > bLo) {
			sc.rect(x0, Y(bHi), W, Y(bLo) - Y(bHi), "fill");
		}
		if (tm.y_ss >= yMin && tm.y_ss <= yMax) {
			styledLine(sc, x0, Y(tm.y_ss), x1, Y(tm.y_ss), "ghost", "stroke-width:1.2;stroke-dasharray:5 4");
		}
	}

	// Ramp: dashed reference r(t) = t
	if (s.plot === "ramp") {
		drawClippedCurve(
			sc,
			[
				[0, 0],
				[xMax, xMax],
			],
			dataBox,
			X,
			Y,
			"ghost",
			"stroke-width:1.4;stroke-dasharray:5 4",
		);
	}

	// Response curve
	const pts: [number, number][] = tm.ts.map((t, i) => [t, tm.ys[i]!]);
	drawClippedCurve(sc, pts, dataBox, X, Y, "curve", "stroke-width:2.2", 5 * (yMax - yMin));

	// Step overshoot & settling markers
	const footerExtras: string[] = [];
	if (s.plot === "step" && tm.stable && tm.y_ss !== undefined) {
		if (tm.OS !== undefined && tm.OS > 0.05 && tm.tp !== undefined && tm.y_peak !== undefined && tm.tp <= xMax && tm.y_peak >= yMin && tm.y_peak <= yMax) {
			const px = X(tm.tp);
			const pyPeak = Y(tm.y_peak);
			const pySs = Y(Math.max(yMin, Math.min(yMax, tm.y_ss)));
			styledLine(sc, px, pySs, px, pyPeak, "curve", "stroke-width:1.4;stroke-dasharray:3 2");
			sc.dot(px, pyPeak, 3.8);
			const osLbl = `OS = ${sig(tm.OS)}%`;
			if (!lp.placeNear(sc, px, pyPeak, osLbl, { small: true, accent: true }, pxBox, [
				[8, -10, "start"],
				[-8, -10, "end"],
				[0, -14, "middle"],
				[8, 14, "start"],
				[-8, 14, "end"],
			])) {
				footerExtras.push(osLbl);
			}
		}
		if (tm.ts2 !== undefined && tm.ts2 <= xMax) {
			const sx = X(tm.ts2);
			const sy = Y(Math.max(yMin, Math.min(yMax, tm.y_ss)));
			styledLine(sc, sx, yTop, sx, yBot, "ghost", "stroke-width:1;stroke-dasharray:3 3");
			sc.dot(sx, sy, 3.2);
			const tsLbl = `ts = ${sig(tm.ts2)} s`;
			lp.placeNear(sc, sx, sy, tsLbl, { small: true }, pxBox, [
				[7, 16, "start"],
				[-7, 16, "end"],
				[7, -14, "start"],
				[-7, -14, "end"],
			]);
		}
	} else if (s.plot === "impulse" && tm.tp !== undefined && tm.y_peak !== undefined && tm.tp <= xMax && tm.y_peak >= yMin && tm.y_peak <= yMax) {
		const px = X(tm.tp);
		const py = Y(tm.y_peak);
		sc.dot(px, py, 3.6);
		lp.placeNear(sc, px, py, `peak ${minus(sig(tm.y_peak))}`, { small: true, accent: true }, pxBox);
	}

	let yFoot = yBot + 54;
	if (!tm.stable) {
		yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, a.routhRes.nRhp > 0 ? `Unstable (${a.routhRes.nRhp} RHP poles)` : "Marginally stable (jω poles)", {
			small: true,
			accent: true,
		});
	} else if (s.plot === "step") {
		const summaryParts: string[] = [];
		if (tm.OS !== undefined) summaryParts.push(`OS = ${sig(tm.OS)}%`);
		if (tm.tp !== undefined) summaryParts.push(`tp = ${sig(tm.tp)} s`);
		if (tm.tr !== undefined) summaryParts.push(`tr = ${sig(tm.tr)} s`);
		if (tm.ts2 !== undefined) summaryParts.push(`ts = ${sig(tm.ts2)} s`);
		if (summaryParts.length) {
			yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, summaryParts.join(" · "), { small: true, accent: true });
		}
		if (tm.y_ss !== undefined && tm.ess !== undefined) {
			lp.addFooter(sc, (x0 + x1) / 2, yFoot + 17, `y_ss = ${minus(sig(tm.y_ss))}, e_ss = ${minus(sig(tm.ess))} · shaded: ±2% band`, {
				small: true,
			});
		}
	} else if (s.plot === "ramp") {
		yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, `dashed: r(t) = t · solid: y(t) · e_ss = ${fmtErrConst(tm.essRamp)}`, {
			small: true,
		});
	} else {
		yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot, `Unit impulse response (y_ss = 0)`, { small: true });
	}
	for (const extra of footerExtras) {
		yFoot = lp.addFooter(sc, (x0 + x1) / 2, yFoot + 17, extra, { small: true, accent: true });
	}

	return sc.finish(theme, id);
}

// ─── 4. Bode plot renderer (general polynomial / margins) ───

function drawBodeControl(s: ControlSpec, a: ControlAnalysis, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const lp = new LabelPlacer();
	const m = a.margins!;
	const x0 = 60;
	const W = PLOT_W;
	const x1 = x0 + W;
	const yTop = drawTitleRow(sc, lp, x0, x1, "Bode plot", `K = ${sig(s.K)}`);
	const yM = yTop + 14;
	const hM = 130;
	const yP = yM + hM + 34;
	const hP = 122;
	const yEnd = yP + hP;

	const X = scale(m.wLo, m.wHi, x0, x1, true);
	const validMags = m.samples.map((p) => p.magDb).filter((v) => Number.isFinite(v) && v > -200 && v < 200);
	const mNr = niceRange(
		validMags.length ? Math.min(-20, ...validMags) : -40,
		validMags.length ? Math.max(20, ...validMags) : 40,
		4,
	);
	const YM = scale(mNr.lo, mNr.hi, yM + hM, yM);

	const validPh = m.samples.map((p) => p.phaseDeg).filter(Number.isFinite);
	const phMinRaw = validPh.length ? Math.min(-180, ...validPh) : -180;
	const phMaxRaw = validPh.length ? Math.max(0, ...validPh) : 0;
	const phStep = phMaxRaw - phMinRaw > 270 ? 90 : 45;
	const pLo = Math.floor(phMinRaw / phStep) * phStep;
	const pHi = Math.ceil(phMaxRaw / phStep) * phStep;
	const YP = scale(pLo, pHi > pLo ? pHi : pLo + 90, yP + hP, yP);

	const dotted = "stroke-width:1;stroke-dasharray:1 5";
	sc.rect(x0, yM, W, hM, "axis");
	sc.rect(x0, yP, W, hP, "axis");

	lp.add(sc, x0, yM - 11, "Magnitude (dB)", { anchor: "start", small: true });
	lp.add(sc, x0, yP - 11, "Phase (°)", { anchor: "start", small: true });

	// Y ticks for magnitude
	for (const d of ticks(mNr.lo, mNr.hi, 4)) {
		const py = YM(d);
		if (py > yM + 1 && py < yM + hM - 1) styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		lp.tryAdd(sc, x0 - 7, py, tickLabel(d, mNr.step), { anchor: "end", small: true }, MIN_FIG_X, x0);
	}
	if (mNr.lo < 0 && mNr.hi > 0) sc.line(x0, YM(0), x1, YM(0), "thin");

	// Y ticks for phase
	for (let d = pLo; d <= pHi + 1e-9; d += phStep) {
		const py = YP(d);
		if (py > yP + 1 && py < yP + hP - 1) styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		lp.tryAdd(sc, x0 - 7, py, minus(`${d}°`), { anchor: "end", small: true }, MIN_FIG_X, x0);
	}
	if (pLo < -180 && pHi > -180) sc.line(x0, YP(-180), x1, YP(-180), "thin");

	// Shared log-frequency ticks
	const { major } = logTicks(m.wLo, m.wHi);
	for (const w of major) {
		const px = X(w);
		if (px > x0 + 1 && px < x1 - 1) {
			styledLine(sc, px, yM, px, yM + hM, "ghost", dotted);
			styledLine(sc, px, yP, px, yP + hP, "ghost", dotted);
		}
		sc.line(px, yEnd, px, yEnd + 4, "axis");
		lp.tryAdd(sc, px, yEnd + 16, freqWord(w), { small: true }, MIN_FIG_X, MAX_FIG_X);
	}
	lp.add(sc, (x0 + x1) / 2, yEnd + 34, "frequency ω (rad/s), log scale", { small: true });

	// Curves (clipped to respective panels)
	const magPts: [number, number][] = m.samples.map((p) => [X(p.w), YM(p.magDb)]);
	for (const piece of clipPolyline(magPts, { x0, y0: yM, x1, y1: yM + hM })) {
		if (piece.length >= 2) styledPath(sc, piece, "curve", "stroke-width:2.2");
	}
	const phPts: [number, number][] = m.samples.map((p) => [X(p.w), YP(p.phaseDeg)]);
	for (const piece of clipPolyline(phPts, { x0, y0: yP, x1, y1: yP + hP })) {
		if (piece.length >= 2) styledPath(sc, piece, "curve", "stroke-width:2.2");
	}

	// Mark GM at wpc and PM at wgc
	if (m.wpc !== undefined && m.GM_db !== undefined && m.wpc >= m.wLo && m.wpc <= m.wHi) {
		const px = X(m.wpc);
		const magAtPc = -m.GM_db;
		styledLine(sc, px, yM, px, yEnd, "ghost", "stroke-width:1;stroke-dasharray:4 3");
		if (magAtPc >= mNr.lo && magAtPc <= mNr.hi && 0 >= mNr.lo && 0 <= mNr.hi) {
			styledLine(sc, px, YM(0), px, YM(magAtPc), "curve", "stroke-width:2");
			sc.dot(px, YM(magAtPc), 3.4);
			lp.placeNear(sc, px, (YM(0) + YM(magAtPc)) / 2, `GM ${minus(sig(m.GM_db))} dB`, { small: true, accent: true }, { x0: x0 + 3, y0: yM + 8, x1: x1 - 3, y1: yM + hM - 8 });
		}
		if (-180 >= pLo && -180 <= pHi) sc.dot(px, YP(-180), 3.4);
	}
	if (m.wgc !== undefined && m.PM !== undefined && m.wgc >= m.wLo && m.wgc <= m.wHi) {
		const px = X(m.wgc);
		// Interpolate unwrapped phase at wgc so the PM bar sits directly on the plotted phase curve
		let phUnwrapped = -180 + m.PM;
		for (let i = 0; i < m.samples.length - 1; i++) {
			const a0 = m.samples[i]!;
			const b0 = m.samples[i + 1]!;
			if (m.wgc >= a0.w && m.wgc <= b0.w && b0.w > a0.w) {
				const t = (Math.log10(m.wgc) - Math.log10(a0.w)) / (Math.log10(b0.w) - Math.log10(a0.w));
				phUnwrapped = a0.phaseDeg + t * (b0.phaseDeg - a0.phaseDeg);
				break;
			}
		}
		const ref180 = Math.round((phUnwrapped + 180) / 360) * 360 - 180;
		styledLine(sc, px, yM, px, yEnd, "ghost", "stroke-width:1;stroke-dasharray:4 3");
		if (0 >= mNr.lo && 0 <= mNr.hi) sc.dot(px, YM(0), 3.4);
		if (phUnwrapped >= pLo && phUnwrapped <= pHi && ref180 >= pLo && ref180 <= pHi) {
			styledLine(sc, px, YP(ref180), px, YP(phUnwrapped), "curve", "stroke-width:2");
			sc.dot(px, YP(phUnwrapped), 3.4);
			lp.placeNear(sc, px, (YP(ref180) + YP(phUnwrapped)) / 2, `PM ${minus(sig(m.PM))}°`, { small: true, accent: true }, { x0: x0 + 3, y0: yP + 8, x1: x1 - 3, y1: yP + hP - 8 });
		}
	}

	const gmText = m.GM_db !== undefined ? `GM = ${minus(sig(m.GM_db))} dB (ωpc = ${sig(m.wpc!)})` : "GM = ∞";
	const pmText = m.PM !== undefined ? `PM = ${minus(sig(m.PM))}° (ωgc = ${sig(m.wgc!)})` : "PM = ∞";
	lp.addFooter(sc, (x0 + x1) / 2, yEnd + 54, `${gmText} · ${pmText}`, { small: true, accent: true });

	return sc.finish(theme, id);
}

// ─── 5. Routh-Hurwitz table & stability bar renderer ───

function drawRouth(s: ControlSpec, a: ControlAnalysis, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const lp = new LabelPlacer();
	const rows = a.routhRes.rows;
	const n = rows.length - 1;
	const nCols = Math.max(1, rows[0]?.length ?? 1);
	const colW = Math.min(80, Math.max(62, Math.floor(380 / nCols)));
	const W = Math.max(PLOT_W, Math.min(460, 62 + nCols * colW + 18));
	const x0 = 20;
	const x1 = x0 + W;

	const yAfterTitle = drawTitleRow(sc, lp, x0, x1, "Routh-Hurwitz array", `K = ${sig(s.K)}`);
	let polyStr = `${fmtPoly(a.denCl)} = 0`;
	if (polyStr.length > 46) polyStr = polyStr.slice(0, 44) + "…";
	lp.add(sc, x0, yAfterTitle + 4, polyStr, { anchor: "start", small: true });

	const tableTop = yAfterTitle + 24;
	const rowH = 26;
	const labelColX = x0 + 38;
	const ruleX = x0 + 50;

	// Vertical separator and horizontal top bar
	const tableBot = tableTop + rows.length * rowH;
	sc.line(ruleX, tableTop - 4, ruleX, tableBot, "axis");
	sc.line(x0, tableTop - 4, ruleX + nCols * colW + 10, tableTop - 4, "thin");

	let prevSign = 0;
	for (let r = 0; r < rows.length; r++) {
		const cy = tableTop + r * rowH + rowH / 2;
		const pow = n - r;
		const row = rows[r]!;
		const firstVal = row[0]!;
		const sgn = firstVal > 0 ? 1 : firstVal < 0 ? -1 : 0;
		const signFlip = prevSign !== 0 && sgn !== 0 && sgn !== prevSign;
		if (sgn !== 0) prevSign = sgn;

		lp.add(sc, labelColX, cy, `s${supDeg(pow)}`, { anchor: "end", small: true });

		for (let j = 0; j < row.length; j++) {
			const cx = ruleX + 12 + j * colW + colW / 2 - 8;
			const val = row[j]!;
			const isEps = a.routhRes.special === "zero-first" && j === 0 && Math.abs(val) > 0 && Math.abs(val) < 1e-4;
			const txt = isEps ? "ε" : minus(sig(val));
			lp.add(sc, cx, cy, txt, { small: true, accent: j === 0 && signFlip });
		}

		if (a.auxInfo.zeroRowIndices.includes(r)) {
			const tagX = ruleX + 12 + nCols * colW + 4;
			lp.tryAdd(sc, tagX, cy, "dA/ds", { anchor: "start", small: true, accent: true }, ruleX, MAX_FIG_X);
		}
	}

	let yCur = tableBot + 20;
	if (a.routhRes.special === "zero-row" && a.auxInfo.auxPoly) {
		const auxStr = `Auxiliary A(s) = ${fmtPoly(a.auxInfo.auxPoly)}`;
		yCur = lp.addFooter(sc, x0 + W / 2, yCur, auxStr.length > 48 ? auxStr.slice(0, 46) + "…" : auxStr, {
			small: true,
			accent: true,
		}) + 20;
	}

	// 1D stability number line for K >= 0
	const barX0 = x0 + 24;
	const barW = W - 48;
	const barX1 = barX0 + barW;
	const finiteCrits = [s.K];
	for (const iv of a.stabilityIntervals) {
		if (iv.lo > 0) finiteCrits.push(iv.lo);
		if (Number.isFinite(iv.hi)) finiteCrits.push(iv.hi);
	}
	const kBarMax = Math.max(10, ...finiteCrits.map((k) => k * 1.35));
	const kNr = niceRange(0, kBarMax, 4);
	const KX = scale(0, kNr.hi, barX0, barX1);

	const barY = yCur + 14;
	sc.line(barX0, barY, barX1, barY, "axis");
	for (const iv of a.stabilityIntervals) {
		const xLo = KX(Math.min(iv.lo, kNr.hi));
		const xHi = KX(Number.isFinite(iv.hi) ? Math.min(iv.hi, kNr.hi) : kNr.hi);
		if (xHi > xLo + 1) {
			sc.rect(xLo, barY - 6, xHi - xLo, 12, "fill");
		}
	}
	// Mark endpoint ticks and current K
	const barMarks = new Set<number>([0]);
	for (const iv of a.stabilityIntervals) {
		barMarks.add(iv.lo);
		if (Number.isFinite(iv.hi) && iv.hi <= kNr.hi) barMarks.add(iv.hi);
	}
	for (const km of [...barMarks].sort((p, q) => p - q)) {
		const px = KX(km);
		sc.line(px, barY - 7, px, barY + 7, "axis");
		lp.tryAdd(sc, px, barY + 18, sig(km), { small: true }, MIN_FIG_X, MAX_FIG_X);
	}
	const curKx = KX(Math.min(s.K, kNr.hi));
	sc.dot(curKx, barY, 4.2);
	lp.placeNear(sc, curKx, barY, `K = ${sig(s.K)}`, { small: true, accent: true }, { x0: MIN_FIG_X, y0: barY - 26, x1: MAX_FIG_X, y1: barY + 26 }, [
		[0, -15, "middle"],
		[10, -15, "start"],
		[-10, -15, "end"],
	]);

	const verdict =
		a.routhRes.nRhp === 0 && a.routhRes.nJw === 0
			? `Stable (0 RHP) · ${fmtRange(a.stabilityIntervals)}`
			: `${a.routhRes.nRhp} RHP, ${a.routhRes.nJw} jω · ${fmtRange(a.stabilityIntervals)}`;
	lp.addFooter(sc, x0 + W / 2, barY + 38, verdict, { small: true, accent: true });

	return sc.finish(theme, id);
}

export function drawControl(s: ControlSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const a = analyzeControl(s);
	if (s.plot === "rootlocus" || s.plot === "pz") return drawRootLocusOrPZ(s, a, theme, id);
	if (s.plot === "nyquist") return drawNyquist(s, a, theme, id);
	if (s.plot === "bode") return drawBodeControl(s, a, theme, id);
	if (s.plot === "routh") return drawRouth(s, a, theme, id);
	return drawTimeResponse(s, a, theme, id);
}

// ─── Interactive controls (at most 3 sliders; every position solves) ───

export function controlControls(s: ControlSpec): Control[] {
	const curLog = Math.round(Math.log10(s.K) * 20) / 20;
	let lo = Math.round((curLog - 1.5) * 20) / 20;
	let hi = Math.round((curLog + 1.5) * 20) / 20;

	// Ensure rootlocus/routh critical gain is reachable if nearby
	if (s.plot === "rootlocus" || s.plot === "routh") {
		const numL = polyMul(s.G.num, s.H.num);
		const denL = polyMul(s.G.den, s.H.den);
		const crossings = findExactJwCrossings(numL, denL);
		if (crossings.length > 0 && crossings[0]!.K > 1e-4) {
			const cLog = Math.log10(crossings[0]!.K);
			if (cLog > hi && cLog <= curLog + 2.5) hi = Math.round((cLog + 0.4) * 20) / 20;
			if (cLog < lo && cLog >= curLog - 2.5) lo = Math.round((cLog - 0.4) * 20) / 20;
		}
	}
	lo = Math.max(-4, lo);
	hi = Math.min(4, hi);
	if (hi <= lo) hi = lo + 1;

	const out: Control[] = [
		{
			key: "K",
			label: "Gain K",
			min: Math.min(s.K, 10 ** lo),
			max: Math.max(s.K, 10 ** hi),
			step: 0.05,
			value: s.K,
			unit: "",
			log: true,
			...(s.plot === "rootlocus" ? { play: true } : {}),
		},
	];

	if (s.secondOrder) {
		const zMin = Math.min(0.05, s.secondOrder.zeta);
		const zMax = Math.max(2, s.secondOrder.zeta);
		out.push({
			key: "zeta",
			label: "Damping ζ",
			min: zMin,
			max: zMax,
			step: 0.05,
			value: s.secondOrder.zeta,
			unit: "",
		});
	}

	if (s.plot === "nyquist" && s.delay > 0) {
		const dMax = Math.max(2, Number((s.delay * 2.5).toPrecision(2)));
		out.push({
			key: "delay",
			label: "Delay τ",
			min: 0,
			max: dMax,
			step: niceStep(dMax, 40),
			value: s.delay,
			unit: "s",
		});
	}

	return out;
}

export function applyControl(s: ControlSpec, key: string, v: number): ControlSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "logK") {
		const nextK = 10 ** Math.max(-6, Math.min(6, v));
		const numL = polyMul(s.G.num, s.H.num);
		const denL = polyMul(s.G.den, s.H.den);
		if (isZeroPoly(polyAdd(denL, polyScale(numL, nextK)))) return s;
		return { ...s, K: nextK };
	}
	if (key === "K" && v > 0) return applyControl(s, "logK", Math.log10(v));
	if (key === "zeta" && s.secondOrder && v >= 0 && v <= 20) {
		const wn = s.secondOrder.wn;
		return {
			...s,
			G: normalizeTF([wn * wn], [1, 2 * v * wn, 0]),
			secondOrder: { zeta: v, wn },
		};
	}
	if (key === "delay" && s.plot === "nyquist" && v >= 0) {
		return { ...s, delay: v };
	}
	return s;
}

export const controlDef: KindDef<ControlSpec> = {
	kind: "control",
	parse: parseControl,
	solve: solveControl,
	draw: drawControl,
	controls: controlControls,
	apply: applyControl,
	summary: "control: root locus, Nyquist, step/impulse/ramp response, pole-zero, Bode, Routh",
	valueNames: [
		"poles_cl*",
		"K_cross*",
		"w_cross*",
		"breakaway*",
		"K_breakaway*",
		"asymptote_sigma",
		"dep_*",
		"arr_*",
		"GM_db",
		"PM",
		"wgc",
		"wpc",
		"N_enc",
		"OS",
		"tr",
		"tp",
		"ts",
		"y_ss",
		"y_peak",
		"ess",
		"Kp",
		"Kv",
		"Ka",
		"K_min",
		"K_max",
		"n_rhp",
		"n_jw",
	],
	topics: [
		"control systems",
		"root locus",
		"Nyquist plot",
		"step response",
		"Routh-Hurwitz",
		"pole-zero map",
		"gain and phase margin",
		"feedback stability",
	],
};
