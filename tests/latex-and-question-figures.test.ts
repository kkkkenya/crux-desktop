/**
 * fixplan-j §15 (owner, 2026-12-03): two bugs students hit in question and verdict cards.
 * 1. LaTeX in tool arguments arrives mangled. A model writes "\frac" with ONE backslash inside a JSON string, the JSON
 *    reader turns "\f" into a form feed, "\t" (\times, \text, \theta) into a tab, "\b" (\beta) into a backspace, "\r"
 *    (\rho, \right) into a carriage return, "\n" (\nabla, \nu, \neq) into a newline — so the student sees "frac6times3".
 *    Other models double it ("\\text"). repairLatex puts the commands back, only inside maths ($…$, $$…$$, \(…\), \[…\]),
 *    so prose tabs and newlines are untouched.
 * 2. A quiz question said "connected as shown" with no picture: the `figure` field took only hand-drawn SVG. Now it also
 *    takes an fbd spec (the same JSON as an ```fbd block; Crux draws it), and a question that refers to a figure it
 *    doesn't carry is sent back to the model.
 *
 * Contract:
 *   src/core/math-delims.ts  export function repairLatex(text: string): string
 *   src/core/question-core.ts  quizInputProblems flags "as shown" / "shown below" / "the figure" / "the diagram" /
 *     "the circuit below" when `figure` is absent
 *   src/agent/subagents/headless.ts  figureProblems(figure) accepts an fbd spec string ({"kind":...}) that runFbd draws,
 *     and returns runFbd's error for a bad spec
 *   lib/mechanics/question-figure.ts  questionFigureSvg(figure): string | null  — raw <svg> passes through, an fbd spec
 *     becomes its drawn SVG, anything else null (the question cards on desktop and web call this)
 *   components/ai-elements/message.tsx  repairToolContent runs repairLatex
 *   src/agent/prompts/shared/34-figures.md  tells the model to put an fbd spec in a question's `figure` for circuits,
 *     beams and the other kinds, and never to write "as shown" without one
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { repairLatex } from "../src/core/math-delims.ts";
import { quizInputProblems } from "../src/core/question-core.ts";
import { figureProblems } from "../src/agent/subagents/headless.ts";
import { questionFigureSvg } from "../lib/mechanics/question-figure.ts";
import { repairToolContent } from "../components/ai-elements/message.tsx";

// what a JSON reader makes of a model's single-backslash LaTeX
const mangled = (s: string) => JSON.parse(`"${s}"`) as string;
const CIRCUIT = '{"kind":"circuit","source":{"type":"dc","V":12},"network":{"parallel":[{"R":2},{"series":[{"R":1},{"R":3}]}]}}';

describe("LaTeX eaten by JSON escapes comes back", () => {
	it("\\frac, \\times, \\text, \\theta, \\beta, \\rho, \\right, \\nabla, \\neq inside $…$", () => {
		// only \f \t \b \r \n are JSON escapes; \, \l(eft) \c(dot) must be doubled to be valid JSON at all
		const input = mangled("$R_{23} = \\frac{6\\times 3}{6+3} = 2\\\\,\\text{Ω}$ and $\\theta + \\beta = \\rho$, $\\\\left(x\\right)$, $\\nabla \\\\cdot E \\neq 0$");
		assert.equal(repairLatex(input), "$R_{23} = \\frac{6\\times 3}{6+3} = 2\\,\\text{Ω}$ and $\\theta + \\beta = \\rho$, $\\left(x\\right)$, $\\nabla \\cdot E \\neq 0$");
	});
	it("display maths and \\( \\) too", () => {
		// "\d" is not a JSON escape, so a \dfrac reaches us with its backslash dropped
		assert.equal(repairLatex("$$I = dfrac{12}{6} = 2\\,\\text{A}$$"), "$$I = \\dfrac{12}{6} = 2\\,\\text{A}$$");
		assert.equal(repairLatex(mangled("\\\\(\\frac{a}{b}\\\\)")), "\\(\\frac{a}{b}\\)");
	});
	it("doubled backslashes inside maths become single (a \\\\ line break stays)", () => {
		assert.equal(repairLatex("$R_\\\\text{tot}=4+2=6\\\\ \\\\Omega$"), "$R_\\text{tot}=4+2=6\\ \\Omega$");
		assert.equal(repairLatex("$$\\begin{aligned} a &= 1 \\\\ b &= 2 \\end{aligned}$$"), "$$\\begin{aligned} a &= 1 \\\\ b &= 2 \\end{aligned}$$");
	});
	it("prose tabs, newlines and correct maths are left alone", () => {
		for (const t of ["line one\nline two", "a\tb", "Price: $5 and $6", "$\\frac{1}{2}$ already fine", "no maths at all"]) assert.equal(repairLatex(t), t);
	});
	it("tool cards run the repair", () => {
		assert.match(repairToolContent(mangled("So $I = \\frac{4}{6}$")), /\$I = \\frac\{4\}\{6\}\$/);
	});
});

describe("question figures", () => {
	const q = (over: Record<string, unknown>) => ({
		question: "Three resistors are connected between A and B. What is the equivalent resistance?",
		options: [{ label: "2 Ω" }, { label: "1 Ω" }, { label: "11 Ω" }, { label: "3.67 Ω" }],
		correctAnswer: "2 Ω",
		explanation: "1 + 3 = 4 in series, in parallel with 2 gives 4/3... (test fixture)",
		...over,
	});
	it("a question that says 'as shown' must carry a figure", () => {
		for (const text of ["connected as shown.", "the circuit below", "In the figure, find R.", "Use the diagram to find I."]) {
			const problems = quizInputProblems(q({ question: `Three resistors are ${text} What is R?` }) as never);
			assert.ok(problems.some((p) => /figure/i.test(p)), `not flagged: ${text}`);
		}
		const ok = quizInputProblems(q({ question: "Three resistors are connected as shown. What is R?", figure: CIRCUIT }) as never);
		assert.ok(!ok.some((p) => /refers to a figure/i.test(p)));
	});
	it("an fbd spec is a valid figure; a bad one says why", async () => {
		assert.deepEqual(await figureProblems(CIRCUIT), []);
		const bad = await figureProblems('{"kind":"circuit","source":{"type":"dc","V":12},"network":{"series":[]}}');
		assert.equal(bad.length, 1);
	});
	it("the cards draw it", () => {
		const svg = questionFigureSvg(CIRCUIT);
		assert.ok(svg && svg.startsWith("<svg") && svg.includes("R1"), "circuit not drawn");
		assert.equal(questionFigureSvg("<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'></svg>")?.startsWith("<svg"), true);
		assert.equal(questionFigureSvg("not a figure"), null);
	});
	it("the prompt tells the model to use it", () => {
		const p = readFileSync("src/agent/prompts/shared/34-figures.md", "utf8");
		assert.match(p, /`figure`/);
		assert.match(p, /as shown/i);
	});
});
