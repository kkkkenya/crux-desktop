/**
 * fixplan-k F0.5: one runner for every figure fixture. A fixture is tests/fixtures/figures/<kind>/<name>.json:
 *   { "source": "where the numbers come from", "spec": {...}, "expect": {"name": value}, "tol": 0.006 }
 * or a refusal: { "source": "...", "spec": {...}, "error": "regex the message must match" }.
 * New kinds add fixtures here; no new runner code. tests/figure-layout.test.ts reads the same files.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIGHT_THEME, runFbd } from "../lib/mechanics/index.ts";
import { loadFixtures } from "./figure-fixtures.ts";

const all = loadFixtures();

describe("figure fixtures", () => {
	it("there are fixtures, each names its source and either expects values or an error", () => {
		assert.ok(all.length >= 12, `only ${all.length} fixtures`);
		for (const { kind, name, fx } of all) {
			assert.ok(typeof fx.source === "string" && fx.source.length > 3, `${kind}/${name}: source`);
			assert.equal(fx.spec.kind, kind, `${kind}/${name}: spec.kind must match its folder`);
			assert.ok(!!fx.expect !== !!fx.error, `${kind}/${name}: give expect or error, not both`);
		}
	});

	for (const { kind, name, fx } of all) {
		it(`${kind}/${name}`, () => {
			const r = runFbd(JSON.stringify(fx.spec), LIGHT_THEME);
			if (fx.error) {
				assert.ok(!r.ok, `expected a refusal matching /${fx.error}/`);
				assert.match(r.error, new RegExp(fx.error, "i"));
				return;
			}
			assert.ok(r.ok, r.ok ? "" : r.error);
			const tol = fx.tol ?? 0.006;
			for (const [k, want] of Object.entries(fx.expect!)) {
				const got = r.solution.values[k];
				assert.ok(got !== undefined, `${k} not in values (has ${Object.keys(r.solution.values).join(", ")})`);
				assert.ok(Math.abs(got - want) <= Math.max(tol * Math.abs(want), 1e-6), `${k}: got ${got}, want ${want}`);
			}
		});
	}
});
