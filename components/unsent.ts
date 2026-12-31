"use client";

import { useEffect, useRef } from "react";
import { DONT_KNOW_REASONS, type QuestionFormDraft } from "@/src/core";

/** What was typed in a session but not sent, kept while the student looks at another page (Settings, Files, the map)
 *  and when the app is closed. Questions and problems are kept by their own key, so an old answer never turns up in a
 *  new question. */
export interface Unsent { text?: string; reading?: string; form?: QuestionFormDraft }

const STORE = "crux-unsent", MOST = 40;
const kept = new Map<string, Unsent>();
let loaded = false;
const id = (chatId: string, key: string) => `${chatId}|${key}`;

const blank = (u: Unsent) => !u.text?.trim() && !u.reading?.trim() && !(u.form && (u.form.thinking.trim() || u.form.other.trim() || u.form.text.trim() || u.form.selection.selected.size || u.form.selection.otherSelected || u.form.selection.dontKnow || u.form.confidenceTouched));

function store() {
	const rows = [...kept].filter(([, u]) => !blank(u)).slice(-MOST);
	const text = JSON.stringify(rows, (_k, v) => (v instanceof Set ? [...v] : v));
	try { if (rows.length) localStorage.setItem(STORE, text); else localStorage.removeItem(STORE); } catch { /* storage full or blocked: kept until the app closes */ }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
function readForm(v: unknown): QuestionFormDraft | undefined {
	if (!v || typeof v !== "object") return undefined;
	const f = v as Record<string, unknown>, s = (f.selection ?? {}) as Record<string, unknown>;
	if (!Array.isArray(s.selected) || typeof f.confidenceIndex !== "number") return undefined;
	return { selection: { selected: new Set(s.selected.filter((n): n is number => Number.isInteger(n))), otherSelected: s.otherSelected === true, dontKnow: s.dontKnow === true, dontKnowReason: DONT_KNOW_REASONS.find((r) => r.value === s.dontKnowReason)?.value }, thinking: str(f.thinking), other: str(f.other), text: str(f.text), confidenceIndex: f.confidenceIndex, confidenceTouched: f.confidenceTouched === true };
}

/** Bring back what was there when the app closed. Call it from an effect: the server drew the page without it.
 *  True when this call brought something back for the session. */
export function loadUnsent(chatId: string): boolean {
	if (loaded) return false;
	loaded = true;
	let found = false;
	try {
		for (const [key, u] of JSON.parse(localStorage.getItem(STORE) || "[]") as [string, Record<string, unknown>][]) {
			if (typeof key !== "string" || !u || typeof u !== "object" || !blank(kept.get(key) ?? {})) continue;
			kept.set(key, { text: str(u.text), reading: str(u.reading), form: readForm(u.form) });
			found ||= key.startsWith(`${chatId}|`);
		}
	} catch { /* damaged: start clean */ }
	return found;
}

export function keepUnsent(chatId: string, key: string, part: Unsent) {
	if (!loaded && blank(part)) return; // an empty box must not wipe a saved answer that has not been read yet
	loadUnsent(chatId);
	const k = id(chatId, key), next = { ...kept.get(k), ...part };
	kept.delete(k); // the newest last, so the oldest go first when there are too many
	kept.set(k, next);
	store();
}
export function unsent(chatId: string, key: string): Unsent { return kept.get(id(chatId, key)) ?? {}; }
/** A deleted session takes its unsent text with it. */
export function forgetUnsent(chatId: string) {
	loadUnsent(chatId);
	for (const k of [...kept.keys()]) if (k.startsWith(`${chatId}|`)) kept.delete(k);
	store();
}

/** Run `keep` when the student leaves (another page, the window hidden or closed) and a moment after they type or
 *  choose something: a crash or a flat battery gives no warning. */
export function useOnLeave(keep: () => void) {
	const ref = useRef(keep);
	ref.current = keep;
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const now = () => { clearTimeout(timer); ref.current(); };
		const soon = () => { clearTimeout(timer); timer = setTimeout(now, 800); };
		const hidden = () => { if (document.visibilityState === "hidden") now(); };
		window.addEventListener("pagehide", now);
		document.addEventListener("visibilitychange", hidden);
		for (const type of ["input", "click"]) document.addEventListener(type, soon);
		return () => {
			window.removeEventListener("pagehide", now);
			document.removeEventListener("visibilitychange", hidden);
			for (const type of ["input", "click"]) document.removeEventListener(type, soon);
			now();
		};
	}, []);
}
