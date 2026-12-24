"use strict";
/** The window's own colours (title bar buttons, and what shows before the page paints), matching the app's look. */
const fs = require("node:fs");

const chromeColors = (dark) => (dark ? { color: "#0a1310", symbolColor: "#eeeff1" } : { color: "#edf4ef", symbolColor: "#16171b" });

/** The strip behind the window buttons. Windows can leave it clear, so the wallpaper runs on under them; Linux can't. */
const overlayColors = (dark, platform) => ({ ...chromeColors(dark), ...(platform === "win32" && { color: "#00000000" }) });

/** The look from last time. A missing or broken file means light, the app's default. */
function readLook(file) {
	try { return JSON.parse(fs.readFileSync(file, "utf8")).dark === true; } catch { return false; }
}
function writeLook(file, dark) {
	try { fs.writeFileSync(file, JSON.stringify({ dark })); } catch { /* the next start is light */ }
}

module.exports = { chromeColors, overlayColors, readLook, writeLook };
