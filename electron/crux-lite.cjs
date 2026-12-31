"use strict";
/** Low-resource mode for the desktop shell: remembers the choice and passes memory-saving flags on the next start. */
const fs = require("node:fs");

/** The choice from last time. A missing or broken file means off. */
function readLite(file) {
	try { return JSON.parse(fs.readFileSync(file, "utf8")).lite === true; } catch { return false; }
}
function writeLite(file, on) {
	try { fs.writeFileSync(file, JSON.stringify({ lite: on === true })); } catch { /* next start keeps the previous setting */ }
}

/** V8 flags for the child Next server when low-resource mode is on. */
function serverNodeArgs(lite) {
	return lite ? ["--optimize-for-size", "--max-semi-space-size=1"] : [];
}

/** Applied before the app is ready. Measured 2026-12-31: without the graphics chip the window's processes took 115 MB, not 167 MB. */
function applyLite(app, lite) {
	if (!lite) return;
	app.disableHardwareAcceleration();
	app.commandLine.appendSwitch("js-flags", "--optimize-for-size");
}

module.exports = { readLite, writeLite, serverNodeArgs, applyLite };
