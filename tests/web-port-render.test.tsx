/**
 * fixplan-j U6 (D14): diagrams the tutor writes stay readable wherever they appear, and text can be copied.
 * - ASCII art in a fence keeps its newlines and spaces (the transcript showed it collapsed onto one line).
 * - A mermaid fence is handed to the mermaid drawer, not shown as text lines.
 * - Practice problem cards render their text through the same Markdown path as chat messages.
 * - Every assistant message has a Copy button; Electron has a right-click Cut/Copy/Paste/Select All menu.
 * Static render via react-dom/server, as in render-md-blocks.test.tsx. Written by the orchestrator.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";

const ASCII = "   12 kN\n     |\n     v\n A===+=========B\n ^             o";
const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```";
const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');

describe("diagrams stay readable", () => {
	it("ASCII art in a plain fence keeps every line", () => {
		const html = render("Here:\n\n" + fence("", ASCII));
		for (const line of ASCII.split("\n")) assert.ok(text(html).includes(line), `lost line: ${JSON.stringify(line)}`);
		assert.ok(/<pre[\s>]/.test(html), "not in a <pre>");
	});

	it("code blocks keep their whitespace in CSS (no wrapping or collapsing)", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const rules = [...css.matchAll(/([^{}]*code-block[^{}]*)\{([^}]*)\}/g)].map((m) => m[2] ?? "");
		for (const body of rules) assert.doesNotMatch(body, /white-space:\s*(normal|nowrap)/, "a code-block rule collapses whitespace");
	});

	it("a mermaid fence goes to the mermaid drawer", () => {
		const html = render(fence("mermaid", "flowchart LR\n  A[Cut] --> B[Sum forces]"));
		assert.match(html, /data-testid="md-mermaid"/);
	});

	it("practice problem cards render through the Markdown path", () => {
		const src = readFileSync("components/practice-cards.tsx", "utf8");
		assert.match(src, /MessageResponse/, "practice-cards.tsx shows problem text without the Markdown renderer");
	});
});

describe("copy, select and paste", () => {
	it("assistant messages have a Copy button", () => {
		const src = readFileSync("components/chat.tsx", "utf8") + readFileSync("components/ai-elements/message.tsx", "utf8");
		// a CopyCorner (md-blocks.tsx) with label="Copy message" counts; code blocks already have "Copy code"
		assert.match(src, /(aria-label|label)=["']Copy (message|reply)["']/);
	});

	it("Electron has a right-click Edit menu", () => {
		const main = readFileSync("electron/main.cjs", "utf8");
		assert.match(main, /["']context-menu["']/, "no context-menu handler");
		const at = main.indexOf("context-menu");
		const near = main.slice(at, at + 1500);
		for (const role of ["cut", "copy", "paste", "selectAll"]) assert.match(near, new RegExp(`role:\\s*["']${role}["']`), `context menu lacks ${role}`);
	});
});
