// The `mechanism` fbd kind: slider-crank and four-bar linkages drawn to scale with their velocity (and acceleration)
// diagrams. Expected values come from the geometry itself (finite differences of the positions), so the test does
// not share a formula with the solver. Crux, 2026-12-10.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runFbd, applyControls, controlsFor, solve } from "../lib/mechanics/index.ts";

const near = (a: number | undefined, b: number, tol = 2e-3) => assert.ok(a !== undefined && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const deg = Math.PI / 180;
const spec = (o: Record<string, unknown>) => JSON.stringify({ kind: "mechanism", ...o });

// slider-crank, in-line: piston distance from the crank centre
const r = 0.15, l = 0.6, N = 300, w = (N * 2 * Math.PI) / 60;
const xB = (th: number) => r * Math.cos(th) + Math.sqrt(l * l - (r * Math.sin(th)) ** 2);
const phi = (th: number) => Math.asin((r * Math.sin(th)) / l);
const d1 = (f: (t: number) => number, t: number, h = 1e-5) => (f(t + h) - f(t - h)) / (2 * h);
const d2 = (f: (t: number) => number, t: number, h = 1e-4) => (f(t + h) - 2 * f(t) + f(t - h)) / (h * h);

describe("slider-crank", () => {
	const th = 45 * deg;
	it("piston speed, rod angular speed and the crank pin speed (EAR 307 lesson numbers)", () => {
		const res = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N }));
		assert.ok(res.ok, !res.ok ? res.error : "");
		if (!res.ok) return;
		const v = res.solution.values;
		near(v.vA, w * r);
		near(v.vB, Math.abs(d1(xB, th) * w));
		near(v.omega_AB, Math.abs(d1(phi, th) * w));
		near(v.vBA, Math.abs(d1(phi, th) * w) * l);
		near(v.OB, xB(th));
		near(v.aB, Math.abs(d2(xB, th) * w * w), 5e-3);
		near(v.alpha_AB, Math.abs(d2(phi, th) * w * w), 5e-3);
	});
	it("draws the linkage and its velocity diagram, labelled o, a, b", () => {
		const res = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N }));
		assert.ok(res.ok);
		if (!res.ok) return;
		const svg = res.figure.svg;
		assert.ok(/Velocity diagram/i.test(svg));
		for (const t of [">o<", ">a<", ">b<"]) assert.ok(svg.includes(t), t);
	});
	it("the acceleration diagram is drawn when asked", () => {
		const res = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N, diagram: "acceleration" }));
		assert.ok(res.ok && /Acceleration diagram/i.test(res.figure.svg));
	});
	it("the crank angle is a slider that can play, and moving it re-solves", () => {
		const res = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N }));
		assert.ok(res.ok);
		if (!res.ok) return;
		const theta = controlsFor(res.spec).find((c) => c.key === "theta");
		assert.ok(theta && theta.min === 0 && theta.max === 360 && theta.play);
		const at90 = solve(applyControls(res.spec, { theta: 90 }));
		near(at90.values.vB, Math.abs(d1(xB, 90 * deg) * w));
	});
	it("checks claimed values: right passes, wrong is flagged", () => {
		const good = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N, claimed: { vB: 3.93, omega_AB: 5.64 } }));
		assert.ok(good.ok && good.mismatches.length === 0, good.ok ? JSON.stringify(good.mismatches) : good.error);
		const bad = runFbd(spec({ type: "slider_crank", r, l, theta: 45, rpm: N, claimed: { vB: 4.71 } }));
		assert.ok(bad.ok && bad.mismatches.length === 1);
	});
	it("refuses a rod shorter than the crank", () => {
		const res = runFbd(spec({ type: "slider_crank", r: 0.2, l: 0.1, theta: 30, rpm: 100 }));
		assert.ok(!res.ok && /longer/.test(res.error));
	});
});

// four-bar: ground O2O4 = r1 on the x axis, crank O2A = r2, coupler AB = r3, rocker O4B = r4 (open circuit, B above)
const r1 = 0.5, r2 = 0.15, r3 = 0.45, r4 = 0.35, w2 = 10;
function fourBar(t2: number) {
	const ax = r2 * Math.cos(t2), ay = r2 * Math.sin(t2);
	const dx = r1 - ax, dy = -ay, d = Math.hypot(dx, dy);
	const a = (r3 * r3 - r4 * r4 + d * d) / (2 * d), h = Math.sqrt(r3 * r3 - a * a);
	const bx = ax + (a * dx) / d - (h * dy) / d, by = ay + (a * dy) / d + (h * dx) / d;
	return { t3: Math.atan2(by - ay, bx - ax), t4: Math.atan2(by, bx - r1) };
}

describe("four-bar", () => {
	it("coupler and rocker angular speeds match the geometry", () => {
		const t2 = 60 * deg;
		const res = runFbd(spec({ type: "four_bar", r1, r2, r3, r4, theta: 60, omega: w2 }));
		assert.ok(res.ok, !res.ok ? res.error : "");
		if (!res.ok) return;
		const v = res.solution.values;
		near(v.omega3, Math.abs(d1((t) => fourBar(t).t3, t2) * w2));
		near(v.omega4, Math.abs(d1((t) => fourBar(t).t4, t2) * w2));
		near(v.vB, Math.abs(d1((t) => fourBar(t).t4, t2) * w2) * r4);
		assert.ok(/Velocity diagram/i.test(res.figure.svg));
	});
	it("names the Grashof class", () => {
		const res = runFbd(spec({ type: "four_bar", r1, r2, r3, r4, theta: 60, omega: w2 }));
		assert.ok(res.ok && res.solution.lines.some((x) => /Grashof/i.test(x)));
	});
	it("a linkage that cannot close at that angle is refused in one sentence", () => {
		const res = runFbd(spec({ type: "four_bar", r1: 1, r2: 0.1, r3: 0.2, r4: 0.2, theta: 0, omega: 1 }));
		assert.ok(!res.ok && /close|reach/i.test(res.error));
	});
});
