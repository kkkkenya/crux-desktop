/**
 * Complex arithmetic and complex LU factorization with scaled partial pivoting.
 *
 * Conventions:
 * - Complex numbers are stored as Cartesian pairs `{ re, im }`.
 * - Polar conversion `cFromPolar(mag, phaseDeg)` uses `mag * (cos(phase) + j sin(phase))` with phase in degrees.
 * - Matrices are stored in row-major flat `Float64Array` pairs `(re, im)` of length `size * size`.
 */

/** Default relative pivot threshold (vs. row infinity-norm) below which a matrix is treated as singular. */
export const DEFAULT_PIVOT_REL_TOL = 1e-12;

const DEG_TO_RAD = Math.PI / 180;

export interface Complex {
	re: number;
	im: number;
}

export interface ComplexLU {
	readonly size: number;
	readonly luRe: Float64Array;
	readonly luIm: Float64Array;
	readonly perm: Int32Array;
}

export interface ComplexVector {
	readonly re: Float64Array;
	readonly im: Float64Array;
}

/** Normalize `-0` to `0` while preserving all other IEEE-754 values. */
export function cleanZero(x: number): number {
	return x === 0 ? 0 : x;
}

/** Construct a Cartesian complex number with `-0` normalized to `0`. */
export function complex(re: number, im = 0): Complex {
	return { re: cleanZero(re), im: cleanZero(im) };
}

/** Construct a complex phasor from magnitude and phase angle in degrees. */
export function cFromPolar(mag: number, phaseDeg = 0): Complex {
	if (phaseDeg === 0) {
		return complex(mag, 0);
	}
	const rad = phaseDeg * DEG_TO_RAD;
	return complex(mag * Math.cos(rad), mag * Math.sin(rad));
}

export function cAdd(a: Complex, b: Complex): Complex {
	return complex(a.re + b.re, a.im + b.im);
}

export function cSub(a: Complex, b: Complex): Complex {
	return complex(a.re - b.re, a.im - b.im);
}

export function cMul(a: Complex, b: Complex): Complex {
	return complex(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
}

/** Overflow-safe complex division (Smith's formula). */
export function cDiv(a: Complex, b: Complex): Complex {
	if (Math.abs(b.re) >= Math.abs(b.im)) {
		const r = b.im / b.re;
		const d = b.re + b.im * r;
		return complex((a.re + a.im * r) / d, (a.im - a.re * r) / d);
	}
	const r = b.re / b.im;
	const d = b.im + b.re * r;
	return complex((a.re * r + a.im) / d, (a.im * r - a.re) / d);
}

export function cScale(a: Complex, s: number): Complex {
	return complex(a.re * s, a.im * s);
}

export function cNeg(a: Complex): Complex {
	return complex(-a.re, -a.im);
}

export function cConj(a: Complex): Complex {
	return complex(a.re, -a.im);
}

export function cAbs(a: Complex): number {
	return Math.hypot(a.re, a.im);
}

/**
 * Doolittle LU factorization `P * A = L * U` with row-equilibrated partial pivoting.
 * Returns `null` if the matrix is singular or non-finite.
 */
export function complexLU(
	size: number,
	aRe: Float64Array,
	aIm: Float64Array,
	pivotRelTol = DEFAULT_PIVOT_REL_TOL,
): ComplexLU | null {
	const luRe = new Float64Array(aRe);
	const luIm = new Float64Array(aIm);
	const perm = new Int32Array(size);
	const rowScale = new Float64Array(size);

	for (let i = 0; i < size; i++) {
		perm[i] = i;
		let maxMag = 0;
		const rowOffset = i * size;
		for (let j = 0; j < size; j++) {
			const mag = Math.hypot(luRe[rowOffset + j]!, luIm[rowOffset + j]!);
			if (mag > maxMag) {
				maxMag = mag;
			}
		}
		if (!Number.isFinite(maxMag) || maxMag === 0) {
			return null;
		}
		rowScale[i] = maxMag;
	}

	for (let k = 0; k < size; k++) {
		let bestRow = k;
		let bestScore = -1;
		let bestMag = 0;

		for (let i = k; i < size; i++) {
			const idx = i * size + k;
			const mag = Math.hypot(luRe[idx]!, luIm[idx]!);
			const score = mag / rowScale[i]!;
			if (score > bestScore) {
				bestScore = score;
				bestRow = i;
				bestMag = mag;
			}
		}

		if (!Number.isFinite(bestScore) || bestMag === 0 || bestScore <= pivotRelTol) {
			return null;
		}

		if (bestRow !== k) {
			const rowK = k * size;
			const rowP = bestRow * size;
			for (let j = 0; j < size; j++) {
				const tmpRe = luRe[rowK + j]!;
				luRe[rowK + j] = luRe[rowP + j]!;
				luRe[rowP + j] = tmpRe;

				const tmpIm = luIm[rowK + j]!;
				luIm[rowK + j] = luIm[rowP + j]!;
				luIm[rowP + j] = tmpIm;
			}
			const tmpPerm = perm[k]!;
			perm[k] = perm[bestRow]!;
			perm[bestRow] = tmpPerm;

			const tmpScale = rowScale[k]!;
			rowScale[k] = rowScale[bestRow]!;
			rowScale[bestRow] = tmpScale;
		}

		const rowK = k * size;
		const pivRe = luRe[rowK + k]!;
		const pivIm = luIm[rowK + k]!;
		const pivReDom = Math.abs(pivRe) >= Math.abs(pivIm);
		const pivRatio = pivReDom ? pivIm / pivRe : pivRe / pivIm;
		const pivDenom = pivReDom ? pivRe + pivIm * pivRatio : pivIm + pivRe * pivRatio;

		for (let i = k + 1; i < size; i++) {
			const rowI = i * size;
			const aReIK = luRe[rowI + k]!;
			const aImIK = luIm[rowI + k]!;
			if (aReIK === 0 && aImIK === 0) {
				continue;
			}

			const lRe = pivReDom
				? (aReIK + aImIK * pivRatio) / pivDenom
				: (aReIK * pivRatio + aImIK) / pivDenom;
			const lIm = pivReDom
				? (aImIK - aReIK * pivRatio) / pivDenom
				: (aImIK * pivRatio - aReIK) / pivDenom;

			luRe[rowI + k] = lRe;
			luIm[rowI + k] = lIm;

			for (let j = k + 1; j < size; j++) {
				const uRe = luRe[rowK + j]!;
				const uIm = luIm[rowK + j]!;
				if (uRe === 0 && uIm === 0) {
					continue;
				}
				luRe[rowI + j] = luRe[rowI + j]! - (lRe * uRe - lIm * uIm);
				luIm[rowI + j] = luIm[rowI + j]! - (lRe * uIm + lIm * uRe);
			}
		}
	}

	return { size, luRe, luIm, perm };
}

/** Solve `A * x = b` using a precomputed complex LU factorization. */
export function complexLUSolve(
	lu: ComplexLU,
	bRe: Float64Array,
	bIm: Float64Array,
): ComplexVector {
	const { size, luRe, luIm, perm } = lu;
	const xRe = new Float64Array(size);
	const xIm = new Float64Array(size);

	// Forward substitution: L * y = P * b
	for (let i = 0; i < size; i++) {
		const pi = perm[i]!;
		let sumRe = bRe[pi]!;
		let sumIm = bIm[pi]!;
		const rowI = i * size;
		for (let j = 0; j < i; j++) {
			const lRe = luRe[rowI + j]!;
			const lIm = luIm[rowI + j]!;
			if (lRe === 0 && lIm === 0) {
				continue;
			}
			const yRe = xRe[j]!;
			const yIm = xIm[j]!;
			sumRe -= lRe * yRe - lIm * yIm;
			sumIm -= lRe * yIm + lIm * yRe;
		}
		xRe[i] = sumRe;
		xIm[i] = sumIm;
	}

	// Back substitution: U * x = y
	for (let i = size - 1; i >= 0; i--) {
		let sumRe = xRe[i]!;
		let sumIm = xIm[i]!;
		const rowI = i * size;
		for (let j = i + 1; j < size; j++) {
			const uRe = luRe[rowI + j]!;
			const uIm = luIm[rowI + j]!;
			if (uRe === 0 && uIm === 0) {
				continue;
			}
			const vRe = xRe[j]!;
			const vIm = xIm[j]!;
			sumRe -= uRe * vRe - uIm * vIm;
			sumIm -= uRe * vIm + uIm * vRe;
		}

		const dRe = luRe[rowI + i]!;
		const dIm = luIm[rowI + i]!;
		if (Math.abs(dRe) >= Math.abs(dIm)) {
			const r = dIm / dRe;
			const d = dRe + dIm * r;
			xRe[i] = (sumRe + sumIm * r) / d;
			xIm[i] = (sumIm - sumRe * r) / d;
		} else {
			const r = dRe / dIm;
			const d = dIm + dRe * r;
			xRe[i] = (sumRe * r + sumIm) / d;
			xIm[i] = (sumIm * r - sumRe) / d;
		}
	}

	return { re: xRe, im: xIm };
}
