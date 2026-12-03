/** Extra cases for repairLatex (unit L1): what the contract test cannot build through a JSON reader. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repairLatex } from "../src/core/math-delims.ts";
import { repairToolContent } from "../components/ai-elements/message.tsx";
import { healEncodedArguments } from "../src/core/argument-heal.ts";

const m = (s: string) => JSON.parse(`"${s}"`) as string;

describe("repairLatex extra", () => {
	it("\\, survives (the JSON reader cannot eat it, the model writes two backslashes)", () => {
		assert.equal(repairLatex("$2\\\\,\\text{A}$"), "$2\\,\\text{A}$");
	});
	it("form feed, tab, backspace, carriage return, newline come back inside maths", () => {
		assert.equal(repairLatex(m("$\\frac{6\\times 3}{9}$")), "$\\frac{6\\times 3}{9}$");
		assert.equal(repairLatex(m("$\\tau = \\tan\\theta, \\bar x, \\boldsymbol{F}$")), "$\\tau = \\tan\\theta, \\bar x, \\boldsymbol{F}$");
		assert.equal(repairLatex(m("$\\rho \\neq \\nu, \\nabla f$")), "$\\rho \\neq \\nu, \\nabla f$");
	});
	it("a dropped backslash on dfrac inside maths", () => {
		assert.equal(repairLatex("$dfrac{12}{6}$"), "$\\dfrac{12}{6}$");
	});
	it("bare LaTeX with no delimiters is wrapped, prose around it is not", () => {
		assert.equal(repairLatex("R_\\text{tot}=4+2=6\\ \\Omega"), "$R_\\text{tot}=4+2=6\\ \\Omega$");
		assert.equal(repairLatex("So R is 6\\ \\Omega, as found."), "So R is $6\\ \\Omega$, as found.");
		assert.equal(repairLatex("Plain prose, nothing here."), "Plain prose, nothing here.");
		assert.equal(repairLatex("C:\\temp\\notes is a path"), "C:\\temp\\notes is a path");
	});
	it("idempotent", () => {
		const once = repairLatex(m("$\\frac{1}{2}$ and R_\\text{x}=1"));
		assert.equal(repairLatex(once), once);
	});
	it("display repair on a tool card", () => {
		assert.match(repairToolContent(m("$\\times 3$")), /\\times 3/);
	});
	it("healEncodedArguments leaves a well-formed record alone", () => {
		const args = { question: "q" };
		assert.equal(healEncodedArguments(args, { properties: {} }), args);
	});
});
