/**
 * Mechanics figures (unit `fbd`): the checks a program can fail.
 * Property tests (incline directions, beam equilibrium), closed forms
 * (PL/4, wL²/8, Atwood, torsion, FoS = 1 at the breaking load), the fit of
 * every figure inside its viewBox, no NaN, and a resvg render.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Resvg } from "@resvg/resvg-js";
import { applyControls, analyze, compareClaimed, controlsFor, parseFbd, runFbd, solve } from "../lib/mechanics/index.ts";
import type { Spec } from "../lib/mechanics/index.ts";
import { extremes, momentAt, reactions, shearAt } from "../lib/mechanics/beam.ts";
import type { BeamSpec } from "../lib/mechanics/beam.ts";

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

// ─── an independent reader of the SVG, to check the fit without the scene's own bookkeeping ───

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	what: string;
}

function readBoxes(svg: string): { vb: [number, number, number, number]; boxes: Box[] } {
	const vbm = /viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg);
	assert.ok(vbm, "svg has a viewBox");
	const vb = [Number(vbm[1]), Number(vbm[2]), Number(vbm[3]), Number(vbm[4])] as [number, number, number, number];
	const body = svg.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<defs>[\s\S]*?<\/defs>/, "");
	const boxes: Box[] = [];
	const pt = (x: number, y: number, what: string) => boxes.push({ x0: x, y0: y, x1: x, y1: y, what });
	const attr = (tag: string, k: string) => Number(new RegExp(`\\s${k}="(-?[\\d.]+)"`).exec(tag)?.[1]);
	for (const m of body.matchAll(/<line [^>]*>/g)) {
		pt(attr(m[0], "x1"), attr(m[0], "y1"), "line");
		pt(attr(m[0], "x2"), attr(m[0], "y2"), "line");
	}
	for (const m of body.matchAll(/<rect [^>]*>/g)) {
		const x = attr(m[0], "x");
		const y = attr(m[0], "y");
		pt(x, y, "rect");
		pt(x + attr(m[0], "width"), y + attr(m[0], "height"), "rect");
	}
	for (const m of body.matchAll(/<circle [^>]*>/g)) {
		const cx = attr(m[0], "cx");
		const cy = attr(m[0], "cy");
		const r = attr(m[0], "r");
		boxes.push({ x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r, what: "circle" });
	}
	for (const m of body.matchAll(/<path [^>]*d="([^"]+)"/g)) {
		for (const seg of (m[1] as string).split(/(?=[MLAZ])/)) {
			const nums = seg.slice(1).match(/-?\d+\.?\d*/g)?.map(Number) ?? [];
			if (seg[0] === "Z" || nums.length < 2) continue;
			pt(nums[nums.length - 2] as number, nums[nums.length - 1] as number, "path");
		}
	}
	for (const m of body.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)) {
		const a = m[1] as string;
		const x = attr(a, "x");
		const y = attr(a, "y");
		const size = /class="s/.test(a) ? 13 : 15;
		const w = (m[2] as string).length * size * 0.6;
		const h = size * 1.2;
		const anchor = /text-anchor="(\w+)"/.exec(a)?.[1];
		const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
		boxes.push({ x0: left, y0: y - h / 2, x1: left + w, y1: y + h / 2, what: `text "${m[2]}"` });
	}
	return { vb, boxes };
}

function assertFits(svg: string, label: string, margin = 8) {
	assert.ok(!/NaN|undefined|Infinity/.test(svg), `${label}: no NaN, undefined or Infinity in the SVG`);
	const { vb, boxes } = readBoxes(svg);
	assert.ok(boxes.length > 5, `${label}: the reader found the shapes`);
	for (const b of boxes) {
		assert.ok(
			b.x0 >= vb[0] + margin && b.y0 >= vb[1] + margin && b.x1 <= vb[0] + vb[2] - margin && b.y1 <= vb[1] + vb[3] - margin,
			`${label}: ${b.what} [${b.x0.toFixed(1)},${b.y0.toFixed(1)},${b.x1.toFixed(1)},${b.y1.toFixed(1)}] outside viewBox ${vb.join(" ")} with margin ${margin}`,
		);
	}
	// a height cap in the component handles tall figures; the figure itself stays a sane shape
	assert.ok(vb[2] / vb[3] > 0.3 && vb[2] / vb[3] < 6, `${label}: aspect ${(vb[2] / vb[3]).toFixed(2)} is reasonable`);
}

function assertRenders(svg: string, label: string) {
	const png = new Resvg(svg).render();
	assert.ok(png.width > 50 && png.height > 50, `${label}: resvg rendered a ${png.width}x${png.height} image`);
	assert.ok(png.asPng().length > 500, `${label}: png has content`);
}

// ─── fixtures: one or more per kind ───

const fixtures: Record<string, unknown> = {
	"incline friction": { kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 },
	"incline slipping with push": { kind: "incline", angle: 20, mass: 8, mu_s: 0.2, mu_k: 0.15, applied: { value: 30, dir: "up-slope" } },
	"incline horizontal push": { kind: "incline", angle: 35, weight: 120, mu_s: 0.3, applied: { value: 60, dir: "horizontal", label: "H" } },
	"incline smooth": { kind: "incline", angle: 45, mass: 2 },
	"beam two point loads": { kind: "beam", length: 6, unit: "m", loads: [{ x: 2, value: 10 }, { x: 4.5, value: 5 }] },
	"beam central load with section": { kind: "beam", length: 4, unit: "m", loads: [{ x: 2, value: 20 }], section: { type: "rect", b: 50, h: 100 }, material: { yield: 250 } },
	"beam udl": { kind: "beam", length: 8, unit: "m", loads: [{ type: "udl", w: 5 }] },
	"beam udl and moment": { kind: "beam", length: 5, unit: "m", loads: [{ type: "udl", from: 1, to: 4, w: 3 }, { type: "moment", x: 2.5, value: 6 }, { x: 4.5, value: -2 }] },
	"beam overhang": { kind: "beam", length: 6, unit: "m", a: 1, b: 5, loads: [{ x: 0, value: 4 }, { x: 6, value: 8 }] },
	"beam cantilever": { kind: "beam", length: 3, unit: "m", support: "cantilever", loads: [{ x: 3, value: 12 }, { type: "udl", w: 2 }] },
	"beam cantilever right wall": { kind: "beam", length: 3, unit: "m", support: "cantilever", fixed: "right", loads: [{ x: 0, value: 9 }] },
	"beam short": { kind: "beam", length: 0.4, unit: "m", force_unit: "N", loads: [{ x: 0.1, value: 30 }] },
	"beam long": { kind: "beam", length: 120, unit: "m", loads: [{ x: 30, value: 90 }, { x: 80, value: 50 }, { type: "udl", w: 1.5 }] },
	"beam self weight": { kind: "beam", length: 5, unit: "m", self_weight: 1.2, loads: [{ x: 2, value: 6 }] },
	"pulley atwood": { kind: "pulley", case: "atwood", m1: 2, m2: 3, cable: { d: 3 }, material: { ultimate: 400 } },
	"pulley atwood equal": { kind: "pulley", case: "atwood", m1: 4, m2: 4 },
	"pulley table slipping": { kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2 },
	"pulley table static": { kind: "pulley", case: "table", m1: 10, m2: 2, mu_s: 0.4, mu_k: 0.3 },
	"pulley table smooth": { kind: "pulley", case: "table", m1: 3, m2: 1 },
	"pulley two cables": { kind: "pulley", case: "two-cable", mass: 10, alpha: 30, beta: 50, cable: { d: 4 }, material: { yield: 300 } },
	"pulley two cables steep": { kind: "pulley", case: "two-cable", mass: 10, alpha: 85, beta: 10 },
	"pulley incline friction": { kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, mu_s: 0.15, mu_k: 0.1, cable: { d: 2 }, material: { yield: 250 } },
	"pulley incline steep": { kind: "pulley", case: "incline", m1: 6, m2: 1, angle: 75 },
	"pulley double incline": { kind: "pulley", case: "double-incline", m1: 2, m2: 3, alpha: 30, beta: 45, mu: 0.1 },
	"pulley two hanging": { kind: "pulley", case: "two-hanging", m1: 4, m2: 3, m3: 1, mu: 0.2 },
	"pulley movable": { kind: "pulley", case: "movable", m1: 2, m2: 5, mu_s: 0.3, mu_k: 0.25 },
	"pulley heavy incline": { kind: "pulley", case: "incline", m1: 4, m2: 3, angle: 30, pulley: { mass: 2, r: 0.1 } },
	"shaft solid": { kind: "shaft", length: 1.5, unit: "m", d: 50, T: 1200, G: 80, material: { yield: 150 } },
	"shaft hollow three torques": { kind: "shaft", length: 2, unit: "m", d: 60, d_i: 40, G: 80, torques: [{ x: 0.5, T: 800 }, { x: 1.2, T: -300 }, { x: 2, T: 500 }] },
	"joint": { kind: "joint", loads: [{ label: "P", value: 10, angle: -90 }], members: [{ label: "AB", angle: 45 }, { label: "AC", angle: 135 }] },
	"joint compression": { kind: "joint", loads: [{ label: "P", value: 12, angle: -90 }], members: [{ label: "BD", angle: -90 }, { label: "BC", angle: 0 }] },
	"joint with known member": { kind: "joint", loads: [{ label: "P", value: 6, angle: 0 }], members: [{ label: "AB", angle: 180, force: 4 }, { label: "AC", angle: 60 }, { label: "AD", angle: -60 }] },
};

describe("fbd: incline", () => {
	it("every theta from 1 to 89: W down, N perpendicular to the slope and away from it, F parallel, angle(W, -n) = theta", () => {
		for (let th = 1; th <= 89; th++) {
			const r = run({ kind: "incline", angle: th, mass: 5, mu_s: 0.4, mu_k: 0.3 });
			const arrows = [...r.figure.svg.matchAll(/<line class="(force|reaction)" x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)].map((m) => {
				const dx = Number(m[4]) - Number(m[2]);
				const dy = Number(m[5]) - Number(m[3]);
				const len = Math.hypot(dx, dy);
				return { cls: m[1], d: [dx / len, dy / len] as [number, number], len };
			});
			assert.equal(arrows.length, 3, `theta ${th}: W, N and F are drawn`);
			const [W, N, F] = arrows as [(typeof arrows)[0], (typeof arrows)[0], (typeof arrows)[0]];
			const t = (th * Math.PI) / 180;
			const u: [number, number] = [Math.cos(t), -Math.sin(t)];
			const n: [number, number] = [-Math.sin(t), -Math.cos(t)];
			const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];
			close(W.d[0], 0, 0.01, `theta ${th}: W vertical`);
			assert.ok(W.d[1] > 0.99, `theta ${th}: W points down the screen`);
			close(dot(N.d, u), 0, 0.01, `theta ${th}: N perpendicular to the slope`);
			assert.ok(dot(N.d, n) > 0.99 && N.d[1] < 0, `theta ${th}: N points away from the surface`);
			close(dot(F.d, n), 0, 0.01, `theta ${th}: F parallel to the slope`);
			assert.ok(dot(F.d, u) > 0.99, `theta ${th}: at rest the friction acts up the slope`);
			const ang = (Math.acos(Math.max(-1, Math.min(1, dot(W.d, [-N.d[0], -N.d[1]])))) * 180) / Math.PI;
			close(ang, th, 0.3, `theta ${th}: angle between W and -n`);
			// solver: N = W cos(theta), friction needed = W sin(theta) while it stays put
			close(r.solution.values.N as number, 5 * 9.81 * Math.cos(t), 1e-9, `theta ${th}: N`);
		}
	});

	it("solves hand values: 30 degrees, 5 kg, mu 0.4: needs 24.5 N of friction, has 17.0 N, so it slips down", () => {
		const s = solve(parse({ kind: "incline", angle: 30, mass: 5, mu_s: 0.4, mu_k: 0.3 }));
		close(s.values.W as number, 49.05, 1e-9, "W");
		close(s.values.N as number, 49.05 * Math.cos(Math.PI / 6), 1e-9, "N");
		close(s.values.Fmax as number, 0.4 * 49.05 * Math.cos(Math.PI / 6), 1e-9, "Fmax");
		// needs W sin 30 = 24.525 N, has 16.99 N: slips, kinetic friction 0.3 N
		close(s.values.F as number, 0.3 * 49.05 * Math.cos(Math.PI / 6), 1e-9, "kinetic F");
		close(s.values.a as number, (24.525 - 0.3 * 49.05 * Math.cos(Math.PI / 6)) / 5, 1e-9, "a");
		assert.match(s.lines.join(" "), /slips down/);
		const rest = solve(parse({ kind: "incline", angle: 20, mass: 5, mu_s: 0.5 }));
		close(rest.values.F as number, 49.05 * Math.sin(Math.PI / 9), 1e-9, "static friction equals W sin theta");
		close(rest.values.a as number, 0, 0, "no acceleration");
		const smooth = solve(parse({ kind: "incline", angle: 30, mass: 2 }));
		close(smooth.values.a as number, 9.81 * 0.5, 1e-9, "g sin theta on a smooth slope");
	});

	it("friction opposes the likely motion: a big push up-slope sends friction down-slope", () => {
		const r = run({ kind: "incline", angle: 30, mass: 5, mu_s: 0.2, mu_k: 0.1, applied: { value: 80, dir: "up-slope" } });
		const arrows = [...r.figure.svg.matchAll(/<line class="reaction" x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)];
		const F = arrows[1] as RegExpMatchArray; // N then F
		const dx = Number(F[3]) - Number(F[1]);
		const dy = Number(F[4]) - Number(F[2]);
		assert.ok(dx < 0 && dy > 0, "friction points down the slope (left and down on the screen)");
	});
});

const rnd = (() => {
	let s = 12345;
	return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
})();

describe("fbd: beam", () => {
	it("200 random load sets: sum Fy = 0 and sum M = 0 within 1e-9, M = 0 at both supports", () => {
		for (let i = 0; i < 200; i++) {
			const L = 1 + rnd() * 20;
			const cant = i % 4 === 0;
			const loads: Record<string, unknown>[] = [];
			const n = 1 + Math.floor(rnd() * 4);
			for (let k = 0; k < n; k++) {
				const t = rnd();
				if (t < 0.5) loads.push({ type: "point", x: rnd() * L, value: (rnd() - 0.3) * 40 });
				else if (t < 0.8) {
					const from = rnd() * L * 0.8;
					loads.push({ type: "udl", from, to: from + 0.1 * L + rnd() * (L - from - 0.1 * L) * 0.9 + 0.01, w: (rnd() - 0.3) * 10 });
				} else loads.push({ type: "moment", x: 0.05 * L + rnd() * 0.9 * L, value: (rnd() - 0.5) * 30 });
			}
			const spec = parse({ kind: "beam", length: L, unit: "m", support: cant ? "cantilever" : "simple", loads }) as BeamSpec;
			const r = reactions(spec);
			let fy = r.ups.reduce((a, u) => a + u.f, 0);
			let m = r.ups.reduce((a, u) => a + u.f * u.x, 0) + r.MR; // about x = 0, counter-clockwise positive
			for (const l of spec.loads) {
				if (l.type === "point") {
					fy -= l.value;
					m -= l.value * l.x;
				} else if (l.type === "udl") {
					fy -= l.w * (l.to - l.from);
					m -= l.w * (l.to - l.from) * ((l.from + l.to) / 2);
				} else m += l.value;
			}
			close(fy, 0, 1e-9, `case ${i}: sum Fy`);
			close(m, 0, 1e-9, `case ${i}: sum M`);
			if (!cant) {
				close(momentAt(spec, 0, "-"), 0, 1e-9, `case ${i}: M at A`);
				close(momentAt(spec, L, "+"), 0, 1e-9, `case ${i}: M at B`);
				close(shearAt(spec, L, "+"), 0, 1e-9, `case ${i}: V closes at the end`);
			} else {
				close(momentAt(spec, L, "+"), 0, 1e-9, `case ${i}: cantilever M closes`);
			}
		}
	});

	it("closed forms: central load PL/4, udl wL²/8, cantilever end load PL", () => {
		const P = 13;
		const L = 7;
		const c = parse({ kind: "beam", length: L, unit: "m", loads: [{ x: L / 2, value: P }] }) as BeamSpec;
		close(extremes(c).M.value, (P * L) / 4, 1e-12, "PL/4");
		close(extremes(c).M.x, L / 2, 1e-12, "at mid-span");
		const w = 3.5;
		const u = parse({ kind: "beam", length: L, unit: "m", loads: [{ type: "udl", w }] }) as BeamSpec;
		close(extremes(u).M.value, (w * L * L) / 8, 1e-12, "wL²/8");
		close(extremes(u).M.x, L / 2, 1e-12, "at mid-span");
		const k = parse({ kind: "beam", length: L, unit: "m", support: "cantilever", loads: [{ x: L, value: P }] }) as BeamSpec;
		close(Math.abs(extremes(k).M.value), P * L, 1e-12, "PL at the wall");
		close(extremes(k).M.x, 0, 1e-12, "at the wall");
		const sol = solve(k);
		close(sol.values.Ay as number, P, 1e-12, "wall reaction");
		close(sol.values.MA as number, P * L, 1e-12, "wall moment");
		const prototype = solve(parse(fixtures["beam two point loads"])); // from the prototype check
		close(prototype.values.By as number, 42.5 / 6, 1e-12, "By");
		close(prototype.values.Ay as number, 15 - 42.5 / 6, 1e-12, "Ay");
	});

	it("shows max |M| and where it occurs; FoS = 1 at the breaking load", () => {
		const o = fixtures["beam central load with section"];
		const r = run(o);
		assert.match(r.figure.svg, /max \|M\| = 20 kN·m at x = 2 m/);
		// sigma = M c / I = 20e6 N·mm * 50 / (50*100^3/12) = 240 MPa
		close(r.solution.values.sigma as number, 240, 1e-9, "sigma");
		close(r.solution.values.fos as number, 250 / 240, 1e-9, "FoS");
		const spec = parse(o);
		const scaled = applyControls(spec, { scale: r.solution.stress!.breakingScale });
		close(solve(scaled).values.fos as number, 1, 1e-9, "FoS = 1 at the breaking load");
		assert.match(r.solution.breaking ?? "", /FoS = 1 when every load is x1\.04.*P = 20\.8 kN/);
	});
});

describe("fbd: pulley, shaft, joint", () => {
	it("Atwood: T = 2 m1 m2 g / (m1 + m2), a = (m2 - m1) g / (m1 + m2)", () => {
		const s = solve(parse({ kind: "pulley", case: "atwood", m1: 2, m2: 3 }));
		close(s.values.T as number, (2 * 2 * 3 * 9.81) / 5, 1e-12, "T");
		close(s.values.T as number, 23.544, 1e-9, "T hand value");
		close(s.values.a as number, 1.962, 1e-9, "a hand value");
	});

	it("table: smooth, static and sliding cases against hand values", () => {
		const smooth = solve(parse({ kind: "pulley", case: "table", m1: 3, m2: 1 }));
		close(smooth.values.a as number, 9.81 / 4, 1e-12, "a = m2 g / (m1 + m2)");
		close(smooth.values.T as number, 3 * 9.81 / 4, 1e-12, "T = m1 m2 g / (m1 + m2)");
		const still = solve(parse({ kind: "pulley", case: "table", m1: 10, m2: 2, mu_s: 0.4, mu_k: 0.3 }));
		close(still.values.a as number, 0, 0, "static: no acceleration");
		close(still.values.T as number, 2 * 9.81, 1e-12, "static: T = m2 g");
		close(still.values.f as number, 2 * 9.81, 1e-12, "static: friction = T");
		const slide = solve(parse({ kind: "pulley", case: "table", m1: 4, m2: 3, mu_s: 0.3, mu_k: 0.2 }));
		close(slide.values.a as number, (3 * 9.81 - 0.2 * 4 * 9.81) / 7, 1e-12, "sliding a");
		close(slide.values.T as number, 3 * (9.81 - (3 * 9.81 - 0.2 * 4 * 9.81) / 7), 1e-12, "sliding T");
	});

	it("two cables: symmetric 45 degrees gives T = W / (2 sin 45); both components balance", () => {
		const s = solve(parse({ kind: "pulley", case: "two-cable", mass: 10, alpha: 45, beta: 45 }));
		close(s.values.T1 as number, 98.1 / (2 * Math.sin(Math.PI / 4)), 1e-9, "T1");
		const u = solve(parse({ kind: "pulley", case: "two-cable", mass: 10, alpha: 30, beta: 50 }));
		const a = (30 * Math.PI) / 180;
		const b = (50 * Math.PI) / 180;
		close((u.values.T1 as number) * Math.cos(a) - (u.values.T2 as number) * Math.cos(b), 0, 1e-9, "horizontal balance");
		close((u.values.T1 as number) * Math.sin(a) + (u.values.T2 as number) * Math.sin(b), 98.1, 1e-9, "vertical balance");
	});

	it("cable FoS = 1 when every mass is scaled by the breaking factor", () => {
		for (const key of ["pulley atwood", "pulley two cables"]) {
			const spec = parse(fixtures[key]);
			const sol = solve(spec);
			const k = sol.stress!.breakingScale;
			const scaled =
				spec.kind === "pulley" && spec.case === "two-cable"
					? applyControls(spec, { mass: spec.mass * k })
					: applyControls(spec, { m1: (spec as { m1: number }).m1 * k, m2: (spec as { m2: number }).m2 * k });
			close(solve(scaled).values.fos as number, 1, 1e-9, `${key}: FoS = 1`);
		}
	});

	it("torsion: J, tau = Tr/J and theta = TL/(GJ) against hand values; FoS = 1 at the breaking torque", () => {
		const o = fixtures["shaft solid"];
		const s = solve(parse(o));
		const J = (Math.PI * 50 ** 4) / 32; // 613592.3 mm4
		close(s.values.J as number, J, 1e-6, "J");
		close(s.values.J as number, 613592.3, 0.1, "J hand value");
		close(s.values.tau as number, (1.2e6 * 25) / J, 1e-9, "tau");
		close(s.values.tau as number, 48.892, 0.001, "tau hand value");
		close(s.values.phi as number, (1.2e6 * 1500) / (80000 * J), 1e-12, "twist");
		close(s.values.phi_deg as number, 2.1011, 0.001, "twist in degrees");
		const k = s.stress!.breakingScale;
		close(solve(applyControls(parse(o), { scale: k })).values.fos as number, 1, 1e-9, "FoS = 1");
		const hollow = solve(parse({ kind: "shaft", length: 1, unit: "m", d: 60, d_i: 40, T: 2, torque_unit: "kN·m" }));
		close(hollow.values.J as number, (Math.PI * (60 ** 4 - 40 ** 4)) / 32, 1e-6, "hollow J");
		close(hollow.values.tau as number, (2e6 * 30) / ((Math.PI * (60 ** 4 - 40 ** 4)) / 32), 1e-9, "hollow tau");
	});

	it("joints: tension, compression and zero-force members, equilibrium holds", () => {
		const j = solve(parse(fixtures["joint"]));
		close(j.values.AB as number, 10 / (2 * Math.sin(Math.PI / 4)), 1e-9, "AB");
		assert.match(j.lines[0] as string, /AB = 7\.07 kN \(tension\)/);
		const c = solve(parse(fixtures["joint compression"]));
		close(c.values.BD as number, -12, 1e-9, "BD compression");
		close(c.values.BC as number, 0, 1e-9, "BC zero");
		assert.match(c.lines[0] as string, /BD = 12 kN \(compression\).*BC = 0 kN \(zero-force member\)/);
		const k = solve(parse(fixtures["joint with known member"]));
		const spec = parse(fixtures["joint with known member"]);
		if (spec.kind !== "joint") throw new Error("joint");
		let sx = 6;
		let sy = 0;
		for (const m of spec.members) {
			sx += (k.values[m.label] as number) * Math.cos((m.angle * Math.PI) / 180);
			sy += (k.values[m.label] as number) * Math.sin((m.angle * Math.PI) / 180);
		}
		close(sx, 0, 1e-9, "sum Fx");
		close(sy, 0, 1e-9, "sum Fy");
	});
});

describe("fbd: fit and render", () => {
	for (const [name, spec] of Object.entries(fixtures)) {
		it(`${name}: everything inside the viewBox with a margin of 8, no NaN, resvg renders`, () => {
			const r = run(spec);
			assertFits(r.figure.svg, name);
			assertRenders(r.figure.svg, name);
			assert.ok(r.solution.lines.length > 0, "has a Crux check line");
		});
	}

	it("incline: every theta from 1 to 89 fits, and the figure never grows taller than it is wide", () => {
		for (let th = 1; th <= 89; th++) {
			for (const extra of [{}, { applied: { value: 25, dir: "up-slope" } }, { applied: { value: 25, dir: "horizontal" } }]) {
				const r = run({ kind: "incline", angle: th, mass: 5, mu_s: 0.4, mu_k: 0.3, ...extra });
				assertFits(r.figure.svg, `theta ${th}`);
				assert.ok(r.figure.viewBox.h < 560, `theta ${th}: height ${r.figure.viewBox.h} stays bounded`);
			}
		}
		assertRenders(run({ kind: "incline", angle: 89, mass: 5, mu_s: 0.4 }).figure.svg, "89 degrees");
		assertRenders(run({ kind: "incline", angle: 1, mass: 5, mu_s: 0.4 }).figure.svg, "1 degree");
	});

	it("every slider, at its minimum, middle and maximum, still fits and solves", () => {
		for (const [name, o] of Object.entries(fixtures)) {
			const spec = parse(o);
			for (const c of controlsFor(spec)) {
				for (const v of [c.min, (c.min + c.max) / 2, c.max]) {
					let moved: Spec;
					try {
						moved = applyControls(spec, { [c.key]: v });
						const a = analyze({ spec: moved, claimed: {} });
						assertFits(a.figure.svg, `${name}, ${c.key} = ${v}`);
					} catch (e) {
						// the only legal failure: a joint slider that lines two unknown members up
						if (name.startsWith("joint") && /one line/.test(String(e))) continue;
						throw e;
					}
				}
			}
		}
	});

	it("many figures in one page use distinct marker ids", () => {
		const a = run(fixtures["incline friction"]).figure.svg;
		const b = run(fixtures["beam udl"]).figure.svg;
		const ids = (s: string) => [...s.matchAll(/<marker id="(\w+)"/g)].map((m) => m[1]);
		assert.equal(ids(a).filter((i) => ids(b).includes(i)).length, 0);
		assert.ok(!a.includes("auto-start-reverse"), "no auto-start-reverse (resvg ignores it)");
	});
});

describe("fbd: bad specs and claims", () => {
	it("bad specs come back as a short error, never a throw", () => {
		const bad: unknown[] = [
			"not json",
			"[]",
			{ kind: "rocket" },
			{ kind: "incline", angle: 120, mass: 5 },
			{ kind: "incline", angle: 30 },
			{ kind: "incline", angle: "steep", mass: 5 },
			{ kind: "beam", length: 5, loads: [] },
			{ kind: "beam", length: 5, loads: [{ x: 9, value: 1 }] },
			{ kind: "beam", length: -1, loads: [{ x: 1, value: 1 }] },
			{ kind: "pulley", case: "cart", m1: 1, m2: 1 },
			{ kind: "pulley", case: "atwood", m1: 0, m2: 1 },
			{ kind: "shaft", length: 1, d: 50 },
			{ kind: "joint", members: [{ label: "A", angle: 0 }, { label: "B", angle: 180 }] },
			{ kind: "joint", members: [{ label: "A", angle: 0 }, { label: "B", angle: 90 }, { label: "C", angle: 45 }] },
		];
		for (const b of bad) {
			const r = runFbd(typeof b === "string" ? b : JSON.stringify(b));
			assert.equal(r.ok, false, JSON.stringify(b));
			if (!r.ok) {
				assert.ok(r.error.length > 5 && r.error.length < 300, `short message: ${r.error}`);
				assert.ok(!/undefined|NaN|\[object/.test(r.error), r.error);
			}
		}
		assert.equal(runFbd("").ok, false);
	});

	it("a claimed number that disagrees with the solver is reported, a matching one is not", () => {
		const good = parseFbd(JSON.stringify({ kind: "incline", angle: 30, mass: 5, mu_s: 0.4, claimed: { N: 42.5, W: 49.1 } }));
		assert.ok(good.ok);
		if (!good.ok) return;
		assert.deepEqual(compareClaimed(good.parsed.claimed, solve(good.parsed.spec)), []);
		const bad = parseFbd(JSON.stringify({ kind: "incline", angle: 30, mass: 5, mu_s: 0.4, claimed: { N: 49.05, W: 49.1 } }));
		assert.ok(bad.ok);
		if (!bad.ok) return;
		const mm = compareClaimed(bad.parsed.claimed, solve(bad.parsed.spec));
		assert.equal(mm.length, 1);
		assert.equal(mm[0]?.key, "N");
		close(mm[0]!.solved, 42.48, 0.01, "solved N");
		const r = run({ kind: "beam", length: 6, unit: "m", loads: [{ x: 2, value: 10 }], claimed: { Ay: 9.99 } });
		assert.equal(r.mismatches.length, 1);
	});
});

// ─── incline labels never sit on a line, an arc, the block or each other ───

type Pt = [number, number];

function drawnSegments(svg: string): Pt[][] {
	const body = svg.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<defs>[\s\S]*?<\/defs>/, "");
	const out: Pt[][] = [];
	const attr = (tag: string, k: string) => Number(new RegExp(`\s${k}="(-?[\d.]+)"`).exec(tag)?.[1]);
	for (const m of body.matchAll(/<line [^>]*>/g)) out.push([[attr(m[0], "x1"), attr(m[0], "y1")], [attr(m[0], "x2"), attr(m[0], "y2")]]);
	for (const m of body.matchAll(/<path [^>]*d="([^"]+)"/g)) {
		const d = m[1] as string;
		const arc = /^M(-?[\d.]+),(-?[\d.]+) A([\d.]+),([\d.]+) 0 (\d) (\d) (-?[\d.]+),(-?[\d.]+)$/.exec(d);
		if (arc) {
			const [x0, y0, r, large, sweep, x1, y1] = [Number(arc[1]), Number(arc[2]), Number(arc[3]), Number(arc[5]), Number(arc[6]), Number(arc[7]), Number(arc[8])];
			const mx = (x0 + x1) / 2;
			const my = (y0 + y1) / 2;
			const dd = Math.hypot(x1 - x0, y1 - y0);
			const h = Math.sqrt(Math.max(r * r - (dd / 2) ** 2, 0));
			for (const sgn of [1, -1]) {
				const c: Pt = [mx + (sgn * h * (y1 - y0)) / dd, my - (sgn * h * (x1 - x0)) / dd];
				let delta = Math.atan2(y1 - c[1], x1 - c[0]) - Math.atan2(y0 - c[1], x0 - c[0]);
				if (sweep === 1) while (delta <= 0) delta += 2 * Math.PI;
				else while (delta >= 0) delta -= 2 * Math.PI;
				if (Math.abs(delta) > Math.PI === (large === 1)) {
					const a0 = Math.atan2(y0 - c[1], x0 - c[0]);
					const pts: Pt[] = [];
					for (let i = 0; i <= 24; i++) pts.push([c[0] + r * Math.cos(a0 + (delta * i) / 24), c[1] + r * Math.sin(a0 + (delta * i) / 24)]);
					out.push(pts);
					break;
				}
			}
		} else {
			const pts = (d.match(/-?\d+\.?\d*,-?\d+\.?\d*/g) ?? []).map((p) => p.split(",").map(Number) as Pt);
			if (/Z$/.test(d)) pts.push(pts[0] as Pt);
			out.push(pts);
		}
	}
	return out;
}

function assertLabelsClear(svg: string, label: string) {
	const { boxes } = readBoxes(svg);
	const labels = boxes.filter((b) => b.what.startsWith("text")).map((b) => ({ ...b, x0: b.x0 + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: b.y1 - 1 }));
	assert.ok(labels.length >= 6, `${label}: found the labels`);
	for (let i = 0; i < labels.length; i++) {
		for (let j = i + 1; j < labels.length; j++) {
			const a = labels[i]!;
			const b = labels[j]!;
			assert.ok(!(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0), `${label}: ${a.what} overlaps ${b.what}`);
		}
	}
	for (const poly of drawnSegments(svg)) {
		for (let k = 0; k < poly.length - 1; k++) {
			const [p, q] = [poly[k] as Pt, poly[k + 1] as Pt];
			const n = Math.max(2, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 2));
			for (let i = 0; i <= n; i++) {
				const x = p[0] + ((q[0] - p[0]) * i) / n;
				const y = p[1] + ((q[1] - p[1]) * i) / n;
				for (const b of labels) assert.ok(!(x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1), `${label}: a line or arc passes through ${b.what} at (${x.toFixed(0)},${y.toFixed(0)})`);
			}
		}
	}
}

describe("fbd: incline labels", () => {
	it("theta 1 to 89, with and without mu and an applied force: no label meets another label, the block, or any line or arc", () => {
		const extras: Record<string, unknown>[] = [
			{},
			{ mu_s: 0.4, mu_k: 0.3 },
			{ mu_s: 0.4, mu_k: 0.3, applied: { value: 25, dir: "up-slope" } },
			{ mu_s: 0.2, applied: { value: 25, dir: "horizontal" } },
			{ mu_s: 0.4, applied: { value: 10, dir: "down-slope" } },
		];
		for (let th = 1; th <= 89; th++) {
			extras.forEach((e, i) => {
				const r = run({ kind: "incline", angle: th, mass: 5, ...e });
				assertLabelsClear(r.figure.svg, `theta ${th}, variant ${i}`);
				assertFits(r.figure.svg, `theta ${th}, variant ${i}`);
			});
		}
	});
});
