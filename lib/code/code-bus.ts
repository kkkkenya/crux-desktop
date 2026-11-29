/**
 * The small bridge between chat code blocks, practice problems and the Code panel (no new screens: the panel is the
 * one that exists). "Open in Code" saves the code where the panel reads its state, then asks the Code chip to open;
 * a practice problem's hidden cases wait here until the panel is open and the student presses Submit.
 */
import type { CaseSpec } from "./judge.ts";
import type { Lang } from "./client-run.ts";

export const OPEN_CODE_EVENT = "crux:open-code";
export const HIDDEN_CASES_EVENT = "crux:hidden-cases";
export const CODE_STORE_KEY = "crux:code";
export type OpenCodePayload = { lang: Lang; code: string; cases?: CaseSpec[] };

export function openInCode(p: OpenCodePayload): void {
	try { localStorage.setItem(CODE_STORE_KEY, JSON.stringify({ lang: p.lang, code: p.code, input: p.cases?.[0]?.input ?? "", cases: p.cases ?? [] })); } catch { /* storage blocked: the event still carries it */ }
	window.dispatchEvent(new CustomEvent(OPEN_CODE_EVENT, { detail: p }));
}

let hidden: CaseSpec[] = [];
export const getHiddenCases = () => hidden;
/** The active practice problem's hidden cases ([] clears them). */
export function setHiddenCases(cases: CaseSpec[]): void {
	hidden = cases;
	if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(HIDDEN_CASES_EVENT));
}
