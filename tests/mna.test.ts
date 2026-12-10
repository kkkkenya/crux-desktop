/**
 * fixplan-k D5: lib/mechanics/mna.ts, modified nodal analysis for DC and single-frequency AC. Ground is node "0".
 *   solveMNA({ elements: [{ id, type: "R"|"L"|"C"|"V"|"I"|"VCVS"|"VCCS"|"CCCS"|"CCVS"|"opamp", n: [a, b, (c, d)],
 *              value?, phase?, gain?, ctrl? }], omega?: number /* rad/s; 0 or absent = DC *\/ })
 *     V and I sources: value (peak or rms, the caller's choice; phase in degrees). Current through an element flows
 *     from n[0] to n[1] inside it. Ideal op-amp: n = [plus, minus, out], virtual short, output any current.
 *     Controlled sources: n = [out+, out-, ctrl+, ctrl-] for voltage control; CCCS/CCVS name ctrl: "<V source id>".
 *   -> { V(node) -> {re, im}, I(id) -> {re, im}, P(id) -> number (real power absorbed),
 *        thevenin(a, b) -> { Vth: {re, im}, Zth: {re, im} } }
 *   throws SpecError: a floating node ("floating" or "no path"), a loop of voltage sources ("voltage source").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solveMNA } from "../lib/mechanics/mna.ts";

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} should be ${b}`);

describe("mna", () => {
	it("DC divider and power", () => {
		const r = solveMNA({ elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "R1", type: "R", n: ["1", "2"], value: 4 }, { id: "R2", type: "R", n: ["2", "0"], value: 6 }] });
		near(r.V("2").re, 6);
		near(r.I("R1").re, 1);
		near(r.P("R2"), 6);
		near(r.P("V1"), -10, 1e-9);
	});

	it("current source and a ladder", () => {
		const r = solveMNA({ elements: [{ id: "I1", type: "I", n: ["0", "1"], value: 2 }, { id: "R1", type: "R", n: ["1", "0"], value: 10 }, { id: "R2", type: "R", n: ["1", "2"], value: 5 }, { id: "R3", type: "R", n: ["2", "0"], value: 5 }] });
		near(r.V("1").re, 2 * (10 * 10) / (10 + 10));
		near(r.V("2").re, r.V("1").re / 2);
	});

	it("AC: R-L series at 50 Hz", () => {
		const w = 2 * Math.PI * 50;
		const r = solveMNA({ omega: w, elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "R1", type: "R", n: ["1", "2"], value: 4 }, { id: "L1", type: "L", n: ["2", "0"], value: 0.01 }] });
		const i = r.I("R1");
		const zr = 4, zi = w * 0.01, m = zr * zr + zi * zi;
		near(i.re, (10 * zr) / m, 1e-9);
		near(i.im, (-10 * zi) / m, 1e-9);
	});

	it("Thevenin at a port", () => {
		const r = solveMNA({ elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 12 }, { id: "R1", type: "R", n: ["1", "2"], value: 6 }, { id: "R2", type: "R", n: ["2", "0"], value: 3 }] });
		const t = r.thevenin("2", "0");
		near(t.Vth.re, 4);
		near(t.Zth.re, 2);
	});

	it("ideal op-amp (inverting, gain -10) and a VCVS", () => {
		const r = solveMNA({ elements: [{ id: "V1", type: "V", n: ["in", "0"], value: 1 }, { id: "R1", type: "R", n: ["in", "m"], value: 1000 }, { id: "R2", type: "R", n: ["m", "out"], value: 10000 }, { id: "OA1", type: "opamp", n: ["0", "m", "out"] }] });
		near(r.V("out").re, -10);
		near(r.V("m").re, 0, 1e-12);
		const e = solveMNA({ elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 2 }, { id: "E1", type: "VCVS", n: ["2", "0", "1", "0"], gain: 5 }, { id: "R1", type: "R", n: ["2", "0"], value: 10 }] });
		near(e.V("2").re, 10);
	});

	it("refuses a floating node and a loop of voltage sources", () => {
		assert.throws(() => solveMNA({ elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "R1", type: "R", n: ["1", "0"], value: 4 }, { id: "R2", type: "R", n: ["3", "4"], value: 5 }] }), /floating|no path/i);
		assert.throws(() => solveMNA({ elements: [{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "V2", type: "V", n: ["1", "0"], value: 5 }] }), /voltage source/i);
	});
});
