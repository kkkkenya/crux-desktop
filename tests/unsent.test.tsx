/** Text typed in a session but not sent survives a visit to another page. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { PracticeDock } from "../components/practice-dock.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { SettingsPage, SettingsProvider } from "../components/settings/settings-page.tsx";
import { keepUnsent, unsent } from "../components/unsent.ts";
import type { QuestionFormDraft } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { self: globalThis, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });
const disk = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { disk.set(k, v); }, removeItem: (k: string) => { disk.delete(k); } } });
let root: Root | undefined;
async function show(node: React.ReactNode) {
	if (!root) { const host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
	await act(async () => root!.render(node));
}
const leave = async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; };
afterEach(leave);

describe("unsent text", () => {
	it("is kept for its own session and question only", () => {
		keepUnsent("a", "message", { text: "half a sentence" }); keepUnsent("a", "q1", { reading: "hm" });
		assert.equal(unsent("a", "message").text, "half a sentence");
		assert.deepEqual(unsent("b", "message"), {}); assert.deepEqual(unsent("a", "q2"), {});
		keepUnsent("a", "message", { text: "" });
		assert.equal(unsent("a", "message").text, "", "a sent message leaves nothing behind");
	});
	it("an answer in progress is handed over when its page closes, and comes back", async () => {
		let kept: QuestionFormDraft | undefined;
		const dock = (draft?: QuestionFormDraft) => <QuestionDock toolName="quiz" toolCallId="q1" input={{ question: "Where?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "x", type: "check" } as never}
			expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={draft} onLeave={(d) => { kept = d; }} />;
		const start: QuestionFormDraft = { selection: { selected: new Set([1]), otherSelected: false, dontKnow: false }, thinking: "shear is zero", other: "", text: "", confidenceIndex: 2, confidenceTouched: true };
		await show(dock(start)); await leave();
		assert.equal(kept?.thinking, "shear is zero"); assert.deepEqual([...kept!.selection.selected], [1]); assert.equal(kept!.confidenceTouched, true);
		await show(dock(kept));
		assert.match(document.body.textContent!, /shear is zero/);
	});
	it("closing the window keeps an answer in progress, and the next start brings it back", async () => {
		const start: QuestionFormDraft = { selection: { selected: new Set([1]), otherSelected: false, dontKnow: false }, thinking: "shear is zero", other: "", text: "", confidenceIndex: 2, confidenceTouched: true };
		await show(<QuestionDock toolName="quiz" toolCallId="q9" input={{ question: "Where?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "x", type: "check" } as never}
			expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={start} onLeave={(form) => keepUnsent("shut", "q9", { form })} />);
		await act(async () => { window.dispatchEvent(new window.Event("pagehide")); }); // no unmount: the window is just gone
		assert.match(disk.get("crux-unsent")!, /shear is zero/);
		const again = await import(`../components/unsent.ts?again=${Date.now()}`) as typeof import("../components/unsent.ts");
		assert.deepEqual(again.unsent("shut", "q9"), {});
		assert.equal(again.loadUnsent("shut"), true);
		assert.deepEqual([...again.unsent("shut", "q9").form!.selection.selected], [1]);
		assert.equal(again.unsent("shut", "q9").form!.thinking, "shear is zero");
		again.forgetUnsent("shut");
		assert.ok(!(disk.get("crux-unsent") ?? "").includes("shear"), "a deleted session takes it along");
	});
	it("typing is kept a moment later, for a crash that gives no warning", async () => {
		const start: QuestionFormDraft = { selection: { selected: new Set(), otherSelected: false, dontKnow: false }, thinking: "sum moments", other: "", text: "", confidenceIndex: 2 };
		await show(<QuestionDock toolName="quiz" toolCallId="q8" input={{ question: "Where?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "x", type: "check" } as never}
			expanded onExpand={() => {}} onSubmit={() => {}} initialDraft={start} onLeave={(form) => keepUnsent("crash", "q8", { form })} />);
		await act(async () => { document.dispatchEvent(new window.Event("input")); await new Promise((r) => setTimeout(r, 950)); });
		assert.match(disk.get("crux-unsent")!, /sum moments/);
	});
	it("an empty box drawn before the saved answer is read does not wipe it", async () => {
		disk.set("crux-unsent", '[["s|q",{"text":"half done"}]]');
		const again = await import(`../components/unsent.ts?wipe=${Date.now()}`) as typeof import("../components/unsent.ts");
		again.keepUnsent("s", "q", { text: "" });
		assert.equal(again.loadUnsent("s"), true);
		assert.equal(again.unsent("s", "q").text, "half done");
	});
	it("damaged storage is ignored, and nothing blank is written", async () => {
		disk.set("crux-unsent", '[["x|q",{"form":{"selection":{"selected":"no"}},"text":5}],7]');
		const again = await import(`../components/unsent.ts?bad=${Date.now()}`) as typeof import("../components/unsent.ts");
		again.loadUnsent("x");
		assert.equal(again.unsent("x", "q").form, undefined);
		again.keepUnsent("x", "message", { text: "a" });
		again.keepUnsent("x", "message", { text: "  " });
		assert.equal(disk.get("crux-unsent"), undefined);
	});
	it("so is the thinking on a practice problem", async () => {
		let kept = "";
		const dock = (text?: string) => <PracticeDock problemCallId="p" input={{ statement: "S" }} expanded onExpand={() => {}} onSubmit={() => {}} initialThinking={text} onLeave={(t) => { kept = t; }} />;
		await show(dock("take moments about A")); await leave();
		assert.equal(kept, "take moments about A");
		await show(dock(kept)); assert.match(document.body.textContent!, /take moments about A/);
	});
});

it("Settings opened by a plain link still knows which session to go back to", async () => {
	const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string) => Response.json(String(url) === "/api/settings" ? { settings: { version: 1 } } : { models: [], keys: [], providers: [], slots: {} })) as unknown as typeof fetch;
	const at = (path: string, page: React.ReactNode) => <AppRouterContext.Provider value={router}><PathnameContext.Provider value={path}><SettingsProvider>{page}</SettingsProvider></PathnameContext.Provider></AppRouterContext.Provider>;
	try {
		await show(at("/chat/c1", null));
		await show(at("/settings", <SettingsPage />));
		const back = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Back to your session"));
		assert.equal(back?.getAttribute("href"), "/chat/c1");
	} finally { await leave(); globalThis.fetch = originalFetch; }
});
