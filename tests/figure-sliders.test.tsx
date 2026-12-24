/**
 * The sliders on figures: which ones exist (the ones that only rescale the numbers are cut), the marks, the
 * "Try this" / "What to notice" lines, and the shared slider component. Agreed with the owner on 2026-12-24.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FbdBlock } from "../components/fbd-block.tsx";
import { analyze, applyControls, controlsFor, parseFbd, solve } from "../lib/mechanics/index.ts";
import type { Control, Spec } from "../lib/mechanics/index.ts";
import { fromTrack, nudge, reached, settle, toTrack } from "../lib/slider/value.ts";
import { SLIDER_KIT } from "../lib/slider/kit.ts";
import { buildDemoSrcDoc } from "../components/artifacts/demo-card.tsx";
import { loadFixtures } from "./figure-fixtures.ts";

const parse = (o: unknown): Spec => {
	const p = parseFbd(JSON.stringify(o));
	assert.ok(p.ok, p.ok ? "" : p.error);
	return p.parsed.spec;
};
const keys = (o: unknown) => controlsFor(parse(o)).map((c) => c.key);
const get = (o: unknown, key: string): Control => {
	const c = controlsFor(parse(o)).find((x) => x.key === key);
	assert.ok(c, `${key} exists`);
	return c;
};
const close = (a: number, b: number, tol: number, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);

const steel = { material: { yield: 250 } };
const point = { kind: "beam", length: 6, loads: [{ type: "point", x: 2, value: 10 }] };
const locus = { kind: "control", G: { num: [1], den: [1, 3, 2, 0] }, K: 1, plot: "rootlocus" };

describe("sliders that only rescale the numbers are gone", () => {
	it("load size, source voltage, line voltage, cable mass and counter cycles", () => {
		assert.deepEqual(keys(point), ["pos", "cut"]);
		assert.ok(!keys({ kind: "joint", loads: [{ value: 10, angle: -90 }], members: [{ label: "AB", angle: 45 }, { label: "AC", angle: 135 }] }).includes("scale"));
		assert.ok(!keys({ kind: "truss", nodes: { A: [0, 0], B: [4, 0], C: [8, 0], D: [4, 3] }, members: ["AB", "BC", "AD", "BD", "CD"], supports: { A: "pin", C: "roller" }, loads: [{ node: "D", Fy: -20 }] }).includes("scale"));
		assert.deepEqual(keys({ kind: "circuit", source: { type: "dc", V: 12 }, network: { series: [{ R: 4 }, { R: 6 }] } }), ["R"]);
		assert.deepEqual(keys({ kind: "threephase", source: { V_line: 400, f: 50 }, load: { connection: "star", Z: [{ r: 8, x: 6 }] } }), ["R", "X"]);
		assert.deepEqual(keys({ kind: "pulley", case: "two-cable", mass: 10, alpha: 30, beta: 50 }), ["alpha", "beta"]);
		assert.deepEqual(keys({ kind: "logic", seq: { ff: "JK", n: 3, type: "counter", mode: "up", mod: 6 }, clock: 7 }), ["mod"]);
	});

	it("a load slider comes back only when there is a strength, with a mark where it yields", () => {
		const c = get({ kind: "shaft", length: 1, d: 50, T: 1200, ...steel }, "scale");
		const spec = parse({ kind: "shaft", length: 1, d: 50, T: 1200, ...steel });
		const mark = c.marks?.find((m) => /yield/i.test(m.label));
		assert.ok(mark, "a yield mark");
		close(solve(applyControls(spec, { scale: mark.at })).values.fos as number, 1, 1e-6, "FoS at the mark");
		assert.ok(!keys({ kind: "shaft", length: 1, d: 50, T: 1200 }).includes("scale"));
	});

	it("one wave has no phase slider, one source has no source slider", () => {
		assert.deepEqual(keys({ kind: "waveform", signals: [{ label: "v", peak: 10, freq: 50 }] }), []);
		const one = [{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "R1", type: "R", n: ["1", "2"], value: 4 }, { id: "R2", type: "R", n: ["2", "0"], value: 6 }];
		assert.ok(!keys({ kind: "netlist", elements: one }).includes("src"));
		assert.ok(keys({ kind: "netlist", elements: [...one, { id: "I1", type: "I", n: ["0", "2"], value: 1 }] }).includes("src"));
	});
});

describe("changed sliders", () => {
	it("a beam's cut is offered with its diagrams, and stays off while they are hidden", () => {
		assert.ok(keys(point).includes("cut"));
		assert.ok(!keys({ ...point, diagrams: false }).includes("cut"));
		assert.ok(keys({ ...point, diagrams: false, cut: 3 }).includes("cut"), "the tutor asked for it");
	});

	it("shaft: diameter, marks at half and double, and the drawing gets thicker", () => {
		const o = { kind: "shaft", length: 1.5, d: 50, T: 1200, G: 80 };
		const c = get(o, "d");
		assert.deepEqual(c.marks?.map((m) => m.at), [25, 100]);
		const spec = parse(o);
		const twice = applyControls(spec, { d: 100 });
		close(solve(twice).values.tau! / solve(spec).values.tau!, 1 / 8, 1e-9, "stress");
		close(solve(twice).values.phi! / solve(spec).values.phi!, 1 / 16, 1e-9, "twist");
		const h = (s: Spec) => Number(/<rect[^>]*height="([\d.]+)"[^>]*class="body"|<rect[^>]*class="body"[^>]*height="([\d.]+)"/.exec(analyze({ spec: s, claimed: {} }).figure.svg)?.slice(1).find(Boolean));
		assert.ok(h(twice) > h(spec) * 1.5, `${h(spec)} to ${h(twice)}`);
	});

	it("gain K is K itself on a log track, with the stability limit marked", () => {
		const c = get(locus, "K");
		assert.equal(c.log, true);
		assert.equal(c.value, 1);
		const m = c.marks?.find((x) => /limit/i.test(x.label));
		close(m!.at, 6, 1e-6, "limit");
		assert.equal(solve(applyControls(parse(locus), { K: 5.9 })).values.n_rhp, 0);
		assert.ok((solve(applyControls(parse(locus), { K: 6.1 })).values.n_rhp as number) > 0);
	});

	it("no slider shows a bare multiplier except a stiffness ratio or a load that yields", () => {
		for (const { kind, name, fx } of loadFixtures()) {
			if (fx.error) continue;
			for (const c of controlsFor(parse(fx.spec))) if (c.multiplier) assert.ok(["i_ratio", "scale"].includes(c.key), `${kind}/${name}: ${c.key}`);
		}
	});

	it("a joint angle skips the angles that cannot be solved", () => {
		const o = { kind: "joint", loads: [{ label: "P", value: 10, angle: -90 }], members: [{ label: "AB", angle: 45 }, { label: "AC", angle: 135 }] };
		const c = get(o, "angle0");
		assert.ok(c.blocked?.includes(135) && c.blocked.includes(-45));
		for (const from of [134, 136]) {
			const v = settle(c, 135, from);
			assert.notEqual(v, 135);
			solve(applyControls(parse(o), { angle0: v }));
		}
		assert.equal(nudge(c, 134, 1), 136, "a step goes over it");
	});

	it("resonance is marked on a series RLC", () => {
		const c = get({ kind: "circuit", source: { type: "ac", V: 10, f: 50 }, network: { series: [{ R: 10 }, { L: 0.1 }, { C: 0.0001 }] } }, "f");
		assert.equal(c.log, true);
		close(c.marks![0]!.at, 1 / (2 * Math.PI * Math.sqrt(0.1 * 0.0001)), 1e-6);
	});

	it("logic rows name their inputs, and the start state is a 0 / 1 switch", () => {
		assert.equal(get({ kind: "logic", minterms: [1, 3], vars: ["A", "B", "C"] }, "probe").choices?.[5], "A=1 B=0 C=1");
		assert.deepEqual(get({ kind: "logic", seq: { type: "custom", ff: "JK", inputs: { J: "0101", K: "0011" } } }, "init").choices, ["0", "1"]);
	});
});

describe("what each slider teaches", () => {
	it("every slider in every fixture has a try line, a notice line, and a goal it can reach that solves", () => {
		for (const { kind, name, fx } of loadFixtures()) {
			if (fx.error || kind === "graph") continue;
			const spec = parse(fx.spec);
			for (const c of controlsFor(spec)) {
				const at = `${kind}/${name}: ${c.key}`;
				assert.ok(c.try && c.notice, `${at} has its two lines`);
				assert.ok(!/NaN|undefined|Infinity/.test(`${c.label} ${c.try} ${c.notice} ${(c.marks ?? []).map((m) => m.label + m.at)}`), `${at}: ${c.try} ${c.notice}`);
				for (const m of c.marks ?? []) assert.ok(m.at >= c.min && m.at <= c.max, `${at}: mark ${m.at} in range`);
				if (c.goal === undefined) continue;
				assert.ok(c.goal >= c.min && c.goal <= c.max, `${at}: goal ${c.goal} in ${c.min}..${c.max}`);
				assert.ok(!reached(c, c.value), `${at}: not reached at the start`);
				assert.ok(reached(c, c.goal), `${at}: reached at the goal`);
				solve(applyControls(spec, { [c.key]: c.goal }));
			}
		}
	});

	it("the block: the mark is where it just holds, and it follows the friction slider", () => {
		const o = { kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 };
		const c = get(o, "angle");
		close(c.marks![0]!.at, (Math.atan(0.4) * 180) / Math.PI, 1e-3);
		assert.equal(solve(applyControls(parse(o), { angle: c.goal! })).values.a, 0, "still at the goal");
		const moved = controlsFor(applyControls(parse(o), { mu: 0.6 })).find((x) => x.key === "angle")!;
		close(moved.marks![0]!.at, (Math.atan(0.6) * 180) / Math.PI, 1e-3);
		assert.match(c.try!, /Lower the/);
	});

	it("the claims in the lines are true for the solver", () => {
		const otto = parse({ kind: "cycle", type: "otto", r: 8, T1: 300, P1: 100, q_in: 1800 });
		close(solve(applyControls(otto, { q_in: 1200 })).values.eta!, solve(otto).values.eta!, 1e-9, "Otto efficiency ignores the heat");
		const fault = parse({ kind: "powersys", base: { S: 100 }, buses: ["1"], elements: [{ type: "gen", bus: "1", S: 100, kV: 11, x: 0.2 }], fault: { bus: "1", type: "3ph" } });
		close(solve(applyControls(fault, { S_base: 200 })).values.If_kA!, solve(fault).values.If_kA!, 1e-9, "fault current in kA ignores the base");
		const br = parse({ kind: "cycle", type: "brayton", rp: 10, T1: 300, P1: 100, T3: 1400 });
		const m = controlsFor(br).find((c) => c.key === "rp")!.marks!.find((x) => /work/i.test(x.label))!;
		const w = (rp: number) => solve(applyControls(br, { rp })).values.w_net!;
		assert.ok(w(m.at) >= w(m.at * 0.9) && w(m.at) >= w(m.at * 1.1), "the most work is at the mark");
	});

	it("graph: the tutor's own try and notice lines are used", () => {
		const o = { kind: "graph", x: { min: 0, max: 2 }, y: {}, params: [{ name: "a", value: 1, min: 0, max: 4, try: "Double a.", notice: "The curve is twice as tall.", goal: 2 }], curves: [{ label: "y", expr: "a*x" }] };
		const c = get(o, "a");
		assert.deepEqual([c.try, c.notice, c.goal], ["Double a.", "The curve is twice as tall.", 2]);
	});

	it("at most two show first", () => {
		for (const { kind, name, fx } of loadFixtures()) {
			if (fx.error) continue;
			const cs = controlsFor(parse(fx.spec));
			assert.ok(cs.filter((c) => !c.more).length <= 2, `${kind}/${name}`);
			if (cs.length <= 2) assert.ok(!cs.some((c) => c.more), `${kind}/${name}: nothing to hide`);
		}
	});
});

describe("slider values", () => {
	const lin: Control = { key: "a", label: "A", min: 0, max: 10, step: 0.5, value: 4, unit: "", marks: [{ at: 7.3, label: "here" }] };
	const log: Control = { key: "k", label: "K", min: 0.01, max: 100, step: 0.05, value: 1, unit: "", log: true };

	it("snaps to steps, and settles on a mark nearby", () => {
		assert.equal(settle(lin, 3.1, 4), 3);
		assert.equal(settle(lin, 7.2, 7), 7.3);
		assert.equal(settle(lin, 99, 4), 10);
		assert.equal(nudge(lin, 7.3, 1), 7.5);
		assert.equal(nudge(lin, 7.3, -1), 7);
	});

	it("a log track gives each decade the same width", () => {
		close(toTrack(log, 0.01), 0, 1e-12);
		close(toTrack(log, 1), 0.5, 1e-12);
		close(fromTrack(log, 0.75), 10, 1e-9);
	});

	it("a goal counts when it is met or passed, from either side", () => {
		const up = { ...lin, goal: 7 };
		assert.deepEqual([4, 6.5, 7, 9].map((v) => reached(up, v)), [false, false, true, true]);
		const down = { ...lin, goal: 2 };
		assert.deepEqual([4, 2.5, 2, 0].map((v) => reached(down, v)), [false, false, true, true]);
	});
});

describe("the slider on the page", () => {
	const o = JSON.stringify({ kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 });
	const html = (values?: Record<string, number>, spec = o) => renderToStaticMarkup(<FbdBlock spec={spec} initialValues={values} />);

	it("is a real range input with a name, a spoken value, less and more buttons and marks you can press", () => {
		const h = html();
		assert.match(h, /<input[^>]*type="range"[^>]*aria-label="Slope angle"|<input[^>]*aria-label="Slope angle"[^>]*type="range"/);
		assert.match(h, /aria-valuetext="30 °"/);
		assert.match(h, /aria-label="Less Slope angle"/);
		assert.match(h, /aria-label="More Slope angle"/);
		assert.match(h, /<button[^>]*class="cs-mark[^"]*"[^>]*>Just holds<\/button>/);
	});

	it("says what to try first, and what to notice once it is done", () => {
		assert.match(html(), /Try this/);
		assert.match(html(), /Show me/);
		const done = html({ angle: 21 });
		assert.match(done, /What to notice/);
		assert.match(done, /tan θ equals μ/);
		assert.ok(!/Try this/.test(done));
	});

	it("shows each result against its starting value", () => {
		const h = html({ angle: 21 });
		assert.match(h, /data-testid="md-fbd-results"/);
		assert.match(h, /was 42\.5/);
		assert.ok(!/was /.test(html()), "nothing to compare before it moves");
	});

	it("hidden shear and moment values are not given away in practice", () => {
		const h = html(undefined, JSON.stringify({ ...point, diagrams: false }));
		assert.ok(!/moment|shear/i.test(h.replace(/<svg[\s\S]*?<\/svg>/g, "")), "no moment or shear");
	});

	it("does not use yellow", () => assert.ok(!/accent-\[var\(--primary\)\]/.test(html())));
});

describe("the same slider in demos", () => {
	it("every demo gets the slider and the app's colours", () => {
		const doc = buildDemoSrcDoc("<!doctype html><html><head></head><body><script>cruxSlider(document.body,{name:'x',min:0,max:1,step:.1,value:0})</script></body></html>");
		assert.ok(doc.indexOf("cruxSlider=") < doc.indexOf("cruxSlider(document.body"), "defined before the demo uses it");
		assert.match(doc, /prefers-reduced-motion/);
	});

	it("the kit parses as a script and builds nothing by itself", () => {
		const js = /<script>([\s\S]*?)<\/script>/.exec(SLIDER_KIT)![1]!;
		new Function(js);
	});
});
