/** The model menu keeps each source under its own heading (owner, 2026-12-31): Gemini from the student's own Antigravity
 * (AGY) sat among the Gemini models Crux hosts, told apart only by small grey text. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelCatalogEntry } from "../src/core/index.ts";
import { ModelMenuList } from "../components/settings/model-menu.tsx";

const entry = (provider: string, id: string, name: string, input = ["text"]) =>
	({ provider, id, name, reasoning: true, input, supportedLevels: [], cost: null }) as unknown as ModelCatalogEntry;
const MODELS = [
	entry("antigravity-cli", "gemini-4-neon", "Gemini Neon", ["text", "image"]),
	entry("deepseek", "deepseek-flash", "DeepSeek Flash"),
	entry("crux", "gemini-3.8-flash", "Gemini Flash"),
	entry("antigravity-cli", "gemini-4-hydrogen", "Gemini Hydrogen"),
	entry("crux", "gemini-4-neon", "Gemini Neon"),
];
const html = (models: ModelCatalogEntry[], vision = false) =>
	renderToStaticMarkup(<ModelMenuList models={models} vision={vision} effectiveId="gemini-4-neon" effectiveProvider="crux" onPick={() => {}} />);
const headings = (page: string) => [...page.matchAll(/data-testid="model-group"[^>]*>([^<]+)</g)].map((m) => m[1]);
/** Headings and row ids in the order they are drawn. */
const order = (page: string) => [...page.matchAll(/data-testid="(?:model-group"[^>]*>([^<]+)<|model-option-([^"]+)")/g)].map((m) => m[1] ?? m[2]);

test("hosted models and AGY models sit under their own headings", () => {
	assert.deepEqual(headings(html(MODELS)), ["Crux (hosted)", "Antigravity (AGY) on this laptop", "deepseek"]);
	assert.deepEqual(order(html(MODELS)), [
		"Crux (hosted)", "gemini-4-neon", "gemini-3_8-flash",
		"Antigravity (AGY) on this laptop", "gemini-4-neon", "gemini-4-hydrogen",
		"deepseek", "deepseek-flash",
	]);
});
test("the arrow keys walk the rows in the order they are drawn", () => {
	assert.deepEqual([...html(MODELS).matchAll(/data-idx="(\d+)"/g)].map((m) => Number(m[1])), [0, 1, 2, 3, 4]);
});
test("one source alone needs no heading", () => {
	assert.deepEqual(headings(html(MODELS.filter((m) => m.provider === "crux"))), []);
});
test("the vision slot keeps the headings, each drawn once", () => {
	const page = html([...MODELS, entry("crux", "gemini-vision", "Gemini Vision", ["text", "image"])], true);
	assert.deepEqual(headings(page), ["Crux (hosted)", "Antigravity (AGY) on this laptop"]);
});
test("a provider that has a name of its own is shown by it", () => {
	const named = { ...entry("custom-1", "llama", "Llama"), providerName: "My server" } as ModelCatalogEntry;
	assert.deepEqual(headings(html([...MODELS.slice(0, 1), named])), ["Antigravity (AGY) on this laptop", "My server"]);
});
