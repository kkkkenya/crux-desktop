/** A question's figure must not hold its own answer: only what the question gives is written on it. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FbdBlock } from "../components/fbd-block.tsx";
import { FigureSplit } from "../components/figure-split.tsx";
import { askedText, questionFigureSvg } from "../lib/mechanics/question-figure.ts";

const text = (svg: string | null) => [...(svg ?? "").matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!).join(" | ");
const asked = (o: object) => text(questionFigureSvg(JSON.stringify(o)));
const DIR = new URL("../src/agent/prompts/figures/", import.meta.url);

describe("a question's figure", () => {
	const cases: [string, object, RegExp, RegExp][] = [
		["incline", { kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 }, /42\.5|49\.1/, /30°.*0\.4/],
		["pulley", { kind: "pulley", case: "atwood", m1: 2, m2: 3 }, /1\.96|23\.5/, /2 kg/],
		["beam", { kind: "beam", length: 6, unit: "m", force_unit: "kN", loads: [{ type: "point", x: 2, value: 10 }] }, /6\.67|3\.33|13\.3/, /10 kN/],
		["joint", { kind: "joint", loads: [{ label: "P", value: 10, angle: -90 }], members: [{ label: "AB", angle: 45 }, { label: "AC", angle: 135 }] }, /7\.07/, /10 kN/],
		["truss", { kind: "truss", nodes: { A: [0, 0], B: [4, 0], C: [8, 0], D: [4, 3] }, members: ["AB", "BC", "AD", "BD", "CD"], supports: { A: "pin", C: "roller" }, loads: [{ node: "D", Fy: -20 }] }, /16\.7|13\.3|\(T\)/, /20 kN/],
		["circuit", { kind: "circuit", source: { type: "dc", V: 12 }, network: { series: [{ R: 4 }, { parallel: [{ R: 6 }, { R: 3 }] }] } }, /I = 2/, /12 V/],
		["mohr", { kind: "mohr", sx: 80, sy: -40, txy: 30, unit: "MPa" }, /87\.1|47\.1|67\.1/, /80/],
		["power", { kind: "power", P: 8, Q: 6, unit: "kW" }, /S = 10|36\.9|pf 0\.8/, /P = 8/],
		["phasor", { kind: "phasor", phasors: [{ label: "I1", mag: 10, angle: -30, unit: "A" }, { label: "I2", mag: 5, angle: 90, unit: "A" }], sum: { label: "I", of: ["I1", "I2"] } }, /8\.66/, /10 A/],
		["mechanism", { kind: "mechanism", type: "slider_crank", r: 0.15, l: 0.6, theta: 45, rpm: 300 }, /3\.93|3\.39/, /300 rpm/],
	];
	for (const [name, spec, answer, given] of cases)
		it(`${name}: shows what is given and not what is solved`, () => {
			const t = asked(spec);
			assert.ok(!answer.test(t), `answer on the figure: ${t}`);
			assert.match(t, given);
		});
	it("hides a reaction that happens to equal a load", () => {
		const t = asked({ kind: "beam", length: 4, unit: "m", force_unit: "kN", loads: [{ type: "point", x: 1, value: 10 }, { type: "point", x: 3, value: 10 }] });
		assert.match(t, /P\S* = 10/);
		assert.ok(!/[AB]\S* = 10/.test(t), t);
	});
	it("never hides what the question gives", () => {
		assert.match(asked({ kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3, applied: { value: 20, dir: "up-slope" } }), /P = 20 N/);
	});
	it("hides a member force that equals the load", () => {
		// 30° each side of the vertical line through the load: each member carries exactly P
		const t = asked({ kind: "joint", loads: [{ label: "P", value: 10, angle: -90 }], members: [{ label: "AB", angle: 30 }, { label: "AC", angle: 150 }] });
		assert.match(t, /P = 10/);
		assert.ok(!/A[BC] = 10/.test(t), t);
	});
	it("keeps the solved figure when the tutor asks for it, and after the answer", () => {
		const incline = { kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 };
		assert.match(asked({ ...incline, answers: true }), /42\.5/);
		const card = (solved: boolean) => renderToStaticMarkup(<FigureSplit figure={JSON.stringify(incline)} head="Q" solved={solved}>x</FigureSplit>);
		assert.notEqual(card(false), card(true));
	});
	it("still draws every kind in the guides", () => {
		for (const f of readdirSync(DIR))
			for (const m of readFileSync(new URL(f, DIR), "utf8").matchAll(/```fbd\r?\n([\s\S]*?)```/g)) assert.match(questionFigureSvg(m[1]!) ?? "", /^<svg/, f);
	});
});

describe("a practice figure in the lesson", () => {
	it("holds the values back until the student asks", () => {
		const html = renderToStaticMarkup(<FbdBlock spec={'{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3,"practice":true}'} />);
		assert.ok(!/42\.5|Crux check/.test(html), "no solved value");
		assert.match(html, /Show the values/);
		assert.ok(!html.includes('type="range"'));
	});
	it("a problem's own figure is a practice figure, unless the tutor chose", () => {
		const fence = (s: string) => `Find N.\n\n\`\`\`fbd\n${s}\n\`\`\`\nGive it in newtons.`;
		const t = askedText(fence('{"kind":"incline","angle":30,"mass":5}'));
		assert.match(t, /"practice":true/);
		assert.match(t, /^Find N\.[\s\S]*Give it in newtons\.$/);
		for (const own of ['{"kind":"incline","angle":30,"mass":5,"practice":false}', '{"kind":"graph","answers":true}', '{"kind":"incl']) assert.equal(askedText(fence(own)), fence(own));
	});
});

it("text that is not text goes through untouched, it does not break the lesson", () => {
	for (const x of [42, undefined, null]) assert.equal(askedText(x as never), x);
});
