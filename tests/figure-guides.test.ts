/**
 * fixplan-k F0.4: the always-sent figure prompt stays small (rules + a one-line catalog), and each kind's detail
 * lives in src/agent/prompts/figures/<kind>.md, fetched by the figure_spec tool. With 30+ kinds the old one-file
 * prompt would pass 35 KB on every turn.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { runFbd } from "../lib/mechanics/index.ts";
import { REGISTRY } from "../lib/mechanics/registry.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { figureGuide, figureSpecTool } from "../src/agent/tools/figure-spec.ts";

const root = path.join(import.meta.dirname, "..");
const GUIDES = path.join(root, "src/agent/prompts/figures");
const SHARED = path.join(root, "src/agent/prompts/shared/34-figures.md");
const GUIDE_MAX = 3000;
const SHARED_MAX = 8000;

const fbdBlocks = (md: string) => [...md.matchAll(/```fbd\r?\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");

describe("always-sent figure prompt", () => {
	const p = fs.readFileSync(SHARED, "utf8");
	it(`is at most ${SHARED_MAX} bytes`, () => assert.ok(Buffer.byteLength(p) <= SHARED_MAX, `${Buffer.byteLength(p)} bytes`));
	it("names every kind and the figure_spec tool", () => {
		for (const d of REGISTRY) assert.match(p, new RegExp(`\\b${d.kind}\\b`), d.kind);
		assert.match(p, /figure_spec/);
	});
	it("keeps the rules every figure needs", () => {
		assert.match(p, /claimed/);
		assert.match(p, /isolate the body/i);
		assert.match(p, /"diagrams":false/);
		assert.match(p, /ask the student which way/i, "the curved-arrow rule (photo readings misread turning direction)");
		assert.match(p, /never say you (can't|cannot) draw/i);
		assert.match(p, /every diagram goes inside a fence/i);
		assert.match(p, /as shown/i);
		assert.match(p, /"kind":"beam"/);
	});
});

describe("per-kind guides", () => {
	for (const d of REGISTRY) {
		it(`${d.kind}.md: exists, at most ${GUIDE_MAX} bytes, two or more examples that draw, value names that exist`, () => {
			const file = path.join(GUIDES, `${d.kind}.md`);
			assert.ok(fs.existsSync(file), `missing ${file}`);
			const md = fs.readFileSync(file, "utf8");
			assert.ok(Buffer.byteLength(md) <= GUIDE_MAX, `${Buffer.byteLength(md)} bytes`);
			const ex = fbdBlocks(md);
			assert.ok(ex.length >= 2, `${ex.length} fbd examples`);
			for (const e of ex) {
				const r = runFbd(e);
				assert.ok(r.ok, `example does not draw: ${r.ok ? "" : r.error}\n${e}`);
				assert.equal(r.spec.kind, d.kind);
			}
			assert.match(md, /claimed/, "the guide says which names `claimed` takes");
		});
	}
});

describe("figure_spec tool", () => {
	it("returns a kind's guide", () => {
		const g = figureGuide("beam");
		assert.equal(g, fs.readFileSync(path.join(GUIDES, "beam.md"), "utf8").replaceAll("\r\n", "\n"));
	});
	it("an unknown kind gets the catalog of all kinds", () => {
		const g = figureGuide("nope");
		for (const d of REGISTRY) assert.ok(g.includes(d.summary), d.kind);
	});
	it("is a tool named figure_spec with a kind parameter", () => {
		assert.equal(figureSpecTool.name, "figure_spec");
		assert.ok(JSON.stringify(figureSpecTool.parameters).includes("kind"));
	});
	it("is registered for the prober, the teacher and practice", () => {
		const tools = fs.readFileSync(path.join(root, "src/agent/tools.ts"), "utf8");
		assert.equal((tools.match(/figure_spec: figureSpecTool/g) ?? []).length, 2, "prober and teacher registries in tools.ts");
		const practice = fs.readFileSync(path.join(root, "src/agent/tools/practice.ts"), "utf8");
		assert.match(practice, /figure_spec: figureSpecTool/);
	});
	it("the guides are not sent on every turn", () => {
		for (const kind of ["prober", "teacher", "practice"] as const) {
			const p = composeInstructions(kind);
			assert.ok(!p.includes(fs.readFileSync(path.join(GUIDES, "circuit.md"), "utf8").slice(0, 200)), `${kind} prompt contains the circuit guide`);
		}
	});
});
