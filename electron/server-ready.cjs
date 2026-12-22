"use strict";
const http = require("node:http");

// The first start after an update reads thousands of new files, which the virus scanner checks one by one: 71 s was
// measured on a busy laptop.
const START_LIMIT_MS = 4 * 60 * 1000;

/** Resolves when the server answers. Rejects when its process ends, or at the limit. */
function waitUntilUp(url, { child, limitMs = START_LIMIT_MS, everyMs = 200, askMs = 30_000 }) {
	return new Promise((resolve, reject) => {
		let done = false, next, request;
		const finish = (settle, value) => {
			if (done) return;
			done = true;
			clearTimeout(next);
			clearTimeout(limit);
			child.off("exit", exited);
			request?.destroy();
			settle(value);
		};
		const exited = (code) => finish(reject, new Error(`the server exited (code ${code}) before it answered`));
		const limit = setTimeout(() => finish(reject, new Error(`server never answered on ${url}`)), limitMs);
		child.once("exit", exited);
		const ask = () => {
			if (done) return;
			request = http.get(url, { timeout: askMs }, (res) => { res.resume(); finish(resolve); });
			request.on("timeout", () => request.destroy(new Error("no answer yet")));
			request.on("error", () => { if (!done) next = setTimeout(ask, everyMs); });
		};
		ask();
	});
}

module.exports = { START_LIMIT_MS, waitUntilUp };
