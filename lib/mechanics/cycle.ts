/**
 * Air-standard thermodynamic cycles (`cycle`): Otto, Diesel, Dual, Brayton
 * (with optional isentropic efficiencies and regeneration), Carnot (engine,
 * refrigerator, or heat pump), Stirling, and Ericsson.
 *
 * Units: P in kPa, T in K, v in m³/kg, s in kJ/(kg·K), h/q/w in kJ/kg, MEP in kPa.
 * Sign convention: heat q > 0 added to the gas, work w > 0 done by the gas
 * (clockwise P-v / T-s loop = power cycle; CCW = reversed / work-absorbing cycle).
 */
import { niceRange, scale, tickLabel, ticks } from "./axes.ts";
import { GASES, TfromPratio, ds, isentropicP, isentropicT, polytropicWork, specificVolume } from "./gas.ts";
import type { Gas } from "./gas.ts";
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { num, oneOf, optNum } from "./util.ts";
import type { Raw } from "./util.ts";

export type GasName = "air" | "nitrogen" | "oxygen" | "helium" | "argon" | "co2" | "hydrogen";
export type CarnotMode = "engine" | "refrigerator" | "heat_pump";

const GAS_NAMES = ["air", "nitrogen", "oxygen", "helium", "argon", "co2", "hydrogen"] as const satisfies readonly GasName[];
const CYCLE_TYPES = ["otto", "diesel", "dual", "brayton", "carnot", "stirling", "ericsson"] as const;

/** Named numerical and range constants. */
const ZERO_TOL = 1e-9;
const MAX_RATIO = 100;
const MAX_RP = 200;
const MAX_T_K = 20000;
const MAX_P_KPA = 1e7;
const MIN_T_K = 10;
const CURVE_SAMPLES = 48;
const MAX_BISECT_ITERS = 40;
const LABEL_CHAR_W = 0.66;
const LABEL_PAD_X = 3;
const LABEL_PAD_Y = 3;

interface CycleBase {
	kind: "cycle";
	gas: GasName;
}

export interface OttoSpec extends CycleBase {
	type: "otto";
	r: number;
	T1: number;
	P1: number;
	heatMode: "q_in" | "T3";
	q_in?: number;
	T3?: number;
}

export interface DieselSpec extends CycleBase {
	type: "diesel";
	r: number;
	rc: number;
	T1: number;
	P1: number;
}

export interface DualSpec extends CycleBase {
	type: "dual";
	r: number;
	rp_cv: number;
	rc: number;
	T1: number;
	P1: number;
}

export interface BraytonSpec extends CycleBase {
	type: "brayton";
	rp: number;
	T1: number;
	P1: number;
	T3: number;
	eta_c: number;
	eta_t: number;
	regenerator: number;
}

export interface CarnotSpec extends CycleBase {
	type: "carnot";
	TH: number;
	TL: number;
	P1: number;
	r: number;
	mode: CarnotMode;
}

export interface StirlingSpec extends CycleBase {
	type: "stirling";
	TH: number;
	TL: number;
	P1: number;
	r: number;
	regenerator: number;
}

export interface EricssonSpec extends CycleBase {
	type: "ericsson";
	TH: number;
	TL: number;
	P1: number;
	rp: number;
	regenerator: number;
}

export type CycleSpec = OttoSpec | DieselSpec | DualSpec | BraytonSpec | CarnotSpec | StirlingSpec | EricssonSpec;

function gasOf(name: GasName): Gas {
	return GASES[name] ?? GASES.air;
}

function checkUnitPercent(raw: Raw, key: string, def: number, allowZero: boolean): number {
	const v = num(raw, key, { min: 0, max: 1, open: false, def });
	if (!allowZero && v <= 0) {
		throw new SpecError(`"${key}" must be greater than 0 and at most 1, got ${v}.`);
	}
	return v;
}

function checkStateRange(label: string, T: number, P: number, v: number): void {
	if (!Number.isFinite(T) || T < MIN_T_K || T > MAX_T_K) {
		throw new SpecError(`State ${label} temperature (${sig(T)} K) leaves the valid ideal-gas range (${MIN_T_K}–${MAX_T_K} K).`);
	}
	if (!Number.isFinite(P) || P <= 0 || P > MAX_P_KPA) {
		throw new SpecError(`State ${label} pressure (${sig(P)} kPa) leaves the valid ideal-gas range (0–${MAX_P_KPA} kPa).`);
	}
	if (!Number.isFinite(v) || v <= 0) {
		throw new SpecError(`State ${label} specific volume is out of range.`);
	}
}

export function parseCycle(raw: Raw): CycleSpec {
	const rawFluid = raw.fluid;
	if (rawFluid !== undefined && rawFluid !== null) {
		if (typeof rawFluid !== "string") {
			throw new SpecError(`"fluid" must be text (steam and refrigerant cycles come in a later phase).`);
		}
		const lower = rawFluid.toLowerCase();
		if (lower === "water" || lower === "steam") {
			throw new SpecError(`Steam cycles ("fluid":"water") come in a later phase; use an air-standard ideal gas for now.`);
		}
		if (lower === "r134a" || lower === "refrigerant") {
			throw new SpecError(`Vapour-compression refrigeration ("fluid":"${rawFluid}") comes in a later phase; use an air-standard ideal gas for now.`);
		}
		if (!(GAS_NAMES as readonly string[]).includes(lower)) {
			throw new SpecError(`"fluid" "${rawFluid}" is not supported yet; use an ideal gas in "gas" (${GAS_NAMES.join(", ")}).`);
		}
	}

	if (raw.type === "rankine") {
		throw new SpecError(`Steam cycles ("type":"rankine") come in a later phase; use an air-standard cycle for now.`);
	}
	if (raw.type === "vcr") {
		throw new SpecError(`Vapour-compression refrigeration ("type":"vcr") comes in a later phase; use an air-standard cycle for now.`);
	}

	const type = oneOf(raw, "type", CYCLE_TYPES);
	const gasInput = raw.gas ?? (typeof rawFluid === "string" && (GAS_NAMES as readonly string[]).includes(rawFluid.toLowerCase()) ? rawFluid.toLowerCase() : undefined);
	const gas = oneOf({ gas: gasInput }, "gas", GAS_NAMES, "air");
	const g = gasOf(gas);

	if (type === "otto") {
		const r = num(raw, "r", { min: 1, max: MAX_RATIO, open: true });
		const T1 = num(raw, "T1", { min: MIN_T_K, max: MAX_T_K, def: 300 });
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
		const qIn = optNum(raw, "q_in", { min: 0, open: true });
		const T3 = optNum(raw, "T3", { min: MIN_T_K, max: MAX_T_K });
		if (qIn !== undefined && T3 !== undefined) {
			throw new SpecError(`Give either "q_in" or "T3" for an Otto cycle, not both.`);
		}
		const T2 = isentropicT(T1, r, g.gamma);
		if (T3 !== undefined) {
			if (T3 <= T2) {
				throw new SpecError(`"T3" (${sig(T3)} K) must be greater than compression temperature T2 (${sig(T2)} K).`);
			}
			const spec: OttoSpec = { kind: "cycle", type, gas, r, T1, P1, heatMode: "T3", T3 };
			computeCycle(spec);
			return spec;
		}
		const spec: OttoSpec = { kind: "cycle", type, gas, r, T1, P1, heatMode: "q_in", q_in: qIn ?? 1800 };
		computeCycle(spec);
		return spec;
	}

	if (type === "diesel") {
		const r = num(raw, "r", { min: 1, max: MAX_RATIO, open: true });
		const T1 = num(raw, "T1", { min: MIN_T_K, max: MAX_T_K, def: 300 });
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
		const rcRaw = optNum(raw, "rc", { min: 1, open: true });
		const qIn = optNum(raw, "q_in", { min: 0, open: true });
		const T3Raw = optNum(raw, "T3", { min: MIN_T_K, max: MAX_T_K });
		const given = [rcRaw !== undefined, qIn !== undefined, T3Raw !== undefined].filter(Boolean).length;
		if (given > 1) {
			throw new SpecError(`Give one of "rc", "q_in", or "T3" for a Diesel cycle, not more than one.`);
		}
		const T2 = isentropicT(T1, r, g.gamma);
		let rc: number;
		if (rcRaw !== undefined) {
			rc = rcRaw;
		} else if (T3Raw !== undefined) {
			if (T3Raw <= T2) {
				throw new SpecError(`"T3" (${sig(T3Raw)} K) must be greater than compression temperature T2 (${sig(T2)} K).`);
			}
			rc = T3Raw / T2;
		} else if (qIn !== undefined) {
			rc = 1 + qIn / (g.cp * T2);
		} else {
			throw new SpecError(`"rc" is missing (a cutoff ratio greater than 1 is needed for a Diesel cycle).`);
		}
		if (rc <= 1) {
			throw new SpecError(`"rc" must be greater than 1, got ${sig(rc)}.`);
		}
		if (rc >= r) {
			throw new SpecError(`"rc" (${sig(rc)}) must be less than compression ratio "r" (${sig(r)}).`);
		}
		const spec: DieselSpec = { kind: "cycle", type, gas, r, rc, T1, P1 };
		computeCycle(spec);
		return spec;
	}

	if (type === "dual") {
		const r = num(raw, "r", { min: 1, max: MAX_RATIO, open: true });
		const rp_cv = raw.rp_cv !== undefined && raw.rp_cv !== null
			? num(raw, "rp_cv", { min: 1, max: MAX_RP, open: true })
			: raw.rp !== undefined && raw.rp !== null
				? num(raw, "rp", { min: 1, max: MAX_RP, open: true })
				: num(raw, "rp_cv", { min: 1, max: MAX_RP, open: true });
		const rc = num(raw, "rc", { min: 1, open: true });
		if (rc >= r) {
			throw new SpecError(`"rc" (${sig(rc)}) must be less than compression ratio "r" (${sig(r)}).`);
		}
		const T1 = num(raw, "T1", { min: MIN_T_K, max: MAX_T_K, def: 300 });
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
		const spec: DualSpec = { kind: "cycle", type, gas, r, rp_cv, rc, T1, P1 };
		computeCycle(spec);
		return spec;
	}

	if (type === "brayton") {
		const rp = num(raw, "rp", { min: 1, max: MAX_RP, open: true });
		const T1 = num(raw, "T1", { min: MIN_T_K, max: MAX_T_K, def: 300 });
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
		const eta_c = checkUnitPercent(raw, "eta_c", 1, false);
		const eta_t = checkUnitPercent(raw, "eta_t", 1, false);
		const regenerator = checkUnitPercent(raw, "regenerator", 0, true);
		const T2s = TfromPratio(T1, rp, g.gamma);
		const T2 = T1 + (T2s - T1) / eta_c;
		const T3Raw = optNum(raw, "T3", { min: MIN_T_K, max: MAX_T_K });
		const qIn = optNum(raw, "q_in", { min: 0, open: true });
		if (T3Raw !== undefined && qIn !== undefined) {
			throw new SpecError(`Give either "T3" or "q_in" for a Brayton cycle, not both.`);
		}
		let T3: number;
		if (T3Raw !== undefined) {
			T3 = T3Raw;
		} else if (qIn !== undefined) {
			if (regenerator > 0) {
				throw new SpecError(`Give "T3" directly when using "regenerator" on a Brayton cycle.`);
			}
			T3 = T2 + qIn / g.cp;
		} else {
			throw new SpecError(`"T3" is missing (turbine inlet temperature in K is needed for a Brayton cycle).`);
		}
		if (T3 <= T2) {
			throw new SpecError(`"T3" (${sig(T3)} K) must be greater than compressor exit temperature T2 (${sig(T2)} K).`);
		}
		const T4s = TfromPratio(T3, 1 / rp, g.gamma);
		const T4 = T3 - eta_t * (T3 - T4s);
		if (regenerator > 0 && T4 <= T2) {
			throw new SpecError(`"regenerator" requires turbine exit T4 (${sig(T4)} K) above compressor exit T2 (${sig(T2)} K); lower "rp" or raise "T3".`);
		}
		const spec: BraytonSpec = { kind: "cycle", type, gas, rp, T1, P1, T3, eta_c, eta_t, regenerator };
		computeCycle(spec);
		return spec;
	}

	if (type === "carnot") {
		const TH = num(raw, "TH", { min: MIN_T_K, max: MAX_T_K });
		const TL = num(raw, "TL", { min: MIN_T_K, max: MAX_T_K });
		if (TH <= TL) {
			throw new SpecError(`"TH" (${sig(TH)} K) must be greater than "TL" (${sig(TL)} K).`);
		}
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 1000 });
		const rRaw = optNum(raw, "r", { min: 1, max: MAX_RATIO, open: true });
		const qIn = optNum(raw, "q_in", { min: 0, open: true });
		if (rRaw !== undefined && qIn !== undefined) {
			throw new SpecError(`Give either "r" or "q_in" for a Carnot cycle, not both.`);
		}
		const mode = oneOf(raw, "mode", ["engine", "refrigerator", "heat_pump"] as const, "engine");
		const r = rRaw ?? (qIn !== undefined ? Math.exp(qIn / (g.R * (mode === "refrigerator" ? TL : TH))) : 2);
		if (!Number.isFinite(r) || r <= 1 || r > MAX_RATIO) {
			throw new SpecError(`The isothermal volume ratio (${sig(r)}) is outside the valid range (1 to ${MAX_RATIO}).`);
		}
		const spec: CarnotSpec = { kind: "cycle", type, gas, TH, TL, P1, r, mode };
		computeCycle(spec);
		return spec;
	}

	if (type === "stirling") {
		const TH = raw.TH !== undefined && raw.TH !== null
			? num(raw, "TH", { min: MIN_T_K, max: MAX_T_K })
			: raw.T3 !== undefined && raw.T3 !== null
				? num(raw, "T3", { min: MIN_T_K, max: MAX_T_K })
				: num(raw, "TH", { min: MIN_T_K, max: MAX_T_K });
		const TL = raw.TL !== undefined && raw.TL !== null
			? num(raw, "TL", { min: MIN_T_K, max: MAX_T_K })
			: raw.T1 !== undefined && raw.T1 !== null
				? num(raw, "T1", { min: MIN_T_K, max: MAX_T_K })
				: num(raw, "TL", { min: MIN_T_K, max: MAX_T_K });
		if (TH <= TL) {
			throw new SpecError(`"TH" (${sig(TH)} K) must be greater than "TL" (${sig(TL)} K).`);
		}
		const r = num(raw, "r", { min: 1, max: MAX_RATIO, open: true, def: 2 });
		const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
		const regenerator = checkUnitPercent(raw, "regenerator", 1, true);
		const spec: StirlingSpec = { kind: "cycle", type, gas, TH, TL, P1, r, regenerator };
		computeCycle(spec);
		return spec;
	}

	// ericsson
	const TH = raw.TH !== undefined && raw.TH !== null
		? num(raw, "TH", { min: MIN_T_K, max: MAX_T_K })
		: raw.T3 !== undefined && raw.T3 !== null
			? num(raw, "T3", { min: MIN_T_K, max: MAX_T_K })
			: num(raw, "TH", { min: MIN_T_K, max: MAX_T_K });
	const TL = raw.TL !== undefined && raw.TL !== null
		? num(raw, "TL", { min: MIN_T_K, max: MAX_T_K })
		: raw.T1 !== undefined && raw.T1 !== null
			? num(raw, "T1", { min: MIN_T_K, max: MAX_T_K })
			: num(raw, "TL", { min: MIN_T_K, max: MAX_T_K });
	if (TH <= TL) {
		throw new SpecError(`"TH" (${sig(TH)} K) must be greater than "TL" (${sig(TL)} K).`);
	}
	const rp = raw.rp !== undefined && raw.rp !== null
		? num(raw, "rp", { min: 1, max: MAX_RP, open: true })
		: raw.r !== undefined && raw.r !== null
			? num(raw, "r", { min: 1, max: MAX_RP, open: true })
			: 4;
	const P1 = num(raw, "P1", { min: 0, max: MAX_P_KPA, open: true, def: 100 });
	const regenerator = checkUnitPercent(raw, "regenerator", 1, true);
	const spec: EricssonSpec = { kind: "cycle", type: "ericsson", gas, TH, TL, P1, rp, regenerator };
	computeCycle(spec);
	return spec;
}

interface StatePoint {
	n: number;
	P: number;
	v: number;
	T: number;
	s: number;
	h: number;
}

type ProcessKind = "isentropic" | "isochoric" | "isobaric" | "isothermal" | "irrev_comp" | "irrev_exp";

interface ProcessLeg {
	from: StatePoint;
	to: StatePoint;
	kind: ProcessKind;
	w: number;
	q: number;
	eta?: number;
}

interface GhostLeg {
	pv: [number, number][];
	ts: [number, number][];
}

interface ComputedCycle {
	gas: Gas;
	states: StatePoint[];
	legs: ProcessLeg[];
	ghosts: GhostLeg[];
	reversed: boolean;
	q_in: number;
	q_out: number;
	w_net: number;
	eta?: number;
	cop?: number;
	mep?: number;
	bwr?: number;
	w_c?: number;
	w_t?: number;
	extraValues: Record<string, number>;
	warnings: string[];
}

function makeState(n: number, g: Gas, T: number, P: number, s: number): StatePoint {
	const v = specificVolume(g, T, P);
	checkStateRange(String(n), T, P, v);
	return { n, P, v, T, s, h: g.cp * T };
}

function sampleLeg(leg: ProcessLeg, g: Gas): { pv: [number, number][]; ts: [number, number][] } {
	const { from: a, to: b, kind } = leg;
	const pv: [number, number][] = [];
	const ts: [number, number][] = [];

	if (kind === "isentropic") {
		const vRatio = b.v / a.v;
		for (let i = 0; i <= CURVE_SAMPLES; i++) {
			const t = i / CURVE_SAMPLES;
			const v = a.v * vRatio ** t;
			const P = isentropicP(a.P, a.v / v, g.gamma);
			pv.push([v, P]);
		}
		for (let i = 0; i <= 8; i++) {
			const t = i / 8;
			ts.push([a.s + (b.s - a.s) * t, a.T + (b.T - a.T) * t]);
		}
		return { pv, ts };
	}

	if (kind === "isochoric") {
		for (let i = 0; i <= 8; i++) {
			const t = i / 8;
			pv.push([a.v, a.P + (b.P - a.P) * t]);
		}
		const logSpan = Math.log(b.T / a.T);
		for (let i = 0; i <= CURVE_SAMPLES; i++) {
			const t = i / CURVE_SAMPLES;
			const T = a.T + (b.T - a.T) * t;
			const frac = Math.abs(logSpan) > ZERO_TOL ? Math.log(T / a.T) / logSpan : t;
			ts.push([a.s + (b.s - a.s) * frac, T]);
		}
		return { pv, ts };
	}

	if (kind === "isobaric") {
		for (let i = 0; i <= 8; i++) {
			const t = i / 8;
			pv.push([a.v + (b.v - a.v) * t, a.P]);
		}
		const logSpan = Math.log(b.T / a.T);
		for (let i = 0; i <= CURVE_SAMPLES; i++) {
			const t = i / CURVE_SAMPLES;
			const T = a.T + (b.T - a.T) * t;
			const frac = Math.abs(logSpan) > ZERO_TOL ? Math.log(T / a.T) / logSpan : t;
			ts.push([a.s + (b.s - a.s) * frac, T]);
		}
		return { pv, ts };
	}

	if (kind === "isothermal") {
		const vRatio = b.v / a.v;
		for (let i = 0; i <= CURVE_SAMPLES; i++) {
			const t = i / CURVE_SAMPLES;
			const v = a.v * vRatio ** t;
			const P = (g.R * a.T) / v;
			pv.push([v, P]);
		}
		for (let i = 0; i <= 8; i++) {
			const t = i / 8;
			ts.push([a.s + (b.s - a.s) * t, a.T]);
		}
		return { pv, ts };
	}

	// Non-isentropic Brayton compressor or turbine path
	const eta = leg.eta ?? 1;
	const pRatio = b.P / a.P;
	for (let i = 0; i <= CURVE_SAMPLES; i++) {
		const t = i / CURVE_SAMPLES;
		const pr = pRatio ** t;
		const P = a.P * pr;
		const Ts = TfromPratio(a.T, pr, g.gamma);
		const T = kind === "irrev_comp" ? a.T + (Ts - a.T) / eta : a.T - eta * (a.T - Ts);
		const v = specificVolume(g, T, P);
		const s = a.s + (T > 0 && Ts > 0 ? g.cp * Math.log(T / Ts) : 0);
		pv.push([v, P]);
		ts.push([s, T]);
	}
	return { pv, ts };
}

function computeCycle(s: CycleSpec): ComputedCycle {
	const g = gasOf(s.gas);
	const warnings: string[] = [];

	if (s.type === "otto") {
		const st1 = makeState(1, g, s.T1, s.P1, 0);
		const T2 = isentropicT(s.T1, s.r, g.gamma);
		const P2 = isentropicP(s.P1, s.r, g.gamma);
		const st2 = makeState(2, g, T2, P2, st1.s);

		const T3 = s.heatMode === "T3" ? (s.T3 as number) : T2 + (s.q_in as number) / g.cv;
		const q_in = s.heatMode === "T3" ? g.cv * (T3 - T2) : (s.q_in as number);
		const P3 = P2 * (T3 / T2);
		const s3 = st2.s + g.cv * Math.log(T3 / T2);
		const st3 = makeState(3, g, T3, P3, s3);

		const T4 = isentropicT(T3, 1 / s.r, g.gamma);
		const P4 = isentropicP(P3, 1 / s.r, g.gamma);
		const st4 = makeState(4, g, T4, P4, st3.s);

		const q_out = g.cv * (T4 - s.T1);
		const w_net = q_in - q_out;
		const eta = w_net / q_in;
		const mep = w_net / (st1.v - st2.v);
		const w12 = -g.cv * (T2 - s.T1);
		const w34 = g.cv * (T3 - T4);

		return {
			gas: g,
			states: [st1, st2, st3, st4],
			legs: [
				{ from: st1, to: st2, kind: "isentropic", w: w12, q: 0 },
				{ from: st2, to: st3, kind: "isochoric", w: 0, q: q_in },
				{ from: st3, to: st4, kind: "isentropic", w: w34, q: 0 },
				{ from: st4, to: st1, kind: "isochoric", w: 0, q: -q_out },
			],
			ghosts: [],
			reversed: false,
			q_in,
			q_out,
			w_net,
			eta,
			mep,
			bwr: Math.abs(w12) / w34,
			extraValues: {},
			warnings,
		};
	}

	if (s.type === "diesel") {
		const st1 = makeState(1, g, s.T1, s.P1, 0);
		const T2 = isentropicT(s.T1, s.r, g.gamma);
		const P2 = isentropicP(s.P1, s.r, g.gamma);
		const st2 = makeState(2, g, T2, P2, st1.s);

		const T3 = T2 * s.rc;
		const P3 = P2;
		const s3 = st2.s + ds(g, T2, T3, P2, P3);
		const st3 = makeState(3, g, T3, P3, s3);

		const re = s.r / s.rc;
		const T4 = isentropicT(T3, 1 / re, g.gamma);
		const P4 = isentropicP(P3, 1 / re, g.gamma);
		const st4 = makeState(4, g, T4, P4, st3.s);

		const q_in = g.cp * (T3 - T2);
		const q_out = g.cv * (T4 - s.T1);
		const w_net = q_in - q_out;
		const eta = w_net / q_in;
		const mep = w_net / (st1.v - st2.v);
		const w12 = -g.cv * (T2 - s.T1);
		const w23 = P2 * (st3.v - st2.v);
		const w34 = g.cv * (T3 - T4);

		return {
			gas: g,
			states: [st1, st2, st3, st4],
			legs: [
				{ from: st1, to: st2, kind: "isentropic", w: w12, q: 0 },
				{ from: st2, to: st3, kind: "isobaric", w: w23, q: q_in },
				{ from: st3, to: st4, kind: "isentropic", w: w34, q: 0 },
				{ from: st4, to: st1, kind: "isochoric", w: 0, q: -q_out },
			],
			ghosts: [],
			reversed: false,
			q_in,
			q_out,
			w_net,
			eta,
			mep,
			bwr: Math.abs(w12) / (w23 + w34),
			extraValues: {},
			warnings,
		};
	}

	if (s.type === "dual") {
		const st1 = makeState(1, g, s.T1, s.P1, 0);
		const T2 = isentropicT(s.T1, s.r, g.gamma);
		const P2 = isentropicP(s.P1, s.r, g.gamma);
		const st2 = makeState(2, g, T2, P2, st1.s);

		const T3 = T2 * s.rp_cv;
		const P3 = P2 * s.rp_cv;
		const s3 = st2.s + g.cv * Math.log(T3 / T2);
		const st3 = makeState(3, g, T3, P3, s3);

		const T4 = T3 * s.rc;
		const P4 = P3;
		const s4 = st3.s + ds(g, T3, T4, P3, P4);
		const st4 = makeState(4, g, T4, P4, s4);

		const re = s.r / s.rc;
		const T5 = isentropicT(T4, 1 / re, g.gamma);
		const P5 = isentropicP(P4, 1 / re, g.gamma);
		const st5 = makeState(5, g, T5, P5, st4.s);

		const q23 = g.cv * (T3 - T2);
		const q34 = g.cp * (T4 - T3);
		const q_in = q23 + q34;
		const q_out = g.cv * (T5 - s.T1);
		const w_net = q_in - q_out;
		const eta = w_net / q_in;
		const mep = w_net / (st1.v - st2.v);
		const w12 = -g.cv * (T2 - s.T1);
		const w34 = P3 * (st4.v - st3.v);
		const w45 = g.cv * (T4 - T5);

		return {
			gas: g,
			states: [st1, st2, st3, st4, st5],
			legs: [
				{ from: st1, to: st2, kind: "isentropic", w: w12, q: 0 },
				{ from: st2, to: st3, kind: "isochoric", w: 0, q: q23 },
				{ from: st3, to: st4, kind: "isobaric", w: w34, q: q34 },
				{ from: st4, to: st5, kind: "isentropic", w: w45, q: 0 },
				{ from: st5, to: st1, kind: "isochoric", w: 0, q: -q_out },
			],
			ghosts: [],
			reversed: false,
			q_in,
			q_out,
			w_net,
			eta,
			mep,
			bwr: Math.abs(w12) / (w34 + w45),
			extraValues: {},
			warnings,
		};
	}

	if (s.type === "brayton") {
		const st1 = makeState(1, g, s.T1, s.P1, 0);
		const P2 = s.P1 * s.rp;
		const T2s = TfromPratio(s.T1, s.rp, g.gamma);
		const T2 = s.T1 + (T2s - s.T1) / s.eta_c;
		const s2 = st1.s + (s.eta_c < 1 ? g.cp * Math.log(T2 / T2s) : 0);
		const st2 = makeState(2, g, T2, P2, s2);

		const s3 = st2.s + ds(g, T2, s.T3, P2, P2);
		const st3 = makeState(3, g, s.T3, P2, s3);

		const T4s = TfromPratio(s.T3, 1 / s.rp, g.gamma);
		const T4 = s.T3 - s.eta_t * (s.T3 - T4s);
		const s4 = st3.s + (s.eta_t < 1 ? g.cp * Math.log(T4 / T4s) : 0);
		const st4 = makeState(4, g, T4, s.P1, s4);

		const w_c = g.cp * (T2 - s.T1);
		const w_t = g.cp * (s.T3 - T4);
		const w_net = w_t - w_c;
		const bwr = w_c / w_t;

		const extraValues: Record<string, number> = {};
		if (s.eta_c < 1) extraValues.T2s = T2s;
		if (s.eta_t < 1) extraValues.T4s = T4s;

		const ghosts: GhostLeg[] = [];
		if (s.eta_c < 1) {
			const st2s = makeState(2, g, T2s, P2, st1.s);
			ghosts.push(sampleLeg({ from: st1, to: st2s, kind: "isentropic", w: 0, q: 0 }, g));
		}
		if (s.eta_t < 1) {
			const st4s = makeState(4, g, T4s, s.P1, st3.s);
			ghosts.push(sampleLeg({ from: st3, to: st4s, kind: "isentropic", w: 0, q: 0 }, g));
		}

		let q_in = g.cp * (s.T3 - T2);
		let q_out = g.cp * (T4 - s.T1);
		if (s.regenerator > 0 && T4 > T2) {
			const T5 = T2 + s.regenerator * (T4 - T2);
			const T6 = T4 - s.regenerator * (T4 - T2);
			q_in = g.cp * (s.T3 - T5);
			q_out = g.cp * (T6 - s.T1);
			extraValues.T5 = T5;
			extraValues.T6 = T6;
			const s5 = st2.s + ds(g, T2, T5, P2, P2);
			const s6 = st1.s + ds(g, s.T1, T6, s.P1, s.P1);
			ghosts.push({ pv: [], ts: [[s6, T6], [s5, T5]] });
		} else if (s.regenerator > 0 && T4 <= T2) {
			warnings.push(`Turbine exit T4 (${sig(T4)} K) does not exceed compressor exit T2 (${sig(T2)} K); regenerator cannot preheat.`);
		}

		const eta = w_net / q_in;
		if (w_net <= 0) {
			warnings.push(`Net work is non-positive (${sig(w_net)} kJ/kg): compressor work exceeds turbine work.`);
		}

		return {
			gas: g,
			states: [st1, st2, st3, st4],
			legs: [
				{ from: st1, to: st2, kind: s.eta_c < 1 ? "irrev_comp" : "isentropic", w: -w_c, q: 0, eta: s.eta_c },
				{ from: st2, to: st3, kind: "isobaric", w: 0, q: g.cp * (s.T3 - T2) },
				{ from: st3, to: st4, kind: s.eta_t < 1 ? "irrev_exp" : "isentropic", w: w_t, q: 0, eta: s.eta_t },
				{ from: st4, to: st1, kind: "isobaric", w: 0, q: -g.cp * (T4 - s.T1) },
			],
			ghosts,
			reversed: false,
			q_in,
			q_out,
			w_net,
			eta,
			bwr,
			w_c,
			w_t,
			extraValues,
			warnings,
		};
	}

	if (s.type === "carnot") {
		const st1 = makeState(1, g, s.TH, s.P1, 0);
		const P2 = s.P1 / s.r;
		const s2 = st1.s + ds(g, s.TH, s.TH, s.P1, P2);
		const st2 = makeState(2, g, s.TH, P2, s2);

		const rIsen = (s.TH / s.TL) ** (1 / (g.gamma - 1));
		const P3 = isentropicP(P2, 1 / rIsen, g.gamma);
		const st3 = makeState(3, g, s.TL, P3, st2.s);

		const P4 = P3 * s.r;
		const st4 = makeState(4, g, s.TL, P4, st1.s);

		const w12 = polytropicWork(st1.P, st1.v, st2.P, st2.v, 1); // > 0
		const w34 = polytropicWork(st3.P, st3.v, st4.P, st4.v, 1); // < 0
		const w23 = g.cv * (s.TH - s.TL);
		const w41 = -w23;

		if (s.mode === "engine") {
			const q_in = w12;
			const q_out = -w34;
			const w_net = q_in - q_out;
			const eta = 1 - s.TL / s.TH;
			const mep = w_net / (st3.v - st1.v);
			return {
				gas: g,
				states: [st1, st2, st3, st4],
				legs: [
					{ from: st1, to: st2, kind: "isothermal", w: w12, q: q_in },
					{ from: st2, to: st3, kind: "isentropic", w: w23, q: 0 },
					{ from: st3, to: st4, kind: "isothermal", w: w34, q: -q_out },
					{ from: st4, to: st1, kind: "isentropic", w: w41, q: 0 },
				],
				ghosts: [],
				reversed: false,
				q_in,
				q_out,
				w_net,
				eta,
				mep,
				extraValues: {},
				warnings,
			};
		}

		// Reversed Carnot (refrigerator or heat pump): CCW loop 4 -> 3 -> 2 -> 1 -> 4
		const q_L = -w34;
		const q_H = w12;
		const w_in = q_H - q_L;
		const cop = s.mode === "refrigerator" ? s.TL / (s.TH - s.TL) : s.TH / (s.TH - s.TL);
		return {
			gas: g,
			states: [st1, st2, st3, st4],
			legs: [
				{ from: st4, to: st3, kind: "isothermal", w: q_L, q: q_L },
				{ from: st3, to: st2, kind: "isentropic", w: -w23, q: 0 },
				{ from: st2, to: st1, kind: "isothermal", w: -q_H, q: -q_H },
				{ from: st1, to: st4, kind: "isentropic", w: w23, q: 0 },
			],
			ghosts: [],
			reversed: true,
			q_in: q_L,
			q_out: q_H,
			w_net: w_in,
			cop,
			extraValues: {},
			warnings,
		};
	}

	if (s.type === "stirling") {
		const dsIso = g.R * Math.log(s.r);
		const st1 = makeState(1, g, s.TL, s.P1, dsIso);
		const P2 = s.P1 * s.r;
		const st2 = makeState(2, g, s.TL, P2, 0);

		const P3 = P2 * (s.TH / s.TL);
		const s3 = st2.s + g.cv * Math.log(s.TH / s.TL);
		const st3 = makeState(3, g, s.TH, P3, s3);

		const P4 = P3 / s.r;
		const s4 = st3.s + dsIso;
		const st4 = makeState(4, g, s.TH, P4, s4);

		const w12 = polytropicWork(st1.P, st1.v, st2.P, st2.v, 1); // < 0
		const w34 = polytropicWork(st3.P, st3.v, st4.P, st4.v, 1); // > 0
		const qRegen = g.cv * (s.TH - s.TL);
		const q_in = w34 + (1 - s.regenerator) * qRegen;
		const q_out = -w12 + (1 - s.regenerator) * qRegen;
		const w_net = q_in - q_out;
		const eta = w_net / q_in;
		const mep = w_net / (st1.v - st2.v);

		return {
			gas: g,
			states: [st1, st2, st3, st4],
			legs: [
				{ from: st1, to: st2, kind: "isothermal", w: w12, q: w12 },
				{ from: st2, to: st3, kind: "isochoric", w: 0, q: qRegen },
				{ from: st3, to: st4, kind: "isothermal", w: w34, q: w34 },
				{ from: st4, to: st1, kind: "isochoric", w: 0, q: -qRegen },
			],
			ghosts: [],
			reversed: false,
			q_in,
			q_out,
			w_net,
			eta,
			mep,
			bwr: Math.abs(w12) / w34,
			extraValues: {},
			warnings,
		};
	}

	// ericsson
	const dsIso = g.R * Math.log(s.rp);
	const st1 = makeState(1, g, s.TL, s.P1, dsIso);
	const P2 = s.P1 * s.rp;
	const st2 = makeState(2, g, s.TL, P2, 0);

	const s3 = st2.s + ds(g, s.TL, s.TH, P2, P2);
	const st3 = makeState(3, g, s.TH, P2, s3);

	const s4 = st3.s + dsIso;
	const st4 = makeState(4, g, s.TH, s.P1, s4);

	const w12 = polytropicWork(st1.P, st1.v, st2.P, st2.v, 1); // < 0
	const w34 = polytropicWork(st3.P, st3.v, st4.P, st4.v, 1); // > 0
	const qRegen = g.cp * (s.TH - s.TL);
	const q_in = w34 + (1 - s.regenerator) * qRegen;
	const q_out = -w12 + (1 - s.regenerator) * qRegen;
	const w_net = q_in - q_out;
	const eta = w_net / q_in;
	const mep = w_net / (st4.v - st2.v);

	return {
		gas: g,
		states: [st1, st2, st3, st4],
		legs: [
			{ from: st1, to: st2, kind: "isothermal", w: w12, q: w12 },
			{ from: st2, to: st3, kind: "isobaric", w: 0, q: qRegen },
			{ from: st3, to: st4, kind: "isothermal", w: w34, q: w34 },
			{ from: st4, to: st1, kind: "isobaric", w: 0, q: -qRegen },
		],
		ghosts: [],
		reversed: false,
		q_in,
		q_out,
		w_net,
		eta,
		mep,
		bwr: Math.abs(w12) / w34,
		w_c: -w12,
		w_t: w34,
		extraValues: {},
		warnings,
	};
}

function cycleLabel(s: CycleSpec): string {
	switch (s.type) {
		case "otto": return "Otto";
		case "diesel": return "Diesel";
		case "dual": return "Dual";
		case "brayton": return "Brayton";
		case "carnot": return s.mode === "refrigerator" ? "Carnot refrigerator" : s.mode === "heat_pump" ? "Carnot heat pump" : "Carnot";
		case "stirling": return "Stirling";
		case "ericsson": return "Ericsson";
	}
}

export function solveCycle(s: CycleSpec): Solution {
	const c = computeCycle(s);
	const values: Record<string, number> = {
		q_in: c.q_in,
		q_out: c.q_out,
		w_net: c.w_net,
	};
	if (c.eta !== undefined) values.eta = c.eta;
	if (c.cop !== undefined) values.cop = c.cop;
	if (c.mep !== undefined) values.mep = c.mep;
	if (c.bwr !== undefined) values.bwr = c.bwr;
	if (c.w_c !== undefined) values.w_c = c.w_c;
	if (c.w_t !== undefined) values.w_t = c.w_t;
	for (const st of c.states) {
		values[`T${st.n}`] = st.T;
		values[`P${st.n}`] = st.P;
		values[`v${st.n}`] = st.v;
		values[`s${st.n}`] = st.s;
		values[`h${st.n}`] = st.h;
	}
	for (const leg of c.legs) {
		values[`w_${leg.from.n}${leg.to.n}`] = leg.w;
		values[`q_${leg.from.n}${leg.to.n}`] = leg.q;
	}
	for (const [k, v] of Object.entries(c.extraValues)) {
		values[k] = v;
	}

	const lines: string[] = [];
	const name = cycleLabel(s);
	if (c.cop !== undefined) {
		lines.push(`${name} (${s.gas}, TH = ${sig(s.type === "carnot" ? s.TH : 0)} K, TL = ${sig(s.type === "carnot" ? s.TL : 0)} K): COP = ${sig(c.cop)}, w_in = ${sig(c.w_net)} kJ/kg`);
		lines.push(`q_L = ${sig(c.q_in)} kJ/kg, q_H = ${sig(c.q_out)} kJ/kg, w_in = q_H − q_L = ${sig(c.w_net)} kJ/kg`);
	} else {
		const etaPct = sig((c.eta ?? 0) * 100);
		const extra = c.mep !== undefined
			? `, MEP = ${sig(c.mep)} kPa`
			: c.bwr !== undefined
				? `, BWR = ${sig(c.bwr)}`
				: "";
		lines.push(`${name} (${s.gas}): η = ${etaPct}% (${sig(c.eta ?? 0)}), w_net = ${sig(c.w_net)} kJ/kg${extra}`);
		if (c.w_c !== undefined && c.w_t !== undefined) {
			lines.push(`q_in = ${sig(c.q_in)} kJ/kg, q_out = ${sig(c.q_out)} kJ/kg, w_c = ${sig(c.w_c)} kJ/kg, w_t = ${sig(c.w_t)} kJ/kg`);
		} else {
			lines.push(`q_in = ${sig(c.q_in)} kJ/kg, q_out = ${sig(c.q_out)} kJ/kg, w_net = q_in − q_out = ${sig(c.w_net)} kJ/kg`);
		}
	}

	const fmtSt = (st: StatePoint) => `${st.n} (${sig(st.T)} K, ${sig(st.P)} kPa, ${sig(st.v)} m³/kg)`;
	const half = Math.ceil(c.states.length / 2);
	lines.push(`States: ${c.states.slice(0, half).map(fmtSt).join(", ")}`);
	lines.push(`States: ${c.states.slice(half).map(fmtSt).join(", ")}`);
	lines.push(
		c.reversed
			? `Sign convention: q > 0 into gas, w > 0 by gas; CCW loop absorbs w_in = q_H − q_L.`
			: `Sign convention: q > 0 added, w > 0 done by gas; CW loop produces w_net = q_in − q_out.`,
	);

	return { values, lines, warnings: c.warnings };
}

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

type Seg = [number, number, number, number];

function textBox(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = str.length * size * LABEL_CHAR_W;
	const h = size * 1.25;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - LABEL_PAD_X, y0: y - h / 2 - LABEL_PAD_Y, x1: left + w + LABEL_PAD_X, y1: y + h / 2 + LABEL_PAD_Y };
}

function boxesOverlap(a: Box, b: Box): boolean {
	return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function boxHitsSeg(b: Box, [x1, y1, x2, y2]: Seg): boolean {
	const minX = Math.min(x1, x2);
	const maxX = Math.max(x1, x2);
	const minY = Math.min(y1, y2);
	const maxY = Math.max(y1, y2);
	if (maxX < b.x0 || minX > b.x1 || maxY < b.y0 || minY > b.y1) return false;
	const steps = Math.min(16, Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8)));
	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		const x = x1 + (x2 - x1) * t;
		const y = y1 + (y2 - y1) * t;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
}

function drawChevron(sc: Scene, pts: [number, number][]) {
	if (pts.length < 2) return;
	let totalLen = 0;
	for (let i = 1; i < pts.length; i++) {
		totalLen += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
	}
	if (totalLen < 22) return;
	const half = totalLen / 2;
	let acc = 0;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
		if (acc + segLen >= half && segLen > ZERO_TOL) {
			const frac = (half - acc) / segLen;
			const mx = a[0] + (b[0] - a[0]) * frac;
			const my = a[1] + (b[1] - a[1]) * frac;
			const ux = (b[0] - a[0]) / segLen;
			const uy = (b[1] - a[1]) / segLen;
			const sz = 5;
			const backX = mx - ux * sz;
			const backY = my - uy * sz;
			const nx = -uy * (sz * 0.65);
			const ny = ux * (sz * 0.65);
			sc.poly([[backX + nx, backY + ny], [mx, my], [backX - nx, backY - ny]], "curve");
			return;
		}
		acc += segLen;
	}
}

interface PanelPlot {
	title: string;
	xLabel: string;
	yLabel: string;
	xMin: number;
	xMax: number;
	minXTick?: number;
	yMin: number;
	yMax: number;
	legPts: [number, number][][];
	ghostPts: [number, number][][];
	statePts: { n: number; x: number; y: number }[];
	areaTag?: string;
}

function polygonCentroid(pts: [number, number][]): [number, number] | null {
	if (pts.length < 3) return null;
	let area2 = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0; i < pts.length; i++) {
		const [x0, y0] = pts[i]!;
		const [x1, y1] = pts[(i + 1) % pts.length]!;
		const cross = x0 * y1 - x1 * y0;
		area2 += cross;
		cx += (x0 + x1) * cross;
		cy += (y0 + y1) * cross;
	}
	if (Math.abs(area2) < 1e-6) return null;
	return [cx / (3 * area2), cy / (3 * area2)];
}

function pointInPolygon(px: number, py: number, pts: [number, number][]): boolean {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i]!;
		const [xj, yj] = pts[j]!;
		if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
			inside = !inside;
		}
	}
	return inside;
}

function tangentFrom(pts: [number, number][], fromStart: boolean): [number, number] {
	if (pts.length < 2) return [0, 0];
	const origin = fromStart ? pts[0]! : pts[pts.length - 1]!;
	const n = pts.length;
	for (let step = 1; step < n; step++) {
		const target = fromStart ? pts[step]! : pts[n - 1 - step]!;
		const dx = target[0] - origin[0];
		const dy = target[1] - origin[1];
		const d = Math.hypot(dx, dy);
		if (d >= 12 || step === n - 1) {
			return d > ZERO_TOL ? [dx / d, dy / d] : [0, 0];
		}
	}
	return [0, 0];
}

function drawPanel(
	sc: Scene,
	placed: Box[],
	x0: number,
	yTop: number,
	W: number,
	H: number,
	panel: PanelPlot,
) {
	const x1 = x0 + W;
	const yBot = yTop + H;
	const X = scale(panel.xMin, panel.xMax, x0, x1);
	const Y = scale(panel.yMin, panel.yMax, yBot, yTop);

	const putText = (x: number, y: number, str: string, o: { anchor?: "start" | "middle" | "end"; small?: boolean; accent?: boolean } = {}) => {
		sc.text(x, y, str, o);
		placed.push(textBox(x, y, str, o.anchor ?? "middle", !!o.small));
	};

	// Panel headers
	putText(x0, yTop - 13, panel.yLabel, { anchor: "start", small: true });
	putText(x1, yTop - 13, panel.title, { anchor: "end", small: true, accent: true });

	// Frame and dotted grid
	sc.rect(x0, yTop, W, H, "axis");
	const dotted = "stroke-width:1;stroke-dasharray:1 5";

	const yStep = niceStep(panel.yMax - panel.yMin, 5);
	let lastYTick = Infinity;
	for (const v of ticks(panel.yMin, panel.yMax, 5)) {
		const py = Y(v);
		if (py > yTop + 1 && py < yBot - 1) styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		if (Math.abs(py - lastYTick) >= 18) {
			putText(x0 - 8, py, tickLabel(v, yStep), { anchor: "end", small: true });
			lastYTick = py;
		}
	}

	const xTickMin = panel.minXTick !== undefined ? Math.max(panel.xMin, panel.minXTick) : panel.xMin;
	const xStep = niceStep(panel.xMax - xTickMin, 5);
	let lastXRight = -Infinity;
	for (const v of ticks(xTickMin, panel.xMax, 5)) {
		const px = X(v);
		if (px > x0 + 1 && px < x1 - 1) styledLine(sc, px, yTop, px, yBot, "ghost", dotted);
		sc.line(px, yBot, px, yBot + 5, "axis");
		const txt = tickLabel(v, xStep);
		const b = textBox(px, yBot + 17, txt, "middle", true);
		if (b.x0 >= lastXRight + 6) {
			putText(px, yBot + 17, txt, { small: true });
			lastXRight = b.x1;
		}
	}

	putText((x0 + x1) / 2, yBot + 36, panel.xLabel, { small: true });

	// Shaded closed loop for w_net
	const screenLegs: [number, number][][] = panel.legPts.map((pts) => pts.map(([vx, vy]) => [X(vx), Y(vy)] as [number, number]));
	const loopPts: [number, number][] = [];
	for (const seg of screenLegs) {
		for (let i = 0; i < seg.length; i++) {
			const pt = seg[i]!;
			const prev = loopPts[loopPts.length - 1];
			if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.25) {
				loopPts.push(pt);
			}
		}
	}
	if (loopPts.length >= 3) {
		sc.poly(loopPts, "fill", true);
	}

	// Dashed ghost curves (isentropic references or regenerator link)
	for (const gPts of panel.ghostPts) {
		if (gPts.length >= 2) {
			const sg = gPts.map(([vx, vy]) => [X(vx), Y(vy)] as [number, number]);
			styledPath(sc, sg, "ghost", "stroke-width:1.4;stroke-dasharray:5 4");
		}
	}

	// Solid cycle curves + directional chevrons + segment list for label avoidance
	const curveSegs: Seg[] = [];
	for (const seg of screenLegs) {
		styledPath(sc, seg, "curve", "stroke-width:2.2");
		drawChevron(sc, seg);
		const stride = Math.max(1, Math.floor(seg.length / 10));
		for (let i = 0; i < seg.length - 1; i += stride) {
			const j = Math.min(seg.length - 1, i + stride);
			curveSegs.push([seg[i]![0], seg[i]![1], seg[j]![0], seg[j]![1]]);
		}
	}

	// State dots
	const screenStates = panel.statePts.map((st) => ({ n: st.n, px: X(st.x), py: Y(st.y) }));
	for (const st of screenStates) {
		sc.dot(st.px, st.py, 3.6);
	}

	// True area centroid of shaded loop
	const polyC = polygonCentroid(loopPts);
	const cx = polyC ? polyC[0] : screenStates.reduce((a, p) => a + p.px, 0) / Math.max(1, screenStates.length);
	const cy = polyC ? polyC[1] : screenStates.reduce((a, p) => a + p.py, 0) / Math.max(1, screenStates.length);

	// Place state numbers outside each corner using incident curve tangents
	const maxRight = x1 + 26;
	const minLeft = x0 - 2;
	const minTop = yTop - 6;
	const maxBot = yBot + 4;
	const radii = [14, 20, 27, 36, 46];
	const offsets = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180];

	for (let idx = 0; idx < screenStates.length; idx++) {
		const st = screenStates[idx]!;
		const prev = screenStates[(idx - 1 + screenStates.length) % screenStates.length]!;
		const next = screenStates[(idx + 1) % screenStates.length]!;

		// Find legs starting or ending at this state dot
		let sumTx = 0;
		let sumTy = 0;
		for (const leg of screenLegs) {
			if (leg.length < 2) continue;
			const first = leg[0]!;
			const last = leg[leg.length - 1]!;
			if (Math.hypot(first[0] - st.px, first[1] - st.py) < 2) {
				const [tx, ty] = tangentFrom(leg, true);
				sumTx += tx;
				sumTy += ty;
			}
			if (Math.hypot(last[0] - st.px, last[1] - st.py) < 2) {
				const [tx, ty] = tangentFrom(leg, false);
				sumTx += tx;
				sumTy += ty;
			}
		}

		// Exterior bisector points opposite to the sum of incident curve tangents
		let dx = -sumTx;
		let dy = -sumTy;
		if (Math.hypot(dx, dy) < 0.15) {
			dx = st.px - cx;
			dy = st.py - cy;
		}
		const dNorm = Math.hypot(dx, dy);
		if (dNorm > ZERO_TOL) {
			dx /= dNorm;
			dy /= dNorm;
		}
		// Bias slightly away from very close neighbouring state dot
		const dPrev = Math.hypot(st.px - prev.px, st.py - prev.py);
		const dNext = Math.hypot(st.px - next.px, st.py - next.py);
		if (dPrev < 28 && dPrev > ZERO_TOL) {
			dx += ((st.px - prev.px) / dPrev) * 0.9;
			dy += ((st.py - prev.py) / dPrev) * 0.9;
		}
		if (dNext < 28 && dNext > ZERO_TOL) {
			dx += ((st.px - next.px) / dNext) * 0.9;
			dy += ((st.py - next.py) / dNext) * 0.9;
		}
		const baseAngle = Math.hypot(dx, dy) > ZERO_TOL ? Math.atan2(dy, dx) : -Math.PI / 4;
		const txt = String(st.n);

		let best: { x: number; y: number; r: number; box: Box; score: number } | null = null;
		for (const r of radii) {
			for (const degOff of offsets) {
				const a = baseAngle + rad(degOff);
				const lx = st.px + Math.cos(a) * r;
				const ly = st.py + Math.sin(a) * r;
				const box = textBox(lx, ly, txt, "middle", true);
				if (placed.some((p) => boxesOverlap(box, p))) continue;
				if (box.x0 < minLeft || box.x1 > maxRight || box.y0 < minTop || box.y1 > maxBot) continue;

				let score = r * 1.1 + Math.abs(degOff) * 0.1;
				if (box.x0 < x0 + 2 || box.x1 > x1 - 2 || box.y0 < yTop + 2 || box.y1 > yBot - 2) score += 16;
				if (pointInPolygon(lx, ly, loopPts)) score += 14;
				for (const seg of curveSegs) {
					if (boxHitsSeg(box, seg)) score += 18;
				}
				for (const other of screenStates) {
					if (other.n === st.n) continue;
					const dist = Math.hypot(lx - other.px, ly - other.py);
					if (dist < 14) score += 25;
				}
				if (!best || score < best.score) {
					best = { x: lx, y: ly, r, box, score };
				}
			}
			if (best && best.score < 22) break;
		}

		// Fallback if plot corner is unusually crowded: scan inside frame with no placed overlap
		if (!best) {
			outer: for (let r = 14; r <= 80; r += 8) {
				for (let k = 0; k < 16; k++) {
					const a = baseAngle + (k * Math.PI) / 8;
					const lx = st.px + Math.cos(a) * r;
					const ly = st.py + Math.sin(a) * r;
					const box = textBox(lx, ly, txt, "middle", true);
					if (box.x0 >= x0 && box.x1 <= maxRight && !placed.some((p) => boxesOverlap(box, p))) {
						best = { x: lx, y: ly, r, box, score: r };
						break outer;
					}
				}
			}
		}

		if (best) {
			if (best.r >= 25) {
				const ux = (best.x - st.px) / best.r;
				const uy = (best.y - st.py) / best.r;
				sc.line(st.px + ux * 5, st.py + uy * 5, best.x - ux * 8, best.y - uy * 8, "thin");
			}
			putText(best.x, best.y, txt, { small: true });
		}
	}

	// Optional shaded-area tag strictly inside the shaded loop and clear of curves/labels
	if (panel.areaTag && loopPts.length >= 3) {
		const box = textBox(cx, cy, panel.areaTag, "middle", true);
		const insideFrame = box.x0 >= x0 + 6 && box.x1 <= x1 - 6 && box.y0 >= yTop + 6 && box.y1 <= yBot - 6;
		const cornersInside =
			pointInPolygon(cx, cy, loopPts) &&
			pointInPolygon(box.x0 + 2, box.y0 + 2, loopPts) &&
			pointInPolygon(box.x1 - 2, box.y0 + 2, loopPts) &&
			pointInPolygon(box.x0 + 2, box.y1 - 2, loopPts) &&
			pointInPolygon(box.x1 - 2, box.y1 - 2, loopPts);
		const clearOfLabels = !placed.some((p) => boxesOverlap(box, p));
		const clearOfCurves = !curveSegs.some((seg) => boxHitsSeg(box, seg));
		if (insideFrame && cornersInside && clearOfLabels && clearOfCurves) {
			putText(cx, cy, panel.areaTag, { small: true, accent: true });
		}
	}
}

export function drawCycle(s: CycleSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const placed: Box[] = [];
	const c = computeCycle(s);

	const sampled = c.legs.map((leg) => sampleLeg(leg, c.gas));
	const allPvPts = [...sampled.flatMap((l) => l.pv), ...c.ghosts.flatMap((g) => g.pv)];
	const allTsPts = [...sampled.flatMap((l) => l.ts), ...c.ghosts.flatMap((g) => g.ts)];

	const pRawMax = Math.max(...allPvPts.map((p) => p[1]), 1);
	const useMpa = pRawMax >= 5000;
	const pScale = useMpa ? 0.001 : 1;
	const pUnit = useMpa ? "MPa" : "kPa";

	const vMaxData = Math.max(...allPvPts.map((p) => p[0]));
	const pMaxScaled = pRawMax * pScale;
	const vRange = niceRange(0, vMaxData * 1.12, 5);
	const pRange = niceRange(0, pMaxScaled * 1.12, 5);

	const sVals = allTsPts.map((p) => p[0]);
	const tVals = allTsPts.map((p) => p[1]);
	const sMinData = Math.min(...sVals);
	const sMaxData = Math.max(...sVals);
	const sSpan = Math.max(sMaxData - sMinData, 0.05);
	const tMinData = Math.min(...tVals);
	const tMaxData = Math.max(...tVals);
	const tSpan = Math.max(tMaxData - tMinData, 50);

	const sRange = niceRange(0, sMaxData + 0.14 * sSpan, 5);
	const sPadLeft = 0.08 * (sRange.hi - sRange.lo);
	const tRange = niceRange(Math.max(0, tMinData - 0.18 * tSpan), tMaxData + 0.15 * tSpan, 5);

	const x0 = 60;
	const W = 350;
	const H = 180;
	const yTop1 = 48;
	const yTop2 = yTop1 + H + 76;

	// Concise title above top panel
	const shortName = s.type === "carnot" && s.mode === "refrigerator"
		? "Carnot fridge"
		: s.type === "carnot" && s.mode === "heat_pump"
			? "Carnot HP"
			: cycleLabel(s);
	const metric = c.cop !== undefined
		? `COP = ${sig(c.cop)}, w_in = ${sig(c.w_net)} kJ/kg`
		: `η = ${sig((c.eta ?? 0) * 100)}%, w_net = ${sig(c.w_net)} kJ/kg`;
	const header = `${shortName} (${s.gas}): ${metric}`;
	sc.text((x0 + x0 + W) / 2, 14, header, { small: true });
	placed.push(textBox((x0 + x0 + W) / 2, 14, header, "middle", true));

	drawPanel(sc, placed, x0, yTop1, W, H, {
		title: "P–v diagram",
		yLabel: `P (${pUnit})`,
		xLabel: "v (m³/kg)",
		xMin: vRange.lo,
		xMax: vRange.hi,
		yMin: pRange.lo,
		yMax: pRange.hi,
		legPts: sampled.map((l) => l.pv.map(([v, P]) => [v, P * pScale] as [number, number])),
		ghostPts: c.ghosts.map((g) => g.pv.map(([v, P]) => [v, P * pScale] as [number, number])),
		statePts: c.states.map((st) => ({ n: st.n, x: st.v, y: st.P * pScale })),
		areaTag: c.reversed ? "w_in" : "w_net",
	});

	drawPanel(sc, placed, x0, yTop2, W, H, {
		title: "T–s diagram",
		yLabel: "T (K)",
		xLabel: "Δs (kJ/(kg·K))",
		xMin: sRange.lo - sPadLeft,
		xMax: sRange.hi,
		minXTick: 0,
		yMin: tRange.lo,
		yMax: tRange.hi,
		legPts: sampled.map((l) => l.ts),
		ghostPts: c.ghosts.map((g) => g.ts),
		statePts: c.states.map((st) => ({ n: st.n, x: st.s, y: st.T })),
		areaTag: c.reversed ? "w_in" : "w_net",
	});

	// Short footer note with key secondary metric
	const footY = yTop2 + H + 58;
	const footText = c.mep !== undefined
		? `q_in = ${sig(c.q_in)} kJ/kg, MEP = ${sig(c.mep)} kPa`
		: c.bwr !== undefined
			? `q_in = ${sig(c.q_in)} kJ/kg, BWR = ${sig(c.bwr)}`
			: `q_L = ${sig(c.q_in)} kJ/kg, q_H = ${sig(c.q_out)} kJ/kg`;
	sc.text((x0 + x0 + W) / 2, footY, minus(footText), { small: true });

	return sc.finish(theme, id);
}

function roundTo(v: number, step: number): number {
	return Number((Math.round(v / step) * step).toFixed(4));
}

function braytonRpLimit(s: BraytonSpec): number {
	const g = gasOf(s.gas);
	const okAt = (rp: number): boolean => {
		const T2s = TfromPratio(s.T1, rp, g.gamma);
		const T2 = s.T1 + (T2s - s.T1) / s.eta_c;
		if (T2 >= s.T3 * 0.94) return false;
		const T4s = TfromPratio(s.T3, 1 / rp, g.gamma);
		const T4 = s.T3 - s.eta_t * (s.T3 - T4s);
		if (s.regenerator > 0 && T4 <= T2 * 1.04) return false;
		if (s.eta_c < 1 || s.eta_t < 1) {
			const wc = g.cp * (T2 - s.T1);
			const wt = g.cp * (s.T3 - T4);
			if (wt <= wc * 1.02) return false;
		}
		return true;
	};
	let lo = s.rp;
	let hi = Math.max(s.rp, Math.min(25, Math.ceil(s.rp * 1.8)));
	if (okAt(hi)) return hi;
	for (let i = 0; i < MAX_BISECT_ITERS; i++) {
		const mid = (lo + hi) / 2;
		if (okAt(mid)) lo = mid;
		else hi = mid;
	}
	return Math.max(s.rp, Math.floor(lo * 2) / 2);
}

export function cycleControls(s: CycleSpec): Control[] {
	const g = gasOf(s.gas);

	if (s.type === "otto") {
		let rMax = Math.min(24, Math.max(16, Math.ceil(s.r * 1.5)));
		if (s.heatMode === "T3" && s.T3 !== undefined) {
			const lim = (0.9 * (s.T3 / s.T1)) ** (1 / (g.gamma - 1));
			rMax = Math.max(s.r, Math.min(rMax, Math.floor(lim * 2) / 2));
		}
		const rMin = Math.min(s.r, Math.max(2, roundTo(s.r * 0.4, 0.5)));
		const out: Control[] = [
			{ key: "r", label: "Compression ratio r", min: rMin, max: Math.max(rMax, rMin + 0.5), step: 0.5, value: s.r, unit: "", play: true },
		];
		if (s.heatMode === "q_in" && s.q_in !== undefined) {
			const qMin = Math.min(s.q_in, Math.max(200, roundTo(s.q_in * 0.35, 50)));
			const qMax = Math.max(s.q_in, Math.max(2500, roundTo(s.q_in * 1.5, 50)));
			out.push({ key: "q_in", label: "Heat input q_in", min: qMin, max: qMax, step: 50, value: s.q_in, unit: "kJ/kg" });
		} else if (s.T3 !== undefined) {
			const T2 = isentropicT(s.T1, s.r, g.gamma);
			const tMin = Math.min(s.T3, Math.ceil((T2 * 1.15) / 50) * 50);
			const tMax = Math.max(s.T3, Math.ceil((s.T3 * 1.4) / 50) * 50);
			out.push({ key: "T3", label: "Max temperature T3", min: tMin, max: Math.max(tMax, tMin + 50), step: 50, value: s.T3, unit: "K" });
		}
		return out;
	}

	if (s.type === "diesel") {
		const rMin = Math.min(s.r, Math.max(Math.ceil((s.rc + 1) * 2) / 2, Math.floor(s.r * 0.55)));
		const rMax = Math.min(30, Math.max(24, Math.ceil(s.r * 1.3)));
		const rcMin = Math.min(s.rc, 1.2);
		const rcMax = Math.max(s.rc, Math.min(4, Math.floor(s.r * 0.45 * 10) / 10));
		return [
			{ key: "r", label: "Compression ratio r", min: rMin, max: Math.max(rMax, rMin + 0.5), step: 0.5, value: s.r, unit: "", play: true },
			{ key: "rc", label: "Cutoff ratio rc", min: rcMin, max: Math.max(rcMax, rcMin + 0.1), step: 0.1, value: s.rc, unit: "" },
		];
	}

	if (s.type === "dual") {
		const rMin = Math.min(s.r, Math.max(Math.ceil((s.rc + 1) * 2) / 2, Math.floor(s.r * 0.6)));
		const rMax = Math.min(30, Math.max(22, Math.ceil(s.r * 1.3)));
		const rpMin = Math.min(s.rp_cv, 1.1);
		const rpMax = Math.max(s.rp_cv, Math.min(4, roundTo(s.rp_cv * 1.6, 0.1)));
		const rcMin = Math.min(s.rc, 1.1);
		const rcMax = Math.max(s.rc, Math.min(4, Math.floor(s.r * 0.45 * 10) / 10));
		return [
			{ key: "r", label: "Compression ratio r", min: rMin, max: Math.max(rMax, rMin + 0.5), step: 0.5, value: s.r, unit: "", play: true },
			{ key: "rp_cv", label: "Pressure ratio rp_cv", min: rpMin, max: Math.max(rpMax, rpMin + 0.1), step: 0.1, value: s.rp_cv, unit: "" },
			{ key: "rc", label: "Cutoff ratio rc", min: rcMin, max: Math.max(rcMax, rcMin + 0.1), step: 0.1, value: s.rc, unit: "" },
		];
	}

	if (s.type === "brayton") {
		const rpMin = Math.min(s.rp, 2);
		const rpMax = braytonRpLimit(s);
		const T2s = TfromPratio(s.T1, s.rp, g.gamma);
		const T2 = s.T1 + (T2s - s.T1) / s.eta_c;
		const k = (g.gamma - 1) / g.gamma;
		let t3Floor = T2 * 1.2;
		if (s.regenerator > 0) {
			const expFactor = 1 - s.eta_t * (1 - s.rp ** (-k));
			if (expFactor > 0.05) t3Floor = Math.max(t3Floor, (T2 * 1.08) / expFactor);
		}
		const t3Min = Math.min(s.T3, Math.ceil(t3Floor / 50) * 50);
		const t3Max = Math.max(s.T3, Math.min(3000, Math.max(2000, Math.ceil((s.T3 * 1.3) / 50) * 50)));
		const out: Control[] = [
			{ key: "rp", label: "Pressure ratio rp", min: rpMin, max: Math.max(rpMax, rpMin + 0.5), step: 0.5, value: s.rp, unit: "", play: true },
			{ key: "T3", label: "Turbine inlet T3", min: t3Min, max: Math.max(t3Max, t3Min + 50), step: 50, value: s.T3, unit: "K" },
		];
		if (s.regenerator > 0) {
			out.push({ key: "regenerator", label: "Regenerator ε", min: 0, max: 1, step: 0.05, value: s.regenerator, unit: "" });
		}
		return out;
	}

	if (s.type === "carnot") {
		const thMin = Math.min(s.TH, Math.ceil((s.TL * 1.15) / 10) * 10);
		const thMax = Math.max(s.TH, Math.ceil((s.TH * 1.5) / 50) * 50);
		const tlMin = Math.min(s.TL, Math.max(100, Math.floor((s.TL * 0.6) / 10) * 10));
		const tlMax = Math.max(s.TL, Math.floor((s.TH * 0.85) / 10) * 10);
		const rMin = Math.min(s.r, 1.3);
		const rMax = Math.max(s.r, Math.min(8, roundTo(s.r * 1.8, 0.1)));
		return [
			{ key: "TH", label: "Hot temperature TH", min: thMin, max: Math.max(thMax, thMin + 10), step: 10, value: s.TH, unit: "K", play: true },
			{ key: "TL", label: "Cold temperature TL", min: tlMin, max: Math.max(tlMax, tlMin + 10), step: 10, value: s.TL, unit: "K" },
			{ key: "r", label: "Isothermal ratio r", min: rMin, max: Math.max(rMax, rMin + 0.1), step: 0.1, value: s.r, unit: "" },
		];
	}

	if (s.type === "stirling") {
		const rMin = Math.min(s.r, 1.3);
		const rMax = Math.max(s.r, Math.min(10, roundTo(s.r * 2, 0.1)));
		const thMin = Math.min(s.TH, Math.ceil((s.TL * 1.15) / 10) * 10);
		const thMax = Math.max(s.TH, Math.ceil((s.TH * 1.5) / 50) * 50);
		const tlMin = Math.min(s.TL, Math.max(100, Math.floor((s.TL * 0.6) / 10) * 10));
		const tlMax = Math.max(s.TL, Math.floor((s.TH * 0.85) / 10) * 10);
		return [
			{ key: "r", label: "Volume ratio r", min: rMin, max: Math.max(rMax, rMin + 0.1), step: 0.1, value: s.r, unit: "", play: true },
			{ key: "TH", label: "Hot temperature TH", min: thMin, max: Math.max(thMax, thMin + 10), step: 10, value: s.TH, unit: "K" },
			{ key: "TL", label: "Cold temperature TL", min: tlMin, max: Math.max(tlMax, tlMin + 10), step: 10, value: s.TL, unit: "K" },
		];
	}

	// ericsson
	const rpMin = Math.min(s.rp, 1.5);
	const rpMax = Math.max(s.rp, Math.min(20, Math.ceil(s.rp * 2)));
	const thMin = Math.min(s.TH, Math.ceil((s.TL * 1.15) / 10) * 10);
	const thMax = Math.max(s.TH, Math.ceil((s.TH * 1.5) / 50) * 50);
	const tlMin = Math.min(s.TL, Math.max(100, Math.floor((s.TL * 0.6) / 10) * 10));
	const tlMax = Math.max(s.TL, Math.floor((s.TH * 0.85) / 10) * 10);
	return [
		{ key: "rp", label: "Pressure ratio rp", min: rpMin, max: Math.max(rpMax, rpMin + 0.5), step: 0.5, value: s.rp, unit: "", play: true },
		{ key: "TH", label: "Hot temperature TH", min: thMin, max: Math.max(thMax, thMin + 10), step: 10, value: s.TH, unit: "K" },
		{ key: "TL", label: "Cold temperature TL", min: tlMin, max: Math.max(tlMax, tlMin + 10), step: 10, value: s.TL, unit: "K" },
	];
}

export function applyCycle(s: CycleSpec, key: string, v: number): CycleSpec {
	if (!Number.isFinite(v)) return s;
	const g = gasOf(s.gas);

	if (s.type === "otto") {
		if (key === "r") {
			let r = Math.min(MAX_RATIO - 1, Math.max(1.2, v));
			if (s.heatMode === "T3" && s.T3 !== undefined) {
				const maxR = (0.95 * (s.T3 / s.T1)) ** (1 / (g.gamma - 1));
				r = Math.min(r, Math.max(1.2, maxR));
			}
			return { ...s, r };
		}
		if (key === "q_in" && s.heatMode === "q_in") return { ...s, q_in: Math.max(10, v) };
		if (key === "T3" && s.heatMode === "T3") {
			const T2 = isentropicT(s.T1, s.r, g.gamma);
			return { ...s, T3: Math.min(MAX_T_K, Math.max(T2 * 1.05, v)) };
		}
		return s;
	}

	if (s.type === "diesel") {
		if (key === "r") return { ...s, r: Math.min(MAX_RATIO - 1, Math.max(s.rc * 1.05, 1.5, v)) };
		if (key === "rc") return { ...s, rc: Math.min(s.r * 0.92, Math.max(1.05, v)) };
		return s;
	}

	if (s.type === "dual") {
		if (key === "r") return { ...s, r: Math.min(MAX_RATIO - 1, Math.max(s.rc * 1.05, 1.5, v)) };
		if (key === "rp_cv") return { ...s, rp_cv: Math.min(MAX_RP - 1, Math.max(1.05, v)) };
		if (key === "rc") return { ...s, rc: Math.min(s.r * 0.92, Math.max(1.05, v)) };
		return s;
	}

	if (s.type === "brayton") {
		if (key === "rp") {
			const rp = Math.min(MAX_RP - 1, Math.max(1.2, v));
			const T2s = TfromPratio(s.T1, rp, g.gamma);
			const T2 = s.T1 + (T2s - s.T1) / s.eta_c;
			const T3 = Math.max(s.T3, T2 * 1.05);
			return { ...s, rp, T3 };
		}
		if (key === "T3") {
			const T2s = TfromPratio(s.T1, s.rp, g.gamma);
			const T2 = s.T1 + (T2s - s.T1) / s.eta_c;
			return { ...s, T3: Math.min(MAX_T_K, Math.max(T2 * 1.05, v)) };
		}
		if (key === "regenerator") return { ...s, regenerator: Math.min(1, Math.max(0, v)) };
		return s;
	}

	if (s.type === "carnot") {
		if (key === "TH") return { ...s, TH: Math.min(MAX_T_K, Math.max(s.TL * 1.05, v)) };
		if (key === "TL") return { ...s, TL: Math.min(s.TH * 0.95, Math.max(MIN_T_K, v)) };
		if (key === "r") return { ...s, r: Math.min(MAX_RATIO - 1, Math.max(1.1, v)) };
		return s;
	}

	if (s.type === "stirling") {
		if (key === "r") return { ...s, r: Math.min(MAX_RATIO - 1, Math.max(1.1, v)) };
		if (key === "TH") return { ...s, TH: Math.min(MAX_T_K, Math.max(s.TL * 1.05, v)) };
		if (key === "TL") return { ...s, TL: Math.min(s.TH * 0.95, Math.max(MIN_T_K, v)) };
		return s;
	}

	// ericsson
	if (key === "rp") return { ...s, rp: Math.min(MAX_RP - 1, Math.max(1.1, v)) };
	if (key === "TH") return { ...s, TH: Math.min(MAX_T_K, Math.max(s.TL * 1.05, v)) };
	if (key === "TL") return { ...s, TL: Math.min(s.TH * 0.95, Math.max(MIN_T_K, v)) };
	return s;
}

export const cycleDef: KindDef<CycleSpec> = {
	kind: "cycle",
	parse: parseCycle,
	solve: solveCycle,
	draw: drawCycle,
	controls: cycleControls,
	apply: applyCycle,
	summary: "cycle: thermodynamic cycles (Otto, Diesel, Dual, Brayton, Carnot, Stirling) P-v & T-s",
	valueNames: ["eta", "cop", "w_net", "q_in", "q_out", "mep", "bwr", "w_*", "q_*", "T*", "P*", "v*", "s*", "h*"],
	topics: ["thermodynamics", "Otto cycle", "Diesel cycle", "Dual cycle", "Brayton cycle", "Carnot cycle", "Stirling cycle", "Ericsson cycle", "P-v diagram", "T-s diagram", "heat engines"],
};
