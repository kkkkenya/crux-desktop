/**
 * fixplan-k F0.1: one registry table replaces the per-kind switches in lib/mechanics/index.ts.
 * A new kind is one file plus one REGISTRY line; these checks hold for every kind present and future.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { KINDS, LIGHT_THEME, runFbd } from "../lib/mechanics/index.ts";
import { REGISTRY, kindDef } from "../lib/mechanics/registry.ts";

const root = path.join(import.meta.dirname, "..");

// one spec per existing kind, taken from specs the current tests already draw
const SAMPLES: Record<string, string> = {
	incline: '{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3}',
	beam: '{"kind":"beam","length":6,"loads":[{"type":"point","x":2,"value":10}]}',
	pulley: '{"kind":"pulley","case":"atwood","m1":2,"m2":3}',
	shaft: '{"kind":"shaft","length":1.5,"d":50,"T":1200,"G":80}',
	joint: '{"kind":"joint","loads":[{"label":"P","value":10,"angle":-90}],"members":[{"label":"AB","angle":45},{"label":"AC","angle":135}]}',
	phasor: '{"kind":"phasor","phasors":[{"label":"I1","mag":10,"angle":-30,"unit":"A"},{"label":"I2","mag":5,"angle":90,"unit":"A"}]}',
	waveform: '{"kind":"waveform","signals":[{"label":"v","peak":325,"freq":50,"phase":0,"unit":"V"}]}',
	power: '{"kind":"power","P":8,"Q":6,"unit":"kW"}',
	bode: '{"kind":"bode","gain":10,"poles":[100],"zeros":[]}',
	circuit: '{"kind":"circuit","source":{"type":"dc","V":12},"network":{"series":[{"R":4},{"parallel":[{"R":6},{"R":3}]}]}}',
	graph: '{"kind":"graph","x":{"label":"x","min":0,"max":2},"y":{"label":"y"},"curves":[{"label":"y","expr":"x^2"}]}',
	mechanism: '{"kind":"mechanism","type":"slider_crank","r":0.15,"l":0.6,"theta":45,"rpm":300}',
};

describe("figure registry", () => {
	it("lists each kind once, and KINDS is derived from it in the same order", () => {
		const kinds = REGISTRY.map((d) => d.kind);
		assert.equal(new Set(kinds).size, kinds.length, "duplicate kind in REGISTRY");
		assert.deepEqual([...KINDS], kinds);
		for (const k of Object.keys(SAMPLES)) assert.ok(kinds.includes(k as never), `${k} missing from REGISTRY`);
	});

	it("every entry has the whole contract: functions, a short summary, value names, topics", () => {
		for (const d of REGISTRY) {
			for (const f of ["parse", "solve", "draw", "controls", "apply"] as const) assert.equal(typeof d[f], "function", `${d.kind}.${f}`);
			assert.ok(typeof d.summary === "string" && d.summary.length > 10 && d.summary.length <= 90, `${d.kind}.summary must be 11-90 chars, got ${d.summary?.length}`);
			assert.ok(d.summary.startsWith(`${d.kind}:`), `${d.kind}.summary must start with "${d.kind}:"`);
			assert.ok(Array.isArray(d.valueNames) && d.valueNames.length > 0, `${d.kind}.valueNames empty`);
			assert.ok(Array.isArray(d.topics) && d.topics.length > 0, `${d.kind}.topics empty`);
		}
	});

	it("kindDef finds an entry by name and returns undefined for an unknown kind", () => {
		assert.equal(kindDef("beam")?.kind, "beam");
		assert.equal(kindDef("nope"), undefined);
	});

	it("drawing through the registry entry gives the same figure as runFbd", () => {
		for (const [kind, text] of Object.entries(SAMPLES)) {
			const r = runFbd(text, LIGHT_THEME);
			assert.ok(r.ok, `${kind}: ${r.ok ? "" : r.error}`);
			const d = kindDef(kind)!;
			const spec = d.parse(JSON.parse(text));
			const sol = d.solve(spec as never);
			assert.deepEqual(sol.values, r.solution.values, `${kind} values`);
			const fig = d.draw(spec as never, sol, LIGHT_THEME, "x");
			assert.ok(fig.svg.startsWith("<svg"), `${kind} svg`);
		}
	});

	it("every value name a sample produces is either listed in valueNames or matches a listed pattern", () => {
		for (const [kind, text] of Object.entries(SAMPLES)) {
			const r = runFbd(text, LIGHT_THEME);
			if (!r.ok) continue;
			const names = kindDef(kind)!.valueNames;
			const ok = (k: string) => names.some((n) => (n.endsWith("*") ? k.startsWith(n.slice(0, -1)) : n === k));
			const missing = Object.keys(r.solution.values).filter((k) => !ok(k));
			assert.deepEqual(missing, [], `${kind} values not in valueNames (use "prefix*" for families)`);
		}
	});

	it("index.ts no longer switches on kind: adding a kind is one REGISTRY line", () => {
		const src = fs.readFileSync(path.join(root, "lib/mechanics/index.ts"), "utf8");
		assert.doesNotMatch(src, /switch\s*\(\s*(spec|out|kind)\.?(kind)?\s*\)/, "index.ts still has a kind switch");
		assert.doesNotMatch(src, /case\s+"beam"/, "index.ts still has per-kind cases");
	});

	it("types.ts Kind is derived, not a hand-kept union", () => {
		const src = fs.readFileSync(path.join(root, "lib/mechanics/types.ts"), "utf8");
		assert.doesNotMatch(src, /"incline"\s*\|\s*"beam"/, "types.ts still lists kinds by hand");
	});
});
