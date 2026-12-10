// Beam bending moment "in parts" (superposition, one end treated as fixed), checked against
// the EMM 302 CAT 2 2026/27 marking scheme, Q1 and Q2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBeam, solveBeam, momentAt, momentParts, drawBeam } from "../lib/mechanics/beam";
import { LIGHT_THEME } from "../lib/mechanics/types";

const near = (a: number | undefined, b: number, tol = 0.01) => {
	assert.ok(a !== undefined && Math.abs(a - b) <= tol, `${a} should be ${b}`);
};

// Q2: A pin, F roller, 50 kN at B (2), 30 kN/m C (3) to D (7), 100 kN·m clockwise at E (8), L = 10
const q2 = {
	kind: "beam", length: 10, unit: "m", force_unit: "kN", names: ["A", "F"], points: { B: 2, C: 3, D: 7, E: 8 },
	loads: [{ type: "point", x: 2, value: 50 }, { type: "udl", from: 3, to: 7, w: 30 }, { type: "moment", x: 8, value: -100 }],
	parts: true,
};

test("Q2 reactions and peak match the scheme (clockwise couple)", () => {
	const s = parseBeam(q2);
	const v = solveBeam(s).values;
	near(v.Ay, 90);
	near(v.Fy, 80);
	near(v.Mmax, 246.67);
	near(v.Mmax_x, 4.333);
});

test("Q2 in parts: each load's moment at F, cantilevered from F", () => {
	const s = parseBeam(q2);
	const sol = solveBeam(s);
	near(sol.values.part_R_A, 900);
	near(sol.values.part_P, -400);
	near(sol.values.part_w, -600);
	near(sol.values.part_M, 100);
	assert.ok(sol.lines.some((l) => /in parts/.test(l) && /F/.test(l)), sol.lines.join("\n"));
});

test("Q2 in parts: the scheme's superposition table", () => {
	const s = parseBeam(q2);
	const at = (x: number) => Object.fromEntries(momentParts(s, x).map((p) => [p.label, p.m]));
	const d = at(7);
	near(d.R_A, 630);
	near(d.P, -250);
	near(d.w, -240);
	near(d.M, 0);
	const mid = at(5);
	near(mid.w, -60);
	const f = at(10);
	near(f.M, 100);
	for (const x of [0, 1, 2, 2.5, 3, 4.333, 7, 7.99, 8.01, 9, 10]) {
		const sum = momentParts(s, x).reduce((a, p) => a + p.m, 0);
		near(sum, momentAt(s, x, "+"), 1e-6);
	}
});

test("Q1 (overhang) in parts from D: the parts add to zero at D", () => {
	const s = parseBeam({
		kind: "beam", length: 14, unit: "m", force_unit: "kN", a: 4, b: 14, names: ["B", "D"], points: { A: 0, C: 8 },
		loads: [{ type: "point", x: 0, value: 50 }, { type: "udl", from: 8, to: 14, w: 10 }], parts: true,
	});
	const v = solveBeam(s).values;
	near(v.part_R_B, 880);
	near(v.part_P, -700);
	near(v.part_w, -180);
	near(v.By, 88);
	near(v.Dy, 22);
	near(v.contra_1, 9.6);
	near(v.Mmax_pos, 24.2);
});

test("the parts figure is drawn with each part's end value", () => {
	const s = parseBeam(q2);
	const svg = drawBeam(s, solveBeam(s), LIGHT_THEME, "t").svg;
	assert.match(svg, /in parts/);
	assert.match(svg, /\+900/);
	assert.match(svg, /−600|-600/);
});

test("parts must be true, false or an end letter", () => {
	assert.throws(() => parseBeam({ ...q2, parts: "Q" }), /parts/);
});

// ---- for Gemini to build: choose the fixed end, and the superposition table at the lettered points ----

test("parts can take the left end as fixed: parts given as that support's letter", () => {
	const s = parseBeam({ ...q2, parts: "A" });
	const v = solveBeam(s).values;
	// summed from the right-hand side, each part's value at A
	near(v.part_R_F, 800);
	near(v.part_P, -100);
	near(v.part_w, -600);
	near(v.part_M, -100);
	assert.equal(v.part_R_A, undefined);
	for (const x of [0, 2, 3, 5, 7.5, 8.5, 10]) {
		const sum = momentParts(s, x).reduce((a, p) => a + p.m, 0);
		near(sum, momentAt(s, x, "-"), 1e-6);
	}
});

test("parts given as the right support's letter is the same as true", () => {
	const a = solveBeam(parseBeam({ ...q2, parts: "F" })).values;
	const b = solveBeam(parseBeam(q2)).values;
	near(a.part_R_A, b.part_R_A as number);
	near(a.part_M, 100);
});

test("parts must name an end of the beam", () => {
	assert.throws(() => parseBeam({ ...q2, parts: "C" }), /parts/);
	assert.throws(() => parseBeam({ ...q2, parts: 3 }), /parts/);
});

test("the check line gives the superposition table at each lettered point", () => {
	const lines = solveBeam(parseBeam(q2)).lines.join("\n");
	assert.match(lines, /B \(x = 2 m\): R_A \+180, P 0, w 0, M 0 → M = 180/);
	assert.match(lines, /D \(x = 7 m\): R_A \+630, P -250, w -240, M 0 → M = 140/);
});

test("the parts figure names the fixed end it used", () => {
	const s = parseBeam({ ...q2, parts: "A" });
	assert.match(drawBeam(s, solveBeam(s), LIGHT_THEME, "t").svg, /A taken as fixed/);
});
