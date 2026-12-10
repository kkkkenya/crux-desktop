/**
 * fixplan-k D5: lib/mechanics/iapws97.ts, water and steam properties (IAPWS-IF97 regions 1, 2 and 4).
 * Units: p in MPa, T in K, h and u in kJ/kg, s in kJ/(kg·K), v in m³/kg.
 *   region1(T, p), region2(T, p) -> { v, h, s, u }; psat(T) -> MPa; Tsat(p) -> K;
 *   props_pT(p, T) picks the region; T_ph(p, h), T_ps(p, s) (backward or iterative, either is fine);
 *   sat(p) -> { T, hf, hg, sf, sg, vf, vg }
 * Expected values are the verification tables in the IAPWS-IF97 release (Tables 5, 15 and 35).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { psat, region1, region2, sat, Tsat, T_ph, T_ps } from "../lib/mechanics/iapws97.ts";

const rel = (a: number, b: number, tol = 1e-8) => assert.ok(Math.abs(a - b) <= tol * Math.abs(b), `${a} should be ${b}`);

describe("IAPWS-IF97", () => {
	it("region 1 (Table 5)", () => {
		const a = region1(300, 3);
		rel(a.v, 0.100215168e-2); rel(a.h, 0.115331273e3); rel(a.s, 0.392294792);
		const b = region1(300, 80);
		rel(b.v, 0.971180894e-3); rel(b.h, 0.184142828e3); rel(b.s, 0.368563852);
		const c = region1(500, 3);
		rel(c.v, 0.120241800e-2); rel(c.h, 0.975542239e3); rel(c.s, 0.258041912e1);
	});
	it("region 2 (Table 15)", () => {
		const a = region2(300, 0.0035);
		rel(a.v, 0.394913866e2); rel(a.h, 0.254991145e4); rel(a.s, 0.852238967e1);
		const b = region2(700, 0.0035);
		rel(b.v, 0.923015898e2); rel(b.h, 0.333568375e4); rel(b.s, 0.101749996e2);
		const c = region2(700, 30);
		rel(c.v, 0.542946619e-2); rel(c.h, 0.263149474e4); rel(c.s, 0.517540298e1);
	});
	it("saturation line (Table 35)", () => {
		rel(psat(300), 0.353658941e-2);
		rel(psat(500), 0.263889776e1);
		rel(Tsat(0.1), 0.372755919e3);
		rel(Tsat(10), 0.584149488e3);
	});
	it("sat(p) and inverse lookups agree with the forward equations", () => {
		const s = sat(0.01);
		rel(s.T, Tsat(0.01));
		assert.ok(Math.abs(s.hf - 191.8) < 0.2 && Math.abs(s.hg - 2583.9) < 0.5, `${s.hf} ${s.hg}`);
		const st = region2(623.15, 3);
		rel(T_ph(3, st.h), 623.15, 1e-6);
		rel(T_ps(3, st.s), 623.15, 1e-6);
	});
});
