import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { runProgram, runReport } from "../code-run/run.ts";
import { outputOf } from "../../../lib/code/judge.ts";

/**
 * run_code (Crux, unit `code`): run Python (MicroPython, the Code panel's engine), JavaScript or SQL and get the real
 * stdout, the error with its line and the time. 3 s and 64 KB. It reads nothing and writes nothing outside the run.
 */
const input = Type.Object({
	language: Type.Union([Type.Literal("python"), Type.Literal("js"), Type.Literal("sql")], { description: "python, js or sql (bare words)." }),
	code: Type.String({ minLength: 1, description: "The whole program or query." }),
	stdin: Type.Optional(Type.String({ description: "Text for input(), one line per call. Ignored for sql (create the tables in the code)." })),
});

export const runCodeTool: AgentTool<typeof input> = {
	name: "run_code",
	label: "run_code",
	description:
		"Run Python, JavaScript or SQL and return the real output, the error with its line, and the time. Limits: 3 seconds, 64 KB of output. " +
		"Python is plain MicroPython: no numpy, pandas, matplotlib or files. Use it before you show any program's output, and show only what it returned.",
	parameters: input,
	execute: serverExecute("run_code", input, async ({ language, code, stdin }, { signal }) => {
		const r = await runProgram(language, code, stdin ?? "", signal);
		return runReport(language, r, outputOf);
	}),
};
