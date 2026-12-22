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

const { afterFailedStart } = createRequire(import.meta.url)("../electron/server-ready.cjs");
const failure = (p: Promise<unknown>) => p.then(() => assert.fail("it counted as up"), (e: Error & { broken?: boolean }) => e);

test("a server that keeps answering 500 is broken, not up", async () => {
	const server = http.createServer((_, res) => { res.statusCode = 500; res.end("no"); });
	const port = await listen(server);
	const err = await failure(waitUntilUp(`http://127.0.0.1:${port}`, { child: new EventEmitter(), everyMs: 10, errorMs: 80, limitMs: 5000 }));
	assert.match(err.message, /answered 500/);
	assert.equal(err.broken, true);
	// still answering 500 when the limit comes, before errorMs has passed
	const late = await failure(waitUntilUp(`http://127.0.0.1:${port}`, { child: new EventEmitter(), everyMs: 10, limitMs: 80 }));
	assert.equal(late.broken, true);
	server.close();
});

test("a passing 500 is asked again, and 404 counts as up", async () => {
	let hits = 0;
	const server = http.createServer((_, res) => { res.statusCode = ++hits < 3 ? 503 : 404; res.end(); });
	const port = await listen(server);
	await waitUntilUp(`http://127.0.0.1:${port}`, { child: new EventEmitter(), everyMs: 10 });
	assert.equal(hits, 3);
	server.close();
});

test("an exit is broken; a timeout or a failed spawn is not", async () => {
	const url = `http://127.0.0.1:${await freePort()}`;
	const gone = new EventEmitter();
	setTimeout(() => gone.emit("exit", 1), 20);
	assert.equal((await failure(waitUntilUp(url, { child: gone, everyMs: 10 }))).broken, true);
	assert.equal((await failure(waitUntilUp(url, { child: new EventEmitter(), everyMs: 10, limitMs: 60 }))).broken, false);
	const unspawned = new EventEmitter();
	setTimeout(() => unspawned.emit("error", new Error("spawn ENOENT")), 20);
	const err = await failure(waitUntilUp(url, { child: unspawned, everyMs: 10 }));
	assert.match(err.message, /ENOENT/);
	assert.equal(err.broken, false);
});

test("an update is switched off only when it is broken and the app is not closing", () => {
	assert.equal(afterFailedStart({ quitting: true, patched: true, error: { broken: true } }), "nothing");
	assert.equal(afterFailedStart({ quitting: false, patched: true, error: { broken: true } }), "rollback");
	assert.equal(afterFailedStart({ quitting: false, patched: true, error: { broken: false } }), "report");
	assert.equal(afterFailedStart({ quitting: false, patched: false, error: { broken: true } }), "report");
});

test("the shell marks itself quitting before it ends the server", () => {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /app\.on\("before-quit", \(\) => \{ quitting = true; \}\);\s*app\.on\("before-quit", killServer\)/);
	assert.match(main, /afterFailedStart\(\{ quitting, patched: Boolean\(patch\), error: err \}\)/);
});

const { runShell } = createRequire(import.meta.url)("../electron/server-ready.cjs");

test("a start that throws says so and ends, so no hidden process holds the single-instance lock", async () => {
	const seen: string[] = [];
	const shell = { log: (l: string) => seen.push(l), tell: () => seen.push("box"), exit: (code: number) => seen.push(`exit ${code}`), isQuitting: () => false };
	await runShell(async () => { throw new Error("subscriptions broke"); }, shell);
	assert.match(seen[0]!, /subscriptions broke/);
	assert.deepEqual(seen.slice(1), ["box", "exit 1"]);
	seen.length = 0;
	await runShell(async () => {}, shell);
	await runShell(async () => { throw new Error("late"); }, { ...shell, isQuitting: () => true });
	assert.equal(seen.filter((l) => l === "box" || l.startsWith("exit")).length, 0);
	assert.match(readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8"), /runShell\(main, \{/);
});
