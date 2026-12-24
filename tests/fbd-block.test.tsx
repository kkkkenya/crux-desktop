/**
 * The ```fbd fence end to end (unit `fbd`): md-blocks routes it to the figure
 * block (and a bad spec to the error box), solution_page replaces fbd blocks
 * with the drawn SVG server-side, and the prompts teach the fence.
 * Static render idiom shared with render-md-blocks.test.tsx.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { createSolutionTool } from "../src/agent/tools/solution.ts";
import { replaceFbdBlocks } from "../lib/mechanics/html.ts";
import { FbdBlock } from "../components/fbd-block.tsx";
import { REGISTRY } from "../lib/mechanics/registry.ts";

const require = createRequire(import.meta.url);
const { solutionProblems } = require("../electron/solution-page.cjs");

const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
const fence = (json: string) => "```fbd\n" + json + "\n```";

describe("md-blocks: fbd fence", () => {
	it("renders the figure, the sliders and the Crux check line", () => {
		const html = render("Here is the free body diagram.\n\n" + fence('{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3}') + "\n\nThen N = 42.5 N.");
		assert.ok(html.includes('data-testid="md-fbd"'), "the fbd block mounts");
		assert.ok(!html.includes('data-testid="md-code"'), "not the plain code block");
		assert.match(html, /<svg class="fbd-fig fig"[^>]*viewBox="/, "the drawn figure is inline");
		assert.ok(html.includes("N = 42.5 N"), "the N arrow is labelled with the solved value");
		assert.ok(html.includes('data-testid="md-fbd-controls"'), "sliders are present");
		assert.match(html, /aria-label="Slope angle"[^>]*type="range"|type="range"[^>]*aria-label="Slope angle"/, "the angle slider");
		assert.match(html, /Crux check:<\/span> W = 49\.1 N, N = 42\.5 N/, "the solved values are shown");
		assert.match(html, /aria-label="Copy figure spec"/, "the corner copy takes the spec");
		assert.ok(!html.includes("md-fbd-error"));
		assert.ok(!/NaN|undefined/.test(html.replace(/<style>[\s\S]*?<\/style>/g, "")), "no NaN or undefined in the block");
	});

	it("gives a truss a way to do the cut yourself, and a practice truss opens on it with no answers", () => {
		const truss = '"nodes":{"A":[0,0],"B":[4,0],"C":[8,0],"D":[12,0],"E":[4,3],"F":[8,3]},"members":["AB","BC","CD","AE","BE","EF","BF","CF","DF"],"supports":{"A":"pin","D":"roller"},"loads":[{"node":"B","Fy":-20},{"node":"C","Fy":-10}]';
		const solved = render(fence(`{"kind":"truss",${truss}}`));
		assert.ok(solved.includes("Cut it yourself"));
		assert.ok(solved.includes("Crux check"));
		const own = render(fence(`{"kind":"truss",${truss},"practice":true,"find":"BC"}`));
		assert.ok(own.includes('data-testid="truss-cut"'));
		assert.match(own, /Cut the truss through BC/);
		assert.ok(!/Crux check|\(T\)|\(C\)|Ay =/.test(own), "nothing solved is shown");
	});

	it("draws each kind through the fence", () => {
		const specs = [
			'{"kind":"beam","length":6,"unit":"m","loads":[{"x":2,"value":10}]}',
			'{"kind":"pulley","case":"atwood","m1":2,"m2":3}',
			'{"kind":"shaft","length":1.5,"unit":"m","d":50,"T":1200,"G":80}',
			'{"kind":"joint","loads":[{"label":"P","value":10,"angle":-90}],"members":[{"label":"AB","angle":45},{"label":"AC","angle":135}]}',
		];
		for (const s of specs) {
			const html = render(fence(s));
			assert.ok(html.includes('data-testid="md-fbd"') && html.includes("<svg"), s);
		}
	});

	it("a bad spec shows a short plain error and the spec text, and the rest of the message still renders", () => {
		const bad = '{"kind":"incline","angle":120,"mass":5}';
		const html = render("Before.\n\n" + fence(bad) + "\n\nAfter the figure.");
		assert.ok(html.includes('data-testid="md-fbd-error"'), "the error box");
		assert.match(html, /Figure spec problem/);
		assert.match(html, /&quot;angle&quot; must be less than 90, got 120/, "says what is wrong");
		assert.ok(html.includes("angle&quot;:120") || html.includes('"angle":120'), "keeps the spec text");
		assert.ok(html.includes("Before.") && html.includes("After the figure."), "the message survives");
		assert.ok(!html.includes("<svg class=\"fbd-fig"), "no figure");
		assert.ok(render(fence("not json")).includes("md-fbd-error"), "invalid JSON is an error box too");
	});

	it("a claimed number the solver disagrees with is flagged", () => {
		const html = render(fence('{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"claimed":{"N":49.05}}'));
		assert.ok(html.includes('data-testid="md-fbd-mismatch"'));
		assert.match(html, /N is stated as 49\.05, Crux gets 42\.48/);
		assert.ok(!render(fence('{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"claimed":{"N":42.5}}')).includes("md-fbd-mismatch"));
	});

	it("a right size with the other sign asks to check the direction, not a wrong number", () => {
		const joint = (AB: number) => render(fence(`{"kind":"joint","members":[{"label":"AB","angle":225},{"label":"AC","angle":315}],"loads":[{"value":10,"angle":270}],"claimed":{"AB":${AB}}}`));
		assert.match(joint(7.07), /Check the direction: AB is stated as 7\.07, Crux gets -7\.071/);
		assert.ok(!joint(7.07).includes("disagree"));
		assert.match(joint(9), /disagree: AB is stated as 9/);
		assert.ok(!joint(-7.07).includes("md-fbd-mismatch"));
	});

	it("mermaid and ordinary code fences are untouched", () => {
		const html = render("```js\nconst x = 1;\n```");
		assert.ok(html.includes('data-testid="md-code"') && !html.includes("md-fbd"));
	});
});

const page = (body: string) =>
	`<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>EMM 302 CAT 1 marking scheme</title>\n<style>svg.fig { width: 100%; height: auto; }</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n` + "<!-- padding so the page is long enough for the tool's minimum -->".repeat(2);

describe("solution_page: fbd blocks become SVG", () => {
	const text = (r: any) => r.content.map((c: any) => c.text ?? "").join("");
	const spec = '{"kind":"beam","length":6,"unit":"m","loads":[{"x":2,"value":10}]}';

	it("replaces fenced blocks, with or without <pre>, and the page still passes the page check", () => {
		const out = replaceFbdBlocks(page(`<p>Q1</p>\n${fence(spec)}\n<p class="cap">Fig. 1</p>\n<pre><code>${fence('{"kind":"pulley","case":"atwood","m1":2,"m2":3}')}</code></pre>\n<pre class="fbd">{"kind":"shaft","length":1,"unit":"m","d":40,"T":500}</pre>`));
		assert.deepEqual(out.errors, []);
		assert.equal(out.count, 3);
		assert.ok(!out.html.includes("```"), "no fence left");
		assert.equal((out.html.match(/<svg class="fbd-fig fig"/g) ?? []).length, 3);
		assert.ok(!out.html.includes("<pre"), "the <pre> wrappers went with the fences");
		assert.deepEqual(solutionProblems(out.html), []);
		const ids = [...out.html.matchAll(/<marker id="(\w+)"/g)].map((m) => m[1]);
		assert.equal(new Set(ids).size, ids.length, "marker ids are unique across the figures");
	});

	it("the tool sends the replaced page, and refuses (without saving) a bad spec with the reason", async () => {
		const calls: any[] = [];
		const tool = createSolutionTool(async (op: string, fields: Record<string, unknown> = {}) => {
			calls.push({ op, ...fields });
			return { ok: true, value: { path: "C:\\Hub\\EMM 302\\Solutions\\a.html" } } as any;
		});
		const ok = text(await tool.execute("c1", { unit: "EMM 302", title: "EMM 302 CAT 1", html: page(fence(spec)) }, undefined));
		assert.match(ok, /Saved and opened beside the lesson/);
		assert.equal(calls.length, 1);
		assert.ok(calls[0].html.includes('<svg class="fbd-fig fig"') && !calls[0].html.includes("```fbd"), "the saved page carries the SVG");
		const bad = text(await tool.execute("c2", { unit: "EMM 302", title: "EMM 302 CAT 2", html: page(fence('{"kind":"beam","length":6,"loads":[]}')) }, undefined));
		assert.match(bad, /solution_page failed, nothing was saved: figure 1 \(fbd block\): beam: the beam has no loads/);
		assert.equal(calls.length, 1, "a bad spec is not sent to the main process");
	});

	it("a page with no fbd blocks passes through byte for byte", () => {
		const p = page('<svg class="fig" viewBox="0 0 10 10"><line x1="0" y1="0" x2="5" y2="5"/></svg>');
		assert.deepEqual(replaceFbdBlocks(p), { html: p, count: 0, errors: [] });
	});
});

describe("prompts teach the fbd fence", () => {
	// the fbd authoring section moved to 34-figures.md (fixplan-j U6); 36 points to it
	const marking = readFileSync("src/agent/prompts/shared/34-figures.md", "utf8") + "\n" + readFileSync("src/agent/prompts/shared/36-marking-scheme.md", "utf8");

	it("the marking-scheme prompt names the fbd fence and no longer tells the tutor to call visual for each FBD", () => {
		assert.ok(marking.includes("```fbd"), "names ```fbd");
		assert.ok(!/draw each FBD with the `visual` tool/.test(marking), "the old instruction is gone");
		for (const m of marking.match(/[^.\n]*`visual`[^.\n]*/g) ?? []) assert.match(m, /only|fallback/i, `visual is only a fallback: ${m}`);
		for (const d of REGISTRY) assert.match(marking, new RegExp(`^- ${d.kind}:`, "m"), `teaches ${d.kind}`);
		assert.match(marking, /figure_spec/, "says where each kind's guide comes from");
		assert.match(marking, /own weight/i, "self-weight rule");
		assert.match(marking, /Friction acts parallel to the surface and opposes/, "friction direction rule");
		assert.match(marking, /Isolate the body/, "isolating rule");
	});

	// each kind's own examples are solved by figure-guides.test.ts; this covers the ones in the shared prompts
	it("every example spec in the prompt parses and solves", async () => {
		const { runFbd } = await import("../lib/mechanics/index.ts");
		const examples = [...marking.matchAll(/```fbd\r?\n([\s\S]*?)```/g)].map((m) => m[1] as string);
		assert.ok(examples.length >= 1, "the shared prompt shows an example");
		for (const e of examples) {
			const r = runFbd(e);
			assert.ok(r.ok, `${e}: ${r.ok ? "" : r.error}`);
		}
	});

	it("the visual maker keeps its rules and gains self-weight and friction direction", () => {
		const vm = readFileSync("src/agent/subagents/visual-maker.ts", "utf8");
		assert.match(vm, /Self-weight: draw the body's own weight/);
		assert.match(vm, /Friction: draw it parallel to the contact surface, opposing the sliding/);
		assert.match(vm, /FREE BODY DIAGRAMS/, "still there as the fallback");
	});
});

describe("fbd block: sliders, ids and state", () => {
	const joint = '{"kind":"joint","loads":[{"label":"P","value":10,"angle":-90}],"members":[{"label":"AB","angle":45},{"label":"AC","angle":135}]}';

	it("a slider position the solver refuses keeps the sliders, Reset and a figure, with a warning", () => {
		const html = renderToStaticMarkup(<FbdBlock spec={joint} initialValues={{ angle0: 135 }} />);
		assert.ok(!html.includes("md-fbd-error"), "no error box");
		assert.ok(html.includes('data-testid="md-fbd-controls"') && html.includes('type="range"'), "sliders stay");
		assert.ok(html.includes(">Reset<"), "Reset stays");
		assert.ok(html.includes("<svg"), "a figure stays");
		assert.match(html, /data-testid="md-fbd-warning"[^>]*>This setting can&#x27;t be solved|data-testid="md-fbd-warning"[^>]*>This setting can't be solved/);
	});

	it("two identical blocks on one page get distinct marker ids", () => {
		const html = renderToStaticMarkup(<><FbdBlock spec={joint} /><FbdBlock spec={joint} /></>);
		const ids = [...html.matchAll(/<marker id="([^"]+)"/g)].map((m) => m[1]);
		assert.ok(ids.length >= 10);
		assert.equal(new Set(ids).size, ids.length);
	});

	it("the state is keyed on the spec, so a new spec starts with fresh slider values", () => {
		const a = FbdBlock({ spec: joint }) as React.ReactElement;
		const b = FbdBlock({ spec: joint.replace("10", "12") }) as React.ReactElement;
		assert.equal(a.key, joint);
		assert.notEqual(a.key, b.key);
	});
});

describe("FbdBlock play button", () => {
	it("a playable control (the crank angle) gets a Play button; other controls do not", () => {
		const spec = JSON.stringify({ kind: "mechanism", type: "slider_crank", r: 0.15, l: 0.6, theta: 45, rpm: 300 });
		const html = renderToStaticMarkup(<FbdBlock spec={spec} />);
		assert.equal((html.match(/data-testid="md-fbd-play"/g) || []).length, 1);
		assert.ok(html.includes('aria-pressed="false"') && html.includes("Play Crank"));
		const beam = renderToStaticMarkup(<FbdBlock spec={JSON.stringify({ kind: "beam", length: 6, loads: [{ type: "point", x: 2, value: 10 }] })} />);
		assert.ok(!beam.includes("md-fbd-play"));
	});
});
