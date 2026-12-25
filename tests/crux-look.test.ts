/** The Crux Web look: light mode, the tokens, and every animation kept. Design: docs/crux/look/DESIGN.md */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import vm from "node:vm";
import * as look from "../components/crux-look";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const cssFiles = fs.readdirSync(path.join(root, "app")).filter((f) => f.endsWith(".css"));
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(read("app/globals.css"));
const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
	e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);
const ui = [...walk("components"), ...walk("app")];
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The value of a token inside the first block with this selector. */
function token(selector: string, name: string): string {
	const at = css.search(new RegExp(`(^|\\n)${selector.replace(/[.[\]"=]/g, "\\$&")}\\s*\\{`));
	assert.notEqual(at, -1, `no ${selector} block`);
	const block = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
	const hit = block.match(new RegExp(`--${name}:\\s*([^;]+);`));
	assert.ok(hit, `${selector} sets no --${name}`);
	return hit[1]!.trim();
}
function luminance(hex: string) {
	assert.match(hex, /^#[0-9a-f]{6}$/i, `${hex} must be a plain hex so contrast can be checked`);
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number]; return (x + 0.05) / (y + 0.05); };

describe("light and dark", () => {
	it("is light unless the student chose otherwise", () => {
		assert.equal(look.storedTheme(), "light");
		assert.equal(look.resolveTheme("light", true), "light");
		assert.equal(look.resolveTheme("dark", false), "dark");
		assert.equal(look.resolveTheme("system", true), "dark");
		assert.equal(look.resolveTheme("system", false), "light");
	});

	function boot(stored: Record<string, string>, prefersDark: boolean, broken = false) {
		const classes = new Set<string>();
		const dataset: Record<string, string> = {};
		const documentElement = { dataset, classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); } } };
		const context = {
			document: { documentElement },
			localStorage: { getItem: (k: string) => { if (broken) throw new Error("blocked"); return stored[k] ?? null; } },
			matchMedia: (q: string) => ({ matches: q.includes("dark") ? prefersDark : false }),
		};
		vm.runInNewContext(look.LOOK_BOOT_SCRIPT, { ...context, window: context });
		return { dataset, dark: classes.has("dark") };
	}
	it("the boot script sets the look before the first paint", () => {
		assert.deepEqual(boot({}, true), { dataset: { theme: "light", wp: "auto", motion: "on" }, dark: false });
		assert.deepEqual(boot({ "crux-theme": "dark", "crux-wp": "harbor", "crux-motion": "off" }, false), { dataset: { theme: "dark", wp: "harbor", motion: "off" }, dark: true });
		assert.equal(boot({ "crux-theme": "system" }, true).dark, true);
		assert.equal(boot({ "crux-theme": "system" }, false).dark, false);
	});
	it("the boot script ignores junk and blocked storage", () => {
		assert.deepEqual(boot({ "crux-theme": "\"><script>", "crux-wp": "nope" }, true), { dataset: { theme: "light", wp: "auto", motion: "on" }, dark: false });
		assert.deepEqual(boot({}, true, true), { dataset: { theme: "light", wp: "auto", motion: "on" }, dark: false });
	});
	it("the page loads that script and is no longer fixed to dark", () => {
		const layout = code("app/layout.tsx");
		assert.match(layout, /LOOK_BOOT_SCRIPT/);
		assert.doesNotMatch(layout, /className=\{`dark /);
		assert.match(layout, /data-theme="light"/);
	});
	it("the window's title bar follows the look", () => {
		type Colors = { color: string; symbolColor: string };
		const { chromeColors, overlayColors } = createRequire(import.meta.url)("../electron/crux-chrome.cjs") as { chromeColors: (dark: boolean) => Colors; overlayColors: (dark: boolean, platform: string) => Colors };
		assert.deepEqual(overlayColors(true, "win32"), { color: "#00000000", symbolColor: "#eeeff1" }, "no box over the wallpaper");
		assert.deepEqual(overlayColors(true, "linux"), chromeColors(true));
		assert.deepEqual(chromeColors(false), { color: "#edf4ef", symbolColor: "#16171b" });
		assert.deepEqual(chromeColors(true), { color: "#0a1310", symbolColor: "#eeeff1" });
		assert.match(read("electron/main.cjs"), /crux-chrome\.cjs/);
	});
});

describe("tokens", () => {
	for (const [name, selector, page] of [["light", ":root", "#edf4ef"], ["dark", ".dark", "#0a1310"]] as const) {
		it(`${name}: text, links and status colours are readable on the page and on cards`, () => {
			const card = token(selector, "card");
			for (const ink of ["foreground", "muted-foreground", "link", "good", "warn", "bad"])
				for (const back of [page, card]) {
					const ratio = contrast(token(selector, ink), back);
					assert.ok(ratio >= 4.5, `${name} --${ink} on ${back} is ${ratio.toFixed(2)}, needs 4.5`);
				}
			assert.ok(contrast(token(selector, "primary-foreground"), token(selector, "primary")) >= 4.5);
		});
	}
	it("yellow is only ever a fill for the main action, never text", () => {
		const bad = ui.filter((f) => /text-primary(?!-foreground)\b/.test(code(f)));
		assert.deepEqual(bad, []);
	});
	it("no component writes Hub yellow or the old near-black by hand", () => {
		const bad = [...ui, ...cssFiles.filter((f) => f !== "globals.css" && f !== "crux-wallpaper.css").map((f) => `app/${f}`)]
			.filter((f) => /#f2c200|242,\s*194,\s*0|#0a1310|yellow-\d/i.test(strip(code(f))));
		assert.deepEqual(bad, []);
	});
	it("status text uses the tokens, not raw red, green or amber", () => {
		const bad = ui.filter((f) => /text-(red|green|amber|emerald)-\d/.test(code(f)));
		assert.deepEqual(bad, []);
	});
	it("diagrams follow the look", () => { assert.doesNotMatch(code("components/mermaid-render.ts"), /theme: "dark",/); });
});

describe("words read as written", () => {
	it("the app font does not turn (c) into a copyright sign", () => {
		assert.match(strip(read("app/globals.css")), /\nbody \{[^}]*font-variant-ligatures: no-common-ligatures;/);
	});
});

describe("animations are all kept", () => {
	const names = cssFiles.flatMap((f) => [...strip(read(`app/${f}`)).matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]!));
	it("every keyframe from before the new look still exists", () => {
		for (const name of ["crux-pdf-in", "crux-shimmer", "crux-dock-in", "crux-pop", "crux-mini-live", "crux-mini-next", "crux-mini-prev", "crux-context-in", "crux-room-in",
			"crux-drift1", "crux-drift2", "crux-rise", "crux-twinkle", "crux-haze", "crux-sway", "dock-variant-in", "braille-frame", "settings-pop", "chrome-fade-in",
			"lh-card-enter", "crux-lift", "crux-pulse", "crux-tap", "crux-icon-twinkle"]) assert.ok(names.includes(name), `${name} is gone`);
	});
	it("no two keyframes share a name (the second would replace the first)", () => {
		assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
	});
	it("every rail icon motion still plays", () => {
		for (const anim of ["spin", "gear", "lens", "lid", "slide", "lift", "pulse", "twinkle", "tap"]) assert.match(css, new RegExp(`\\[data-anim="${anim}"\\]:hover svg`), anim);
		assert.match(css, /\[data-anim="twinkle"\]:hover svg \{ animation: crux-icon-twinkle/);
	});
});
