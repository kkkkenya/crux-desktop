/** Engineering figure audit 2026-12-22. Every expected number here is worked by hand, not read off the solver. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runFbd } from "../lib/mechanics/index.ts";

const run = (spec: unknown) => runFbd(JSON.stringify(spec));
function ok(spec: unknown) {
	const r = run(spec);
	assert.ok(r.ok, r.ok ? "" : r.error);
	return r;
}
function refused(spec: unknown, why: RegExp) {
	const r = run(spec);
	assert.equal(r.ok, false, `should be refused: ${JSON.stringify(spec)}`);
	if (!r.ok) assert.match(r.error, why);
}
const near = (got: number | undefined, want: number, tol = 1e-3) => assert.ok(got !== undefined && Math.abs(got - want) <= tol, `${got} != ${want}`);
const count = (s: string, part: string) => s.split(part).length - 1;

describe("H1 incline: an applied label never overwrites a solved value", () => {
	const block = { kind: "incline", angle: 30, mass: 10, applied: { value: 100, dir: "up-slope", label: "F" } };
	it("smooth slope, applied force named F: friction stays 0 and one F arrow", () => {
		const r = ok(block);
		assert.equal(r.solution.values.F, 0);
		near(r.solution.values.a, (100 - 10 * 9.81 * 0.5) / 10);
		assert.equal(count(r.figure.svg, "F = 100 N"), 1);
	});
	it("rough slope, applied F: friction is drawn as F_f", () => {
		// N = 98.1 cos30 = 84.957, friction needed 100 - 49.05 = 50.95 < 0.8 N
		const r = ok({ ...block, mu_s: 0.8 });
		near(r.solution.values.F, 50.95, 0.01);
		assert.equal(count(r.figure.svg, "F = 100 N"), 1);
		assert.match(r.figure.svg, /F_f = 51 N/);
	});
	it("a label that names another solved value is refused", () => {
		for (const label of ["N", "W", "a", "m", "D", "Fmax", "a_up"]) refused({ ...block, applied: { value: 100, label } }, /label/);
	});
});

describe("H2/L4 mohr: the words, the element and the numbers use one shear convention", () => {
	/** The shear arrow on the right-hand (+x) face: screen y grows downward. */
	const rightShear = (svg: string) => {
		const found = [...svg.matchAll(/<line class="force" x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)]
			.map((m) => m.slice(1).map(Number) as [number, number, number, number])
			.filter(([x1, , x2]) => x1 === x2)
			.sort((a, b) => b[0] - a[0])[0];
		assert.ok(found, "a shear arrow");
		return found[3] < found[1] ? "up" : "down";
	};
	it("tension positive, txy > 0: +y on the +x face, and no 'clockwise' claim", () => {
		// sn(45 deg) = 0 + 0 + 50 sin90 = +50: standard tensor txy
		const r = ok({ kind: "mohr", sx: 0, sy: 0, txy: 50, theta: 45 });
		near(r.solution.values.sn, 50);
		const sign = r.solution.lines.find((l) => l.startsWith("Sign:"))!;
		assert.doesNotMatch(sign, /clockwise/);
		assert.match(sign, /\+y on the \+x face/);
		assert.equal(rightShear(r.figure.svg), "up");
	});
	it("compression positive flips every component, so txy > 0 acts -y on the +x face", () => {
		const r = ok({ kind: "mohr", sx: 0, sy: 0, txy: 50, convention: "compression_positive" });
		assert.match(r.solution.lines.join("\n"), /-y on the \+x face/);
		assert.equal(rightShear(r.figure.svg), "down");
	});
	it("a soil envelope is refused with tension positive (the strength formula assumes compression positive)", () => {
		refused({ kind: "mohr", envelope: { c: 10, phi: 30 }, sx: -200, sy: -100, convention: "tension_positive" }, /compression_positive/);
	});
	it("tmax is labelled in-plane (s1 = 100, s2 = 40: in-plane 30, absolute 50)", () => {
		assert.match(ok({ kind: "mohr", s1: 100, s3: 40 }).solution.lines.join("\n"), /in-plane τmax = 30/);
	});
});

describe("H3 frame: a member I or E cannot silently replace the frame's EI", () => {
	const beam = {
		kind: "frame", nodes: { A: [0, 0], B: [6, 0], C: [12, 0] }, supports: { A: "fixed", B: "roller", C: "fixed" },
		loads: [{ member: "AB", type: "udl", w: 10 }],
	};
	const members = (bc: object, ab: object = {}) => [{ from: "A", to: "B", ...ab }, { from: "B", to: "C", ...bc }];
	it("global EI with a member I or E alone is refused", () => {
		refused({ ...beam, EI: 10000, members: members({ I: 2 }) }, /BC.*EI/);
		refused({ ...beam, EI: 10000, members: members({ E: 200 }) }, /BC.*EI/);
	});
	it("a member EI that doubles BC gives M_B = -20 (equal EI gives -15)", () => {
		// slope deflection: -30 + (4 + 8) EI theta / 6 = 0, M_BA = -30 + (4/6)(15) = -20
		near(ok({ ...beam, EI: 10000, members: members({}) }).solution.values.M_B, -15);
		near(ok({ ...beam, EI: 10000, members: members({ EI: 20000 }) }).solution.values.M_B, -20);
	});
	it("E without I, or physical EI on only some members, is refused", () => {
		refused({ ...beam, E: 200, members: members({}) }, /"I"/);
		refused({ ...beam, E: 200, members: members({ I: 2e-4 }) }, /"I"/);
		refused({ ...beam, members: members({ EI: 2 }) }, /AB/);
		refused({ ...beam, members: members({ E: 200, I: 1e-4 }) }, /AB/);
	});
	it("relative I ratios without E still work", () => {
		near(ok({ ...beam, members: members({ I: 2 }) }).solution.values.M_B, -20);
	});
});

describe("H4 netlist: mesh currents and source sums", () => {
	// (2+4) I1 - 4 I2 = 10 and -4 I1 + (4+2) I2 = -5, so I1 = 2 A, I2 = 0.5 A
	const elements = [
		{ id: "V1", type: "V", n: ["1", "0"], value: 10 }, { id: "R1", type: "R", n: ["1", "2"], value: 2 },
		{ id: "R2", type: "R", n: ["2", "0"], value: 4 }, { id: "R3", type: "R", n: ["2", "3"], value: 2 },
		{ id: "V2", type: "V", n: ["3", "0"], value: 5 },
	];
	const lines = (meshes: object[], extra: object = {}) =>
		ok({ kind: "netlist", method: "mesh", elements, meshes, ...extra }).solution.lines.join("\n").replace(/−/g, "-");
	const m1 = { id: "M1", elements: ["V1", "R1", "R2"] };
	const m2 = { id: "M2", elements: ["R2", "R3", "V2"] };
	it("two loops, each in its listed direction", () => {
		const out = lines([m1, m2]);
		assert.match(out, /M1 .*ΣV=10 V, I≈2 A/);
		assert.match(out, /M2 .*ΣV=-5 V, I≈(500 mA|0\.5 A)/);
	});
	it("starting the list elsewhere does not change the answer", () => {
		assert.match(lines([{ id: "M1", elements: ["R2", "V1", "R1"] }, m2]), /M1 .*ΣV=10 V, I≈2 A/);
	});
	it("when the listed meshes cannot fix a current, none is printed", () => {
		// only mesh 1 listed: R2 looks private but carries 1.5 A, R1 carries 2 A
		assert.doesNotMatch(lines([m1]), /I≈/);
		assert.doesNotMatch(lines([{ id: "M1", elements: ["V1", "R2", "R1", "R3"] }]), /I≈/);
	});
	it("AC mesh lines carry no real-part current or phase-blind source sum", () => {
		assert.doesNotMatch(lines([m1, m2], { ac: { f: 50 } }), /I≈|ΣV/);
	});
});

describe("H5 graph flywheel: crank angle in degrees or radians", () => {
	// T = 200 + 80 sin 2θ: dE = ∫0..π/2 80 sin2θ = 80 J; I = 80 / ((10π)² · 0.02) = 4.053
	const wheel = (unit: string | undefined, max: number, expr: string) => ({
		kind: "graph", x: { label: "θ", ...(unit === undefined ? {} : { unit }), min: 0, max }, y: { label: "T", unit: "N·m" },
		curves: [{ label: "Torque", expr }], flywheel: { rpm: 300, Cs: 0.02 },
	});
	it("the same diagram gives the same energy and inertia", () => {
		for (const spec of [wheel("rad", 2 * Math.PI, "200+80*sin(2*x)"), wheel("deg", 360, "200+80*sind(2*x)"), wheel("°", 360, "200+80*sind(2*x)"), wheel(undefined, 6.2832, "200+80*sin(2*x)")]) {
			const v = ok(spec).solution.values;
			near(v.dE, 80, 0.01);
			near(v.I, 4.053, 0.001);
			near(v.T_mean, 200, 0.01);
		}
	});
	it("another unit, or a long range with no unit, is refused", () => {
		refused(wheel("rev", 1, "200+80*sin(x)"), /rad.*deg|deg.*rad/);
		refused(wheel(undefined, 360, "200+80*sind(2*x)"), /rad.*deg|deg.*rad/);
	});
});

describe("M1 claimed numbers are compared with their sign", () => {
	it("a tension claimed for a compression member is flagged; the signed value passes", () => {
		// both members at 45 deg below the joint, 10 N pulling up: each carries T = 10/(2 sin45) = 7.07 (tension);
		// pushing down reverses them to -7.07
		const joint = { kind: "joint", members: [{ label: "AB", angle: 225 }, { label: "AC", angle: 315 }], loads: [{ value: 10, angle: 270 }] };
		const v = ok(joint).solution.values.AB!;
		near(Math.abs(v), 10 / Math.SQRT2, 1e-6);
		assert.ok(v < 0);
		assert.equal(ok({ ...joint, claimed: { AB: -7.07 } }).mismatches.length, 0);
		assert.equal(ok({ ...joint, claimed: { AB: 7.07 } }).mismatches.length, 1);
	});
});

describe("M2 truss: an indeterminate truss needs stiffness that means something", () => {
	const truss = (member: object = {}, extra: object = {}) => ({
		kind: "truss", nodes: { A: [0, 0], B: [4, 0], C: [4, 3], D: [0, 3] },
		members: [{ from: "A", to: "B", ...member }, "BC", "CD", "DA", "AC", "BD"],
		supports: { A: "pin", B: "roller" }, loads: [{ node: "C", Fx: 10 }], ...extra,
	});
	it("no E or A: solved with a warning that says what was assumed", () => {
		assert.match(ok(truss()).solution.warnings.join(" "), /equal/);
		assert.equal(ok(truss({}, { E: 200e6, A: 1e-3 })).solution.warnings.length, 0);
	});
	it("E or A on only some members is refused", () => {
		refused(truss({ E: 200e6 }), /"E"/);
		refused(truss({ A: 1e-3 }), /"A"/);
	});
});

describe("M3 power factor correction", () => {
	it("unity: Qc = 40 tan(acos 0.75) = 35.277", () => {
		const v = ok({ kind: "power", P: 40, pf: 0.75, correct_to: 1 }).solution.values;
		near(v.Qc, 35.277);
		near(v.Q_new, 0);
		near(v.S_new, 40);
	});
	it("no capacitor needed: no corrected values", () => {
		const r = ok({ kind: "power", P: 40, pf: 0.98, correct_to: 0.95 });
		assert.equal(r.solution.values.Q_new, undefined);
		assert.equal(r.solution.values.S_new, undefined);
		assert.match(r.solution.warnings.join(" "), /already/);
	});
	it("a poor leading load is not called better than the target", () => {
		const w = ok({ kind: "power", P: 40, pf: 0.5, leading: true, correct_to: 0.95 }).solution.warnings.join(" ");
		assert.match(w, /leading/);
		assert.doesNotMatch(w, /already/);
	});
});

describe("L1 kinetic friction above static is refused", () => {
	it("incline and pulley", () => {
		refused({ kind: "incline", angle: 15, mass: 5, mu_s: 0.2, mu_k: 0.5 }, /mu_k/);
		refused({ kind: "pulley", case: "table", m1: 5, m2: 2, mu_s: 0.2, mu_k: 0.5 }, /mu_k/);
	});
});

describe("L2 beam: the wall moment carries the paper's letter", () => {
	it("cantilever named C", () => {
		const svg = ok({ kind: "beam", support: "cantilever", length: 4, names: ["C"], loads: [{ x: 4, value: 10 }] }).figure.svg;
		assert.match(svg, /M_C = 40/);
		assert.doesNotMatch(svg, /M_A/);
	});
});

describe("L3 heavy pulley breaking load", () => {
	it("masses do not scale the pulley's own inertia", () => {
		// m1=2k, m2=4k, I/r^2=2: T2 = 4kg(4k+2)/(6k+2); d=1 mm, 250 MPa: T = 250 pi/4 = 196.35 N gives k = 7.346
		const spec = { kind: "pulley", case: "atwood", m1: 2, m2: 4, pulley: { I: 0.08, r: 0.2 }, cable: { d: 1 }, material: { yield: 250 } };
		near(ok(spec).solution.stress!.breakingScale, 7.346, 0.002);
		near(ok({ ...spec, m1: 2 * 7.346, m2: 4 * 7.346 }).solution.values.fos, 1, 1e-3);
	});
});

describe("L5 powersys: a transformer without kV does not pass the base voltage on", () => {
	const net = (kV: object, last: object) => ({
		kind: "powersys", base: { S: 100, kV: 11, bus: "1" }, buses: ["1", "2", "3"],
		elements: [{ type: "gen", bus: "1", S: 100, x: 0.2 }, { type: "transformer", from: "1", to: "2", S: 100, x: 0.1, ...kV }, { type: "line", from: "2", to: "3", ...last }],
		fault: { bus: "3", type: "3ph" },
	});
	it("an ohm line behind it is refused, and solved once the ratio is given", () => {
		refused(net({}, { X: 20 }), /kV/);
		// Zbase = 132^2/100 = 174.24 ohm
		near(ok(net({ kV: [11, 132] }, { X: 20 })).solution.values.x_pu_line1, 20 / 174.24, 1e-6);
	});
	it("a per-unit network solves, without a fault current in kA it cannot know", () => {
		const v = ok(net({}, { x: 0.1 })).solution.values;
		near(v.If_pu, 2.5, 1e-9);
		assert.equal(v.If_kA, undefined);
	});
});

describe("L6 bode: the -3 dB point is half power", () => {
	it("single pole at 100", () => {
		const v = ok({ kind: "bode", gain: 10, poles: [100] }).solution.values;
		near(v.f3db, 100, 1e-6);
		near(v.phase_f3db, -45, 1e-6);
	});
});

describe("L7 control: with several crossovers, the margin nearest zero is reported", () => {
	const margins = (num: number[], den: number[]) => ok({ kind: "control", plot: "bode", G: { num, den } }).solution.values;
	it("gain margin: K (s+10)^2 / (s^3 (s+100)^2), K = 4e5", () => {
		// -180 deg where w^2 - 90w + 1000 = 0: w = 12.98 (-13.67 dB) and 77.02 (+9.59 dB)
		const v = margins([400000, 8000000, 40000000], [1, 200, 10000, 0, 0, 0]);
		near(v.GM_db, 9.59, 0.01);
		near(v.wpc, 77.016, 0.01);
	});
	it("phase margin: 0.3 / (s (s^2 + 0.05s + 1)(s + 1))", () => {
		// |L| = 1 at w = 0.318 (71.3 deg), 0.860 (39.97 deg), 1.086 (-120.5 deg)
		const v = margins([0.3], [1, 1.05, 1.05, 1, 0]);
		near(v.PM, 39.97, 0.01);
		near(v.wgc, 0.8596, 0.001);
	});
});
