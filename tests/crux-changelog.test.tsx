/**
 * What's new, before installing (owner, 2026-12-31): the Done list of docs/crux/versions/<version>.md goes into
 * latest.json, the green update bar and the site's download page.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { releaseNotes, downloadBlock, fillDownloadPage } = await import("../scripts/release-notes.mjs");
const { CruxChanges, changesOf } = await import("../components/crux-update-bar.tsx");
const require = createRequire(import.meta.url);
const { createCruxHub } = require("../electron/crux-hub.cjs");
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const MD = "# Crux Harness 1.2.0\r\n\r\nIntro.\r\n\r\n## Done\r\n\r\n- **The headline.**\r\n- **Faster start.** It opens `sooner`.\r\n- **No text**\r\n- **Lesson sliders** say what to notice.\r\n- Plain <b>line</b>.\r\n\r\n## Known issues\r\n\r\n- **Not this.** No.\r\n";
const CHANGES = [{ title: "Faster start.", text: "It opens sooner." }, { title: "No text", text: "" }, { title: "Lesson sliders", text: "say what to notice." }, { title: "", text: "Plain <b>line</b>." }];

it("the Done list becomes a headline and changes; other sections stay out", () => {
	assert.deepEqual(releaseNotes(MD), { headline: "The headline.", changes: CHANGES });
	assert.deepEqual(releaseNotes("# x\n"), { headline: "", changes: [] });
});

it("the download page shows version, date, size and changes, escaped, and only between its markers", () => {
	const entries = [{ version: "1.2.0", released: "2026-12-31", size: 227_808_007, ...releaseNotes(MD) }, { version: "1.1.0", released: "2026-12-24", headline: "Older.", changes: [] }];
	const html = downloadBlock(entries);
	assert.match(html, /Version 1\.2\.0/); assert.match(html, /31 December 2026/); assert.match(html, /217 MB/);
	assert.match(html, /<b>Faster start\.<\/b> It opens sooner\./);
	assert.match(html, /<b>Lesson sliders<\/b> say what to notice\./, "no full stop added inside a sentence");
	assert.match(html, /Plain &lt;b&gt;line&lt;\/b&gt;/);
	assert.match(html, /<details>[\s\S]*1\.1\.0[\s\S]*Older\./);
	const page = "a<!-- crux-version:start -->old<!-- crux-version:end -->b";
	const filled = fillDownloadPage(page, entries);
	assert.ok(filled.startsWith("a<!-- crux-version:start -->") && filled.endsWith("<!-- crux-version:end -->b") && !filled.includes("old<"));
	assert.equal(fillDownloadPage(filled, entries), filled, "running it twice changes nothing");
	assert.throws(() => fillDownloadPage("no markers", entries), /markers/);
});

it("the shell passes the changes on, cleaned and capped", async () => {
	const hub = createCruxHub({
		app: { getPath: () => "C:\\none", getVersion: () => "0.6.0" }, BrowserWindow: class {},
		session: { fromPartition: () => ({ fetch: async () => new Response("{}", { status: 401 }), clearStorageData: async () => {} }) },
		shell: { openExternal: async () => {}, showItemInFolder: () => {}, openPath: async () => "" },
	});
	const latest = { version: "0.7.0", url: "https://github.com/kkkkenya/crux-desktop/releases/latest/download/Crux-Setup.exe", notes: "n" };
	const serve = (body: unknown) => { globalThis.fetch = (async () => new Response(JSON.stringify(body))) as typeof fetch; };
	serve({ ...latest, changes: [{ title: "A", text: "b".repeat(900) }, null, "x", { title: 5 }, ...Array(30).fill({ title: "T", text: "t" })] });
	const got = (await hub.updateCheck()).changes;
	assert.equal(got[0].title, "A"); assert.ok(got[0].text.length <= 300); assert.ok(got.length <= 12);
	assert.ok(got.every((c: { title: unknown; text: unknown }) => typeof c.title === "string" && typeof c.text === "string" && (c.title || c.text)));
	serve(latest);
	assert.equal("changes" in (await hub.updateCheck()), false);
});

it("the bar's list: each change as text, and the one-line note when there is no list", () => {
	assert.deepEqual(changesOf({ changes: CHANGES, notes: "n" }), CHANGES);
	assert.deepEqual(changesOf({ notes: "One line." }), [{ title: "", text: "One line." }]);
	assert.deepEqual(changesOf({}), []);
	const html = renderToStaticMarkup(<CruxChanges version="1.2.0" changes={CHANGES} />);
	assert.match(html, /What(&#x27;|’|')s new in 1\.2\.0/);
	assert.match(html, /Lesson sliders<\/b> say what/);
	assert.match(html, /Plain &lt;b&gt;line/);
});
