/**
 * Unit `code` (BUILD.md section 2): run_code, the judge, the ```cases block, Run tests under chat code blocks, the
 * prompt rule, tool registration, and the math leaks (doubled backslashes in prose, "|" in table math, local MathJax).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { CaseResults } from "../components/code-run-block.tsx";
import { runCodeTool } from "../src/agent/tools/run-code.ts";
import { runProgram } from "../src/agent/code-run/run.ts";
import { createProberTools, createTeacherTools } from "../src/agent/tools.ts";
import { practiceTools } from "../src/agent/tools/practice.ts";
import { judgeCase, sameOutput, summarize } from "../lib/code/judge.ts";
import { mergeCasesFences, parseCases } from "../lib/code/cases.ts";

const run = async (language: string, code: string, stdin?: string) => {
	const r = await runCodeTool.execute!("t", { language, code, stdin } as never);
	return (r.content[0] as { text: string }).text;
};
const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);

const BUG = "marks = [72, 65, 88, 54]\ntotal = 0\nfor i in range(1, len(marks)):\n    total = total + marks[i]\nprint(total / len(marks))\n";
const LOOP = "while True:\n    pass\n";
const FIXED =BUG.replace("range(1, len(marks))", "range(len(marks))");

describe("run_code", () => {
	it("runs the marks program: the bug prints 51.75, the fix prints 69.75", async () => {
		assert.match(await run("python", BUG), /Output:\n51\.75\n/);
		assert.match(await run("python", FIXED), /Output:\n69\.75\n/);
	});
	it("feeds stdin to input()", async () => {
		assert.match(await run("python", "n = int(input())\nprint(n * 2)", "21"), /42/);
	});
	it("stops while True: pass within 3.5 s of the engine being ready, and says Time Limit Exceeded", async () => {
		const t = Date.now();
		const r = await runProgram("python", LOOP);
		assert.equal(r.stopped, true);
		assert.ok(r.ms >= 2900 && r.ms < 3500, `ran ${r.ms} ms`);
		assert.ok(Date.now() - t < 6000, "engine start included, still prompt");
		assert.match(await run("python", LOOP), /Time Limit Exceeded/);
	});
	it("a syntax error returns its line", async () => {
		assert.match(await run("python", "print(1)\nprint(2)\ndef f(:\n    pass\n"), /Runtime Error on line 3: SyntaxError/);
		assert.match(await run("python", "x = 1\ny = 2\nprint(undefined_name)\n"), /on line 3: NameError/);
	});
	it("output over 64 KB is cut, with a note", async () => {
		const text = await run("python", "for i in range(20000):\n    print('abcdefghij')\n");
		assert.match(text, /Output cut at 64 KB/);
		assert.ok(text.length < 70_000, `${text.length} characters`);
	});
	it("says plainly when the engine cannot run the code", async () => {
		assert.match(await run("python", "import numpy as np\nprint(np.arange(3))"), /without numpy.*do not guess/);
	});
	it("runs JavaScript with no way out to the machine, and SQL", async () => {
		assert.match(await run("js", "console.log([1,2,3].map(x => x * 2).join(','))"), /2,4,6/);
		const escape = await run("js", "console.log(typeof process, typeof require);\nconsole.log(typeof this.constructor.constructor('return typeof process')());");
		assert.match(escape, /undefined undefined/);
		assert.match(await run("js", "console.log(1);\nconsole.log(nope);"), /Runtime Error on line 2: ReferenceError/);
		assert.match(await run("sql", "CREATE TABLE t (n INT); INSERT INTO t VALUES (2),(1); SELECT n FROM t ORDER BY n;"), /n\n1\n2/);
	});
});

describe("judge", () => {
	it("ignores trailing spaces and blank lines, and compares numbers to 1e-6 relative", () => {
		assert.equal(sameOutput("69.75  \n\n\n", "69.75").same, true);
		assert.equal(sameOutput("69.7500001", "69.75").same, true);
		assert.equal(sameOutput("69.76", "69.75").same, false);
		assert.equal(sameOutput("a\nb", "a\nc").line, 2);
	});
	it("order: any accepts set-like output in a different order", () => {
		assert.equal(sameOutput("3\n1\n2", "1\n2\n3").same, false);
		assert.equal(sameOutput("3\n1\n2", "1\n2\n3", { order: "any" }).same, true);
	});
	it("gives one verdict of each kind", () => {
		assert.equal(judgeCase({ out: "1\n" }, { expected: "1" }).verdict, "accepted");
		assert.equal(judgeCase({ out: "2\n" }, { expected: "1" }).verdict, "wrong_answer");
		const re = judgeCase({ out: "", error: { line: 4, type: "NameError", message: "x" } }, { expected: "1" });
		assert.equal(re.verdict, "runtime_error");
		assert.equal(re.line, 4);
		assert.equal(judgeCase({ stopped: true }, { expected: "1" }).verdict, "time_limit");
		assert.equal(judgeCase({ out: "5" }, { expected: null }).verdict, "ran");
	});
	it("Submit summarizes to counts and the first failing case", () => {
		const j = [{ out: "1" }, { out: "9" }, { out: "9" }].map((r, i) => judgeCase(r, { expected: i === 0 ? "1" : "2" }));
		assert.deepEqual(summarize(j), { passed: 1, total: 3, firstFail: 1, accepted: false });
	});
});

describe("cases parser", () => {
	it("reads the documented format", () => {
		const p = parseCases("input: 4\n72 65 88 54\nexpected: 69.75\n---\ninput: 1\n10\nexpected: 10\norder: any");
		assert.equal(p.error, null);
		assert.deepEqual(p.cases, [{ input: "4\n72 65 88 54", expected: "69.75" }, { input: "1\n10", expected: "10", order: "any" }]);
	});
	it("reads JSON [{input, expected}]", () => {
		const p = parseCases('[{"input": "3", "expected": "6"}, {"input": ["1", "2"], "expected": 3}]');
		assert.deepEqual(p.cases, [{ input: "3", expected: "6" }, { input: "1\n2", expected: "3" }]);
	});
	it("gives a clear error for junk", () => {
		for (const junk of ["", "hello there", "[1, 2, 3]", "{not json"]) {
			const p = parseCases(junk);
			assert.equal(p.cases.length, 0, junk);
			assert.match(p.error ?? "", /No cases/);
		}
	});
});

describe("chat code blocks", () => {
	const answer = "Here it is:\n\n```python\nn = int(input())\nprint(n * 2)\n```\n\n```cases\ninput: 4\nexpected: 8\n---\ninput: 5\nexpected: 10\n```\n\nDone.";
	it("a code block followed by a cases block shows Run tests, and the cases block itself disappears", () => {
		const html = render(answer);
		assert.match(html, /Run tests/);
		assert.match(html, />Run</);
		assert.match(html, /Open in Code/);
		assert.match(html, /2 example cases/);
		assert.doesNotMatch(html, /expected: 8/);
		assert.ok(mergeCasesFences(answer).includes("cases="), "the cases ride in the code fence's info string");
	});
	it("a plain python block gets Run and Open in Code but no Run tests", () => {
		const html = render("```python\nprint(1)\n```");
		assert.match(html, />Run</);
		assert.doesNotMatch(html, /Run tests/);
	});
	it("other languages stay plain code blocks", () => {
		assert.doesNotMatch(render("```bash\nls\n```"), /code-run-block/);
	});
	it("the verdict list renders Input, Your output and Expected per case", () => {
		const rows = [
			{ spec: { input: "4", expected: "8" }, run: { out: "8\n" }, judged: judgeCase({ out: "8\n" }, { expected: "8" }) },
			{ spec: { input: "5", expected: "10" }, run: { out: "11\n" }, judged: judgeCase({ out: "11\n" }, { expected: "10" }) },
		];
		const html = renderToStaticMarkup(<CaseResults rows={rows} lang="python" />);
		assert.match(html, /Wrong Answer/, "the first failing case opens");
		assert.match(html, /Case 1/);
		assert.match(html, /Case 2/);
		assert.match(html, /Input/);
		assert.match(html, /Your output/);
		assert.match(html, /Expected/);
		assert.match(html, /1\/2 cases passed/);
	});
});

describe("prompt and registration", () => {
	it("38-programming.md says to run the code and no longer says to show the output unrun", () => {
		const md = readFileSync("src/agent/prompts/shared/38-programming.md", "utf8");
		assert.match(md, /run_code/);
		assert.match(md, /Never write output you did not run/);
		assert.doesNotMatch(md, /\*\*Show the output\*\*/);
	});
	it("run_code is registered for teacher, prober and practice", () => {
		const ctx = { chatId: "c", chatStore: { getChat: () => null, saveImageSnapshot: () => {} }, jobStore: {}, spawn: () => {}, deliver: () => {} } as never;
		for (const tools of [createProberTools(ctx), createTeacherTools(ctx), practiceTools(ctx)]) {
			assert.equal(typeof tools.run_code?.execute, "function");
		}
	});
	it("a practice problem's hiddenCases must parse", async () => {
		const tools = practiceTools({ chatId: "c", chatStore: { getChat: () => null } } as never);
		const bad = await tools.problem!.execute!("p1", { statement: "s", mode: "recall", modelSolution: "m", hiddenCases: "nonsense" } as never);
		assert.equal(bad.isError, true);
	});
});

describe("math leaks", () => {
	it("doubled backslashes in prose math render as a fraction", () => {
		assert.match(render("The ratio is $\\\\frac{a}{b}$ here."), /mfrac/);
	});
	it("a table row with $|x|$ keeps its column count", () => {
		const html = render("| Name | Value |\n| --- | --- |\n| abs | $|x|$ |\n| neg | $-|y|$ |\n");
		const cols = (row: string) => (row.match(/<t[dh]\b/g) ?? []).length;
		const rows = html.match(/<tr\b[\s\S]*?<\/tr>/g) ?? [];
		assert.equal(rows.length, 3);
		for (const r of rows) assert.equal(cols(r), 2);
	});
	it("solution pages carry no cdnjs link", () => {
		const req = createRequire(import.meta.url);
		const { withPolicy } = req("../electron/solution-page.cjs");
		const out = withPolicy("<!DOCTYPE html><html><head><title>EMM 302 scheme</title></head><body><p>\\(x\\)</p></body></html>");
		assert.doesNotMatch(out, /cdnjs/i);
		assert.doesNotMatch(out, /<script[^>]*\bsrc=/i);
	});
});
