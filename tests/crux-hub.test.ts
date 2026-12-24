/**
 * Crux account + hub files (electron/crux-hub.cjs), against a fake Crux API.
 * No network and no Electron: the session, the app paths and the file CDN are
 * stand-ins, so this pins the module's own rules — what counts as signed in,
 * which library rows are hub files, where a download lands, which links are
 * refused, and what the renderer is told when Crux says no.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";

const require = createRequire(import.meta.url);
const { createCruxHub, cruxControl, safeSegment } = require("../electron/crux-hub.cjs");

type Route = { status: number; body?: unknown };
let documents: string;
let routes: Record<string, Route>;
let apiCalls: string[];
let cleared = 0;
let revealed: string[];
const realFetch = globalThis.fetch;

function hub() {
	return createCruxHub({
		app: { getPath: (name: string) => { assert.ok(name === "documents" || name === "userData"); return documents; } },
		BrowserWindow: class {},
		session: {
			fromPartition: (partition: string) => {
				assert.equal(partition, "persist:crux-account");
				return {
					fetch: async (url: string) => {
						const { pathname, search } = new URL(url);
						apiCalls.push(pathname + search);
						const route = routes[pathname] ?? { status: 404, body: { error: "no such endpoint" } };
						return new Response(route.body === undefined ? "not json" : JSON.stringify(route.body), { status: route.status });
					},
					clearStorageData: async () => { cleared++; },
				};
			},
		},
		shell: { showItemInFolder: (target: string) => { revealed.push(target); }, openExternal: async () => {} },
	});
}

beforeEach(() => {
	documents = fs.mkdtempSync(path.join(os.tmpdir(), "crux-hub-"));
	routes = {};
	apiCalls = [];
	cleared = 0;
	revealed = [];
});
afterEach(() => {
	globalThis.fetch = realFetch;
	fs.rmSync(documents, { recursive: true, force: true });
});

it("status: signed in with a name and tier, signed out on 401, and a plain reason when the account has no plan", async () => {
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "premium" } };
	assert.deepEqual(await hub().status(), { signedIn: true, name: "Wanjiru", tier: "premium" });
	const pic = "https://cdn.discordapp.com/avatars/1/abc.png?size=96";
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "premium", avatar: pic } };
	assert.deepEqual(await hub().status(), { signedIn: true, name: "Wanjiru", tier: "premium", avatar: pic }, "the Discord picture comes along");
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "premium", avatar: "https://evil.example/x.png" } };
	assert.equal((await hub().status()).avatar, undefined, "a picture from anywhere else is dropped");

	routes["/api/me"] = { status: 401, body: { error: "Sign in first." } };
	assert.deepEqual(await hub().status(), { signedIn: false });

	routes["/api/me"] = { status: 403, body: { error: "no-access" } };
	const none = await hub().status();
	assert.equal(none.signedIn, false);
	assert.match(none.problem, /no Study Hub plan/);
});

it("status: a free trial brings its end, checked, and keeps it offline; a paid plan never has one", async () => {
	const h = hub(), ends = "2026-12-26T09:00:00.000Z";
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "trial", trialEnds: ends } };
	assert.equal((await h.status()).trialEnds, ends);
	routes["/api/me"] = { status: 502, body: {} };
	assert.equal((await h.status()).trialEnds, ends);
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "trial", trialEnds: "<b>soon</b>" } };
	assert.equal((await h.status()).trialEnds, undefined);
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "basic", trialEnds: ends } };
	assert.equal((await h.status()).trialEnds, undefined);
});

it("status offline: a recent sign-in still counts for a week, then it doesn't; signing out or losing the plan ends it", async () => {
	const h = hub();
	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "basic" } };
	await h.status();
	routes["/api/me"] = { status: 502, body: { error: "bad gateway" } };
	assert.deepEqual(await h.status(), { signedIn: true, name: "Wanjiru", tier: "basic", offline: true });

	const file = path.join(documents, "crux-account.json");
	const saved = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(saved).sort(), ["at", "name", "tier"], "only the name and plan are kept, never the session");
	fs.writeFileSync(file, JSON.stringify({ ...saved, at: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
	assert.equal((await h.status()).signedIn, false, "older than a week");

	routes["/api/me"] = { status: 200, body: { id: "1", name: "Wanjiru", tier: "basic" } };
	await h.status();
	routes["/api/me"] = { status: 403, body: { error: "no-access" } };
	assert.equal((await h.status()).signedIn, false);
	routes["/api/me"] = { status: 502, body: {} };
	assert.equal((await h.status()).signedIn, false, "a lost plan is not revived by going offline");
});

it("units: the student's own units first, plus the catalogue for searching", async () => {
	routes["/api/state"] = { status: 200, body: { data: { units: [{ code: "EMM 302", title: "Solid Mechanics II", catDate: null }, { nope: true }] } } };
	routes["/api/catalog"] = { status: 200, body: { all: [{ code: "EMM 302", codes: ["EMM 302"], title: "Solid Mechanics II" }, { code: "EEE 201", title: "Circuit Theory" }] } };
	assert.deepEqual(await hub().units(), {
		mine: [{ code: "EMM 302", title: "Solid Mechanics II" }],
		all: [{ code: "EMM 302", title: "Solid Mechanics II" }, { code: "EEE 201", title: "Circuit Theory" }],
	});
});

it("files: only hub rows, without their extracted text, and already-downloaded ones carry their path", async () => {
	const already = path.join(documents, "Crux", "Hub", "EMM 302", "CAT 1 2024 [41].pdf");
	fs.mkdirSync(path.dirname(already), { recursive: true });
	fs.writeFileSync(already, "pdf");
	routes["/api/library"] = { status: 200, body: { note: "2 files", files: [
		{ id: 41, name: "CAT 1 2024.pdf", paper: true, pages: 3, text: "a very long extracted text", chars: 9000 },
		{ id: 42, name: "Torsion notes.pdf", paper: false, pages: 20, text: "more text" },
		{ id: "local-abc", name: "mine.docx", paper: false, local: true },
	] } };
	const out = await hub().files("EMM 302");
	assert.equal(apiCalls[0], "/api/library?unit=EMM%20302&lite=1", "list calls ask for names only");
	assert.deepEqual(out, { note: "2 files", files: [
		{ id: "41", name: "CAT 1 2024.pdf", paper: true, pages: 3, path: already },
		{ id: "42", name: "Torsion notes.pdf", paper: false, pages: 20, path: null },
	] });
});

it("download: saves under Documents/Crux/Hub/<unit>, and the second time uses the saved copy without spending a download", async () => {
	routes["/api/files/42/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/2/Torsion_notes.pdf?ex=1", name: "Torsion notes.pdf", left: 1 } };
	const fetched: string[] = [];
	globalThis.fetch = (async (url: URL) => { fetched.push(String(url)); return new Response("PDFBYTES", { status: 200 }); }) as typeof fetch;

	const first = await hub().download("EMM 302", "42", "Torsion notes.pdf");
	const expected = path.join(documents, "Crux", "Hub", "EMM 302", "Torsion notes [42].pdf");
	assert.deepEqual(first, { path: expected, left: 1, cached: false });
	assert.equal(fs.readFileSync(expected, "utf8"), "PDFBYTES");
	assert.equal(fs.existsSync(`${expected}.part`), false);
	assert.equal(fetched.length, 1);

	apiCalls = [];
	const second = await hub().download("EMM 302", "42", "Torsion notes.pdf");
	assert.deepEqual(second, { path: expected, left: null, cached: true });
	assert.deepEqual(apiCalls.filter((c) => c.includes("/download")), [], "a saved file must not ask Crux for another link");
	assert.equal(fetched.length, 1);
});

it("download: two hub files with one name stay separate, and a double click spends one download", async () => {
	routes["/api/files/42/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/2/a.pdf", name: "notes.pdf", left: 1 } };
	routes["/api/files/43/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/3/b.pdf", name: "notes.pdf", left: 0 } };
	globalThis.fetch = (async (url: URL) => new Response(String(url).includes("/2/") ? "FIRST" : "SECOND", { status: 200 })) as typeof fetch;
	const h = hub();
	const [a, again, b] = await Promise.all([h.download("EMM 302", "42", "notes.pdf"), h.download("EMM 302", "42", "notes.pdf"), h.download("EMM 302", "43", "notes.pdf")]);
	assert.equal(a.path, again.path);
	assert.notEqual(a.path, b.path);
	assert.equal(fs.readFileSync(a.path, "utf8"), "FIRST");
	assert.equal(fs.readFileSync(b.path, "utf8"), "SECOND");
	assert.equal(apiCalls.filter((c) => c === "/api/files/42/download").length, 1, "the double click asked Crux once");
});

it("download: a body larger than the cap is refused even without a Content-Length, and nothing is saved", async () => {
	routes["/api/files/50/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/5/big.pdf", name: "big.pdf", left: 1 } };
	const piece = new Uint8Array(8 * 1024 * 1024);
	let sent = 0;
	globalThis.fetch = (async () => new Response(new ReadableStream({ pull(c) { if (sent++ < 14) c.enqueue(piece); else c.close(); } }), { status: 200 })) as typeof fetch;
	const reply = await cruxControl({ op: "download", unit: "EMM 302", id: "50", name: "big.pdf" }, hub(), null);
	assert.equal(reply.ok, false);
	assert.match(reply.error, /too large/);
	assert.equal(fs.existsSync(path.join(documents, "Crux")), false);
});

it("download: a link anywhere but Discord's file hosts is refused and nothing is fetched or written", async () => {
	routes["/api/files/7/download"] = { status: 200, body: { url: "https://evil.example/attachments/x.pdf", name: "x.pdf", left: 1 } };
	let fetched = 0;
	globalThis.fetch = (async () => { fetched++; return new Response("x"); }) as typeof fetch;
	const reply = await cruxControl({ op: "download", unit: "EMM 302", id: "7", name: "x.pdf" }, hub(), null);
	assert.equal(reply.ok, false);
	assert.equal(reply.code, "failed");
	assert.equal(fetched, 0);
	assert.equal(fs.existsSync(path.join(documents, "Crux")), false);
});

it("control: the daily download limit reaches the renderer as data, with when it resets", async () => {
	routes["/api/files/9/download"] = { status: 429, body: { error: "download-limit", resetsAt: "2026-11-11T21:00:00.000Z" } };
	const reply = await cruxControl({ op: "download", unit: "EMM 302", id: "9", name: "paper.pdf" }, hub(), null);
	assert.deepEqual(reply, { ok: false, code: "download-limit", error: "Today's downloads are used up on your plan.", resetsAt: "2026-11-11T21:00:00.000Z" });
});

it("control: unknown operations and malformed requests are refused without calling Crux", async () => {
	for (const command of [null, {}, { op: "eval" }, { op: "files" }, { op: "download", unit: "EMM 302", id: "../1", name: "a.pdf" }]) {
		const reply = await cruxControl(command, hub(), null);
		assert.equal(reply.ok, false, JSON.stringify(command));
		assert.equal(reply.code, "bad-request", JSON.stringify(command));
	}
	assert.deepEqual(apiCalls, []);
});

it("logout clears the Crux session; reveal only opens files inside the hub folder", async () => {
	const h = hub();
	assert.deepEqual(await h.logout(), { signedIn: false });
	assert.equal(cleared, 1);

	const inside = path.join(documents, "Crux", "Hub", "EMM 302", "a.pdf");
	fs.mkdirSync(path.dirname(inside), { recursive: true });
	fs.writeFileSync(inside, "x");
	assert.equal(h.reveal(inside), true);
	assert.deepEqual(revealed, [inside]);
	const outside = path.join(documents, "secret.txt");
	fs.writeFileSync(outside, "x");
	assert.throws(() => h.reveal(outside), /isn't in the Hub folder/);
	assert.throws(() => h.reveal(path.join(documents, "Crux", "Hub", "..", "..", "secret.txt")), /isn't in the Hub folder/);
});

it("safeSegment: one safe folder or file name, whatever the hub called the file", () => {
	assert.equal(safeSegment("EMM 302", "unit"), "EMM 302");
	assert.equal(safeSegment("../../etc/passwd", "file"), "_.._etc_passwd");
	assert.equal(safeSegment('CAT: 1 "final"?.pdf', "file"), "CAT_ 1 _final__.pdf");
	assert.equal(safeSegment("   ", "file-3"), "file-3");
	assert.equal(safeSegment("CON", "file-4"), "file-4");
	assert.equal(safeSegment("nul.txt", "file-5"), "file-5");
	assert.ok(safeSegment("x".repeat(400), "f").length <= 150);
});

it("download: the text Crux read is saved beside the PDF (asked for once, without lite); no text means no sidecar", async () => {
	routes["/api/files/61/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/6/a.pdf", name: "a.pdf", left: 1 } };
	routes["/api/files/62/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/7/b.pdf", name: "b.pdf", left: 0 } };
	routes["/api/library"] = { status: 200, body: { files: [
		{ id: 61, name: "a.pdf", pages: 2, text: "Scanned paper, read by OCR" },
		{ id: 62, name: "b.pdf", pages: 2, text: "" },
	] } };
	globalThis.fetch = (async () => new Response("PDFBYTES", { status: 200 })) as typeof fetch;
	const h = hub();
	const a = await h.download("EMM 302", "61", "a.pdf");
	const b = await h.download("EMM 302", "62", "b.pdf");
	assert.deepEqual(JSON.parse(fs.readFileSync(`${a.path}.text.json`, "utf8")), { source: "crux", pages: 2, text: "Scanned paper, read by OCR" });
	assert.equal(fs.existsSync(`${b.path}.text.json`), false);
	assert.ok(apiCalls.includes("/api/library?unit=EMM%20302"), "the text call has no lite");
});

it("download: a download that hangs times out at 60 s and is tried once more, then fails", async (t) => {
	routes["/api/files/70/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/8/h.pdf", name: "h.pdf", left: 1 } };
	let attempts = 0;
	globalThis.fetch = ((_url: URL, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
		attempts++;
		init.signal.addEventListener("abort", () => reject(new Error("aborted")));
	})) as unknown as typeof fetch;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const job = hub().download("EMM 302", "70", "h.pdf");
	const outcome = job.then(() => "saved", (err: Error & { code?: string }) => err.code);
	const flush = () => new Promise((resolve) => setImmediate(resolve));
	await flush(); await flush();
	assert.equal(attempts, 1);
	t.mock.timers.tick(59_999);
	await flush();
	assert.equal(attempts, 1, "not before 60 s");
	t.mock.timers.tick(1);
	await flush(); await flush();
	assert.equal(attempts, 2, "tried once more");
	t.mock.timers.tick(60_000);
	assert.equal(await outcome, "offline");
	assert.equal(attempts, 2, "and no third try");
	assert.equal(apiCalls.filter((c) => c === "/api/files/70/download").length, 1, "the retry reuses the link: one download counted");
});

it("download: a dropped first try is retried once and the file is saved", async () => {
	routes["/api/files/71/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/9/r.pdf", name: "r.pdf", left: 1 } };
	let attempts = 0;
	globalThis.fetch = (async () => { attempts++; if (attempts === 1) throw new Error("reset"); return new Response("OK", { status: 200 }); }) as typeof fetch;
	const out = await hub().download("EMM 302", "71", "r.pdf");
	assert.equal(attempts, 2);
	assert.equal(fs.readFileSync(out.path, "utf8"), "OK");
});

it("download: at most three run at a time", async () => {
	for (let i = 80; i < 86; i++) routes[`/api/files/${i}/download`] = { status: 200, body: { url: `https://cdn.discordapp.com/attachments/1/${i}/f.pdf`, name: "f.pdf", left: 1 } };
	let active = 0, peak = 0;
	globalThis.fetch = (async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 15)); active--; return new Response("X", { status: 200 }); }) as typeof fetch;
	const h = hub();
	const all = await Promise.all([80, 81, 82, 83, 84, 85].map((i) => h.download("EMM 302", String(i), `f${i}.pdf`)));
	assert.equal(all.length, 6);
	assert.equal(peak, 3);
});

it("download: a stream that keeps sending for over 60 s succeeds; one that stalls for 60 s aborts", async (t) => {
	routes["/api/files/90/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/90/s.pdf", name: "s.pdf", left: 1 } };
	const flush = () => new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.enable({ apis: ["setTimeout"] });
	// A stream whose next chunk is released by the test; aborting the fetch errors the read.
	let release = null as (() => void) | null;
	const stream = (signal: AbortSignal, chunks: number) => {
		let sent = 0;
		return new ReadableStream({
			pull: (controller) => new Promise<void>((resolve, reject) => {
				signal.addEventListener("abort", () => reject(new Error("aborted")));
				release = () => { if (++sent > chunks) controller.close(); else controller.enqueue(new Uint8Array([1])); resolve(); };
			}),
		});
	};
	let mode: "slow" | "stall" = "slow";
	globalThis.fetch = (async (_url: URL, init: { signal: AbortSignal }) => new Response(stream(init.signal, mode === "slow" ? 5 : 0), { status: 200 })) as unknown as typeof fetch;
	const job = hub().download("EMM 302", "90", "s.pdf");
	await flush(); await flush();
	for (let i = 0; i < 6; i++) { t.mock.timers.tick(30_000); release?.(); await flush(); await flush(); }
	const saved = await job; // 180 s in all, never 60 s without a byte
	assert.equal(fs.statSync(saved.path).size, 5);

	routes["/api/files/91/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/91/z.pdf", name: "z.pdf", left: 1 } };
	mode = "stall";
	const stalled = hub().download("EMM 302", "91", "z.pdf").then(() => "saved", (err: { code?: string }) => err.code);
	await flush(); await flush();
	t.mock.timers.tick(60_000);
	await flush(); await flush();
	t.mock.timers.tick(60_000); // the retry stalls too
	assert.equal(await stalled, "offline");
});

it("download: a unit's text is fetched once for all its files; a failed fetch is retried after 10 minutes", async (t) => {
	for (const i of [101, 102]) routes[`/api/files/${i}/download`] = { status: 200, body: { url: `https://cdn.discordapp.com/attachments/1/${i}/t.pdf`, name: "t.pdf", left: 1 } };
	routes["/api/library"] = { status: 200, body: { files: [{ id: 101, pages: 1, text: "one" }, { id: 102, pages: 1, text: "two" }] } };
	globalThis.fetch = (async () => new Response("X", { status: 200 })) as typeof fetch;
	const h = hub();
	const a = await h.download("EMM 302", "101", "t.pdf");
	const b = await h.download("EMM 302", "102", "u.pdf");
	assert.equal(apiCalls.filter((c) => c === "/api/library?unit=EMM%20302").length, 1);
	assert.equal(JSON.parse(fs.readFileSync(`${a.path}.text.json`, "utf8")).text, "one");
	assert.equal(JSON.parse(fs.readFileSync(`${b.path}.text.json`, "utf8")).text, "two");

	// A failed fetch: not retried inside the cool-down, retried after it.
	delete routes["/api/library"];
	apiCalls = [];
	t.mock.timers.enable({ apis: ["Date"] });
	const h2 = hub();
	routes["/api/files/103/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/103/v.pdf", name: "v.pdf", left: 1 } };
	routes["/api/files/104/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/104/w.pdf", name: "w.pdf", left: 1 } };
	routes["/api/files/105/download"] = { status: 200, body: { url: "https://cdn.discordapp.com/attachments/1/105/x.pdf", name: "x.pdf", left: 1 } };
	await h2.download("EMM 400", "103", "v.pdf");
	await h2.download("EMM 400", "104", "w.pdf");
	assert.equal(apiCalls.filter((c) => c.startsWith("/api/library")).length, 1, "no second try inside the cool-down");
	t.mock.timers.tick(10 * 60_000 + 1);
	routes["/api/library"] = { status: 200, body: { files: [{ id: 105, pages: 1, text: "late" }] } };
	const c = await h2.download("EMM 400", "105", "x.pdf");
	assert.equal(apiCalls.filter((x) => x.startsWith("/api/library")).length, 2, "tried again after the cool-down");
	assert.equal(JSON.parse(fs.readFileSync(`${c.path}.text.json`, "utf8")).text, "late");
});
