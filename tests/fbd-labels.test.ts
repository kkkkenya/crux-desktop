// Slider labels such as "Compression ratio r" or "Heat input q_in" must wrap, not be truncated (Phase 1 audit, 2026-12-11).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { SLIDER_CSS } from "../lib/slider/css.ts";

it("fbd-block slider labels wrap instead of truncating", () => {
	const src = fs.readFileSync(path.join(import.meta.dirname, "..", "components", "lesson-slider.tsx"), "utf8");
	assert.match(src, /<span className="cs-name">\{c\.label\}<\/span>/, "the label span is still there");
	const rule = /\.cs-name\{([^}]*)\}/.exec(SLIDER_CSS);
	assert.ok(rule, "the label has a style");
	assert.doesNotMatch(rule![1]!, /nowrap|ellipsis|overflow/);
});
