/**
 * What's new, from docs/crux/versions/<version>.md: the release scripts put it in Crux web's latest.json (the app's
 * update bar shows it before installing) and on the site's download page (engstudyhub, public/redesign/crux/index.html).
 *
 *   node scripts/release-notes.mjs <page.html>    fill the page for the version in latest.json, with the ones before it
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const plain = (s) => s.replace(/`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();

/** The Done list: its first bold line is the headline, the rest are the changes. */
export function releaseNotes(md) {
	const done = md.replace(/\r\n/g, "\n").split(/^## Done$/m)[1]?.split(/^## /m)[0] ?? "";
	const lines = done.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim());
	const headline = /^\*\*(.+)\*\*$/.exec(lines[0] ?? "")?.[1] ?? "";
	const changes = lines.slice(headline ? 1 : 0).map((l) => {
		const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(l);
		return m ? { title: plain(m[1]), text: plain(m[2]) } : { title: "", text: plain(l) };
	});
	return { headline: plain(headline), changes };
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const item = (c) => `<li>${c.title ? `<b>${esc(c.title)}</b>${c.text ? " " : ""}` : ""}${esc(c.text)}</li>`;

/** @param {any[]} entries newest first: { version, released, size?, headline, changes } */
export function downloadBlock(entries) {
	const [now, ...older] = entries;
	const size = now.size ? `, ${Math.round(now.size / 1048576)} MB` : "";
	const before = older.map((e) => `          <p><b>${e.version}</b>, ${day(e.released)}. ${esc(e.headline)}</p>`).join("\n");
	return `
      <h3>Version ${now.version}</h3>
      <p class="muted small">${day(now.released)}${size}</p>
      <p>${esc(now.headline)}</p>
      <details>
        <summary>What's new</summary>
        <ul>
          ${now.changes.map(item).join("\n          ")}
        </ul>
${before ? `        <h4>Earlier versions</h4>\n${before}\n` : ""}      </details>
      `;
}

const START = "<!-- crux-version:start -->", END = "<!-- crux-version:end -->";
/** @param {string} html @param {any[]} entries */
export function fillDownloadPage(html, entries) {
	const a = html.indexOf(START), b = html.indexOf(END);
	if (a < 0 || b < a) throw new Error("the download page has no crux-version markers");
	return html.slice(0, a + START.length) + downloadBlock(entries) + html.slice(b);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = path.resolve(import.meta.dirname, "..");
	const page = process.argv[2];
	if (!page) { console.error("usage: node scripts/release-notes.mjs <page.html>"); process.exit(1); }
	const web = process.env.CRUX_WEB_DIR || path.resolve(root, "..", "discord-sync-bot");
	const latest = JSON.parse(fs.readFileSync(path.join(web, "study", "web", "public", "desktop", "latest.json"), "utf8"));
	const notes = (v) => releaseNotes(fs.readFileSync(path.join(root, "docs", "crux", "versions", `${v}.md`), "utf8"));
	fs.writeFileSync(page, fillDownloadPage(fs.readFileSync(page, "utf8"), [{ version: latest.version, released: latest.released, size: latest.installer?.size, ...notes(latest.version) }]));
	console.log(`release-notes: ${page} shows ${latest.version}`);
}
