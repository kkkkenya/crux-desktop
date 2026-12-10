/**
 * fixplan-k D5: lib/mechanics/stiffness.ts, a 2D direct-stiffness solver for frames, continuous beams and trusses.
 * Units are whatever the caller uses consistently (here kN, m, kN·m). Every expected value is a textbook closed form.
 *
 * API under test:
 *   solveStructure({ nodes: {A:[x,y]}, members: [{ id, from, to, E?, A?, I?, truss?, hingeStart?, hingeEnd? }],
 *                    supports: { A: "fixed" | "pin" | "roller" },   // roller: free along x, holds y
 *                    nodeLoads?: [{ node, Fx?, Fy?, M? }],
 *                    memberLoads?: [{ member, type: "udl", w } | { member, type: "point", at, P } | { member, type: "moment", at, M }] })
 *     member loads: w and P act downward (global -y), per unit member length; `at` is distance from the `from` node;
 *     M counter-clockwise positive. Defaults: E = 1, A = 1e6 (axially rigid unless truss), I = 1.
 *   -> { reactions: { A: { Fx, Fy, M } }, disp: { A: { ux, uy, rz } },
 *        at(member, s): { N, V, M, v }   // s from `from`; N tension +, M sagging + (local y = x rotated +90°)
 *        force(member): number            // axial force, tension +, for truss members
 *        indeterminacy: number }
 *   throws SpecError whose message says the structure "can move" for a mechanism.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solveStructure } from "../lib/mechanics/stiffness.ts";

const near = (a: number, b: number, tol = 1e-6, what = "") => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what} ${a} should be ${b}`);

describe("stiffness: beams", () => {
	it("two equal spans with a UDL: 3wL/8, 5wL/4, 3wL/8 and M_B = -wL²/8", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [6, 0], C: [12, 0] },
			members: [{ id: "AB", from: "A", to: "B" }, { id: "BC", from: "B", to: "C" }],
			supports: { A: "pin", B: "roller", C: "roller" },
			memberLoads: [{ member: "AB", type: "udl", w: 10 }, { member: "BC", type: "udl", w: 10 }],
		});
		near(r.reactions.A!.Fy, 22.5, 1e-6, "A");
		near(r.reactions.B!.Fy, 75, 1e-6, "B");
		near(r.reactions.C!.Fy, 22.5, 1e-6, "C");
		near(r.at("AB", 6).M, -45, 1e-6, "M_B");
		assert.equal(r.indeterminacy, 1);
	});

	it("fixed-fixed beam with a UDL: end moments -wL²/12, midspan +wL²/24", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [6, 0] }, members: [{ id: "AB", from: "A", to: "B" }],
			supports: { A: "fixed", B: "fixed" }, memberLoads: [{ member: "AB", type: "udl", w: 10 }],
		});
		near(r.at("AB", 0).M, -30, 1e-6, "M_A");
		near(r.at("AB", 6).M, -30, 1e-6, "M_B");
		near(r.at("AB", 3).M, 15, 1e-6, "mid");
		near(r.reactions.A!.M, 30, 1e-6, "reaction moment at A, counter-clockwise");
	});

	it("propped cantilever with a UDL: prop 3wL/8, fixed-end moment wL²/8", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [6, 0] }, members: [{ id: "AB", from: "A", to: "B" }],
			supports: { A: "fixed", B: "roller" }, memberLoads: [{ member: "AB", type: "udl", w: 10 }],
		});
		near(r.reactions.B!.Fy, 22.5);
		near(r.reactions.A!.Fy, 37.5);
		near(r.at("AB", 0).M, -45);
	});

	it("cantilever tip load: deflection PL³/3EI; simply supported UDL: 5wL⁴/384EI", () => {
		const c = solveStructure({
			nodes: { A: [0, 0], B: [3, 0] }, members: [{ id: "AB", from: "A", to: "B", E: 200e6, I: 5e-5 }],
			supports: { A: "fixed" }, nodeLoads: [{ node: "B", Fy: -10 }],
		});
		near(c.disp.B!.uy, -0.009, 1e-6, "tip");
		const s = solveStructure({
			nodes: { A: [0, 0], B: [6, 0] }, members: [{ id: "AB", from: "A", to: "B", E: 200e6, I: 5e-5 }],
			supports: { A: "pin", B: "roller" }, memberLoads: [{ member: "AB", type: "udl", w: 10 }],
		});
		near(s.at("AB", 3).v, -0.016875, 1e-6, "midspan");
		near(s.at("AB", 3).M, 45, 1e-6, "wL²/8");
	});

	it("a point load and an applied couple inside a member", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [10, 0] }, members: [{ id: "AB", from: "A", to: "B" }],
			supports: { A: "pin", B: "roller" },
			memberLoads: [{ member: "AB", type: "point", at: 2, P: 50 }, { member: "AB", type: "moment", at: 8, M: -100 }],
		});
		// EMM 302 CAT 2 Q2 without the UDL: Ay = 50·8/10 + (-100)/10... checked by moments about B: Ay·10 = 50·8 - 100 (clockwise couple)
		near(r.reactions.A!.Fy, 30, 1e-6, "Ay");
		near(r.reactions.B!.Fy, 20, 1e-6, "By");
		near(r.at("AB", 2).M, 60, 1e-6, "M under the load");
	});

	it("an internal hinge (Gerber beam): zero moment at the hinge", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [4, 0], C: [8, 0] },
			members: [{ id: "AB", from: "A", to: "B", hingeEnd: true }, { id: "BC", from: "B", to: "C" }],
			supports: { A: "fixed", C: "roller" },
			memberLoads: [{ member: "BC", type: "point", at: 2, P: 10 }],
		});
		near(r.reactions.C!.Fy, 5);
		near(r.at("AB", 4).M, 0, 1e-6, "hinge");
		near(r.reactions.A!.M, 20, 1e-6, "MA = 5 kN × 4 m, counter-clockwise");
	});
});

describe("stiffness: trusses and frames", () => {
	it("3-4-5 truss: AD = CD = -16.67 (compression), AB = BC = +13.33, BD = 0", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [4, 0], C: [8, 0], D: [4, 3] },
			members: ["AB", "BC", "AD", "BD", "CD"].map((id) => ({ id, from: id[0]!, to: id[1]!, truss: true })),
			supports: { A: "pin", C: "roller" }, nodeLoads: [{ node: "D", Fy: -20 }],
		});
		near(r.force("AD"), -50 / 3, 1e-6, "AD");
		near(r.force("CD"), -50 / 3, 1e-6, "CD");
		near(r.force("AB"), 40 / 3, 1e-6, "AB");
		near(r.force("BC"), 40 / 3, 1e-6, "BC");
		near(r.force("BD"), 0, 1e-6, "BD");
		assert.equal(r.indeterminacy, 0);
	});

	it("portal frame under a side load: reactions balance the loads", () => {
		const r = solveStructure({
			nodes: { A: [0, 0], B: [0, 4], C: [6, 4], D: [6, 0] },
			members: [{ id: "AB", from: "A", to: "B" }, { id: "BC", from: "B", to: "C" }, { id: "CD", from: "C", to: "D" }],
			supports: { A: "fixed", D: "fixed" }, nodeLoads: [{ node: "B", Fx: 10 }], memberLoads: [{ member: "BC", type: "udl", w: 5 }],
		});
		const R = Object.values(r.reactions);
		near(R.reduce((s, x) => s + x.Fx, 0), -10, 1e-6, "ΣFx");
		near(R.reduce((s, x) => s + x.Fy, 0), 30, 1e-6, "ΣFy");
		assert.equal(r.indeterminacy, 3);
		// symmetric gravity part: equal vertical reactions apart from the sway couple; the sway pushes D down... just check sign
		assert.ok(r.reactions.D!.Fy > r.reactions.A!.Fy, "the side load to the right loads the right column more");
	});

	it("a mechanism is refused with a reason", () => {
		assert.throws(() => solveStructure({
			nodes: { A: [0, 0], B: [4, 0], C: [8, 0] },
			members: [{ id: "AB", from: "A", to: "B", hingeEnd: true }, { id: "BC", from: "B", to: "C" }],
			supports: { A: "pin", C: "roller" }, nodeLoads: [{ node: "B", Fy: -10 }],
		}), /can move/);
	});
});
