/**
 * fixplan-k D5: lib/mechanics/poly.ts, polynomials for control figures. Coefficients are in DESCENDING powers
 * ([1, 3, 2] is s² + 3s + 2). Complex numbers are { re, im }.
 *   roots(p) -> {re, im}[] (sorted by re, then im), polyMul, polyAdd, polyDeriv, polyEval(p, z: {re,im}) -> {re,im},
 *   routh(p) -> { rows: number[][], nRhp: number, nJw: number, special: "none" | "zero-row" | "zero-first" }
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { polyAdd, polyDeriv, polyEval, polyMul, roots, routh } from "../lib/mechanics/poly.ts";

const near = (a: number, b: number, tol = 1e-7) => assert.ok(Math.abs(a - b) <= tol, `${a} should be ${b}`);
const sortRoots = (r: { re: number; im: number }[]) => [...r].sort((a, b) => a.re - b.re || a.im - b.im);

describe("poly", () => {
	it("arithmetic", () => {
		assert.deepEqual(polyMul([1, 1], [1, 2]), [1, 3, 2]);
		assert.deepEqual(polyAdd([1, 0, 0], [2, 1]), [1, 2, 1]);
		assert.deepEqual(polyDeriv([1, 6, 11, 6]), [3, 12, 11]);
		const v = polyEval([1, 0, 4], { re: 0, im: 2 });
		near(v.re, 0);
		near(v.im, 0);
	});

	it("real and complex roots", () => {
		const r = sortRoots(roots([1, 6, 11, 6]));
		[-3, -2, -1].forEach((x, i) => { near(r[i]!.re, x); near(r[i]!.im, 0); });
		const c = sortRoots(roots([1, 2, 5]));
		near(c[0]!.re, -1); near(c[0]!.im, -2); near(c[1]!.re, -1); near(c[1]!.im, 2);
		const rep = roots([1, 3, 3, 1]);
		for (const z of rep) { near(z.re, -1, 1e-4); near(z.im, 0, 1e-4); }
		assert.equal(roots([1, 0, 0]).length, 2);
		const hi = roots([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1]);
		assert.equal(hi.length, 10);
		for (const z of hi) near(Math.hypot(z.re, z.im), 1, 1e-7);
	});

	it("Routh: s³ + 2s² + 3s + K is stable for 0 < K < 6", () => {
		assert.equal(routh([1, 2, 3, 1]).nRhp, 0);
		assert.equal(routh([1, 2, 3, 10]).nRhp, 2);
		const first = routh([1, 2, 3, 1]).rows.map((r) => r[0]);
		near(first[0]!, 1); near(first[1]!, 2); near(first[2]!, 2.5); near(first[3]!, 1);
	});

	it("Routh special cases: a zero row (roots on the jω axis) and a zero first element", () => {
		const z = routh([1, 1, 4, 4]); // (s + 1)(s² + 4)
		assert.equal(z.special, "zero-row");
		assert.equal(z.nRhp, 0);
		assert.equal(z.nJw, 2);
		const e = routh([1, 1, 2, 2, 3]); // a zero first element in the s² row; two right-half-plane roots
		assert.equal(e.special, "zero-first");
		assert.equal(e.nRhp, 2);
	});
});
