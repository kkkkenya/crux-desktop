/** Audit M6: a stalled request ends with a plain message instead of leaving the window waiting. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, it } from "node:test";

const require = createRequire(import.meta.url);
const { createCruxHub } = require("../electron/crux-hub.cjs");
const patcher = require("../electron/crux-patch.cjs");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const never = (_url: string, init?: { signal?: AbortSignal }) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
const within = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("still waiting")), 3000))]);
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "crux-stall-"));

function hub(sessionFetch: typeof never, userData = dir()) {
	return createCruxHub({
		app: { getPath: () => userData, getVersion: () => "0.6.3" },
		BrowserWindow: class {},
		session: { fromPartition: () => ({ fetch: sessionFetch }) },
		shell: {},
		timeouts: { api: 40, long: 40 },
	});
}

it("a request to Crux that never answers is reported as offline", async () => {
	await assert.rejects(within(hub(never).units()), (e: { code?: string }) => e.code === "offline");
});

it("an answer whose body stalls is reported as offline", async () => {
	const stalls = async (_url: string, init?: { signal?: AbortSignal }) => new Response(new ReadableStream({ start(c) { init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason)); } }), { status: 200 });
	await assert.rejects(within(hub(stalls).units()), (e: { code?: string }) => e.code === "offline");
});

it("the update check and the update itself give up on a silent server", async () => {
	globalThis.fetch = never as typeof fetch;
	assert.deepEqual(await within(hub(never).updateCheck()), { available: false });
	await assert.rejects(within(hub(never).stageUpdate()), /could not check/);
	await assert.rejects(within(hub(never).applyUpdate()), /could not check/);
});

it("an update download that stops sending is abandoned, and the next try is not told one is running", async () => {
	const keys = crypto.generateKeyPairSync("ed25519");
	patcher.setPublicKeyForTests(keys.publicKey.export({ type: "spki", format: "pem" }));
	const p = { version: "0.6.4", shell: "0.6.3", url: `${patcher.RELEASE_DOWNLOADS}v0.6.4/server.zip`, sha256: "a".repeat(64), size: 10, sig: "" };
	p.sig = crypto.sign(null, Buffer.from(patcher.signedText(p)), keys.privateKey).toString("base64");
	const halfway = async (_url: string, init?: { signal?: AbortSignal }) => new Response(new ReadableStream({
		start(c) { c.enqueue(new Uint8Array(3)); init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason)); },
	}));
	const opts = { userData: dir(), shellVersion: "0.6.3", stallMs: 40 };
	await assert.rejects(within(patcher.applyPatch(p, { ...opts, fetcher: halfway })), /download failed/);
	await assert.rejects(within(patcher.applyPatch(p, { ...opts, fetcher: never })), /download failed/);
});
