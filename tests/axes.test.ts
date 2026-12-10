/**
 * fixplan-k F0.3: lib/mechanics/axes.ts, the axis maths pulled out of graph.ts so every plotted kind (control,
 * cycle, soil, channel, vibration, flight...) shares one tested version. graph.ts must use it and draw the same
 * figures as before (tests/fig-golden.test.ts).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { clipPolyline, logTicks, niceRange, scale, tickLabel, ticks } from "../lib/mechanics/axes.ts";

const close = (a: number[], b: number[]) => {
	assert.equal(a.length, b.length, `${a} vs ${b}`);
	a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-9, `${a} vs ${b}`));
};

describe("axes", () => {
	it("ticks are round values inside the range, without float noise", () => {
		close(ticks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
		close(ticks(0, 237, 6), [0, 50, 100, 150, 200]);
		close(ticks(-3, 3, 6), [-3, -2, -1, 0, 1, 2, 3]);
		for (const t of ticks(0, 0.7, 7)) assert.equal(String(t).length <= 4, true, `noisy tick ${t}`);
	});

	it("tick labels use a real minus sign and the step's decimals", () => {
		assert.equal(tickLabel(-2, 1), "−2");
		assert.equal(tickLabel(0.30000000000000004, 0.1), "0.3");
		assert.equal(tickLabel(2.5, 0.5), "2.5");
		assert.equal(tickLabel(1000, 250), "1000");
	});

	it("niceRange widens to whole steps and survives a flat range", () => {
		const r = niceRange(3, 97, 5);
		assert.ok(r.lo <= 3 && r.hi >= 97);
		assert.ok(Math.abs(r.lo / r.step - Math.round(r.lo / r.step)) < 1e-9 && Math.abs(r.hi / r.step - Math.round(r.hi / r.step)) < 1e-9);
		const flat = niceRange(5, 5, 5);
		assert.ok(flat.hi > flat.lo && flat.lo <= 5 && flat.hi >= 5);
		const zero = niceRange(0, 0, 5);
		assert.ok(zero.hi > zero.lo);
	});

	it("log ticks are the decades in range; a log axis needs positive limits", () => {
		close(logTicks(1e-3, 1e4).major, [1e-3, 1e-2, 1e-1, 1, 10, 100, 1000, 1e4]);
		assert.ok(logTicks(1, 100).minor.includes(20) && logTicks(1, 100).minor.includes(50));
		assert.throws(() => logTicks(0, 10), /positive/);
	});

	it("scale maps data to pixels, linear and log, and flips for a y axis", () => {
		const x = scale(0, 10, 100, 300);
		assert.equal(x(5), 200);
		const y = scale(0, 10, 300, 100);
		assert.equal(y(10), 100);
		const lx = scale(1, 1000, 0, 300, true);
		assert.ok(Math.abs(lx(10) - 100) < 1e-9 && Math.abs(lx(100) - 200) < 1e-9);
	});

	it("clipPolyline cuts at the box edge and breaks at NaN", () => {
		const box = { x0: 0, y0: 0, x1: 10, y1: 10 };
		const segs = clipPolyline([[0, 5], [5, 5], [5, 20], [8, 5]], box);
		assert.equal(segs.length, 2);
		close(segs[0]!.at(-1)!, [5, 10]);
		close(segs[1]![0]!, [5 + 3 * (10 / 15), 10]);
		assert.equal(clipPolyline([[0, 1], [1, NaN], [2, 1], [3, 2]], box).length, 2);
		assert.deepEqual(clipPolyline([[20, 20], [30, 30]], box), []);
	});

	it("graph.ts uses axes.ts instead of its own copies", () => {
		const src = fs.readFileSync(path.join(import.meta.dirname, "..", "lib", "mechanics", "graph.ts"), "utf8");
		assert.match(src, /from "\.\/axes\.ts"/);
		assert.doesNotMatch(src, /function splitAndClip/);
	});
});
