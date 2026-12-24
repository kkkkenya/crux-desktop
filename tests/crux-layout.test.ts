/** The simpler layout: labelled rail, chat-first home, pages instead of pop-ups. Design: docs/crux/look/DESIGN.md */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MORE, NAV, activeNav } from "../components/crux-nav";
import { HomeCards } from "../components/home-cards";
import { RailTab } from "../components/crux-rail";
import { sessionLabel } from "../components/session-label";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const h = React.createElement;

describe("the rail", () => {
	it("has six places and Settings, in this order", () => {
		assert.deepEqual(NAV.map((n) => [n.id, n.label, n.href]), [["home", "Home", "/"], ["map", "Map", "/map"], ["files", "Files", "/files"],
			["schemes", "Schemes", "/schemes"], ["rooms", "Rooms", "/rooms"], ["more", "More", "/more"], ["settings", "Settings", "/settings"]]);
	});
	it("knows where you are, sessions and sub-pages included", () => {
		for (const [at, id] of [["/", "home"], ["/chat/new", "home"], ["/chat/abc123", "home"], ["/map", "map"], ["/files", "files"], ["/schemes", "schemes"],
			["/rooms", "rooms"], ["/more", "more"], ["/settings", "settings"], ["/settings/advanced", "settings"], ["/mapped", null], ["/nowhere", null]] as const) assert.equal(activeNav(at), id, at);
	});
	it("every place shows its name, not only an icon, and marks the current one", () => {
		const Icon = (() => h("svg")) as never;
		const on = renderToStaticMarkup(h(RailTab, { icon: Icon, label: "Map", href: "/map", active: true, anim: "pulse" }));
		assert.match(on, />Map</);
		assert.match(on, /aria-current="page"/);
		assert.match(on, /data-anim="pulse"/);
		assert.doesNotMatch(renderToStaticMarkup(h(RailTab, { icon: Icon, label: "Map", href: "/map", active: false })), /aria-current/);
	});
	it("nothing that left the rail is lost: it is under More", () => {
		assert.deepEqual(MORE.map((m) => m.id).sort(), ["desk", "phone", "practise", "search", "sessions", "setup", "shortcuts", "surprise"]);
		for (const m of MORE) { assert.ok(m.label.length > 2); assert.ok(m.hint.length > 5, `${m.id} says what it does`); }
	});
	it("each place is a real page", () => {
		for (const page of ["map", "files", "schemes", "rooms", "more", "settings"]) assert.ok(fs.existsSync(path.join(root, `app/${page}/page.tsx`)), page);
		assert.doesNotMatch(read("app/settings/page.tsx"), /redirect\(/);
	});
	it("Ctrl+G still opens the map, now on its own page", () => { assert.match(read("components/keyboard-shortcuts.tsx"), /push\("\/map"\)/); });
});

describe("home cards", () => {
	const last = { id: "c1", title: "Bending moment diagrams", pendingQuestion: true, pendingProblem: false, kind: "teach" as const, updatedAt: "2026-12-23T10:00:00Z" };
	it("offers the last session and the map", () => {
		const html = renderToStaticMarkup(h(HomeCards, { last, topics: 12 }));
		assert.match(html, /Carry on/);
		assert.match(html, /href="\/chat\/c1"/);
		assert.match(html, /Bending moment diagrams/);
		assert.match(html, /question is waiting/i);
		assert.match(html, /href="\/map"/);
		assert.match(html, /12 topics/);
	});
	it("a new student sees no empty Carry on card and is told how the map starts", () => {
		const html = renderToStaticMarkup(h(HomeCards, { last: null, topics: 0 }));
		assert.doesNotMatch(html, /Carry on/);
		assert.match(html, /grows as you/i);
	});
	it("says nothing about the map's size until it is known, and counts one topic properly", () => {
		assert.doesNotMatch(renderToStaticMarkup(h(HomeCards, { last: null, topics: null })), /\d+ topics?|grows as you/i);
		assert.match(renderToStaticMarkup(h(HomeCards, { last: null, topics: 1 })), /1 topic</);
	});
});

describe("session names", () => {
	it("a file path becomes the file's name", () => {
		assert.equal(sessionLabel("`C:\\Users\\sam\\Notes\\Beams week 3.pdf` teach me this"), "Beams week 3 teach me this");
		assert.equal(sessionLabel("`C:\\Users\\sam\\Notes\\Beams week 3.pdf`"), "Beams week 3");
		assert.equal(sessionLabel("`/home/sam/notes/Fluids.pdf` start"), "Fluids start");
		assert.equal(sessionLabel("`C:\\a\\One.pdf` `C:\\a\\Two.pdf`"), "One, Two");
	});
	it("a path cut short still reads as words", () => {
		assert.equal(sessionLabel("`C:\\Users\\sam\\OneDrive\\Docum"), "Session from a file");
		assert.equal(sessionLabel("`C:\\Users\\sam\\OneDrive\\Docum…"), "Session from a file");
	});
	it("ordinary names are left alone", () => {
		for (const t of ["let us learn fluids 3", "TCP/IP basics", "AND/OR gates", "What is 3/4 of 12?", "Use `printf` in C", "Mohr's circle"]) assert.equal(sessionLabel(t), t);
		assert.equal(sessionLabel("   "), "Untitled session");
	});
});
