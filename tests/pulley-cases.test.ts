/**
 * docs/BUILD-pulley-cases.md: the block-and-pulley cases beyond atwood / table / two-cable.
 * Hand values live in tests/fixtures/figures/pulley/*.json (run by fig-fixtures.test.ts, laid out by
 * figure-layout.test.ts). This file checks what a value table cannot: arrow directions in the SVG,
 * limits that must agree with the older cases, sliders, refusals, labels and the prompt guide.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { applyControls, controlsFor, parseFbd, runFbd, solve } from "../lib/mechanics/index.ts";
import type { Spec } from "../lib/mechanics/index.ts";
import { pulleyDef } from "../lib/mechanics/pulley.ts";
import { textBoxes } from "./figure-layout.test.ts";

const close = (a: number, b: number, tol: number, msg: string) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const parse = (o: unknown): Spec => {
	const r = parseFbd(JSON.stringify(o));
	assert.ok(r.ok, r.ok ? "" : r.error);
	return r.parsed.spec;
};
const run = (o: unknown) => {
	const r = runFbd(JSON.stringify(o));
	assert.ok(r.ok, r.ok ? "" : r.error);
	return r;
};
const vals = (o: unknown) => solve(parse(o)).values;

type Arrow = { x: number; y: number; d: [number, number] };
/** Force and reaction arrows in the SVG, as start point + unit direction (screen y points down). */
function arrows(svg: string): Arrow[] {
	return [...svg.matchAll(/<line class="(?:force|reaction)" x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)].map((m) => {
		const [x1, y1, x2, y2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
		const len = Math.hypot(x2 - x1, y2 - y1);
		return { x: x1, y: y1, d: [(x2 - x1) / len, (y2 - y1) / len] };
	});
}
/** Arrows grouped by body: starts within 45 px of the group's first arrow (friction may start on the contact face). */
function bodies(svg: string): Arrow[][] {
	const groups: Arrow[][] = [];
	for (const a of arrows(svg)) {
		const g = groups.find((gr) => Math.hypot(gr[0]!.x - a.x, gr[0]!.y - a.y) < 45);
		if (g) g.push(a);
		else groups.push([a]);
	}
	return groups;
}
const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];
const along = (g: Arrow[], u: [number, number]) => ({
	fwd: g.filter((a) => dot(a.d, u) > 0.99).length,
	back: g.filter((a) => dot(a.d, u) < -0.99).length,
});
const rad = (d: number) => (d * Math.PI) / 180;

describe("pulley case incline: a block on a slope tied over a pulley to a hanging block", () => {
	const up: [number, number] = [Math.cos(rad(30)), -Math.sin(rad(30))]; // up the slope, toward the pulley at the top right

	it("the block on the slope has W down, N away from the slope, T toward the pulley", () => {
		for (const th of [5, 30, 60, 80]) {
			const svg = run({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: th }).figure.svg;
			const u: [number, number] = [Math.cos(rad(th)), -Math.sin(rad(th))];
			const n: [number, number] = [-Math.sin(rad(th)), -Math.cos(rad(th))];
			const m1 = bodies(svg).filter((g) => g.length >= 3);
			assert.equal(m1.length, 1, `theta ${th}: exactly one body with 3+ arrows (the block on the slope)`);
			const g = m1[0]!;
			assert.ok(g.some((a) => a.d[1] > 0.99), `theta ${th}: W straight down`);
			assert.ok(g.some((a) => dot(a.d, n) > 0.99), `theta ${th}: N perpendicular to the slope, away from it`);
			assert.deepEqual(along(g, u), { fwd: 1, back: 0 }, `theta ${th}: smooth: only T along the slope, toward the pulley`);
		}
	});

	it("friction opposes the motion: down the slope when m2 falls, up the slope when m1 slides down", () => {
		const fall = bodies(run({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, mu_s: 0.15, mu_k: 0.1 }).figure.svg).find((g) => g.length >= 3)!;
		assert.deepEqual(along(fall, up), { fwd: 1, back: 1 }, "m2 goes down: T up the slope, f down the slope");
		const slide = bodies(run({ kind: "pulley", case: "incline", m1: 6, m2: 1, angle: 30, mu_s: 0.2, mu_k: 0.15 }).figure.svg).find((g) => g.length >= 3)!;
		assert.deepEqual(along(slide, up), { fwd: 2, back: 0 }, "m1 slides down: T and f both up the slope");
		const rest = bodies(run({ kind: "pulley", case: "incline", m1: 4, m2: 2.2, angle: 30, mu_s: 0.3, mu_k: 0.2 }).figure.svg).find((g) => g.length >= 3)!;
		assert.deepEqual(along(rest, up), { fwd: 1, back: 1 }, "at rest, m2 g > m1 g sin 30: friction holds it from moving up, so it acts down the slope");
	});

	it("as the angle goes to 0 it agrees with the table case; at 90 minus a hair it is nearly Atwood", () => {
		for (const [m1, m2] of [[3, 1], [4, 3], [2, 5]] as const) {
			const t = vals({ kind: "pulley", case: "table", m1, m2 });
			const i = vals({ kind: "pulley", case: "incline", m1, m2, angle: 0.001 });
			close(i.a_signed as number, t.a as number, 1e-3, `m1 ${m1} m2 ${m2}: a`);
			close(i.T as number, t.T as number, 1e-3, `m1 ${m1} m2 ${m2}: T`);
			const w = vals({ kind: "pulley", case: "atwood", m1, m2 });
			const v = vals({ kind: "pulley", case: "incline", m1, m2, angle: 89.999 });
			close(v.a_signed as number, w.a_signed as number, 1e-3, `m1 ${m1} m2 ${m2}: near-vertical a`);
		}
	});

	it("the figure says what it shows: masses, the angle, a with its value, no a at rest", () => {
		const svg = run({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30 }).figure.svg;
		for (const t of ["m₁ = 4 kg", "m₂ = 3 kg", "30°", "T = 25.2 N", "a = 1.4"]) assert.ok(svg.includes(t), `shows "${t}"`);
		assert.ok(!svg.includes("f = "), "no friction arrow on a smooth slope");
		const rest = run({ kind: "pulley", case: "incline", m1: 4, m2: 2.2, angle: 30, mu_s: 0.3, mu_k: 0.2 }).figure.svg;
		assert.ok(!/a = [\d.]+ m\/s/.test(rest), "no acceleration label at rest");
		assert.ok(rest.includes("f = 1.96 N"), "static friction labelled");
	});

	it("sliders: m1, m2, angle (5 to 80) and mu only with friction; angle is clamped to 1..89", () => {
		const smooth = parse({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30 });
		assert.deepEqual(controlsFor(smooth).map((c) => c.key), ["m1", "m2", "angle"]);
		const th = controlsFor(smooth).find((c) => c.key === "angle")!;
		assert.deepEqual([th.min, th.max, th.step, th.value], [5, 80, 1, 30]);
		const rough = parse({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, mu: 0.2 });
		assert.deepEqual(controlsFor(rough).map((c) => c.key), ["m1", "m2", "angle", "mu"]);
		assert.equal((applyControls(smooth, { angle: 120 }) as { angle: number }).angle, 89);
		assert.equal((applyControls(smooth, { angle: -5 }) as { angle: number }).angle, 1);
		const moved = solve(applyControls(smooth, { angle: 45 }));
		close(moved.values.a_signed as number, (3 * 9.81 - 4 * 9.81 * Math.sin(rad(45))) / 7, 1e-9, "the angle slider changes the answer");
	});
});

describe("no hidden arrows", () => {
	it("no two arrows lie on top of each other (same start, same direction), so friction never hides under a tension", () => {
		const specs = [
			{ kind: "pulley", case: "incline", m1: 6, m2: 1, angle: 30, mu_s: 0.2, mu_k: 0.15 },
			{ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, mu_s: 0.15, mu_k: 0.1 },
			{ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45, mu: 0.1 },
			{ kind: "pulley", case: "double-incline", m1: 5, m2: 2, alpha: 50, beta: 30, mu_s: 0.1, mu_k: 0.08 },
			{ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, mu: 0.2 },
			{ kind: "pulley", case: "two-hanging", m1: 2, m2: 1, m3: 4, mu: 0.1 },
			{ kind: "pulley", case: "movable", m1: 2, m2: 5, mu_s: 0.3, mu_k: 0.25 },
			{ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2, pulley: { mass: 2, r: 0.15 } },
		];
		for (const sp of specs) {
			const all = arrows(run(sp).figure.svg);
			for (let i = 0; i < all.length; i++)
				for (let j = i + 1; j < all.length; j++) {
					const [p, q] = [all[i]!, all[j]!];
					const same = Math.hypot(p.x - q.x, p.y - q.y) < 3 && dot(p.d, q.d) > 0.99;
					assert.ok(!same, `${JSON.stringify(sp)}: two arrows overlap at (${p.x}, ${p.y})`);
				}
		}
	});
});

describe("friction labels are readable", () => {
	it("no line crosses a friction label, and each sits by an arrow tip", () => {
		const specs = [
			{ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2 },
			{ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2, pulley: { mass: 2, r: 0.15 } },
			{ kind: "pulley", case: "incline", m1: 6, m2: 1, angle: 30, mu_s: 0.2, mu_k: 0.15 },
			{ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, mu_s: 0.15, mu_k: 0.1 },
			{ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45, mu: 0.1 },
			{ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, mu: 0.2 },
			{ kind: "pulley", case: "two-hanging", m1: 2, m2: 1, m3: 4, mu: 0.1 },
			{ kind: "pulley", case: "movable", m1: 2, m2: 5, mu_s: 0.3, mu_k: 0.25 },
		];
		for (const sp of specs) {
			const svg = run(sp).figure.svg;
			const lines = [...svg.matchAll(/<line class="(\w+)" x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)].map((m) => [m[2], m[3], m[4], m[5]].map(Number) as [number, number, number, number]);
			const tips = [...svg.matchAll(/<line class="(?:force|reaction)" x1="-?[\d.]+" y1="-?[\d.]+" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
			const labels = textBoxes(svg).filter((b) => /^f[₁₂]? = /.test(b.text));
			assert.ok(labels.length > 0, `${JSON.stringify(sp)}: has a friction label`);
			for (const b of labels) {
				const box = { x0: b.x0 + 2, y0: b.y0 + 2, x1: b.x1 - 2, y1: b.y1 - 2 };
				for (const [x1, y1, x2, y2] of lines) {
					const n = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 2));
					for (let i = 0; i <= n; i++) {
						const x = x1 + ((x2 - x1) * i) / n;
						const y = y1 + ((y2 - y1) * i) / n;
						assert.ok(!(x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1), `${JSON.stringify(sp)}: a line crosses "${b.text}"`);
					}
				}
				const dist = Math.min(...tips.map(([x, y]) => Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1))));
				assert.ok(dist < 30, `${JSON.stringify(sp)}: "${b.text}" is ${dist.toFixed(0)} px from the nearest arrow tip`);
			}
		}
	});
});

describe("pulley case double-incline: two blocks on two slopes, pulley at the top", () => {
	it("each block's T points to the apex; friction opposes each block's motion", () => {
		const check = (spec: object, m1Up: boolean, label: string) => {
			const s = spec as { alpha: number; beta: number };
			const groups = bodies(run(spec).figure.svg).filter((g) => g.length >= 3).sort((p, q) => p[0]!.x - q[0]!.x);
			assert.equal(groups.length, 2, `${label}: two blocks on slopes`);
			const [g1, g2] = groups as [Arrow[], Arrow[]];
			const u1: [number, number] = [Math.cos(rad(s.alpha)), -Math.sin(rad(s.alpha))]; // m1 toward the apex
			const u2: [number, number] = [-Math.cos(rad(s.beta)), -Math.sin(rad(s.beta))]; // m2 toward the apex
			// m1 moves up (toward the apex) when m1Up: its friction points away from the apex; m2 moves away: its friction points to the apex
			assert.deepEqual(along(g1, u1), m1Up ? { fwd: 1, back: 1 } : { fwd: 2, back: 0 }, `${label}: m1`);
			assert.deepEqual(along(g2, u2), m1Up ? { fwd: 2, back: 0 } : { fwd: 1, back: 1 }, `${label}: m2`);
		};
		check({ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45, mu_s: 0.12, mu_k: 0.1 }, true, "m2 slides down");
		check({ kind: "pulley", case: "double-incline", m1: 5, m2: 2, alpha: 50, beta: 30, mu_s: 0.1, mu_k: 0.08 }, false, "m1 slides down");
	});

	it("with beta at 90 minus a hair it agrees with the incline case", () => {
		const a = vals({ kind: "pulley", case: "double-incline", m1: 4, m2: 3, alpha: 30, beta: 89.999 });
		const b = vals({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30 });
		close(a.a_signed as number, b.a_signed as number, 1e-3, "a");
		close(a.T as number, b.T as number, 1e-3, "T");
	});

	it("at rest it warns that the split of friction between the blocks is assumed", () => {
		const s = solve(parse({ kind: "pulley", case: "double-incline", m1: 3, m2: 3, alpha: 30, beta: 40, mu_s: 0.3, mu_k: 0.25 }));
		assert.ok(s.warnings.some((w) => /friction/i.test(w) && /split|share/i.test(w)), `warns: ${s.warnings.join(" | ")}`);
	});

	it("sliders m1, m2, alpha, beta (+ mu); figure shows both angles and masses", () => {
		const sp = parse({ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45, mu: 0.1 });
		assert.deepEqual(controlsFor(sp).map((c) => c.key), ["m1", "m2", "alpha", "beta", "mu"]);
		const svg = run({ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45 }).figure.svg;
		for (const t of ["m₁ = 2 kg", "m₂ = 3 kg", "30°", "45°"]) assert.ok(svg.includes(t), `shows "${t}"`);
	});
});

describe("pulley case two-hanging: a block on a table between two hanging blocks", () => {
	it("horizontal arrows on the table block: T2 right, T3 left, friction against the motion", () => {
		const right: [number, number] = [1, 0];
		const fall = (spec: object) => bodies(run(spec).figure.svg).find((g) => g.length >= 3)!;
		assert.deepEqual(along(fall({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1 }), right), { fwd: 1, back: 1 }, "smooth");
		assert.deepEqual(along(fall({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, mu_s: 0.25, mu_k: 0.2 }), right), { fwd: 1, back: 2 }, "moves right: f left");
		assert.deepEqual(along(fall({ kind: "pulley", case: "two-hanging", m1: 2, m2: 1, m3: 4, mu: 0.1 }), right), { fwd: 2, back: 1 }, "moves left: f right");
	});

	it("with m3 almost nothing it agrees with the table case", () => {
		const a = vals({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1e-9, mu_s: 0.3, mu_k: 0.2 });
		const b = vals({ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2 });
		close(a.a_signed as number, b.a as number, 1e-6, "a");
		close(a.T2 as number, b.T as number, 1e-6, "T2 = T");
	});

	it("sliders m1, m2, m3 (+ mu); labels name both ropes", () => {
		assert.deepEqual(controlsFor(parse({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, mu: 0.2 })).map((c) => c.key), ["m1", "m2", "m3", "mu"]);
		const svg = run({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1 }).figure.svg;
		for (const t of ["m₁ = 4 kg", "m₂ = 3 kg", "m₃ = 1 kg", "T₂ = 22.1 N", "T₃ = 12.3 N"]) assert.ok(svg.includes(t), `shows "${t}"`);
	});
});

describe("pulley case movable: a table block pulling a hanging block on a movable pulley", () => {
	it("constraint a1 = 2 a2, and 2T holds m2 (independent check of the equations of motion)", () => {
		for (const sp of [{ m1: 2, m2: 3 }, { m1: 2, m2: 5, mu_s: 0.3, mu_k: 0.25 }, { m1: 1, m2: 8, mu: 0.4 }]) {
			const v = vals({ kind: "pulley", case: "movable", ...sp });
			close(v.a1 as number, 2 * (v.a2 as number), 1e-12, "a1 = 2 a2");
			close(sp.m2 * 9.81 - 2 * (v.T as number), sp.m2 * (v.a2 as number), 1e-9, "m2 g - 2T = m2 a2");
			close((v.T as number) - (v.f as number), sp.m1 * (v.a1 as number), 1e-9, "T - f = m1 a1");
		}
	});

	it("the table block has f opposing its motion; the figure labels 2T on the movable pulley", () => {
		const g = bodies(run({ kind: "pulley", case: "movable", m1: 2, m2: 5, mu_s: 0.3, mu_k: 0.25 }).figure.svg).find((gr) => gr.length >= 3)!;
		assert.deepEqual(along(g, [1, 0]), { fwd: 1, back: 1 }, "T toward the edge pulley, f away from it");
		const svg = run({ kind: "pulley", case: "movable", m1: 2, m2: 3 }).figure.svg;
		for (const t of ["m₁ = 2 kg", "m₂ = 3 kg", "2T = 21.4 N", "a₁ = 5.35", "a₂ = 2.68"]) assert.ok(svg.includes(t), `shows "${t}"`);
	});

	it("sliders m1, m2 (+ mu)", () => {
		assert.deepEqual(controlsFor(parse({ kind: "pulley", case: "movable", m1: 2, m2: 3 })).map((c) => c.key), ["m1", "m2"]);
		assert.deepEqual(controlsFor(parse({ kind: "pulley", case: "movable", m1: 2, m2: 3, mu: 0.2 })).map((c) => c.key), ["m1", "m2", "mu"]);
	});
});

describe("heavy pulley option (atwood, table, incline)", () => {
	it("solid disc of mass M is the same as I = M r^2 / 2; zero inertia gives the light-pulley answer", () => {
		const a = vals({ kind: "pulley", case: "atwood", m1: 2, m2: 3, pulley: { mass: 4, r: 0.1 } });
		const b = vals({ kind: "pulley", case: "atwood", m1: 2, m2: 3, pulley: { I: 0.02, r: 0.1 } });
		close(a.a_signed as number, b.a_signed as number, 1e-12, "mass vs I");
		const light = vals({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30 });
		const zero = vals({ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, pulley: { I: 1e-12, r: 0.1 } });
		close(zero.a_signed as number, light.a_signed as number, 1e-6, "a");
		close(zero.T1 as number, light.T as number, 1e-6, "T1 = T");
		close(zero.T2 as number, light.T as number, 1e-6, "T2 = T");
	});

	it("the torque balances: (T2 - T1) r = I alpha with alpha = a / r", () => {
		const I = 0.0225;
		const r = 0.15;
		const v = vals({ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2, pulley: { I, r } });
		close(((v.T2 as number) - (v.T1 as number)) * r, (I * (v.a as number)) / r, 1e-9, "torque");
		assert.equal(v.T, undefined, "no single T when the two rope tensions differ");
	});

	it("labels T₁ and T₂ on the figure", () => {
		const svg = run({ kind: "pulley", case: "atwood", m1: 2, m2: 3, pulley: { mass: 4, r: 0.1 } }).figure.svg;
		assert.ok(svg.includes("T₁ = 22.4 N") && svg.includes("T₂ = 25.2 N"), "T₁ and T₂ labelled");
	});
});

describe("pulley: refusals, summary, value names and the prompt guide", () => {
	it("bad specs come back as a short error naming the field", () => {
		const bad: [object, RegExp][] = [
			[{ kind: "pulley", case: "incline", m1: 4, m2: 3 }, /angle/],
			[{ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 90 }, /angle/],
			[{ kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 0 }, /angle/],
			[{ kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30 }, /beta/],
			[{ kind: "pulley", case: "two-hanging", m1: 4, m2: 3 }, /m3/],
			[{ kind: "pulley", case: "movable", m1: 2 }, /m2/],
			[{ kind: "pulley", case: "atwood", m1: 2, m2: 3, pulley: { r: 0.1 } }, /pulley/],
			[{ kind: "pulley", case: "atwood", m1: 2, m2: 3, pulley: { mass: 4 } }, /\br\b|radius/],
			[{ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, pulley: { mass: 4, r: 0.1 } }, /pulley/],
		];
		for (const [spec, re] of bad) {
			const r = runFbd(JSON.stringify(spec));
			assert.ok(!r.ok, `refused: ${JSON.stringify(spec)}`);
			assert.match(r.error, re, JSON.stringify(spec));
			assert.ok(r.error.length < 240, "short");
		}
	});

	it("cable FoS scales every mass, m3 included", () => {
		const spec = parse({ kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, cable: { d: 2 }, material: { yield: 250 } });
		const sol = solve(spec);
		const k = sol.stress!.breakingScale;
		assert.match(sol.breaking!, /m₃/);
		const s = spec as unknown as { m1: number; m2: number; m3: number };
		close(solve(applyControls(spec, { m1: s.m1 * k, m2: s.m2 * k, m3: s.m3 * k })).values.fos as number, 1, 1e-9, "FoS = 1");
	});

	it("summary and value names cover the new cases", () => {
		assert.equal(pulleyDef.summary, "pulley: Atwood, table, incline, double-incline, two-hanging, movable, heavy pulley, cables");
		for (const n of ["T", "a", "a_signed", "f", "N", "T1", "T2", "T3", "N1", "N2", "f1", "f2", "a1", "a2"]) assert.ok(pulleyDef.valueNames.includes(n), n);
		const shared = readFileSync("src/agent/prompts/shared/34-figures.md", "utf8");
		assert.ok(shared.includes(`- ${pulleyDef.summary}`), "34-figures.md lists the same summary line");
	});

	it("the pulley guide documents every case, the heavy pulley and each sign convention, with a working example per case", () => {
		const md = readFileSync("src/agent/prompts/figures/pulley.md", "utf8");
		for (const c of ["incline", "double-incline", "two-hanging", "movable"]) {
			assert.ok(md.includes(`"${c}"`), `documents case "${c}"`);
			const ex = [...md.matchAll(/```fbd\n(.+)\n```/g)].map((m) => m[1]!).find((j) => j.includes(`"case":"${c}"`));
			assert.ok(ex, `has an fbd example for "${c}"`);
			assert.ok(runFbd(ex!).ok, `the "${c}" example runs`);
		}
		assert.match(md, /"pulley":\s*\{/, "documents the heavy pulley field");
		assert.match(md, /a1 = 2 ?a2|a₁ = 2 ?a₂/, "states the movable-pulley constraint");
	});
});
