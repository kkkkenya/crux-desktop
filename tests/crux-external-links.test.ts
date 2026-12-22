/** Audit M5: a link in the window may open a web page or an email, never another Windows protocol handler. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { it } from "node:test";

const { externalAllowed } = createRequire(import.meta.url)("../electron/desktop-api.cjs");

it("only http, https and mailto leave the app", () => {
	for (const url of ["https://crux.engineeringhub.site/x", "http://example.com", "mailto:a@b.co"]) assert.equal(externalAllowed(url), true, url);
	for (const url of ["file:///C:/Windows/System32/calc.exe", "search-ms:query=x&crumb=location:\\\\evil\\share", "ms-msdt:/id", "javascript:alert(1)", "data:text/html,x", "\\\\evil\\share", "not a url", ""]) assert.equal(externalAllowed(url), false, url);
});

it("the window's link handlers both go through it", () => {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	const handlers = main.slice(main.indexOf('"will-navigate"'), main.indexOf("win.loadURL(url)", main.indexOf('"will-navigate"')));
	assert.doesNotMatch(handlers, /shell\.openExternal/);
	assert.equal(handlers.match(/openOutside\(/g)?.length, 2);
});
