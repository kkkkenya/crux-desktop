// Slider labels such as "Compression ratio r" or "Heat input q_in" must wrap, not be truncated (Phase 1 audit, 2026-12-11).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";

it("fbd-block slider labels wrap instead of truncating", () => {
	const src = fs.readFileSync(path.join(import.meta.dirname, "..", "components", "fbd-block.tsx"), "utf8");
	const label = src.match(/<span className="([^"]*)">\{c\.label\}<\/span>/);
	assert.ok(label, "the label span is still there");
	assert.doesNotMatch(label![1]!, /\btruncate\b|whitespace-nowrap|text-ellipsis/);
});
