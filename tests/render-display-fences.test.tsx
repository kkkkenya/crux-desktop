// A multi-line $$ block opened on the same line as its first row used to lose that row before
// KaTeX ran, so every row after it failed (seen in a beam solution, 2026-12-10).
import React from "react";
(globalThis as { React?: typeof React }).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { fenceOwnLines } from "../src/core/math-delims.ts";

const NL = "\n";
const ALIGNED = String.raw`\begin{aligned}` + NL + String.raw`0\le x<2:&\quad V=+20.83\ \text{kN}\\` + NL + String.raw`2<x<3:&\quad V=0.83\ \text{kN}` + NL + String.raw`\end{aligned}`;
const render = (src: string) => parseHTML(`<html><body>${renderToStaticMarkup(<MessageResponse>{src}</MessageResponse>)}</body></html>`).document;

for (const [label, src] of [
	["opened on the first row", `Shear:${NL}${NL}$$${ALIGNED}$$${NL}${NL}TAIL`],
	["fences on their own lines", `Shear:${NL}${NL}$$${NL}${ALIGNED}${NL}$$${NL}${NL}TAIL`],
] as const) it(`a multi-line aligned block renders: ${label}`, () => {
	const d = render(src);
	assert.equal(d.querySelectorAll(".katex-error").length, 0);
	const tex = [...d.querySelectorAll('annotation[encoding="application/x-tex"]')].map((n) => n.textContent ?? "");
	assert.ok(tex.some((t) => t.startsWith(String.raw`\begin{aligned}`) && t.includes("2<x<3")));
	assert.ok(d.body.textContent.includes("TAIL"));
});

it("fenceOwnLines leaves one-line and inline display maths alone", () => {
	for (const s of ["$$a=1$$", "text $$a=1$$ text", "  $$a\nb$$", "$$\na\n$$"]) assert.equal(fenceOwnLines(s), s);
	assert.equal(fenceOwnLines("$$a\\\\\nb$$"), "$$\na\\\\\nb\n$$");
});

it("repairLatex turns a literal \\n left by double escaping into a newline, but keeps \\nu, \\neq and \\nabla", async () => {
	const { repairLatex } = await import("../src/core/math-delims.ts");
	const out = repairLatex(String.raw`the piston is\n$$\nOB=r\cos\theta+l\cos\phi\n$$\nso \(\nu \neq 0\) and $\nabla f$.`);
	assert.ok(!/\\n(?![ue]|abla)/.test(out), out);
	assert.ok(out.includes("\nOB=r\\cos\\theta"));
	assert.ok(out.includes("\\nu \\neq 0") && out.includes("\\nabla f"));
	assert.equal(repairLatex(out), out);
});
