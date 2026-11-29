/**
 * The LeetCode-style judge (BUILD.md unit `code`): pure. Compares a run's output with a case's expected output after
 * trimming trailing spaces and blank lines, numbers within 1e-6 relative, optional `order: any` for set-like output,
 * and names the verdict: Accepted, Wrong Answer, Runtime Error (with the line) or Time Limit Exceeded.
 */
import { compareOutputs } from "./code-check.js";
import { resultText } from "./sql-run.js";

export type Verdict = "accepted" | "wrong_answer" | "runtime_error" | "time_limit" | "ran";
export interface CaseSpec { input: string; expected: string | null; order?: "any" }
export interface RunLike {
	out?: string;
	stopped?: boolean;
	blocked?: string | null;
	error?: { line: number | null; type: string; message: string } | null;
	results?: { columns: string[]; rows: unknown[][] }[];
}
export interface Judged { verdict: Verdict; label: string; line: number | null; detail: string; got: string }

export const VERDICT_LABEL: Record<Verdict, string> = {
	accepted: "Accepted",
	wrong_answer: "Wrong Answer",
	runtime_error: "Runtime Error",
	time_limit: "Time Limit Exceeded",
	ran: "Ran",
};

const sortedLines = (t: string) => String(t || "").replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).filter((l) => l !== "").sort().join("\n");

/** Do two outputs match under the judge rules? */
export function sameOutput(got: string, expected: string, opts: { order?: "any" } = {}) {
	if (opts.order === "any") return compareOutputs(sortedLines(got), sortedLines(expected));
	return compareOutputs(got, expected);
}

/** What a run printed, as text: stdout for Python and JS, the result tables for SQL. */
export function outputOf(run: RunLike, lang: string): string {
	if (lang === "sql") return (run.results ?? []).map((r) => resultText(r)).join("\n\n");
	return run.out ?? "";
}

export function judgeCase(run: RunLike, spec: Pick<CaseSpec, "expected" | "order">, lang = "python"): Judged {
	const got = outputOf(run, lang);
	if (run.stopped) return { verdict: "time_limit", label: VERDICT_LABEL.time_limit, line: null, detail: "It ran for more than 3 seconds. Check for a loop that never ends.", got };
	if (run.blocked) return { verdict: "runtime_error", label: VERDICT_LABEL.runtime_error, line: null, detail: `This runs plain Python, without ${run.blocked}.`, got };
	if (run.error) {
		const e = run.error;
		return { verdict: "runtime_error", label: VERDICT_LABEL.runtime_error, line: e.line, detail: `${e.type}${e.line ? ` on line ${e.line}` : ""}: ${e.message}`, got };
	}
	if (spec.expected === null || spec.expected === undefined) return { verdict: "ran", label: VERDICT_LABEL.ran, line: null, detail: "", got };
	const c = sameOutput(got, spec.expected, { order: spec.order });
	if (c.same) return { verdict: "accepted", label: VERDICT_LABEL.accepted, line: null, detail: "", got };
	const detail = c.got === null ? `Line ${c.line} is missing.` : c.expected === null ? `Line ${c.line} is extra.` : `Line ${c.line} differs.`;
	return { verdict: "wrong_answer", label: VERDICT_LABEL.wrong_answer, line: c.line, detail, got };
}

/** Submit: only counts, and the first failing case (index, for the panel to reveal when the student gives up). */
export function summarize(judged: Judged[]) {
	const passed = judged.filter((j) => j.verdict === "accepted").length;
	const firstFail = judged.findIndex((j) => j.verdict !== "accepted");
	return { passed, total: judged.length, firstFail: firstFail < 0 ? null : firstFail, accepted: passed === judged.length };
}
