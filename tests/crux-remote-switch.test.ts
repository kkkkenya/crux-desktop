/** Audit M4, L6, L4: phone access goes off when its link dies or is turned off while starting; a failed download says so. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

const { startTunnel, createRemoteSwitch, downloadCloudflared, hasCloudflared } = createRequire(import.meta.url)("../electron/crux-remote.cjs");

function fakeChild() {
	const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, kill() { child.killed = true; } });
	return child;
}
const tick = () => new Promise((ok) => setImmediate(ok));

function rig() {
	const events: string[] = [];
	const child = fakeChild();
	let downloaded!: () => void;
	let helper = true;
	const sw = createRemoteSwitch({
		hasHelper: () => helper,
		download: () => new Promise<void>((ok) => { downloaded = ok; }),
		proxy: { start: async () => { events.push("proxy on"); return 4000; }, stop: () => events.push("proxy off") },
		openTunnel: (port: number, hooks: object) => startTunnel(os.tmpdir(), port, () => {}, () => child, hooks),
		flag: (on: boolean) => events.push(on ? "flag on" : "flag off"),
		onStop: () => events.push("stopped"),
		onLost: () => events.push("told"),
	});
	return { sw, child, events, noHelper: () => { helper = false; }, finishDownload: () => downloaded() };
}
const open = (child: ReturnType<typeof fakeChild>) => child.stderr.emit("data", Buffer.from("https://a-b.trycloudflare.com"));

it("when the tunnel dies, phone access goes off and the student is told", async () => {
	const { sw, child, events } = rig();
	const started = sw.enable();
	await tick();
	open(child);
	await started;
	assert.equal(sw.tunnel()?.url, "https://a-b.trycloudflare.com");
	child.emit("exit", 1);
	assert.equal(sw.tunnel(), null);
	assert.deepEqual(events.slice(-4), ["proxy off", "flag off", "stopped", "told"]);
});

it("turning it off is not reported as a lost link", async () => {
	const { sw, child, events } = rig();
	const started = sw.enable();
	await tick();
	open(child);
	await started;
	sw.stop();
	child.emit("exit", 0);
	assert.equal(child.killed, true);
	assert.equal(events.includes("told"), false);
});

it("turned off during the download: nothing starts afterwards", async () => {
	const { sw, events, noHelper, finishDownload } = rig();
	noHelper();
	const started = sw.enable();
	await tick();
	sw.stop();
	finishDownload();
	await started;
	assert.equal(sw.tunnel(), null);
	assert.equal(events.includes("flag on") || events.includes("proxy on"), false);
});

it("turned off while the tunnel opens: the helper is ended at once", async () => {
	const { sw, child, events } = rig();
	const started = sw.enable();
	await tick();
	sw.stop();
	assert.equal(child.killed, true);
	child.emit("exit", null);
	await started;
	assert.equal(sw.tunnel(), null);
	assert.equal(events.lastIndexOf("flag off") > events.lastIndexOf("flag on"), true);
});

it("a download that cannot be written is reported, not left hanging", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crux-cf-"));
	fs.mkdirSync(path.join(dir, "cloudflared.exe.part"));
	const body = Buffer.from("helper");
	const digest = crypto.createHash("sha256").update(body).digest("hex");
	const fake = async (url: string) => url.includes("api.github.com")
		? new Response(JSON.stringify({ assets: [{ name: "cloudflared-windows-amd64.exe", browser_download_url: "https://example.invalid/cf.exe", size: body.length, digest: `sha256:${digest}` }] }))
		: new Response(body);
	await assert.rejects(downloadCloudflared(dir, () => {}, fake), /EISDIR|EPERM|EACCES/);
	assert.equal(hasCloudflared(dir), false);
});
