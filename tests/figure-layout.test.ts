/**
 * fixplan-k F0.2: figures must read on a phone. For every fixture of every kind (tests/fixtures/figures), and for
 * each slider at its min, middle and max:
 *   - no two text labels overlap (boxes estimated from the SVG the way Scene estimates them, trimmed so that
 *     labels which merely touch pass; a real overlap is more than OVERLAP_PX in both directions),
 *   - the viewBox is at most MAX_W wide, so 13 px text is still at least ~9 px at a 375 px viewport.
 * Found by eye on 2026-12-10 (beam cut-face labels, max-moment label over the curve); now a program finds them.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyControls, controlsFor, LIGHT_THEME, parseFbd, analyze } from "../lib/mechanics/index.ts";
import { loadFixtures } from "./figure-fixtures.ts";

export const MAX_W = 560;
const OVERLAP_PX = 2;
const CHAR_W = 0.56; // tighter than Scene's 0.64 (a safe bound for the viewBox); this is the drawn width

interface Box {
	text: string;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function textBoxes(svg: string): Box[] {
	const out: Box[] = [];
	const re = /<text([^>]*)>([^<]*)<\/text>/g;
	for (let m = re.exec(svg); m; m = re.exec(svg)) {
		const attrs = m[1] ?? "";
		const text = unesc(m[2] ?? "");
		if (!text.trim()) continue;
		const num = (n: string) => Number((new RegExp(`\\b${n}="(-?[\\d.]+)"`).exec(attrs) ?? [])[1]);
		const x = num("x");
		const y = num("y");
		const small = /class="[^"]*\bs\b/.test(attrs);
		const size = small ? 13 : 15;
		const w = text.length * size * CHAR_W;
		const h = size;
		const anchor = /text-anchor="(\w+)"/.exec(attrs)?.[1] ?? "start";
		const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
		out.push({ text, x0: left, y0: y - h / 2, x1: left + w, y1: y + h / 2 });
	}
	return out;
}

export function overlaps(svg: string): string[] {
	const b = textBoxes(svg);
	const out: string[] = [];
	for (let i = 0; i < b.length; i++)
		for (let j = i + 1; j < b.length; j++) {
			const p = b[i]!;
			const q = b[j]!;
			const dx = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
			const dy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
			if (dx > OVERLAP_PX && dy > OVERLAP_PX) out.push(`"${p.text}" overlaps "${q.text}"`);
		}
	return out;
}

const fixtures = loadFixtures().filter((f) => !f.fx.error);

describe("figure layout", () => {
	for (const { kind, name, fx } of fixtures) {
		it(`${kind}/${name}: labels apart, phone width, at every slider end`, () => {
			const p = parseFbd(JSON.stringify(fx.spec));
			assert.ok(p.ok, p.ok ? "" : p.error);
			const spec = p.parsed.spec;
			const states: { label: string; values: Record<string, number> }[] = [{ label: "as given", values: {} }];
			for (const c of controlsFor(spec)) {
				for (const [tag, v] of [["min", c.min], ["mid", (c.min + c.max) / 2], ["max", c.max]] as const) {
					states.push({ label: `${c.key}=${tag}`, values: { [c.key]: v } });
				}
			}
			const problems: string[] = [];
			for (const st of states) {
				let a;
				try {
					a = analyze({ spec: applyControls(spec, st.values), claimed: {} }, LIGHT_THEME, "t", false);
				} catch (e) {
					problems.push(`${st.label}: throws ${e instanceof Error ? e.message : e}`);
					continue;
				}
				if (a.figure.viewBox.w > MAX_W) problems.push(`${st.label}: ${a.figure.viewBox.w} wide (max ${MAX_W})`);
				for (const o of overlaps(a.figure.svg)) problems.push(`${st.label}: ${o}`);
			}
			assert.deepEqual(problems, []);
		});
	}
});
