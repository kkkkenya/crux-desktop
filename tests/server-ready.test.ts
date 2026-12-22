/** The shell waits for the app's server. The first start after an update took 71 s on the owner's PC (2026-12-22); the
 * old limit was about 30 s, after which the app stayed running with no window, or switched a good update off. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

const { waitUntilUp, START_LIMIT_MS } = createRequire(import.meta.url)("../electron/server-ready.cjs");
const listen = (server: http.Server, port = 0) => new Promise<number>((ok) => server.listen(port, "127.0.0.1", () => ok((server.address() as AddressInfo).port)));
async function freePort() { const s = http.createServer(); const port = await listen(s); await new Promise((ok) => s.close(ok)); return port; }

test("a slow start gets minutes, not 30 seconds", () => assert.ok(START_LIMIT_MS >= 180_000));

test("resolves once the server answers", async () => {
	const port = await freePort();
	const server = http.createServer((_, res) => res.end("ok"));
	setTimeout(() => void listen(server, port), 150);
	await waitUntilUp(`http://127.0.0.1:${port}`, { child: new EventEmitter(), everyMs: 20 });
	server.close();
});

test("a server that accepts but does not answer is asked again", async () => {
	let hits = 0;
	const server = http.createServer((_, res) => { if (++hits > 1) res.end("ok"); });
	const port = await listen(server);
	await waitUntilUp(`http://127.0.0.1:${port}`, { child: new EventEmitter(), everyMs: 10, askMs: 60 });
	assert.ok(hits > 1);
	server.closeAllConnections(); server.close();
});

test("a server that exits is reported at once, not after the limit", async () => {
	const child = new EventEmitter();
	setTimeout(() => child.emit("exit", 1), 30);
	const t0 = Date.now();
	await assert.rejects(waitUntilUp(`http://127.0.0.1:${await freePort()}`, { child, everyMs: 10 }), /exited \(code 1\)/);
	assert.ok(Date.now() - t0 < 5000);
});

test("gives up after the limit", async () => {
	await assert.rejects(waitUntilUp(`http://127.0.0.1:${await freePort()}`, { child: new EventEmitter(), everyMs: 10, limitMs: 60 }), /never answered/);
});

test("the shell waits on its own server, shows a starting window, and never stays open without one", () => {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /waitUntilUp\(url, \{ child: await startServer\(/);
	assert.match(main, /showStarting\(\)/);
	assert.doesNotMatch(main, /if \(!patch\) throw err;/);
});
