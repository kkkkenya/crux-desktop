/**
 * The ```cases block (BUILD.md unit `code`): example cases after a code block, in a tolerant format.
 *
 *   input: 4
 *   72 65 88 54
 *   expected: 69.75
 *   ---
 *   input: ...
 *
 * Also JSON [{input, expected}]. Junk gives a clear error. Pure. mergeCasesFences() folds a cases fence into the code
 * fence before it (as `cases=<encoded>` in the info string) so the code block can render Run tests.
 */
import type { CaseSpec } from "./judge.ts";

export const CASES_HELP = "Write each case as `input:` lines then `expected:` lines, and separate cases with `---`.";
export type ParsedCases = { cases: CaseSpec[]; error: string | null };

const KEY = /^\s*(input|stdin|expected(?:[ \t]+output)?|output|order)[ \t]*:[ \t]?(.*)$/i;
const text = (v: unknown): string => Array.isArray(v) ? v.map(text).join("\n") : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
const trimBlock = (lines: string[]) => lines.join("\n").replace(/^\n+|\s+$/g, "");

function fromJson(raw: string): ParsedCases | null {
	let data: unknown;
	try { data = JSON.parse(raw); } catch { return null; }
	const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { cases?: unknown }).cases) ? (data as { cases: unknown[] }).cases : null;
	if (!list) return null;
	const cases: CaseSpec[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const o = item as Record<string, unknown>;
		const expected = o.expected ?? o.output;
		if (o.input === undefined && expected === undefined) continue;
		cases.push({ input: text(o.input), expected: expected === undefined ? null : text(expected), ...(String(o.order).toLowerCase() === "any" ? { order: "any" as const } : {}) });
	}
	return cases.length ? { cases, error: null } : { cases: [], error: `No cases in that JSON. Use [{"input": "...", "expected": "..."}].` };
}

export function parseCases(source: string): ParsedCases {
	const raw = String(source ?? "").replace(/\r/g, "").trim();
	if (!raw) return { cases: [], error: `No cases found. ${CASES_HELP}` };
	if (/^[[{]/.test(raw)) { const j = fromJson(raw); if (j) return j; }
	const cases: CaseSpec[] = [];
	for (const block of raw.split(/^[ \t]*-{3,}[ \t]*$/m)) {
		let input: string[] | null = null, expected: string[] | null = null, order: "any" | undefined, cur: string[] | null = null;
		for (const line of block.split("\n")) {
			const m = KEY.exec(line);
			if (m) {
				const k = m[1]!.toLowerCase();
				if (k === "order") { if (/any/i.test(m[2]!)) order = "any"; cur = null; continue; }
				cur = [];
				if (k === "input" || k === "stdin") input = cur; else expected = cur;
				if (m[2]) cur.push(m[2]);
			} else if (cur) cur.push(line);
		}
		if (input === null && expected === null) continue;
		cases.push({ input: trimBlock(input ?? []), expected: expected === null ? null : trimBlock(expected), ...(order ? { order } : {}) });
	}
	if (!cases.length) return { cases: [], error: `No cases found. ${CASES_HELP}` };
	return { cases, error: null };
}

export const encodeCases = (cases: CaseSpec[]): string => encodeURIComponent(JSON.stringify(cases));
export function decodeCases(enc: string): CaseSpec[] {
	try {
		const v = JSON.parse(decodeURIComponent(enc));
		return Array.isArray(v) ? v.filter((c) => c && typeof c.input === "string") : [];
	} catch { return []; }
}
/** The cases riding in a code fence's info string, or []. */
export const casesFromMeta = (meta: string): CaseSpec[] => {
	const m = /(?:^|\s)cases=(\S+)/.exec(meta || "");
	return m ? decodeCases(m[1]!) : [];
};

const RUNNABLE = /^(python|py|javascript|js|sql)$/i;
const MERGE = /(^|\n)(```|~~~)([A-Za-z0-9_+-]+)([^\n]*)\n([\s\S]*?)\n\2[ \t]*\n+(?:```|~~~)cases[^\n]*\n([\s\S]*?)\n(?:```|~~~)[ \t]*(?=\n|$)/g;

/** Fold a ```cases fence into the runnable code fence just before it. Other cases fences stay as they are. */
export function mergeCasesFences(markdown: string): string {
	if (!/(```|~~~)cases/.test(markdown)) return markdown;
	return markdown.replace(MERGE, (whole, lead: string, fence: string, lang: string, info: string, code: string, cases: string) => {
		if (!RUNNABLE.test(lang)) return whole;
		const parsed = parseCases(cases);
		if (!parsed.cases.length) return whole;
		return `${lead}${fence}${lang}${info.trimEnd()} cases=${encodeCases(parsed.cases)}\n${code}\n${fence}`;
	});
}
