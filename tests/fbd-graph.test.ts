// The `graph` fbd kind: an x-y graph from safe formulas or data, with sliders, and Crux's own numbers
// (peak, roots, area, crossings, flywheel energy) checked against what the tutor claims. Crux, 2026-12-10.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileExpr } from "../lib/mechanics/expr.ts";
import { runFbd, applyControls, controlsFor, solve } from "../lib/mechanics/index.ts";

const near = (a: number | undefined, b: number, tol = 1e-3) => assert.ok(a !== undefined && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const ev = (src: string, vars: Record<string, number> = {}) => compileExpr(src, Object.keys(vars)).evaluate(vars);

describe("expr: safe formulas", () => {
	it("follows normal maths precedence", () => {
		assert.equal(ev("2*x^2+3", { x: 2 }), 11);
		assert.equal(ev("-x^2", { x: 3 }), -9);
		assert.equal(ev("2^3^2"), 512);
		assert.equal(ev("(1+2)*3"), 9);
		assert.equal(ev("10/4/5"), 0.5);
	});
	it("knows the functions and constants engineers write", () => {
		near(ev("sin(pi/2)"), 1);
		near(ev("sind(30)"), 0.5);
		near(ev("cosd(60)"), 0.5);
		near(ev("sqrt(16)+abs(-2)+ln(e)"), 7);
		near(ev("exp(0)+log10(100)"), 3);
		near(ev("atan2(1,1)"), Math.PI / 4);
		near(ev("max(1,5)+min(1,5)"), 6);
	});
	it("reads implicit multiplication the way models write it", () => {
		assert.equal(ev("2x", { x: 2 }), 4);
		assert.equal(ev("3(x+1)", { x: 1 }), 6);
		assert.equal(ev("2pi"), 2 * Math.PI);
	});
	it("step() makes piecewise curves", () => {
		assert.equal(ev("x*step(x-1)", { x: 0.5 }), 0);
		assert.equal(ev("x*step(x-1)", { x: 2 }), 2);
	});
	it("refuses anything that is not a formula", () => {
		for (const bad of ["constructor", "x.constructor", "alert(1)", "a=1", "x;1", "'a'", "y+1", "__proto__", "sin()", "sin(1,2)", "2+", "(((((((((((((((((((x)))))))))))))))))))", "x+".repeat(60) + "x"]) {
			assert.throws(() => compileExpr(bad, ["x"]), Error, bad);
		}
	});
});

const graph = (o: Record<string, unknown>) => JSON.stringify({ kind: "graph", ...o });
const projectile = {
	x: { label: "t", unit: "s", min: 0.1, max: 2.5 },
	y: { label: "y", unit: "m" },
	params: [{ name: "v", label: "Speed", value: 20, min: 5, max: 40, step: 1, unit: "m/s" }, { name: "a", label: "Angle", value: 30, min: 5, max: 85, step: 1, unit: "°" }],
	curves: [{ label: "height", expr: "v*sind(a)*x - 4.905*x^2" }],
};

describe("graph kind", () => {
	it("solves peak and root of a projectile's height", () => {
		const r = runFbd(graph(projectile));
		assert.ok(r.ok, !r.ok ? r.error : "");
		if (!r.ok) return;
		near(r.solution.values.ymax, 100 / (2 * 9.81));
		near(r.solution.values.x_at_ymax, 10 / 9.81);
		near(r.solution.values.root, 20 / 9.81);
		assert.ok(r.figure.svg.startsWith("<svg") && r.figure.svg.includes("height"));
	});
	it("checks the tutor's claimed numbers", () => {
		const good = runFbd(graph({ ...projectile, claimed: { ymax: 5.1 } }));
		assert.ok(good.ok && good.mismatches.length === 0);
		const bad = runFbd(graph({ ...projectile, claimed: { ymax: 6 } }));
		assert.ok(bad.ok && bad.mismatches.map((m) => m.key).join() === "ymax");
	});
	it("one slider per parameter, and moving it changes the answer", () => {
		const r = runFbd(graph(projectile));
		assert.ok(r.ok);
		if (!r.ok) return;
		assert.deepEqual(controlsFor(r.spec).map((c) => c.key), ["v", "a"]);
		near(solve(applyControls(r.spec, { v: 30 })).values.ymax, 225 / (2 * 9.81));
	});
	it("area under a curve, crossings of two curves, and marked points", () => {
		const r = runFbd(graph({
			x: { label: "x", min: 0, max: 2 },
			curves: [{ label: "x²", expr: "x^2" }, { label: "4-x", expr: "4-x" }],
			area: { from: 0, to: 2, curve: 0 },
			marks: [{ key: "P", x: 1.5, curve: 0, label: "P" }],
		}));
		assert.ok(r.ok, !r.ok ? r.error : "");
		if (!r.ok) return;
		near(r.solution.values.area, 8 / 3);
		near(r.solution.values.intersect_x, (-1 + Math.sqrt(17)) / 2);
		near(r.solution.values.P, 2.25);
		near(r.solution.values.c1_ymax, 4);
	});
	it("plots data points from a table", () => {
		const r = runFbd(graph({ x: { label: "strain" }, y: { label: "stress", unit: "MPa" }, curves: [{ label: "test", points: [[0, 0], [1, 200], [2, 150]] }] }));
		assert.ok(r.ok, !r.ok ? r.error : "");
		if (r.ok) near(r.solution.values.ymax, 200);
	});
	it("a curve that blows up is drawn in pieces, not refused", () => {
		const r = runFbd(graph({ x: { label: "x", min: 0, max: 2 }, curves: [{ label: "1/(x-1)", expr: "1/(x-1)" }] }));
		assert.ok(r.ok, !r.ok ? r.error : "");
	});
	it("flywheel: mean torque, energy fluctuation and the inertia needed", () => {
		// T = 1500 + 300 sin 2θ over one cycle: mean 1500 N·m, ΔE = 300 J; at 300 rpm and Cs = 0.02, I = ΔE/(ω² Cs)
		const r = runFbd(graph({
			x: { label: "θ", unit: "rad", min: 0, max: 2 * Math.PI },
			y: { label: "T", unit: "N·m" },
			curves: [{ label: "T(θ)", expr: "1500 + 300*sin(2*x)" }],
			flywheel: { rpm: 300, Cs: 0.02 },
			claimed: { T_mean: 1500, dE: 300 },
		}));
		assert.ok(r.ok, !r.ok ? r.error : "");
		if (!r.ok) return;
		near(r.solution.values.T_mean, 1500);
		near(r.solution.values.dE, 300, 2e-3);
		near(r.solution.values.I, 300 / ((300 * 2 * Math.PI / 60) ** 2 * 0.02), 2e-3);
		assert.equal(r.mismatches.length, 0);
	});
	it("bad specs come back as one plain sentence naming the problem", () => {
		const noCurve = runFbd(graph({ x: { label: "x", min: 0, max: 1 } }));
		assert.ok(!noCurve.ok && /curve/.test(noCurve.error));
		const badExpr = runFbd(graph({ x: { label: "x", min: 0, max: 1 }, curves: [{ label: "f", expr: "x + y" }] }));
		assert.ok(!badExpr.ok && /"y"|\by\b/.test(badExpr.error));
		const tooMany = runFbd(graph({ x: { label: "x", min: 0, max: 1 }, curves: Array.from({ length: 5 }, () => ({ label: "f", expr: "x" })) }));
		assert.ok(!tooMany.ok);
	});
});

describe("graph kind: asymptotes", () => {
	it("a curve with no limit reports no peak there instead of a false one", () => {
		const r = runFbd(JSON.stringify({ kind: "graph", x: { label: "x", min: 0, max: 2 }, curves: [{ label: "f", expr: "1/(x-1)" }] }));
		assert.ok(r.ok);
		if (!r.ok) return;
		assert.equal(r.solution.values.ymax, undefined);
		assert.equal(r.solution.values.root, undefined);
		assert.ok(r.solution.warnings.some((w) => /no limit near x = 1/.test(w)), r.solution.warnings.join());
		assert.ok(!r.solution.lines.some((l) => /peak/.test(l)));
	});
});
