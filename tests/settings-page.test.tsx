/** Settings as pages: a short main page, with AI accounts, Advanced, tutor instructions and shortcuts behind it. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SettingsBody } from "../components/settings/settings-page.tsx";
import { settingsHref, settingsView, type SettingsView } from "../components/settings/settings-view.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { self: globalThis, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });
const kept = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } } });
const originalFetch = globalThis.fetch;
let root: Root | undefined; let host: HTMLElement | undefined;
let puts: { section: string; body: unknown }[] = [];

function serve(settings: Record<string, unknown> = { version: 1 }) {
	puts = [];
	globalThis.fetch = (async (input: string, init?: RequestInit) => {
		const url = String(input);
		if (init?.method === "PUT") {
			const section = url.split("/").pop()!; const body = JSON.parse(String(init.body));
			puts.push({ section, body }); settings = { ...settings, [section]: body };
			return Response.json({ settings });
		}
		if (url === "/api/settings") return Response.json({ settings });
		if (url === "/api/models") return Response.json({ models: [], slots: { strong: null, cheap: null, vision: null } });
		if (url === "/api/search") return Response.json({ available: false, engine: null, reason: "No search engine" });
		if (url === "/api/keys") return Response.json({ keys: [{ id: "DEEPGRAM_API_KEY", present: false }, { id: "TAVILY_API_KEY", present: false }], providers: [] });
		if (url === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		throw new Error(`Not served: ${url}`);
	}) as typeof fetch;
}
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const has = (id: string) => byTest(id) !== null;
async function show(view: SettingsView, row?: string) {
	if (!root) { host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
	await act(async () => root!.render(<SettingsBody view={view} row={row} />));
}
const click = async (id: string) => { assert.ok(byTest(id), id); await act(async () => byTest(id)!.click()); };
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined; globalThis.fetch = originalFetch; });

describe("where each setting lives", () => {
	it("old section names still land in the right place", () => {
		assert.equal(settingsView(), "main");
		for (const id of ["general", "appearance", "graph", "nonsense"]) assert.equal(settingsView(id), "main", id);
		assert.equal(settingsView("keys"), "accounts");
		assert.equal(settingsView("keys", "OPENAI_API_KEY"), "accounts");
		assert.equal(settingsView("keys", "DEEPGRAM_API_KEY"), "advanced", "the dictation key sits with dictation");
		assert.equal(settingsView("agent"), "advanced");
		assert.equal(settingsView("keyboard"), "shortcuts");
		for (const id of ["accounts", "advanced", "instructions", "shortcuts"]) assert.equal(settingsView(id), id);
	});
	it("a link carries the section and the row, and nothing when there is none", () => {
		assert.equal(settingsHref(), "/settings");
		assert.equal(settingsHref("keys", "DEEPGRAM_API_KEY"), "/settings?section=keys&row=DEEPGRAM_API_KEY");
	});
});

describe("the main page", () => {
	it("holds five cards in order, and only what students use", async () => {
		serve(); await show("main");
		const titles = [...document.querySelectorAll("h2")].map((h) => h.textContent);
		assert.deepEqual(titles, ["Look", "Studying", "AI", "Account and app", "Advanced"]);
		for (const id of ["look-theme", "look-wallpaper", "row-wallpaper-motion", "row-prose-size", "graph-row-enabled", "row-dictation-language", "slot-model-strong", "slot-thinking-strong", "row-version", "row-credit"]) assert.ok(has(id), id);
		for (const id of ["slot-model-cheap", "slot-model-vision", "quiz-mechanics-row", "file-access-row", "compaction-row-threshold", "group-prompts", "models-advanced"]) assert.ok(!has(id), `${id} belongs in Advanced`);
	});
	it("the settings nobody uses are gone from every page", async () => {
		serve();
		for (const view of ["main", "advanced", "accounts", "shortcuts", "instructions"] as const) {
			await show(view);
			for (const id of ["row-mode", "row-background", "row-font", "row-session-serif", "row-heading-weight", "row-bold-color", "row-italic-color", "graph-row-rendering", "graph-row-chunk-tokens"]) assert.ok(!has(id), `${view}: ${id}`);
		}
	});
	it("light, dark and system are one choice of three", async () => {
		serve(); await show("main");
		const options = [...byTest("look-theme")!.querySelectorAll('[role="radio"]')];
		assert.deepEqual(options.map((o) => o.textContent), ["System", "Light", "Dark"]);
		assert.equal(options.filter((o) => o.getAttribute("aria-checked") === "true").length, 1);
	});
	it("every wallpaper has a tile, one is chosen, and picking one applies it at once", async () => {
		serve(); await show("main");
		const tiles = () => [...byTest("look-wallpaper")!.querySelectorAll('[role="radio"]')];
		assert.deepEqual(tiles().map((t) => t.textContent), ["Auto", "Lagoon", "Ember", "Dusk", "Harbor", "Fern"]);
		await act(async () => (tiles()[3] as HTMLElement).click());
		assert.equal(document.documentElement.getAttribute("data-wp") ?? document.documentElement.dataset.wp, "dusk");
		assert.equal(tiles().filter((t) => t.getAttribute("aria-checked") === "true").map((t) => t.textContent).join(), "Dusk");
	});
	it("reading size keeps every stored appearance value it does not show", async () => {
		serve({ version: 1, appearance: { fontFamily: "Georgia", proseFontSize: 17 } }); await show("main");
		const select = byTest("select-prose-size") as HTMLSelectElement;
		await act(async () => { Object.defineProperty(select, "value", { configurable: true, writable: true, value: "19" }); select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
		assert.deepEqual(puts, [{ section: "appearance", body: { fontFamily: "Georgia", proseFontSize: 19 } }]);
	});
	it("an unusual stored size is shown as it is, not silently changed", async () => {
		serve({ version: 1, appearance: { proseFontSize: 22 } }); await show("main");
		assert.match(byTest("select-prose-size")!.innerHTML, /value="22"/);
		assert.deepEqual(puts, []);
	});
	it("turning the map off keeps the rest of the map settings", async () => {
		serve({ version: 1, graph: { extractionChunkTokens: 6000, rendering: false } }); await show("main");
		await click("toggle-build-my-map-from-lessons");
		assert.deepEqual(puts, [{ section: "graph", body: { extractionChunkTokens: 6000, rendering: false, enabled: false } }]);
	});
});

describe("the pages behind it", () => {
	it("Advanced has the helper models, tutor, files, search, dictation and long sessions", async () => {
		serve(); await show("advanced");
		for (const id of ["slot-model-cheap", "slot-model-vision", "graph-tools-row", "quiz-mechanics-row", "file-access-row", "search-engine-row", "key-tavily_api_key", "dictation-provider", "key-deepgram_api_key", "compaction-row-threshold", "open-instructions"]) assert.ok(has(id), id);
		assert.ok(!has("slot-model-strong"), "the tutor model is on the main page only");
		assert.ok(!has("group-prompts"), "the instructions have their own page");
	});
	it("a dictation error opens the Deepgram key ready to type", async () => {
		serve(); await show(settingsView("keys", "DEEPGRAM_API_KEY"), "DEEPGRAM_API_KEY");
		assert.ok(has("key-deepgram_api_key-input"));
	});
	it("AI accounts holds plans, keys and command-line tools, not dictation or search keys", async () => {
		serve(); await show("accounts");
		for (const id of ["group-subscriptions", "group-provider-keys", "group-external-cli"]) assert.ok(has(id), id);
		for (const id of ["group-dictation", "group-search"]) assert.ok(!has(id), id);
	});
	it("instructions and shortcuts open on their own", async () => {
		serve(); await show("instructions"); assert.ok(has("group-prompts")); assert.ok(!has("group-tools"));
		await show("shortcuts"); assert.ok(has("kbd-reset-all"));
	});
	it("an edit still saving is not lost when the page changes", async () => {
		serve(); await show("main"); await click("toggle-build-my-map-from-lessons"); await show("advanced"); await show("main");
		assert.equal(byTest("toggle-build-my-map-from-lessons")!.getAttribute("aria-checked"), "false");
	});
	it("every page behind the main one leads back to it", () => {
		for (const view of ["accounts", "advanced", "instructions", "shortcuts"] as const) {
			const html = renderToStaticMarkup(<SettingsBody view={view} />);
			assert.match(html, /href="\/settings[^"]*"[^>]*>[^<]*(<svg.*?<\/svg>)?\s*Back/, view);
		}
	});
});
