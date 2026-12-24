/** Home, and /chat/new, which is the same screen: one box to start a lesson or a practice session. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { stashDraft } from "../components/crux-rail.tsx";
import { takeHomeDraft } from "../components/home-draft.ts";
import { Home } from "../components/home.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { self: globalThis, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });
for (const name of ["localStorage", "sessionStorage"]) {
	const kept = new Map<string, string>();
	Object.defineProperty(globalThis, name, { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } });
}
const originalFetch = globalThis.fetch;
let root: Root; let host: HTMLElement;
let topics: { id: string; name: string; statement: string }[] = [];
let created: unknown[] = [];
const pushed: string[] = [];
const router = { push: (to: string) => { pushed.push(to); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;

beforeEach(() => {
	topics = [{ id: "a", name: "Shear", statement: "s" }]; created = []; pushed.length = 0; takeHomeDraft();
	globalThis.fetch = (async (input: string, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/graph") return Response.json({ propositions: topics, chains: [], sessions: {}, fileSources: {} });
		if (url === "/api/graph/reviews") return Response.json({ due: [] });
		if (url === "/api/chats" && init?.method === "POST") { created.push(JSON.parse(String(init.body))); return Response.json({ id: "c1" }); }
		if (url === "/api/models") return Response.json({ models: [], providers: [{ id: "p", keyPresent: true }], slots: { strong: null, cheap: null, vision: null } });
		if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
		if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
		throw new Error(`Not served: ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch; });

const connect = () => ({ onEvent() {}, onOpen() {}, close() {} }) as never;
const show = (props: Partial<Parameters<typeof Home>[0]> = {}) => act(async () => root.render(<AppRouterContext.Provider value={router}><ServerEventsProvider connect={connect}><Home initialConfigured {...props} /></ServerEventsProvider></AppRouterContext.Provider>));
const heading = () => document.querySelector("h1")!.textContent;
const box = () => document.querySelector('[role="textbox"]')!.textContent;
const cards = () => document.querySelector('[data-testid="home-cards"]')!.textContent!;
const mode = (label: string) => [...document.querySelectorAll<HTMLElement>('[data-testid="home-mode-switch"] [role="radio"]')].find((b) => b.textContent === label)!;

describe("Home", () => {
	it("asks about learning, and the switch changes it to practising", async () => {
		await show();
		assert.equal(heading(), "What do you want to learn?");
		await act(async () => mode("Practise").click());
		assert.equal(heading(), "What do you want to practise?");
		assert.ok(document.querySelector('[data-testid="practice-props-chip"]'), "topics can be picked from the map");
	});
	it("a link to a new practice session opens in practice, and one to a lesson switches back", async () => {
		await show({ startMode: "practice" });
		assert.equal(heading(), "What do you want to practise?");
		await show({ startMode: "teach" });
		assert.equal(heading(), "What do you want to learn?");
	});
	it("a request handed over by the search is typed in, even when Home is already open", async () => {
		stashDraft("shear force"); await show();
		assert.equal(box(), "shear force");
		await act(async () => stashDraft("torsion"));
		assert.equal(box(), "torsion");
	});
	it("nothing typed starts nothing", async () => {
		await show();
		assert.ok(document.querySelector<HTMLButtonElement>('[aria-label="Start session"]')!.hasAttribute("disabled"));
		await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
		assert.deepEqual(created, []); assert.deepEqual(pushed, []);
	});
	it("the map card follows a deletion at once, without a reload", async () => {
		await show();
		assert.match(cards(), /1 topic/);
		topics = [];
		await act(async () => { window.dispatchEvent(new Event("lh:graph-revision")); });
		assert.doesNotMatch(cards(), /1 topic/); assert.match(cards(), /grows as you learn/);
	});
});
