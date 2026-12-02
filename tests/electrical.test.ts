/**
 * fixplan-j section 10: electrical figures. Written by the orchestrator before the build; builders make it pass
 * without editing it. Each kind goes through the same ```fbd block and runFbd as the mechanics kinds, so the chat,
 * the web tutor and the solution page draw it with no renderer change.
 *
 * Value names (the contract; `claimed` in a spec is compared against these):
 *   power    P, Q, S, pf, angle_deg, and Qc when "correct_to" is given            (units as given, e.g. kW / kVAr / kVA)
 *   phasor   <label>_re, <label>_im for each phasor, and for the sum: <sum>_mag, <sum>_angle (degrees)
 *   waveform <label>_rms, <label>_T (seconds) per signal, phase_deg (second signal's phase minus the first's)
 *   bode     dc_db, f3db (where the magnitude is dc_db - 3), phase_f3db (degrees, at f3db)
 *   circuit  Z (|Z|, ohms), Z_angle (degrees), I (source current, A rms for AC), P (W), pf (AC only),
 *            V_<el>, I_<el> per element, X_<el> for each L or C (AC). Elements are labelled R1, R2, L1, C1 ... in
 *            the order they appear unless the spec gives "label".
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KINDS, parseFbd, runFbd, solve } from "../lib/mechanics/index.ts";

const values = (spec: object) => {
	const r = parseFbd(JSON.stringify(spec));
	assert.ok(r.ok, r.ok ? "" : r.error);
	return solve(r.parsed.spec).values;
};
const near = (a: number | undefined, b: number, tol = 0.01) => {
	assert.ok(a !== undefined, `missing value (want ${b})`);
	assert.ok(Math.abs(a - b) <= Math.max(tol * Math.abs(b), 1e-6), `${a} is not ${b}`);
};
const drawn = (spec: object) => {
	const r = runFbd(JSON.stringify(spec));
	assert.ok(r.ok, r.ok ? "" : r.error);
	if (!r.ok) throw new Error();
	assert.match(r.figure.svg, /^<svg[\s\S]*<\/svg>$/);
	return r;
};

describe("electrical kinds are registered", () => {
	it("all five", () => {
		for (const k of ["phasor", "waveform", "power", "bode", "circuit"]) assert.ok((KINDS as readonly string[]).includes(k), k);
	});
	it("a bad spec is a short error, never a throw", () => {
		for (const s of ['{"kind":"power"}', '{"kind":"circuit","source":{"type":"dc","V":12},"network":{"series":[]}}', '{"kind":"bode","gain":1,"poles":[-5]}', '{"kind":"phasor","phasors":[]}', '{"kind":"waveform","signals":[{"label":"v","peak":1,"freq":0}]}']) {
			const r = runFbd(s);
			assert.equal(r.ok, false, s);
		}
	});
});

describe("power triangle", () => {
	it("P and Q give S, pf and the angle", () => {
		const v = values({ kind: "power", P: 8, Q: 6, unit: "kW" });
		near(v.S, 10); near(v.pf, 0.8); near(v.angle_deg, 36.87);
	});
	it("S and a power factor give P and Q; correcting to 0.95 gives the capacitor's kVAr", () => {
		const v = values({ kind: "power", S: 10, pf: 0.8, unit: "kW", correct_to: 0.95 });
		near(v.P, 8); near(v.Q, 6); near(v.Qc, 3.37, 0.01);
	});
	it("draws S, P and Q with units", () => {
		const r = drawn({ kind: "power", P: 8, Q: 6, unit: "kW" });
		assert.match(r.figure.svg, /kVA/); assert.match(r.figure.svg, /kVAr/); assert.match(r.figure.svg, /kW/);
	});
});

describe("phasors", () => {
	it("components and a sum", () => {
		const v = values({ kind: "phasor", phasors: [{ label: "I1", mag: 10, angle: -30, unit: "A" }, { label: "I2", mag: 5, angle: 90, unit: "A" }], sum: { label: "I", of: ["I1", "I2"] } });
		near(v.I1_re, 8.660); near(v.I1_im, -5); near(v.I2_im, 5);
		near(v.I_mag, 8.660); near((v.I_angle ?? NaN) + 1, 1, 0.01);
	});
	it("three-phase: a balanced set sums to zero", () => {
		const v = values({ kind: "phasor", phasors: [{ label: "Va", mag: 230, angle: 0 }, { label: "Vb", mag: 230, angle: -120 }, { label: "Vc", mag: 230, angle: 120 }], sum: { label: "S", of: ["Va", "Vb", "Vc"] } });
		assert.ok(Math.abs(v.S_mag!) < 1e-6, `balanced sum ${v.S_mag}`);
	});
	it("draws each label", () => {
		const r = drawn({ kind: "phasor", phasors: [{ label: "V", mag: 230, angle: 0, unit: "V" }, { label: "I", mag: 10, angle: -30, unit: "A" }] });
		assert.match(r.figure.svg, />V</); assert.match(r.figure.svg, />I</);
	});
});

describe("waveforms", () => {
	it("rms, period and phase difference", () => {
		const v = values({ kind: "waveform", signals: [{ label: "v", peak: 325, freq: 50, phase: 0, unit: "V" }, { label: "i", peak: 14.1, freq: 50, phase: -30, unit: "A" }], cycles: 2 });
		near(v.v_rms, 229.8); near(v.v_T, 0.02); near(v.i_rms, 9.97); near(v.phase_deg, -30);
	});
	it("draws the axis in milliseconds and both labels", () => {
		const r = drawn({ kind: "waveform", signals: [{ label: "v", peak: 325, freq: 50 }, { label: "i", peak: 14.1, freq: 50, phase: -30 }] });
		assert.match(r.figure.svg, /ms/); assert.match(r.figure.svg, />v</); assert.match(r.figure.svg, />i</);
	});
});

describe("Bode plot", () => {
	it("one pole: 20 dB at DC, -3 dB and -45 degrees at the pole", () => {
		const v = values({ kind: "bode", gain: 10, poles: [100], zeros: [], unit: "rad/s" });
		near(v.dc_db, 20); near(v.f3db, 100, 0.02); near(v.phase_f3db, -45, 0.02);
	});
	it("draws magnitude in dB and phase in degrees on a log axis", () => {
		const r = drawn({ kind: "bode", gain: 10, poles: [100, 1000] });
		assert.match(r.figure.svg, /dB/); assert.match(r.figure.svg, /°/); assert.match(r.figure.svg, /10<tspan|10\^|1k|1000/);
	});
});

describe("circuits", () => {
	it("DC series-parallel: total resistance, current, and each element", () => {
		const v = values({ kind: "circuit", source: { type: "dc", V: 12 }, network: { series: [{ R: 4 }, { parallel: [{ R: 6 }, { R: 3 }] }] } });
		near(v.Z, 6); near(v.I, 2); near(v.P, 24);
		near(v.V_R1, 8); near(v.V_R2, 4); near(v.I_R2, 0.6667); near(v.I_R3, 1.3333);
	});
	it("AC series RL: impedance, angle, current and power factor", () => {
		const v = values({ kind: "circuit", source: { type: "ac", V: 230, f: 50 }, network: { series: [{ R: 10 }, { L: 0.0318 }] } });
		near(v.X_L1, 9.99); near(v.Z, 14.13); near(v.Z_angle, 44.97, 0.01); near(v.I, 16.28); near(v.pf, 0.707);
	});
	it("AC with a capacitor in parallel", () => {
		const v = values({ kind: "circuit", source: { type: "ac", V: 100, f: 50 }, network: { parallel: [{ R: 50 }, { C: 100e-6 }] } });
		near(v.X_C1, 31.83); near(v.I_R1, 2); near(v.I_C1, 3.1416); near(v.I, 3.724);
	});
	it("draws every element label and the source", () => {
		const r = drawn({ kind: "circuit", source: { type: "dc", V: 12 }, network: { series: [{ R: 4 }, { parallel: [{ R: 6, label: "Ra" }, { R: 3 }] }] } });
		for (const t of ["R1", "Ra", "R3", "12 V"]) assert.ok(r.figure.svg.includes(t), `no ${t} in the drawing`);
	});
	it("a claimed number the solver disagrees with is flagged", () => {
		const r = runFbd(JSON.stringify({ kind: "circuit", source: { type: "dc", V: 12 }, network: { series: [{ R: 4 }, { R: 2 }] }, claimed: { I: 3 } }));
		assert.ok(r.ok);
		if (r.ok) assert.deepEqual(r.mismatches.map((m) => m.key), ["I"]);
	});
});
