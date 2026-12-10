/**
 * fixplan-k D5: lib/mechanics/gas.ts, ideal-gas air-standard relations (kJ, kg, K, kPa).
 *   GASES.air = { R: 0.287, cp: 1.005, cv: 0.718, gamma: 1.4 }
 *   isentropicT(T1, v1/v2 ratio r, gamma) -> T2 = T1·r^(γ-1);  isentropicP(P1, r, gamma) -> P1·r^γ
 *   TfromPratio(T1, P2/P1, gamma) -> T1·(P2/P1)^((γ-1)/γ)
 *   ds(gas, T1, T2, P1, P2) -> cp ln(T2/T1) - R ln(P2/P1)
 *   polytropicWork(P1, v1, P2, v2, n) -> (P2v2 - P1v1)/(1 - n), with n = 1 meaning P1v1 ln(v2/v1)
 *   specificVolume(gas, T, P) -> R T / P
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GASES, TfromPratio, ds, isentropicP, isentropicT, polytropicWork, specificVolume } from "../lib/mechanics/gas.ts";

const near = (a: number, b: number, tol = 1e-4) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} should be ${b}`);

describe("gas", () => {
	it("air constants", () => {
		near(GASES.air!.R, 0.287);
		near(GASES.air!.cp - GASES.air!.cv, GASES.air!.R, 1e-3);
		near(GASES.air!.gamma, 1.4);
	});
	it("isentropic compression, r = 8 from 300 K and 100 kPa: 689.2 K, 1837.9 kPa", () => {
		near(isentropicT(300, 8, 1.4), 300 * 8 ** 0.4);
		near(isentropicT(300, 8, 1.4), 689.22, 1e-4);
		near(isentropicP(100, 8, 1.4), 1837.92, 1e-4);
		near(TfromPratio(300, 10, 1.4), 579.21, 1e-4);
	});
	it("entropy change is zero along an isentrope and cp ln(T2/T1) at constant pressure", () => {
		near(ds(GASES.air!, 300, isentropicT(300, 8, 1.4), 100, isentropicP(100, 8, 1.4)), 0, 1e-3);
		near(ds(GASES.air!, 300, 600, 100, 100), 1.005 * Math.log(2));
	});
	it("polytropic and isothermal work; specific volume", () => {
		near(polytropicWork(100, 1, 200, 0.5, 1), 100 * Math.log(0.5));
		near(polytropicWork(100, 0.8, 1837.92, 0.1, 1.4), (1837.92 * 0.1 - 100 * 0.8) / (1 - 1.4));
		near(specificVolume(GASES.air!, 300, 100), 0.861);
	});
});
