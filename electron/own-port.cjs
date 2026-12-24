/**
 * The port the app's own server listens on, the same at every start. Browser storage belongs to an address, port
 * included: with a new port each time, the look, Crux Code, shortcuts and unsent answers were forgotten at every start.
 * The number is picked at random once per computer and kept in the app's folder, so a web page can't guess it.
 */
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { randomInt } = require("node:crypto");

const LOW = 20000, HIGH = 45000; // below the range Windows and macOS hand out by themselves

/** The port if it can be opened now, else 0. Port 0 asks the system for any free one. */
function tryPort(port) {
	return new Promise((resolve) => {
		const srv = net.createServer();
		srv.on("error", () => resolve(0));
		srv.listen(port, "127.0.0.1", () => {
			const got = srv.address().port;
			srv.close(() => resolve(got));
		});
	});
}

/** @param {string} dir the app's data folder  @param {number} waitMs how long the last run gets to let go of the port */
async function ownPort(dir, waitMs = 3000) {
	const file = path.join(dir, "port");
	let own = 0;
	try {
		const text = fs.readFileSync(file, "utf8").trim();
		if (/^\d{5}$/.test(text) && Number(text) >= LOW && Number(text) < HIGH) own = Number(text);
	} catch { /* first start */ }
	if (own) {
		for (const end = Date.now() + waitMs; ;) {
			if (await tryPort(own)) return own;
			if (Date.now() >= end) break;
			await new Promise((r) => setTimeout(r, 150));
		}
		return tryPort(0); // another program has it: this start only, the number stays
	}
	for (let i = 0; i < 20; i++) {
		const port = await tryPort(randomInt(LOW, HIGH));
		if (!port) continue;
		try { fs.writeFileSync(file, String(port)); } catch { /* the app still runs, it just picks again next time */ }
		return port;
	}
	return tryPort(0);
}

module.exports = { ownPort };
