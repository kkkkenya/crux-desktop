/**
 * fixplan-k Phase 1 kinds: mohr, frame, truss, influence, control, cycle, and beam deflection (EI). The numbers are
 * checked by tests/fig-fixtures.test.ts (tests/fixtures/figures/<kind>/); layout by figure-layout.test.ts; guides by
 * figure-guides.test.ts. This file checks what each figure must SHOW and that `claimed` catches a wrong number.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { LIGHT_THEME, runFbd } from "../lib/mechanics/index.ts";

const FX = path.join(import.meta.dirname, "fixtures", "figures");
const spec = (kind: string, name: string) => JSON.parse(fs.readFileSync(path.join(FX, kind, `${name}.json`), "utf8")).spec;
const draw = (s: object) => {
	const r = runFbd(JSON.stringify(s), LIGHT_THEME);
	assert.ok(r.ok, r.ok ? "" : r.error);
	return r;
};
const text = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(" | ").replace(/−/g, "-");

describe("phase 1 figures show their key results", () => {
	it("mohr: the circle's centre, radius and principal stresses are labelled", () => {
		const t = text(draw(spec("mohr", "plane_stress")).figure.svg);
		for (const v of ["87.1", "-47.1", "67.1"]) assert.ok(t.includes(v), `${v} in: ${t}`);
	});
	it("mohr-coulomb: the envelope and the failure stress", () => {
		const t = text(draw(spec("mohr", "mohr_coulomb")).figure.svg);
		assert.ok(t.includes("335"), t);
	});
	it("frame: the support moment on the BMD and the reactions", () => {
		const t = text(draw(spec("frame", "two_span")).figure.svg);
		assert.ok(t.includes("-45"), t);
		assert.ok(t.includes("75"), t);
	});
	it("moment distribution: the check lines show the method", () => {
		const r = draw(spec("frame", "two_span_moment_distribution"));
		assert.ok(r.solution.lines.some((l) => /distribution/i.test(l)), r.solution.lines.join("\n"));
	});
	it("truss: member forces with tension and compression told apart", () => {
		const t = text(draw(spec("truss", "three_four_five")).figure.svg);
		assert.ok(t.includes("16.7"), t);
		assert.ok(t.includes("13.3"), t);
		assert.match(t, /\(C\)|compression/i);
		assert.match(t, /\(T\)|tension/i);
	});
	it("influence line: the peak ordinate", () => {
		assert.ok(text(draw(spec("influence", "ss_moment_mid")).figure.svg).includes("2.5"));
	});
	it("beam with EI: an elastic curve panel with the deflection", () => {
		const t = text(draw(spec("beam", "deflection_udl")).figure.svg);
		assert.match(t, /deflect/i);
		assert.ok(t.includes("16.9") || t.includes("0.0169"), t);
	});
	it("control: step response shows the overshoot; root locus marks the crossing gain", () => {
		assert.ok(text(draw(spec("control", "step_second_order")).figure.svg).includes("16.3"));
		assert.ok(text(draw(spec("control", "rootlocus_cross")).figure.svg).includes("6"));
	});
	it("cycle: P-v and T-s diagrams with numbered states", () => {
		const t = text(draw(spec("cycle", "otto")).figure.svg);
		assert.match(t, /P.?v/);
		assert.match(t, /T.?s/);
		for (const n of ["1", "2", "3", "4"]) assert.ok(t.split(" | ").includes(n), `state ${n}`);
	});
	it("claimed catches a wrong principal stress", () => {
		const r = draw({ ...spec("mohr", "plane_stress"), claimed: { s1: 90 } });
		assert.equal(r.mismatches.length, 1);
	});
});
