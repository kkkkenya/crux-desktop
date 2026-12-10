/**
 * Ideal-gas air-standard thermodynamic relations in consistent SI-kilo units
 * (T in K, P in kPa, v in m³/kg, R/cp/cv/ds in kJ/(kg·K), work in kJ/kg).
 *
 * Sign conventions:
 * - Volume ratio r = v1 / v2 (> 1 for compression, 0 < r < 1 for expansion).
 * - Pressure ratio pr = P2 / P1 (> 1 for compression, 0 < pr < 1 for expansion).
 * - Entropy change ds = s2 - s1 (positive for entropy increase from state 1 to 2).
 * - Boundary work w = ∫ P dv (positive for expansion / work done by the gas,
 *   negative for compression / work done on the gas).
 */
import { SpecError } from "./types.ts";

/** Threshold on |n - 1| below which polytropic work uses the isothermal limit. */
const ISOTHERMAL_N_TOL = 1e-8;

/** Relative difference |(a - b) / b| below which ln(a / b) uses log1p for accuracy. */
const LOG1P_REL_THRESHOLD = 0.25;

export interface Gas {
	/** Specific gas constant R in kJ/(kg·K). */
	readonly R: number;
	/** Constant-pressure specific heat cp in kJ/(kg·K). */
	readonly cp: number;
	/** Constant-volume specific heat cv in kJ/(kg·K). */
	readonly cv: number;
	/** Specific heat ratio gamma = cp / cv (dimensionless, > 1). */
	readonly gamma: number;
}

/** Standard ideal-gas constants at ~300 K in kJ/(kg·K). */
export const GASES: Readonly<Record<string, Gas>> & { readonly air: Gas } = Object.freeze({
	air: Object.freeze({ R: 0.287, cp: 1.005, cv: 0.718, gamma: 1.4 }),
	nitrogen: Object.freeze({ R: 0.2968, cp: 1.039, cv: 0.743, gamma: 1.4 }),
	oxygen: Object.freeze({ R: 0.2598, cp: 0.918, cv: 0.658, gamma: 1.395 }),
	helium: Object.freeze({ R: 2.0769, cp: 5.1926, cv: 3.1156, gamma: 1.667 }),
	argon: Object.freeze({ R: 0.2081, cp: 0.5203, cv: 0.3122, gamma: 1.667 }),
	co2: Object.freeze({ R: 0.1889, cp: 0.846, cv: 0.657, gamma: 1.289 }),
	hydrogen: Object.freeze({ R: 4.124, cp: 14.307, cv: 10.183, gamma: 1.405 }),
});

function assertFinite(value: number, label: string): void {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new SpecError(`${label} must be a finite number, got ${value}.`);
	}
}

function assertPositive(value: number, label: string): void {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		throw new SpecError(`${label} must be a positive finite number, got ${value}.`);
	}
}

function assertGamma(gamma: number): void {
	if (typeof gamma !== "number" || !Number.isFinite(gamma) || gamma <= 1) {
		throw new SpecError(`Specific heat ratio gamma must be greater than 1, got ${gamma}.`);
	}
}

function assertFiniteResult(value: number, label: string): number {
	if (!Number.isFinite(value)) {
		throw new SpecError(`${label} overflowed to a non-finite number.`);
	}
	return value === 0 ? 0 : value;
}

function logRatio(a: number, b: number): number {
	const rel = (a - b) / b;
	return Math.abs(rel) < LOG1P_REL_THRESHOLD ? Math.log1p(rel) : Math.log(a / b);
}

/** Final temperature T2 = T1 · r^(gamma - 1) for an isentropic process with volume ratio r = v1 / v2. */
export function isentropicT(T1: number, r: number, gamma: number): number {
	assertPositive(T1, "Initial temperature T1");
	assertPositive(r, "Volume ratio r");
	assertGamma(gamma);
	return assertFiniteResult(T1 * r ** (gamma - 1), "Isentropic temperature");
}

/** Final pressure P2 = P1 · r^gamma for an isentropic process with volume ratio r = v1 / v2. */
export function isentropicP(P1: number, r: number, gamma: number): number {
	assertPositive(P1, "Initial pressure P1");
	assertPositive(r, "Volume ratio r");
	assertGamma(gamma);
	return assertFiniteResult(P1 * r ** gamma, "Isentropic pressure");
}

/** Final temperature T2 = T1 · pr^((gamma - 1) / gamma) for an isentropic process with pressure ratio pr = P2 / P1. */
export function TfromPratio(T1: number, pr: number, gamma: number): number {
	assertPositive(T1, "Initial temperature T1");
	assertPositive(pr, "Pressure ratio P2/P1");
	assertGamma(gamma);
	return assertFiniteResult(T1 * pr ** ((gamma - 1) / gamma), "Isentropic temperature");
}

/** Specific entropy change ds = cp ln(T2 / T1) - R ln(P2 / P1) in kJ/(kg·K). */
export function ds(gas: Pick<Gas, "R" | "cp">, T1: number, T2: number, P1: number, P2: number): number {
	if (typeof gas !== "object" || gas === null) {
		throw new SpecError("Gas properties must be provided as an object.");
	}
	assertPositive(gas.cp, "Specific heat cp");
	assertPositive(gas.R, "Gas constant R");
	assertPositive(T1, "Initial temperature T1");
	assertPositive(T2, "Final temperature T2");
	assertPositive(P1, "Initial pressure P1");
	assertPositive(P2, "Final pressure P2");
	return assertFiniteResult(gas.cp * logRatio(T2, T1) - gas.R * logRatio(P2, P1), "Entropy change");
}

/** Polytropic specific boundary work ∫ P dv in kJ/kg; uses P1 v1 ln(v2 / v1) when |n - 1| <= ISOTHERMAL_N_TOL. */
export function polytropicWork(P1: number, v1: number, P2: number, v2: number, n: number): number {
	assertPositive(P1, "Initial pressure P1");
	assertPositive(v1, "Initial specific volume v1");
	assertPositive(P2, "Final pressure P2");
	assertPositive(v2, "Final specific volume v2");
	assertFinite(n, "Polytropic exponent n");
	const w = Math.abs(n - 1) <= ISOTHERMAL_N_TOL
		? P1 * v1 * logRatio(v2, v1)
		: (P2 * v2 - P1 * v1) / (1 - n);
	return assertFiniteResult(w, "Polytropic work");
}

/** Ideal-gas specific volume v = R T / P in m³/kg. */
export function specificVolume(gas: Pick<Gas, "R">, T: number, P: number): number {
	if (typeof gas !== "object" || gas === null) {
		throw new SpecError("Gas properties must be provided as an object.");
	}
	assertPositive(gas.R, "Gas constant R");
	assertPositive(T, "Temperature T");
	assertPositive(P, "Pressure P");
	return assertFiniteResult((gas.R * T) / P, "Specific volume");
}
