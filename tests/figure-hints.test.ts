/** A practice figure can say how to start, for every kind, without giving a number away. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { it } from "node:test";
import { hintsFor } from "../lib/mechanics/figure-hints.ts";

it("every figure kind has a way in", () => {
	const kinds = readdirSync(new URL("../src/agent/prompts/figures", import.meta.url)).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).filter((k) => /^[a-z]+$/.test(k));
	assert.ok(kinds.length > 15);
	for (const k of kinds) {
		const h = hintsFor({ kind: k });
		assert.ok(h.length >= 3, `${k}: ${h.length} hints`);
		assert.equal(new Set(h).size, h.length, k);
	}
});
it("the pulley's own arrangement decides its hints", () => {
	const all = (o: object) => hintsFor({ kind: "pulley", ...o }).join(" ");
	assert.match(all({ case: "movable" }), /half/);
	assert.doesNotMatch(all({ case: "atwood" }), /half/);
	assert.match(all({ case: "atwood", pulley: { mass: 2, r: 0.1 } }), /different on its two sides/);
	assert.match(all({ case: "atwood" }), /same tension/);
	assert.match(all({ case: "two-cable" }), /at rest/);
	assert.doesNotMatch(all({ case: "two-cable" }), /ma\b/);
});
it("a hinge in a frame brings its extra equation", () => {
	assert.match(hintsFor({ kind: "frame", hinges: ["B"] }).join(" "), /hinge/);
	assert.doesNotMatch(hintsFor({ kind: "frame" }).join(" "), /hinge/);
});
it("a turning moment diagram gets the flywheel method", () => assert.match(hintsFor({ kind: "graph", flywheel: { rpm: 300 } }).join(" "), /fluctuation of energy/));
it("an unknown kind has none", () => assert.deepEqual(hintsFor({ kind: "constructor" }), []));
