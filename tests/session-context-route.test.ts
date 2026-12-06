/**
 * The context sidebar's routes (app/api/chats/[id]/documents): the session's
 * documents listed with their titles, and one document's text served from
 * data/graph/materials only, chosen by its place in the record, never by a
 * path the client sends. Runs under an isolated LH_DATA_DIR.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-context-"));
process.env.LH_DATA_DIR = TMP_DATA;

type Ctx<P> = { params: Promise<P> };
let LIST: (req: Request, ctx: Ctx<{ id: string }>) => Promise<Response>;
let ONE: (req: Request, ctx: Ctx<{ id: string; index: string }>) => Promise<Response>;
let chatId = "";

before(async () => {
	LIST = (await import("../app/api/chats/[id]/documents/route.ts")).GET;
	ONE = (await import("../app/api/chats/[id]/documents/[index]/route.ts")).GET;
	const { chatStore } = await import("../src/store/chats.ts");
	const materials = path.join(TMP_DATA, "graph", "materials");
	fs.mkdirSync(materials, { recursive: true });
	fs.writeFileSync(path.join(materials, "src_a-1.md"), "# EMM 301 CAT 2, Question two\n\nThe crank DC is turning at 50 rev/min.");
	fs.writeFileSync(path.join(TMP_DATA, "secret.md"), "outside the materials folder");
	fs.mkdirSync(path.join(materials, "originals"), { recursive: true });
	fs.writeFileSync(path.join(materials, "originals", "CAT 2.pdf"), "%PDF-1.4 stand-in");
	const record = chatStore.createChat("EMM 301", undefined, [
		// a record copied from another computer: its absolute path names that computer's data folder
		{ sourceId: "src_a", name: "EMM 301 CAT 2 (typed).md", path: String.raw`C:\Users\someone\AppData\Roaming\Crux\data\graph\materials\src_a-1.md`, originalPath: String.raw`C:\Crux\Hub\EMM 301\CAT 2.pdf` },
		{ sourceId: "src_b", name: "Gone.md", path: path.join(TMP_DATA, "graph", "materials", "src_b-2.md") },
		{ sourceId: "src_c", name: "Escape.md", path: path.join(TMP_DATA, "graph", "materials", "..", "..", "secret.md") },
	]);
	chatId = record.id;
});

const req = new Request("http://x/api");

describe("GET /api/chats/:id/documents", () => {
	it("lists each document with its title, whether its text is there, and a kept original", async () => {
		const res = await LIST(req, { params: Promise.resolve({ id: chatId }) });
		assert.equal(res.status, 200);
		const { documents } = (await res.json()) as { documents: { index: number; name: string; title: string; available: boolean; original?: string }[] };
		assert.deepEqual(documents.map((d) => [d.index, d.available]), [[0, true], [1, false], [2, false]]);
		assert.equal(documents[0]!.title, "EMM 301 CAT 2, Question two");
		assert.equal(documents[0]!.original, "pdf");
		assert.equal(documents[1]!.original, undefined);
		assert.ok(!JSON.stringify(documents).includes("someone"), "the converted copy's path stays on the server");
	});
	it("404 for an unknown chat", async () => {
		assert.equal((await LIST(req, { params: Promise.resolve({ id: "chat_nope" }) })).status, 404);
	});
});

describe("GET /api/chats/:id/documents/:index", () => {
	const get = (index: string) => ONE(req, { params: Promise.resolve({ id: chatId, index }) });
	it("serves the text from this computer's materials folder, whatever folder the record names", async () => {
		const res = await get("0");
		assert.equal(res.status, 200);
		const body = (await res.json()) as { name: string; text: string };
		assert.equal(body.name, "EMM 301 CAT 2 (typed).md");
		assert.match(body.text, /50 rev\/min/);
	});
	it("never serves a file outside the materials folder, and 404s what is missing", async () => {
		const escaped = await get("2");
		if (escaped.status === 200) assert.doesNotMatch(((await escaped.json()) as { text: string }).text, /outside the materials folder/);
		else assert.equal(escaped.status, 404);
		assert.equal((await get("1")).status, 404);
		assert.equal((await get("9")).status, 404);
		assert.equal((await get("../0")).status, 404);
	});
});

describe("GET /api/chats/:id/documents/:index/original", () => {
	it("serves the kept PDF from materials/originals, and 404s a document without one", async () => {
		const ORIGINAL = (await import("../app/api/chats/[id]/documents/[index]/original/route.ts")).GET;
		const got = await ORIGINAL(req, { params: Promise.resolve({ id: chatId, index: "0" }) });
		assert.equal(got.status, 200);
		assert.equal(got.headers.get("content-type"), "application/pdf");
		assert.match(Buffer.from(await got.arrayBuffer()).toString(), /%PDF/);
		assert.equal((await ORIGINAL(req, { params: Promise.resolve({ id: chatId, index: "1" }) })).status, 404);
	});
});
