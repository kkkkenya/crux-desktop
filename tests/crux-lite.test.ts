/** Low-resource mode, the wallpaper resting while Crux is not used, and a first page that does not load the AI engine.
 * Measured 2026-12-31: 0.5 to 1.1 CPU cores with the window open and unused; 12 s (median) from server ready to first page. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import vm from "node:vm";
import * as look from "../components/crux-look";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const css = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "");
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

describe("the wallpaper rests while Crux is not used", () => {
	function page({ focused = true, hidden = false } = {}) {
		const win = new EventTarget();
		const doc = Object.assign(new EventTarget(), { hidden, hasFocus: () => focused, documentElement: { dataset: {} as Record<string, string> } });
		return { win, doc, rest: () => doc.documentElement.dataset.rest };
	}
	it("rests when the window loses focus and moves again when it is back", () => {
		const p = page();
		const stop = look.restWhenUnused(p.win as never, p.doc as never, 10_000);
		assert.equal(p.rest(), "off");
		p.win.dispatchEvent(new Event("blur"));
		assert.equal(p.rest(), "on");
		p.win.dispatchEvent(new Event("focus"));
		assert.equal(p.rest(), "off");
		stop();
	});
	it("starts at rest in a window that opens behind another one", () => {
		const p = page({ focused: false });
		const stop = look.restWhenUnused(p.win as never, p.doc as never, 10_000);
		assert.equal(p.rest(), "on");
		stop();
	});
	it("rests when the page is hidden", () => {
		const p = page();
		const stop = look.restWhenUnused(p.win as never, p.doc as never, 10_000);
		p.doc.hidden = true;
		p.doc.dispatchEvent(new Event("visibilitychange"));
		assert.equal(p.rest(), "on");
		stop();
	});
	it("rests after a while without input, and any input wakes it", async () => {
		const p = page();
		const stop = look.restWhenUnused(p.win as never, p.doc as never, 40);
		await wait(120);
		assert.equal(p.rest(), "on");
		for (const type of ["pointermove", "keydown", "wheel", "pointerdown"]) {
			p.win.dispatchEvent(new Event(type));
			assert.equal(p.rest(), "off", type);
			await wait(120);
			assert.equal(p.rest(), "on");
		}
		stop();
	});
	it("input in a window without focus does not wake it", () => {
		const p = page({ focused: false });
		const stop = look.restWhenUnused(p.win as never, p.doc as never, 10_000);
		p.win.dispatchEvent(new Event("pointermove"));
		assert.equal(p.rest(), "on");
		stop();
	});
	it("stops listening and leaves no timer when it is taken down", async () => {
		const p = page();
		look.restWhenUnused(p.win as never, p.doc as never, 30)();
		const before = p.rest();
		p.win.dispatchEvent(new Event("blur"));
		await wait(80);
		assert.equal(p.rest(), before);
	});
	it("the stylesheet pauses the layers where they are, and the app starts the watch", () => {
		assert.match(css("app/crux-wallpaper.css"), /html\[data-rest="on"\] \.wallpaper \.wl\s*\{[^}]*animation-play-state:\s*paused/);
		assert.match(code("components/crux-look.tsx"), /restWhenUnused\(window, document\)/);
	});
});

describe("low-resource mode: the page", () => {
	const boot = (stored: Record<string, string>) => {
		const dataset: Record<string, string> = {};
		const context = {
			document: { documentElement: { dataset, classList: { toggle() {} } } },
			localStorage: { getItem: (k: string) => stored[k] ?? null },
			matchMedia: () => ({ matches: false }),
		};
		vm.runInNewContext(look.LOOK_BOOT_SCRIPT, { ...context, window: context });
		return dataset;
	};
	it("is off unless chosen, and set before the first paint", () => {
		assert.equal(look.storedLite(), false);
		assert.equal(boot({}).lite, undefined);
		assert.equal(boot({ "crux-lite": "junk" }).lite, undefined);
		assert.equal(boot({ "crux-lite": "on" }).lite, "on");
	});
	it("drops the moving layers, the grain, all blur and all animation", () => {
		const sheet = css("app/crux-lite.css");
		assert.match(sheet, /html\[data-lite="on"\] \.wallpaper \.wl[^{]*\{[^}]*display:\s*none/);
		assert.match(sheet, /html\[data-lite="on"\] \.wallpaper::after[^{]*\{[^}]*display:\s*none/);
		assert.match(sheet, /backdrop-filter:\s*none\s*!important/);
		assert.match(sheet, /animation:\s*none\s*!important/);
		assert.match(sheet, /transition:\s*none\s*!important/);
		assert.match(code("app/layout.tsx"), /import "\.\/crux-lite\.css"/);
	});
	it("panels are solid without blur, so text stays readable", () => {
		assert.match(css("app/crux-lite.css"), /html\[data-lite="on"\][^{]*\.crux-glass[^{]*\{[^}]*background:\s*var\(--card\)/);
	});
	it("Settings has the toggle and says a restart finishes it", () => {
		const section = code("components/settings/look-section.tsx");
		assert.match(section, /label="Low-resource mode"/);
		assert.match(section, /checked=\{look\.lite\}/);
		assert.match(section, /onChange=\{look\.setLite\}/);
		assert.match(section, /[Rr]estart/);
	});
});

describe("low-resource mode: the desktop shell", () => {
	const load = () => createRequire(import.meta.url)("../electron/crux-lite.cjs") as {
		readLite: (file: string) => boolean; writeLite: (file: string, on: boolean) => void;
		serverNodeArgs: (lite: boolean) => string[]; applyLite: (app: unknown, lite: boolean) => void;
	};
	it("remembers the choice; a missing or broken file means off", () => {
		const { readLite, writeLite } = load();
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crux-lite-"));
		const file = path.join(dir, "crux-lite.json");
		assert.equal(readLite(file), false);
		writeLite(file, true);
		assert.equal(readLite(file), true);
		writeLite(file, false);
		assert.equal(readLite(file), false);
		fs.writeFileSync(file, "{broken");
		assert.equal(readLite(file), false);
		fs.rmSync(dir, { recursive: true });
	});
	it("changes nothing when off", () => {
		const { applyLite, serverNodeArgs } = load();
		const calls: unknown[] = [];
		applyLite({ disableHardwareAcceleration: () => calls.push("gpu"), commandLine: { appendSwitch: (...a: string[]) => calls.push(a) } }, false);
		assert.deepEqual(calls, []);
		assert.deepEqual(serverNodeArgs(false), []);
	});
	it("when on, draws without the graphics chip: that process was the biggest saving (78 MB to 14 MB)", () => {
		const { applyLite, serverNodeArgs } = load();
		const calls: unknown[] = [];
		applyLite({ disableHardwareAcceleration: () => calls.push("gpu"), commandLine: { appendSwitch: (...a: string[]) => calls.push(a) } }, true);
		assert.deepEqual(calls, ["gpu", ["js-flags", "--optimize-for-size"]]);
		assert.deepEqual(serverNodeArgs(true), ["--optimize-for-size", "--max-semi-space-size=1"]);
	});
	it("the page's choice reaches the shell through a checked channel", () => {
		assert.match(read("electron/preload.cjs"), /setLite: \(on\) => ipcRenderer\.send\("lh:lite", on === true\)/);
		const main = read("electron/main.cjs");
		const at = main.indexOf('ipcMain.on("lh:lite"');
		assert.notEqual(at, -1);
		assert.match(main.slice(at, at + 420), /typeof on !== "boolean" \|\| !trustedAppWindows\.has\(win\) \|\| !trustedSender\(/);
	});
	it("switches are applied before the app is ready", () => {
		const main = read("electron/main.cjs");
		const at = main.search(/^\s*applyLite\(app, /m);
		assert.notEqual(at, -1);
		assert.ok(at < main.lastIndexOf("await app.whenReady()"));
	});
});

describe("a quick first page", () => {
	it("the home page does not load the AI engine to read one setting", () => {
		const page = code("app/page.tsx");
		assert.doesNotMatch(page, /from "@\/src\/server"/);
		assert.match(page, /from "@\/src\/store\/settings(\.ts)?"/);
	});
});
