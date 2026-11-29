/**
 * Hub files (unit "files"): the model finds a file by id first and by name only as a fallback, a PDF's server text is
 * used before local extraction, scanned pages are named, and read points PDFs at the pdf tool.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import { createHubTools, resolveHubFile } from "../src/agent/tools/hub.ts";
import { readTool } from "../src/agent/tools/read.ts";
import { pdfExtract, pdfSearch, readServerText } from "../src/agent/subagents/pdf-ops.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hub-files-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const text = (result: any): string => result.content.map((c: any) => c.text ?? "").join("");
const files = [
	{ id: "41", name: "EMM 302 CAT 1 2024.pdf", paper: true, pages: 3, path: null },
	{ id: "42", name: "EMM 302 CAT 2 2024.pdf", paper: true, pages: 3, path: null },
	{ id: "43", name: "Torsion notes.pdf", paper: false, pages: 20, path: null },
];

it("resolveHubFile: the id decides, and its real name is used whatever the model typed", () => {
	const found = resolveHubFile(files, "43", "totally different name.pdf");
	assert.ok("file" in found && found.file.id === "43");
});

it("resolveHubFile: a name with a small typo (no id) resolves to the right id; a far name does not", () => {
	const typo = resolveHubFile(files, undefined, "Torsoin notes.pdf");
	assert.ok("file" in typo && typo.file.id === "43");
	assert.ok("error" in resolveHubFile(files, undefined, "EMM 302 CAT 2 2O24.pdf"), "a digit typo is not guessed");
	const caseOnly = resolveHubFile(files, "", "torsion NOTES");
	assert.ok("file" in caseOnly && caseOnly.file.id === "43");
	const far = resolveHubFile(files, undefined, "Thermodynamics tutorial");
	assert.ok("error" in far && /Closest/.test(far.error));
	// Two names one digit apart are not guessed between.
	const ambiguous = resolveHubFile(files, undefined, "EMM 302 CAT 3 2024.pdf");
	assert.ok("error" in ambiguous);
});

it("hub_download: a typo'd name downloads the real file under its real name", async () => {
	const seen: any[] = [];
	const tools = createHubTools((async (op: string, fields: any) => {
		seen.push({ op, ...fields });
		if (op === "files") return { ok: true, value: { note: null, files } };
		return { ok: true, value: { path: "C:\\Hub\\x [42].pdf", left: 1, cached: true } };
	}) as any);
	const out = text(await tools.hub_download!.execute!("c1", { unit: "EMM 302", name: "Torsoin notes.pdf" }, undefined));
	assert.match(out, /Already saved/);
	assert.deepEqual(seen.at(-1), { op: "download", unit: "EMM 302", fileId: "43", name: "Torsion notes.pdf" });
});

it("pdf-ops: server text beside the PDF is used and local extraction is not called", async () => {
	const pdf = path.join(tmp, "has-server-text.pdf");
	fs.writeFileSync(pdf, "this is not a real pdf: local extraction would throw");
	fs.writeFileSync(`${pdf}.text.json`, JSON.stringify({ source: "crux", pages: 2, text: "Q1 Find the torque on the shaft. Q2 Find the angle of twist." }));
	assert.equal(readServerText(pdf)?.pages, 2);
	// pdfExtract would reject on the garbage bytes if it reached local extraction.
	const out = await pdfExtract(pdf, "all");
	assert.match(out, /Q1 Find the torque on the shaft/);
	assert.match(out, /Crux's reading/);
});

it("pdf-ops: no server text falls back to local extraction, and scanned pages are named", async () => {
	const pdf = path.join(tmp, "scanned-middle.pdf");
	const bytes = tinyPdf([
		{ runs: [{ text: "Page one has words", x: 72, y: 700, size: 12 }] },
		{ image: true },
		{ image: true },
		{ runs: [{ text: "Page four has words", x: 72, y: 700, size: 12 }] },
	]);
	fs.writeFileSync(pdf, bytes);
	assert.equal(readServerText(pdf), null);
	const out = await pdfExtract(pdf, "all");
	assert.match(out, /^\[Pages 2-3 are scanned and have no text\./);
	assert.match(out, /Page one has words/);
	const { hits } = await pdfSearch(pdf, "four", { literal: true });
	assert.equal(hits[0]?.page, 4, "local search still names its page");
});

it("pdf-ops: an empty server text counts as none", () => {
	const pdf = path.join(tmp, "empty-server.pdf");
	fs.writeFileSync(`${pdf}.text.json`, JSON.stringify({ source: "crux", pages: 3, text: "   " }));
	assert.equal(readServerText(pdf), null);
});

it("read on a PDF returns a one-line pointer to the pdf tool, not the bytes", async () => {
	const pdf = path.join(tmp, "doc.PDF");
	fs.writeFileSync(pdf, tinyPdf([{ runs: [{ text: "hello", x: 72, y: 700 }] }]));
	const result = await readTool.execute!("c", { path: pdf }, undefined);
	const out = text(result);
	assert.match(out, /pdf tool/);
	assert.equal(out.includes("%PDF"), false);
	assert.equal(out.split("\n").length, 1);
});

it("resolveHubFile: a name that differs by a digit never resolves; a letter typo still does", () => {
	const cats = [{ id: "1", name: "cat 2.pdf", paper: true, pages: 1, path: null }];
	assert.ok("error" in resolveHubFile(cats, undefined, "cat 1"));
	const notes = [{ id: "2", name: "notes 3.pdf", paper: false, pages: 1, path: null }];
	assert.ok("error" in resolveHubFile(notes, undefined, "notes 1"));
	const typo = [{ id: "3", name: "Torsion notes.pdf", paper: false, pages: 1, path: null }];
	const found = resolveHubFile(typo, undefined, "Torsoin notes");
	assert.ok("file" in found && found.file.id === "3");
});

it("pdfSearch with server text never opens the PDF", async () => {
	const pdf = path.join(tmp, "search-server.pdf");
	fs.writeFileSync(pdf, "not a pdf: pdfjs would throw");
	fs.writeFileSync(`${pdf}.text.json`, JSON.stringify({ source: "crux", pages: 1, text: "The shaft twists under torque." }));
	const { hits } = await pdfSearch(pdf, "torque", { literal: true });
	assert.equal(hits.length, 1);
	assert.equal(hits[0]!.page, 0);
});
