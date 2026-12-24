/** Browser storage (the look, Crux Code, shortcuts, unsent answers) belongs to an address, port included. A new port
 *  at each start forgets all of it, so the desktop app keeps its own. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const { ownPort } = createRequire(import.meta.url)("../electron/own-port.cjs") as { ownPort: (dir: string, waitMs?: number) => Promise<number> };
const dir = mkdtempSync(path.join(tmpdir(), "crux-port-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, "port");
const hold = (port: number) => new Promise<net.Server>((resolve, reject) => { const s = net.createServer(); s.on("error", reject); s.listen(port, "127.0.0.1", () => resolve(s)); });

it("the same port at every start", async () => {
	const first = await ownPort(dir);
	assert.ok(first >= 20000 && first < 45000, String(first));
	assert.equal(await ownPort(dir), first);
	assert.equal(readFileSync(file, "utf8"), String(first));
});
it("a port that is taken for now is given up for this start only", async () => {
	const own = await ownPort(dir);
	const s = await hold(own);
	const other = await ownPort(dir, 0);
	assert.notEqual(other, own);
	await new Promise((r) => s.close(r));
	assert.equal(await ownPort(dir), own);
});
it("waits for the last run to let go of it", async () => {
	const own = await ownPort(dir);
	const s = await hold(own);
	setTimeout(() => s.close(), 200);
	assert.equal(await ownPort(dir, 3000), own);
});
it("a damaged file gets a new port, and a folder that cannot be written still starts", async () => {
	for (const bad of ["", "80", "abc", "99999", "3000; rm"]) {
		writeFileSync(file, bad);
		const p = await ownPort(dir);
		assert.ok(p >= 20000 && p < 45000, `${bad} -> ${p}`);
	}
	assert.ok((await ownPort(path.join(dir, "missing", "folder"))) > 0);
});
