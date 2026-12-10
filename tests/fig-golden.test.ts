/**
 * fixplan-k Phase 0: refactors (registry F0.1, axes F0.3, lazy loading) must not change a single drawn figure.
 * tests/fixtures/golden/<kind>--<name>.svg is each fixture's SVG as drawn before the refactor. A change that is
 * meant to move pixels (F0.2 overlap fixes, a new option) regenerates the golden files in the same commit and says
 * which in its message.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { LIGHT_THEME, runFbd } from "../lib/mechanics/index.ts";
import { FIXTURE_DIR } from "./figure-fixtures.ts";

const GOLDEN = path.join(import.meta.dirname, "fixtures", "golden");

describe("golden figures", () => {
	const files = fs.existsSync(GOLDEN) ? fs.readdirSync(GOLDEN).filter((f) => f.endsWith(".svg")) : [];
	it("there are golden figures", () => assert.ok(files.length >= 12));
	for (const f of files) {
		it(f, () => {
			const [kind = "", name = ""] = f.replace(/\.svg$/, "").split("--");
			const fx = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, kind, `${name}.json`), "utf8"));
			const r = runFbd(JSON.stringify(fx.spec), LIGHT_THEME);
			assert.ok(r.ok, r.ok ? "" : r.error);
			assert.equal(r.figure.svg, fs.readFileSync(path.join(GOLDEN, f), "utf8"));
		});
	}
});
