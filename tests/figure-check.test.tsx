/** Practice figures: the student types each unknown on the figure and Crux checks it against the solver. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FigureCheck } from "../components/figure-check.tsx";
import { checkValue, unknownsOf } from "../lib/mechanics/question-figure.ts";

const names = (o: object) => unknownsOf(JSON.stringify(o)).map((u) => u.name);

describe("the unknowns on a practice figure", () => {
	it("are the results the figure held back, with their units", () => {
		const u = unknownsOf('{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3}');
		const N = u.find((x) => x.name === "N")!;
		assert.equal(N.unit, "N");
		assert.ok(Math.abs(N.value - 42.5) < 0.06);
		assert.ok(names({ kind: "pulley", case: "atwood", m1: 2, m2: 3 }).includes("a"));
		assert.equal(names({ kind: "pulley", case: "atwood", m1: 2, m2: 3 }).filter((n) => /^T/.test(n)).length > 0, true);
		assert.ok(names({ kind: "beam", length: 6, unit: "m", force_unit: "kN", loads: [{ type: "point", x: 2, value: 10 }] }).length >= 2);
		assert.ok(names({ kind: "frame", unit: "m", force_unit: "kN", nodes: { A: [0, 0], B: [6, 0], C: [12, 0] }, members: [{ from: "A", to: "B" }, { from: "B", to: "C" }], supports: { A: "fixed", B: "roller", C: "roller" }, loads: [{ member: "AB", type: "udl", w: 10 }] }).some((n) => n === "Ay"));
	});
	it("never repeats a name and never asks for what is given", () => {
		const n = names({ kind: "mohr", sx: 80, sy: -40, txy: 30, unit: "MPa" });
		assert.equal(new Set(n).size, n.length);
		assert.ok(!n.includes("σx"));
	});
	it("leaves out a name that stands for two values, and gives a list its unit", () => {
		assert.ok(!names({ kind: "pulley", case: "atwood", m1: 2, m2: 3 }).includes("W"));
		const v = unknownsOf('{"kind":"mechanism","type":"slider_crank","r":0.15,"l":0.6,"theta":45,"rpm":300}');
		assert.ok(v.length === 3 && v.every((u) => u.unit === "m/s"), JSON.stringify(v));
	});
	it("is empty for a spec that cannot be drawn", () => assert.deepEqual(unknownsOf('{"kind":"nope"}'), []));
});

describe("checking a value", () => {
	const u = { name: "N", value: 42.5, unit: "N" };
	it("takes a rounded answer, with or without the unit", () => {
		for (const t of ["42.5", "42.48 N", "42,5"]) assert.equal(checkValue(u, t).ok, true, t);
	});
	it("tells a wrong size, a wrong direction and a slipped power of ten apart", () => {
		assert.match(checkValue(u, "49.1").note, /not/i);
		assert.match(checkValue(u, "-42.5").note, /direction/);
		assert.match(checkValue(u, "4.25").note, /ten/);
		assert.match(checkValue(u, "").note, /number/);
	});
	it("does not say what the answer is", () => {
		for (const t of ["49.1", "-42.5", "4.25", "x"]) assert.ok(!checkValue(u, t).note.includes("42.5"));
	});
	it("a zero is a zero", () => {
		assert.equal(checkValue({ name: "F", value: 0, unit: "N" }, "0").ok, true);
		assert.equal(checkValue({ name: "F", value: 0, unit: "N" }, "3").ok, false);
	});
});

describe("the check box", () => {
	it("asks for each unknown without giving one", () => {
		const html = renderToStaticMarkup(<FigureCheck spec={'{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3}'} onReveal={() => {}} />);
		assert.match(html, /aria-label="N in N"/);
		assert.match(html, /Show the values/);
		assert.match(html, /How do I start\?/);
		assert.ok(!html.includes("Tilt your axes"), "a hint waits to be asked for");
		assert.ok(!html.includes("42.5"));
	});
});
