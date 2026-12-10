/**
 * Polynomial arithmetic, complex root finding, and Routh-Hurwitz stability
 * arrays for control figures. Coefficients are real numbers in descending
 * powers of s (e.g. [1, 3, 2] represents s^2 + 3s + 2); complex values use
 * { re, im } with the right half-plane at re > 0 and the jw axis at re = 0.
 * Routh arrays use a positive epsilon for a zero first element and the
 * auxiliary polynomial's derivative for an all-zero row.
 */
import { SpecError } from "./types.ts";

export interface Complex {
	re: number;
	im: number;
}

export type RouthSpecial = "none" | "zero-row" | "zero-first";

export interface RouthResult {
	rows: number[][];
	nRhp: number;
	nJw: number;
	special: RouthSpecial;
}

const MAX_DEGREE = 20;
const MAX_HALVINGS = 6;
const MAX_ABERTH_ITERS = 500;
const MAX_NEWTON_ITERS = 50;
const MAX_DEFLATION_PASSES = MAX_DEGREE;

const ROOT_CONV_TOL = 1e-13;
const RESIDUAL_ZERO_TOL = 1e-15;
const REAL_CANDIDATE_TOL = 1e-3;
const REAL_RES_FACTOR = 10;
const REAL_RES_FLOOR = 1e-14;
const IMAG_SNAP_TOL = 1e-11;
const CONJ_PAIR_TOL = 1e-9;
const ROUTH_ZERO_TOL = 1e-12;
const ROUTH_EPSILON = 1e-6;
const JW_REAL_TOL = 1e-5;

function cleanZero(x: number): number {
	return x === 0 ? 0 : x;
}

function validatePoly(p: readonly number[]): void {
	if (!Array.isArray(p) || p.length === 0) {
		throw new SpecError("Polynomial coefficients must be a non-empty array of finite numbers.");
	}
	for (let i = 0; i < p.length; i++) {
		const c = p[i];
		if (typeof c !== "number" || !Number.isFinite(c)) {
			throw new SpecError("Polynomial coefficients must all be finite numbers.");
		}
	}
}

function stripLeadingZeros(p: readonly number[]): number[] {
	let start = 0;
	while (start < p.length - 1 && p[start] === 0) start++;
	const out = new Array<number>(p.length - start);
	for (let i = 0; i < out.length; i++) {
		out[i] = cleanZero(p[start + i]!);
	}
	return out;
}

function cAbs(z: Complex): number {
	return Math.hypot(z.re, z.im);
}

function cDiv(aRe: number, aIm: number, bRe: number, bIm: number): Complex {
	if (Math.abs(bRe) >= Math.abs(bIm)) {
		const r = bIm / bRe;
		const d = bRe + bIm * r;
		return { re: (aRe + aIm * r) / d, im: (aIm - aRe * r) / d };
	}
	const r = bRe / bIm;
	const d = bIm + bRe * r;
	return { re: (aRe * r + aIm) / d, im: (aIm * r - aRe) / d };
}

function cSqrt(z: Complex): Complex {
	const r = Math.hypot(z.re, z.im);
	if (r === 0) return { re: 0, im: 0 };
	if (z.re >= 0) {
		const re = Math.sqrt((r + z.re) * 0.5);
		const im = z.im === 0 ? 0 : z.im / (2 * re);
		return { re: cleanZero(re), im: cleanZero(im) };
	}
	const im = (z.im < 0 ? -1 : 1) * Math.sqrt((r - z.re) * 0.5);
	const re = z.im === 0 ? 0 : z.im / (2 * im);
	return { re: cleanZero(re), im: cleanZero(im) };
}

interface EvalInfo {
	pRe: number;
	pIm: number;
	dpRe: number;
	dpIm: number;
	/** Scale-invariant backward residual |p(z)| / sum(|c_i| |z|^{m-i}). */
	relRes: number;
	/** Newton step p(z) / p'(z), or undefined if derivative is zero. */
	newtonStep: Complex | undefined;
}

/**
 * Overflow-safe evaluation of p(z), p'(z), Newton step p(z)/p'(z), and
 * backward residual. Uses u = 1/z reversal whenever |z| > 1.
 */
function evalWithDeriv(c: readonly number[], z: Complex): EvalInfo {
	const m = c.length - 1;
	const az = Math.hypot(z.re, z.im);
	if (az <= 1) {
		let pRe = c[0]!;
		let pIm = 0;
		let dpRe = 0;
		let dpIm = 0;
		let absSum = Math.abs(c[0]!);
		for (let i = 1; i <= m; i++) {
			const ndpRe = dpRe * z.re - dpIm * z.im + pRe;
			const ndpIm = dpRe * z.im + dpIm * z.re + pIm;
			dpRe = ndpRe;
			dpIm = ndpIm;
			const ci = c[i]!;
			const npRe = pRe * z.re - pIm * z.im + ci;
			const npIm = pRe * z.im + pIm * z.re;
			pRe = npRe;
			pIm = npIm;
			absSum = absSum * az + Math.abs(ci);
		}
		const pAbs = Math.hypot(pRe, pIm);
		const relRes = absSum > 0 ? pAbs / absSum : 0;
		const newtonStep = dpRe === 0 && dpIm === 0 ? undefined : cDiv(pRe, pIm, dpRe, dpIm);
		return { pRe, pIm, dpRe, dpIm, relRes, newtonStep };
	}

	const u = cDiv(1, 0, z.re, z.im);
	const au = Math.hypot(u.re, u.im);
	let rRe = c[m]!;
	let rIm = 0;
	let drRe = 0;
	let drIm = 0;
	let absSum = Math.abs(c[m]!);
	for (let i = m - 1; i >= 0; i--) {
		const ndrRe = drRe * u.re - drIm * u.im + rRe;
		const ndrIm = drRe * u.im + drIm * u.re + rIm;
		drRe = ndrRe;
		drIm = ndrIm;
		const ci = c[i]!;
		const nrRe = rRe * u.re - rIm * u.im + ci;
		const nrIm = rRe * u.im + rIm * u.re;
		rRe = nrRe;
		rIm = nrIm;
		absSum = absSum * au + Math.abs(ci);
	}
	const rAbs = Math.hypot(rRe, rIm);
	const relRes = absSum > 0 ? rAbs / absSum : 0;
	// p(z) / p'(z) = z * r(u) / (m * r(u) - u * r'(u))
	const denomRe = m * rRe - (u.re * drRe - u.im * drIm);
	const denomIm = m * rIm - (u.re * drIm + u.im * drRe);
	let newtonStep: Complex | undefined;
	if (denomRe !== 0 || denomIm !== 0) {
		const numRe = z.re * rRe - z.im * rIm;
		const numIm = z.re * rIm + z.im * rRe;
		newtonStep = cDiv(numRe, numIm, denomRe, denomIm);
	}
	return { pRe: rRe, pIm: rIm, dpRe: denomRe, dpIm: denomIm, relRes, newtonStep };
}

function evalRelRes(c: readonly number[], z: Complex): number {
	return evalWithDeriv(c, z).relRes;
}

/** Safeguarded complex Newton polish: only accepts steps that lower backward error. */
function polishComplex(c: readonly number[], start: Complex): Complex {
	let bestZ: Complex = { re: start.re, im: start.im };
	let bestInfo = evalWithDeriv(c, bestZ);
	if (bestInfo.relRes <= RESIDUAL_ZERO_TOL) return bestZ;

	let z: Complex = bestZ;
	let info = bestInfo;
	for (let iter = 0; iter < MAX_NEWTON_ITERS; iter++) {
		const step = info.newtonStep;
		if (!step || !Number.isFinite(step.re) || !Number.isFinite(step.im)) break;
		const nextZ: Complex = { re: z.re - step.re, im: z.im - step.im };
		if (!Number.isFinite(nextZ.re) || !Number.isFinite(nextZ.im)) break;
		const nextInfo = evalWithDeriv(c, nextZ);
		if (nextInfo.relRes < bestInfo.relRes) {
			bestZ = nextZ;
			bestInfo = nextInfo;
			z = nextZ;
			info = nextInfo;
			if (bestInfo.relRes <= RESIDUAL_ZERO_TOL || cAbs(step) <= ROOT_CONV_TOL * Math.max(1, cAbs(z))) {
				break;
			}
		} else {
			break;
		}
	}
	return bestZ;
}

/** Safeguarded real Newton polish on the real axis. */
function polishReal(c: readonly number[], start: number): number {
	let bestX = start;
	let bestInfo = evalWithDeriv(c, { re: bestX, im: 0 });
	if (bestInfo.relRes <= RESIDUAL_ZERO_TOL) return bestX;

	let x = bestX;
	let info = bestInfo;
	for (let iter = 0; iter < MAX_NEWTON_ITERS; iter++) {
		const step = info.newtonStep;
		if (!step || !Number.isFinite(step.re)) break;
		const nextX = x - step.re;
		if (!Number.isFinite(nextX)) break;
		const nextInfo = evalWithDeriv(c, { re: nextX, im: 0 });
		if (nextInfo.relRes < bestInfo.relRes) {
			bestX = nextX;
			bestInfo = nextInfo;
			x = nextX;
			info = nextInfo;
			if (bestInfo.relRes <= RESIDUAL_ZERO_TOL || Math.abs(step.re) <= ROOT_CONV_TOL * Math.max(1, Math.abs(x))) {
				break;
			}
		} else {
			break;
		}
	}
	return bestX;
}

function solveLinear(c: readonly number[]): Complex[] {
	return [{ re: cleanZero(-c[1]! / c[0]!), im: 0 }];
}

function solveQuadratic(c: readonly number[]): Complex[] {
	const a = c[0]!;
	const b = c[1]!;
	const d0 = c[2]!;
	// Scale by max coefficient magnitude to avoid overflow in b^2 - 4ac.
	const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(d0));
	const sa = a / scale;
	const sb = b / scale;
	const sc = d0 / scale;
	const disc = sb * sb - 4 * sa * sc;
	if (disc >= 0) {
		const sd = Math.sqrt(disc);
		const q = -0.5 * (sb + (sb >= 0 ? sd : -sd));
		if (q === 0) return [{ re: 0, im: 0 }, { re: 0, im: 0 }];
		const r1 = q / sa;
		const r2 = sc / q;
		return [{ re: cleanZero(r1), im: 0 }, { re: cleanZero(r2), im: 0 }];
	}
	const re = cleanZero(-sb / (2 * sa));
	const im = Math.sqrt(-disc) / (2 * Math.abs(sa));
	return [{ re, im: -im }, { re, im }];
}

function toMonic(c: readonly number[]): number[] {
	const lead = c[0]!;
	const out = new Array<number>(c.length);
	out[0] = 1;
	for (let i = 1; i < c.length; i++) out[i] = c[i]! / lead;
	return out;
}

/** Deflate monic polynomial c by (s - r); uses forward division for |r| <= 1, backward for |r| > 1. */
function deflateLinear(c: readonly number[], r: number): number[] {
	const d = c.length - 1;
	const b = new Array<number>(d);
	if (Math.abs(r) <= 1) {
		b[0] = c[0]!;
		for (let i = 1; i < d; i++) {
			b[i] = c[i]! + r * b[i - 1]!;
		}
		return toMonic(b);
	}
	b[d - 1] = -c[d]! / r;
	for (let i = d - 1; i >= 1; i--) {
		b[i - 1] = (b[i]! - c[i]!) / r;
	}
	let backwardOk = Number.isFinite(b[0]!) && Math.abs(b[0]! - 1) < 0.5;
	if (backwardOk) {
		for (let i = 1; i < d; i++) {
			if (!Number.isFinite(b[i]!)) {
				backwardOk = false;
				break;
			}
		}
	}
	if (!backwardOk) {
		b[0] = c[0]!;
		for (let i = 1; i < d; i++) b[i] = c[i]! + r * b[i - 1]!;
	}
	return toMonic(b);
}

/** Deflate monic polynomial c by real quadratic (s - z)(s - conj(z)) = s^2 + u*s + v. */
function deflateQuadratic(c: readonly number[], z: Complex): number[] {
	const d = c.length - 1;
	const u = -2 * z.re;
	const v = z.re * z.re + z.im * z.im;
	const b = new Array<number>(d - 1);
	if (v <= 1) {
		b[0] = c[0]!;
		if (d - 1 > 1) b[1] = c[1]! - u * b[0]!;
		for (let i = 2; i < d - 1; i++) {
			b[i] = c[i]! - u * b[i - 1]! - v * b[i - 2]!;
		}
		return toMonic(b);
	}
	b[d - 2] = c[d]! / v;
	if (d - 2 >= 1) b[d - 3] = (c[d - 1]! - u * b[d - 2]!) / v;
	for (let i = d - 2; i >= 2; i--) {
		b[i - 2] = (c[i]! - b[i]! - u * b[i - 1]!) / v;
	}
	let backwardOk = Number.isFinite(b[0]!) && Math.abs(b[0]! - 1) < 0.5;
	if (backwardOk) {
		for (let i = 1; i < d - 1; i++) {
			if (!Number.isFinite(b[i]!)) {
				backwardOk = false;
				break;
			}
		}
	}
	if (!backwardOk) {
		b[0] = c[0]!;
		if (d - 1 > 1) b[1] = c[1]! - u * b[0]!;
		for (let i = 2; i < d - 1; i++) b[i] = c[i]! - u * b[i - 1]! - v * b[i - 2]!;
	}
	return toMonic(b);
}

/** Aberth-Ehrlich simultaneous iteration on a monic polynomial of degree >= 3. */
function aberthEhrlich(c: readonly number[]): { zs: Complex[]; converged: boolean } {
	const d = c.length - 1;
	const center = -c[1]! / d;
	let bound = 0;
	for (let k = 1; k <= d; k++) {
		const v = Math.abs(c[k]!);
		if (v > 0) {
			const rk = Math.pow(v, 1 / k);
			if (rk > bound) bound = rk;
		}
	}
	const radius = Math.max(0.5, 1.5 * bound);
	const zs = new Array<Complex>(d);
	for (let k = 0; k < d; k++) {
		const angle = (2 * Math.PI * k) / d + 0.123456789;
		const rk = radius * (1 + 0.03 * Math.sin(k * 1.7 + 0.5));
		zs[k] = { re: center + rk * Math.cos(angle), im: rk * Math.sin(angle) };
	}

	let converged = false;
	for (let iter = 0; iter < MAX_ABERTH_ITERS; iter++) {
		let maxStep = 0;
		for (let k = 0; k < d; k++) {
			const zk = zs[k]!;
			const info = evalWithDeriv(c, zk);
			if (info.relRes <= RESIDUAL_ZERO_TOL) continue;
			const w = info.newtonStep;
			if (!w || !Number.isFinite(w.re) || !Number.isFinite(w.im)) {
				zs[k] = { re: zk.re + 1e-7 * (k + 1), im: zk.im + 1.3e-7 * (k + 1) };
				maxStep = 1;
				continue;
			}
			let sRe = 0;
			let sIm = 0;
			for (let j = 0; j < d; j++) {
				if (j === k) continue;
				const zj = zs[j]!;
				const dRe = zk.re - zj.re;
				const dIm = zk.im - zj.im;
				if (dRe === 0 && dIm === 0) continue;
				const inv = cDiv(1, 0, dRe, dIm);
				sRe += inv.re;
				sIm += inv.im;
			}
			const denRe = 1 - (w.re * sRe - w.im * sIm);
			const denIm = -(w.re * sIm + w.im * sRe);
			let delta: Complex;
			if (denRe === 0 && denIm === 0) {
				delta = { re: 0.5 * w.re, im: 0.5 * w.im };
			} else {
				delta = cDiv(w.re, w.im, denRe, denIm);
			}
			if (!Number.isFinite(delta.re) || !Number.isFinite(delta.im)) {
				maxStep = 1;
				continue;
			}
			const nextZ: Complex = { re: zk.re - delta.re, im: zk.im - delta.im };
			zs[k] = nextZ;
			const relStep = cAbs(delta) / Math.max(1, cAbs(nextZ));
			if (relStep > maxStep) maxStep = relStep;
		}
		if (maxStep <= ROOT_CONV_TOL) {
			converged = true;
			break;
		}
	}
	return { zs, converged };
}

/** Solve a polynomial of degree >= 3 with non-zero leading and constant terms. */
function solveGeneralRoots(q: readonly number[]): Complex[] {
	const m = q.length - 1;
	const monic = toMonic(q);

	// Geometric root-radius scaling s = rho * w keeps |q0[m]| = 1.
	let rho = Math.pow(Math.abs(monic[m]!), 1 / m);
	let q0: number[] = monic;
	if (Number.isFinite(rho) && rho > 0) {
		const scaled = new Array<number>(m + 1);
		scaled[0] = 1;
		let rhoPow = 1;
		let ok = true;
		for (let k = 1; k <= m; k++) {
			rhoPow *= rho;
			const v = monic[k]! / rhoPow;
			if (!Number.isFinite(v)) {
				ok = false;
				break;
			}
			scaled[k] = v;
		}
		if (ok) q0 = scaled;
		else rho = 1;
	} else {
		rho = 1;
	}

	const found: Complex[] = [];
	let cur = q0;
	for (let pass = 0; pass < MAX_DEFLATION_PASSES && cur.length - 1 > 2; pass++) {
		const { zs, converged } = aberthEhrlich(cur);
		if (converged) {
			for (let k = 0; k < zs.length; k++) {
				found.push(polishComplex(q0, zs[k]!));
			}
			cur = [1];
			break;
		}

		let bestIdx = 0;
		let bestRes = Infinity;
		for (let k = 0; k < zs.length; k++) {
			const r = evalRelRes(cur, zs[k]!);
			if (r < bestRes) {
				bestRes = r;
				bestIdx = k;
			}
		}

		const candidate = polishComplex(cur, zs[bestIdx]!);
		const candRes = evalRelRes(cur, candidate);
		const candScale = Math.max(1, cAbs(candidate));

		let isReal = Math.abs(candidate.im) <= IMAG_SNAP_TOL * candScale;
		let realRoot = candidate.re;
		if (isReal) {
			realRoot = polishReal(cur, candidate.re);
		} else if (Math.abs(candidate.im) <= REAL_CANDIDATE_TOL * candScale) {
			const tried = polishReal(cur, candidate.re);
			const triedRes = evalRelRes(cur, { re: tried, im: 0 });
			if (triedRes <= Math.max(REAL_RES_FACTOR * candRes, REAL_RES_FLOOR)) {
				isReal = true;
				realRoot = tried;
			}
		}

		if (isReal) {
			const polished = polishReal(q0, realRoot);
			found.push({ re: polished, im: 0 });
			cur = deflateLinear(cur, realRoot);
		} else {
			const polished = polishComplex(q0, candidate);
			found.push(polished);
			found.push({ re: polished.re, im: -polished.im });
			cur = deflateQuadratic(cur, candidate);
		}
	}

	if (cur.length - 1 === 2) {
		for (const z of solveQuadratic(cur)) {
			found.push(polishComplex(q0, z));
		}
	} else if (cur.length - 1 === 1) {
		const r = solveLinear(cur)[0]!;
		found.push({ re: polishReal(q0, r.re), im: 0 });
	}

	for (let i = 0; i < found.length; i++) {
		const z = found[i]!;
		found[i] = { re: z.re * rho, im: z.im * rho };
	}
	return found;
}

/** Snap tiny imaginary noise on real roots and pair complex conjugates symmetrically. */
function canonicalizeRoots(raw: Complex[]): Complex[] {
	const cleaned = raw.map((z) => {
		const im = Math.abs(z.im) <= IMAG_SNAP_TOL * Math.abs(z.re) ? 0 : z.im;
		return { re: cleanZero(z.re), im: cleanZero(im) };
	});

	const used = new Array<boolean>(cleaned.length).fill(false);
	for (let i = 0; i < cleaned.length; i++) {
		if (used[i] || cleaned[i]!.im === 0) continue;
		const zi = cleaned[i]!;
		let bestJ = -1;
		let bestDist = Infinity;
		const tol = CONJ_PAIR_TOL * cAbs(zi);
		for (let j = i + 1; j < cleaned.length; j++) {
			if (used[j] || cleaned[j]!.im === 0) continue;
			const zj = cleaned[j]!;
			if (zi.im * zj.im >= 0) continue;
			const dist = Math.hypot(zi.re - zj.re, zi.im + zj.im);
			if (dist <= tol && dist < bestDist) {
				bestDist = dist;
				bestJ = j;
			}
		}
		if (bestJ !== -1) {
			const zj = cleaned[bestJ]!;
			const avgRe = cleanZero(0.5 * (zi.re + zj.re));
			const avgIm = 0.5 * (Math.abs(zi.im) + Math.abs(zj.im));
			cleaned[i] = { re: avgRe, im: -avgIm };
			cleaned[bestJ] = { re: avgRe, im: avgIm };
			used[i] = true;
			used[bestJ] = true;
		}
	}

	cleaned.sort((a, b) => a.re - b.re || a.im - b.im);
	return cleaned;
}

/** Add two real polynomials in descending-power form. */
export function polyAdd(a: readonly number[], b: readonly number[]): number[] {
	validatePoly(a);
	validatePoly(b);
	const len = Math.max(a.length, b.length);
	const offA = len - a.length;
	const offB = len - b.length;
	const out = new Array<number>(len);
	for (let i = 0; i < len; i++) {
		const av = i >= offA ? a[i - offA]! : 0;
		const bv = i >= offB ? b[i - offB]! : 0;
		const sum = av + bv;
		if (!Number.isFinite(sum)) throw new SpecError("Polynomial addition overflowed finite range.");
		out[i] = cleanZero(sum);
	}
	return stripLeadingZeros(out);
}

/** Multiply two real polynomials in descending-power form. */
export function polyMul(a: readonly number[], b: readonly number[]): number[] {
	validatePoly(a);
	validatePoly(b);
	const sa = stripLeadingZeros(a);
	const sb = stripLeadingZeros(b);
	if ((sa.length === 1 && sa[0] === 0) || (sb.length === 1 && sb[0] === 0)) return [0];
	const out = new Array<number>(sa.length + sb.length - 1).fill(0);
	for (let i = 0; i < sa.length; i++) {
		const ai = sa[i]!;
		if (ai === 0) continue;
		for (let j = 0; j < sb.length; j++) {
			const prod = ai * sb[j]!;
			const sum = out[i + j]! + prod;
			if (!Number.isFinite(sum)) throw new SpecError("Polynomial multiplication overflowed finite range.");
			out[i + j] = sum;
		}
	}
	return stripLeadingZeros(out);
}

/** Differentiate a real polynomial in descending-power form. */
export function polyDeriv(p: readonly number[]): number[] {
	validatePoly(p);
	const trimmed = stripLeadingZeros(p);
	const deg = trimmed.length - 1;
	if (deg <= 0) return [0];
	const out = new Array<number>(deg);
	for (let i = 0; i < deg; i++) {
		const v = trimmed[i]! * (deg - i);
		if (!Number.isFinite(v)) throw new SpecError("Polynomial derivative overflowed finite range.");
		out[i] = cleanZero(v);
	}
	return stripLeadingZeros(out);
}

/** Evaluate a real polynomial at a complex number z using Horner's method. */
export function polyEval(p: readonly number[], z: Complex): Complex {
	validatePoly(p);
	if (
		typeof z !== "object" ||
		z === null ||
		typeof z.re !== "number" ||
		typeof z.im !== "number" ||
		!Number.isFinite(z.re) ||
		!Number.isFinite(z.im)
	) {
		throw new SpecError("Evaluation point must have finite real and imaginary parts.");
	}
	let re = 0;
	let im = 0;
	for (let i = 0; i < p.length; i++) {
		const nextRe = re * z.re - im * z.im + p[i]!;
		const nextIm = re * z.im + im * z.re;
		re = nextRe;
		im = nextIm;
	}
	return { re: cleanZero(re), im: cleanZero(im) };
}

/**
 * Find all complex roots of a real polynomial up to degree 20, sorted by
 * real part then imaginary part. Leading zeros are stripped and trailing
 * zero coefficients produce the corresponding multiplicity of zero roots.
 */
export function roots(p: readonly number[]): Complex[] {
	validatePoly(p);
	const trimmed = stripLeadingZeros(p);
	if (trimmed.length === 1 && trimmed[0] === 0) {
		throw new SpecError("Zero polynomial has no finite set of roots.");
	}
	const degree = trimmed.length - 1;
	if (degree > MAX_DEGREE) {
		throw new SpecError(`Polynomial degree ${degree} exceeds the maximum supported degree of ${MAX_DEGREE}.`);
	}
	if (degree === 0) return [];

	// Factor out s^k from trailing zero coefficients.
	let end = trimmed.length - 1;
	let zeroCount = 0;
	while (end > 0 && trimmed[end] === 0) {
		end--;
		zeroCount++;
	}
	const reduced0 = trimmed.slice(0, end + 1);

	// Halve degree repeatedly for even polynomials (s -> s^2).
	let reduced = reduced0;
	let halvings = 0;
	for (let step = 0; step < MAX_HALVINGS; step++) {
		const d = reduced.length - 1;
		if (d < 4 || d % 2 !== 0) break;
		let isEven = true;
		for (let i = 1; i < d; i += 2) {
			if (reduced[i] !== 0) {
				isEven = false;
				break;
			}
		}
		if (!isEven) break;
		const half = new Array<number>(d / 2 + 1);
		for (let i = 0; i <= d / 2; i++) half[i] = reduced[2 * i]!;
		reduced = half;
		halvings++;
	}

	const remDeg = reduced.length - 1;
	let found: Complex[];
	if (remDeg === 0) found = [];
	else if (remDeg === 1) found = solveLinear(reduced);
	else if (remDeg === 2) found = solveQuadratic(reduced);
	else found = solveGeneralRoots(reduced);

	for (let step = 0; step < halvings; step++) {
		const expanded: Complex[] = [];
		for (let i = 0; i < found.length; i++) {
			const w = cSqrt(found[i]!);
			expanded.push(w);
			expanded.push({ re: cleanZero(-w.re), im: cleanZero(-w.im) });
		}
		found = expanded;
	}

	for (let k = 0; k < zeroCount; k++) {
		found.push({ re: 0, im: 0 });
	}
	return canonicalizeRoots(found);
}

/**
 * Build the Routh-Hurwitz array for a real polynomial, counting right
 * half-plane roots from first-column sign changes and jw-axis roots from
 * the auxiliary polynomial whenever an all-zero row appears.
 */
export function routh(p: readonly number[]): RouthResult {
	validatePoly(p);
	const coeffs = stripLeadingZeros(p);
	if (coeffs.length === 1 && coeffs[0] === 0) {
		throw new SpecError("Zero polynomial does not have a Routh array.");
	}
	const n = coeffs.length - 1;
	if (n > MAX_DEGREE) {
		throw new SpecError(`Polynomial degree ${n} exceeds the maximum supported degree of ${MAX_DEGREE}.`);
	}
	if (n === 0) {
		return { rows: [[coeffs[0]!]], nRhp: 0, nJw: 0, special: "none" };
	}

	let maxCoeff = 0;
	for (let i = 0; i < coeffs.length; i++) {
		const a = Math.abs(coeffs[i]!);
		if (a > maxCoeff) maxCoeff = a;
	}

	const rows: number[][] = [];
	const row0Len = Math.floor(n / 2) + 1;
	const row0 = new Array<number>(row0Len);
	for (let j = 0; j < row0Len; j++) row0[j] = coeffs[2 * j]!;
	rows.push(row0);

	const row1Len = Math.floor((n - 1) / 2) + 1;
	const row1 = new Array<number>(row1Len);
	for (let j = 0; j < row1Len; j++) row1[j] = coeffs[2 * j + 1]!;
	rows.push(row1);

	let special: RouthSpecial = "none";
	let nJw = 0;
	let countedAux = false;

	const handleZeroRow = (rowIndex: number): number[] => {
		if (special !== "zero-row") special = "zero-row";
		const prev = rows[rowIndex - 1]!;
		const auxDeg = n - (rowIndex - 1);
		if (!countedAux) {
			countedAux = true;
			const aux = new Array<number>(auxDeg + 1).fill(0);
			for (let j = 0; j < prev.length; j++) aux[2 * j] = prev[j]!;
			const auxRoots = roots(aux);
			for (let k = 0; k < auxRoots.length; k++) {
				const z = auxRoots[k]!;
				const mag = cAbs(z);
				if (mag === 0 || Math.abs(z.re) <= JW_REAL_TOL * mag) nJw++;
			}
		}
		const derivLen = Math.floor((auxDeg - 1) / 2) + 1;
		const derivRow = new Array<number>(derivLen);
		for (let j = 0; j < derivLen; j++) {
			derivRow[j] = cleanZero((prev[j] ?? 0) * (auxDeg - 2 * j));
		}
		return derivRow;
	};

	const normalizeRow = (rowIndex: number, row: number[], scales: readonly number[]): number[] => {
		let allZero = true;
		let rowMax = 0;
		for (let j = 0; j < row.length; j++) {
			const v = row[j]!;
			const s = scales[j]!;
			if (Math.abs(v) <= ROUTH_ZERO_TOL * s) {
				row[j] = 0;
			} else {
				allZero = false;
				const av = Math.abs(v);
				if (av > rowMax) rowMax = av;
			}
		}
		if (allZero) return handleZeroRow(rowIndex);
		if (row[0] === 0) {
			if (special === "none") special = "zero-first";
			row[0] = ROUTH_EPSILON * (rowMax > 0 ? rowMax : 1);
		}
		return row;
	};

	// Check row 1 (s^(n-1)) for special cases before building rows 2..n.
	const row1Scales = new Array<number>(row1Len).fill(maxCoeff);
	rows[1] = normalizeRow(1, rows[1]!, row1Scales);

	for (let r = 2; r <= n; r++) {
		const prev2 = rows[r - 2]!;
		const prev1 = rows[r - 1]!;
		const pivot = prev1[0]!;
		const ratio = prev2[0]! / pivot;
		const len = Math.floor((n - r) / 2) + 1;
		const row = new Array<number>(len);
		const scales = new Array<number>(len);
		for (let j = 0; j < len; j++) {
			const a = prev2[j + 1] ?? 0;
			const b = prev1[j + 1] ?? 0;
			const t2 = ratio * b;
			const val = a - t2;
			if (!Number.isFinite(val)) {
				throw new SpecError("Routh array calculation overflowed finite range.");
			}
			row[j] = cleanZero(val);
			scales[j] = Math.abs(a) + Math.abs(t2);
		}
		rows.push(normalizeRow(r, row, scales));
	}

	let nRhp = 0;
	let prevSign = 0;
	for (let r = 0; r < rows.length; r++) {
		const v = rows[r]![0]!;
		const s = v > 0 ? 1 : v < 0 ? -1 : 0;
		if (s !== 0) {
			if (prevSign !== 0 && s !== prevSign) nRhp++;
			prevSign = s;
		}
	}

	return { rows, nRhp, nJw, special };
}
