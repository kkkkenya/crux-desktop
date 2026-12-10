/**
 * Dense linear algebra helpers for lib/mechanics/stiffness.ts:
 * LU factorization with partial pivoting, triangular solve, rank/singularity
 * checking, nullspace vector extraction, and symmetric diagonal equilibration.
 *
 * Conventions: matrices are stored in row-major order as flat length-(n*n) arrays;
 * vectors have length n. Invalid dimensions or non-finite values throw SpecError.
 */
import { SpecError } from "./types.ts";

export const MAX_MATRIX_SIZE = 512;
export const DEFAULT_SINGULAR_TOL = 1e-12;
const MAX_REFINEMENT_ITERS = 2;
const REFINEMENT_STOP_TOL = 1e-14;

export interface LUFactor {
	readonly n: number;
	readonly lu: Float64Array;
	readonly piv: Int32Array;
	readonly singular: boolean;
	readonly singularCol: number;
	readonly rank: number;
	readonly minPivotRatio: number;
}

export type EquilibratedSolveResult =
	| { readonly ok: true; readonly x: Float64Array; readonly rank: number }
	| { readonly ok: false; readonly singularIndex: number; readonly nullVector: Float64Array; readonly rank: number };

function checkDimension(n: number): void {
	if (!Number.isInteger(n) || n < 0 || n > MAX_MATRIX_SIZE) {
		throw new SpecError(`Matrix size must be an integer between 0 and ${MAX_MATRIX_SIZE}.`);
	}
}

/** Dense LU factorization with partial pivoting (P * A = L * U) and rank/singularity check. */
export function luFactorize(matrix: ArrayLike<number>, n: number, tol = DEFAULT_SINGULAR_TOL): LUFactor {
	checkDimension(n);
	if (matrix.length !== n * n) {
		throw new SpecError(`Expected a ${n}x${n} matrix (${n * n} entries), got ${matrix.length}.`);
	}
	if (!Number.isFinite(tol) || tol < 0) {
		throw new SpecError("Singularity tolerance must be a non-negative finite number.");
	}
	if (n === 0) {
		return {
			n: 0,
			lu: new Float64Array(0),
			piv: new Int32Array(0),
			singular: false,
			singularCol: -1,
			rank: 0,
			minPivotRatio: 1,
		};
	}

	const lu = new Float64Array(n * n);
	let maxAbs = 0;
	for (let i = 0; i < n * n; i++) {
		const v = matrix[i]!;
		if (!Number.isFinite(v)) {
			throw new SpecError("Matrix contains a non-finite entry.");
		}
		lu[i] = v;
		const av = Math.abs(v);
		if (av > maxAbs) maxAbs = av;
	}

	const piv = new Int32Array(n);
	for (let i = 0; i < n; i++) piv[i] = i;

	if (maxAbs === 0) {
		return { n, lu, piv, singular: true, singularCol: 0, rank: 0, minPivotRatio: 0 };
	}

	const pivotCutoff = tol * maxAbs;
	let singular = false;
	let singularCol = -1;
	let pivotRow = 0;
	let minPivotRatio = 1;

	for (let k = 0; k < n; k++) {
		let p = pivotRow;
		let best = pivotRow < n ? Math.abs(lu[pivotRow * n + k]!) : 0;
		for (let i = pivotRow + 1; i < n; i++) {
			const cand = Math.abs(lu[i * n + k]!);
			if (cand > best) {
				best = cand;
				p = i;
			}
		}

		const ratio = best / maxAbs;
		if (ratio < minPivotRatio) minPivotRatio = ratio;

		if (best <= pivotCutoff) {
			if (!singular) {
				singular = true;
				singularCol = k;
			}
			continue;
		}

		if (p !== pivotRow) {
			const rowK = pivotRow * n;
			const rowP = p * n;
			for (let j = 0; j < n; j++) {
				const tmp = lu[rowK + j]!;
				lu[rowK + j] = lu[rowP + j]!;
				lu[rowP + j] = tmp;
			}
			const tmpPiv = piv[pivotRow]!;
			piv[pivotRow] = piv[p]!;
			piv[p] = tmpPiv;
		}

		const rowK = pivotRow * n;
		const pivot = lu[rowK + k]!;
		for (let i = pivotRow + 1; i < n; i++) {
			const rowI = i * n;
			const factor = lu[rowI + k]! / pivot;
			lu[rowI + k] = factor;
			for (let j = k + 1; j < n; j++) {
				lu[rowI + j] = lu[rowI + j]! - factor * lu[rowK + j]!;
			}
		}
		pivotRow++;
	}

	return { n, lu, piv, singular, singularCol, rank: pivotRow, minPivotRatio };
}

/** Solve A * x = rhs using a previously computed LU factorization. */
export function luSolve(factor: LUFactor, rhs: ArrayLike<number>): Float64Array {
	const { n, lu, piv, singular } = factor;
	if (rhs.length !== n) {
		throw new SpecError(`Expected right-hand side of length ${n}, got ${rhs.length}.`);
	}
	if (n === 0) return new Float64Array(0);
	if (singular) {
		throw new SpecError("Linear system is singular and cannot be solved.");
	}

	const x = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const v = rhs[piv[i]!]!;
		if (!Number.isFinite(v)) {
			throw new SpecError("Right-hand side contains a non-finite entry.");
		}
		x[i] = v;
	}

	// Forward substitution: L * y = P * rhs (L has unit diagonal).
	for (let i = 1; i < n; i++) {
		const rowI = i * n;
		let sum = x[i]!;
		for (let j = 0; j < i; j++) {
			sum -= lu[rowI + j]! * x[j]!;
		}
		x[i] = sum;
	}

	// Back substitution: U * x = y.
	for (let i = n - 1; i >= 0; i--) {
		const rowI = i * n;
		let sum = x[i]!;
		for (let j = i + 1; j < n; j++) {
			sum -= lu[rowI + j]! * x[j]!;
		}
		const diag = lu[rowI + i]!;
		const val = sum / diag;
		if (!Number.isFinite(val)) {
			throw new SpecError("Linear solve produced a non-finite value.");
		}
		x[i] = val;
	}

	return x;
}

/** Extract an approximate non-zero nullspace vector from the first singular column of U. */
export function luNullVector(factor: LUFactor): Float64Array | null {
	const { n, lu, singular, singularCol } = factor;
	if (!singular || singularCol < 0 || singularCol >= n) return null;

	const z = new Float64Array(n);
	z[singularCol] = 1;
	for (let i = singularCol - 1; i >= 0; i--) {
		const rowI = i * n;
		let sum = -lu[rowI + singularCol]!;
		for (let j = i + 1; j < singularCol; j++) {
			sum -= lu[rowI + j]! * z[j]!;
		}
		const diag = lu[rowI + i]!;
		if (diag === 0 || !Number.isFinite(diag)) return null;
		const val = sum / diag;
		if (!Number.isFinite(val)) return null;
		z[i] = val;
	}
	return z;
}

/** Factorize and solve A * x = rhs in one step. */
export function solveLinear(
	matrix: ArrayLike<number>,
	rhs: ArrayLike<number>,
	n: number,
	tol = DEFAULT_SINGULAR_TOL,
): Float64Array {
	const factor = luFactorize(matrix, n, tol);
	return luSolve(factor, rhs);
}

/**
 * Solve a symmetric positive semi-definite stiffness system A * x = rhs using
 * diagonal equilibration D^-1 A D^-1 (D_i = sqrt(A_ii)) so mixed axial/bending
 * scales do not trigger false singularity. Returns a nullspace mode if singular.
 */
export function solveSymmetricEquilibrated(
	matrix: ArrayLike<number>,
	rhs: ArrayLike<number>,
	n: number,
	tol = DEFAULT_SINGULAR_TOL,
): EquilibratedSolveResult {
	checkDimension(n);
	if (matrix.length !== n * n) {
		throw new SpecError(`Expected a ${n}x${n} matrix (${n * n} entries), got ${matrix.length}.`);
	}
	if (rhs.length !== n) {
		throw new SpecError(`Expected right-hand side of length ${n}, got ${rhs.length}.`);
	}
	if (n === 0) {
		return { ok: true, x: new Float64Array(0), rank: 0 };
	}

	const invSqrtD = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const d = matrix[i * n + i]!;
		if (!Number.isFinite(d)) {
			throw new SpecError("Matrix contains a non-finite diagonal entry.");
		}
		if (!(d > 0)) {
			const nullVector = new Float64Array(n);
			nullVector[i] = 1;
			return { ok: false, singularIndex: i, nullVector, rank: 0 };
		}
		invSqrtD[i] = 1 / Math.sqrt(d);
	}

	const scaled = new Float64Array(n * n);
	const scaledRhs = new Float64Array(n);
	let rhsNorm = 0;
	for (let i = 0; i < n; i++) {
		const si = invSqrtD[i]!;
		const bi = rhs[i]!;
		if (!Number.isFinite(bi)) {
			throw new SpecError("Right-hand side contains a non-finite entry.");
		}
		const sbi = bi * si;
		scaledRhs[i] = sbi;
		if (Math.abs(sbi) > rhsNorm) rhsNorm = Math.abs(sbi);
		const rowI = i * n;
		for (let j = 0; j < n; j++) {
			scaled[rowI + j] = matrix[rowI + j]! * si * invSqrtD[j]!;
		}
	}

	const factor = luFactorize(scaled, n, tol);
	if (factor.singular) {
		const rawNull = luNullVector(factor);
		const nullVector = new Float64Array(n);
		if (rawNull) {
			for (let i = 0; i < n; i++) {
				nullVector[i] = rawNull[i]! * invSqrtD[i]!;
			}
		} else {
			nullVector[factor.singularCol] = 1;
		}
		return { ok: false, singularIndex: factor.singularCol, nullVector, rank: factor.rank };
	}

	const y = luSolve(factor, scaledRhs);

	// Bounded iterative refinement on the equilibrated system when RHS is non-zero.
	if (rhsNorm > 0) {
		const res = new Float64Array(n);
		let prevErr = Infinity;
		for (let iter = 0; iter < MAX_REFINEMENT_ITERS; iter++) {
			let resNorm = 0;
			for (let i = 0; i < n; i++) {
				const rowI = i * n;
				let ax = 0;
				for (let j = 0; j < n; j++) {
					ax += scaled[rowI + j]! * y[j]!;
				}
				const ri = scaledRhs[i]! - ax;
				res[i] = ri;
				const ari = Math.abs(ri);
				if (ari > resNorm) resNorm = ari;
			}
			if (resNorm <= REFINEMENT_STOP_TOL * rhsNorm || resNorm >= prevErr) break;
			prevErr = resNorm;
			const dy = luSolve(factor, res);
			for (let i = 0; i < n; i++) {
				y[i] = y[i]! + dy[i]!;
			}
		}
	}

	const x = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		x[i] = y[i]! * invSqrtD[i]!;
	}
	return { ok: true, x, rank: factor.rank };
}
