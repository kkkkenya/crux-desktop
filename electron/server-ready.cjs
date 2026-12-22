"use strict";
const http = require("node:http");

// The first start after an update reads thousands of new files, which the virus scanner checks one by one: 71 s was
// measured on a busy laptop.
const START_LIMIT_MS = 4 * 60 * 1000;
// A build that answers only with errors this long is broken: no need to make the student wait for the whole limit.
const ERROR_LIMIT_MS = 60 * 1000;

/** Resolves when the server answers without a server error. Rejects when its process ends, when it keeps answering
 * 5xx, or at the limit. The error's `broken` says the server itself is at fault (not just slow). */
function waitUntilUp(url, { child, limitMs = START_LIMIT_MS, everyMs = 200, askMs = 30_000, errorMs = ERROR_LIMIT_MS }) {
	return new Promise((resolve, reject) => {
		let done = false, next, request, status = 0, failingSince = 0;
		const finish = (settle, value) => {
			if (done) return;
			done = true;
			clearTimeout(next);
			clearTimeout(limit);
			child.off("exit", exited);
			child.off("error", failed);
			request?.destroy();
			settle(value);
		};
		const fail = (message, broken) => finish(reject, Object.assign(new Error(message), { broken }));
		const exited = (code) => fail(`the server exited (code ${code}) before it answered`, true);
		const failed = (err) => fail(`the server could not be run: ${err.message}`, false);
		const limit = setTimeout(() => fail(status ? `the server answered ${status} on ${url}` : `server never answered on ${url}`, status > 0), limitMs);
		child.once("exit", exited);
		child.once("error", failed);
		const ask = () => {
			if (done) return;
			request = http.get(url, { timeout: askMs }, (res) => {
				res.resume();
				if (res.statusCode < 500) return finish(resolve);
				status = res.statusCode;
				failingSince ||= Date.now();
				if (Date.now() - failingSince >= errorMs) return fail(`the server answered ${status} on ${url}`, true);
				next = setTimeout(ask, everyMs);
			});
			request.on("timeout", () => request.destroy(new Error("no answer yet")));
			request.on("error", () => { status = 0; failingSince = 0; if (!done) next = setTimeout(ask, everyMs); });
		};
		ask();
	});
}

/** What the shell does when the start failed: nothing while it is closing; an update is switched off only when the
 * server is broken, never because the computer was slow. */
function afterFailedStart({ quitting, patched, error }) {
	if (quitting) return "nothing";
	return patched && error?.broken ? "rollback" : "report";
}

/** Runs the shell's start. If it throws, no window may ever open and the hidden process would block the next start:
 * say so and end. */
async function runShell(main, { log, tell, exit, isQuitting }) {
	try {
		await main();
	} catch (err) {
		log(`the app did not start: ${err?.stack ?? err}`);
		if (isQuitting()) return;
		tell();
		exit(1);
	}
}

module.exports = { START_LIMIT_MS, waitUntilUp, afterFailedStart, runShell };
