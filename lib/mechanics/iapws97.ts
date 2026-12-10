/**
 * Water and steam thermodynamic properties from the Revised Release on the
 * IAPWS Industrial Formulation 1997 (IAPWS-IF97, Wagner et al., 2007):
 * regions 1 (liquid), 2 (vapour, basic equation only, excluding the metastable
 * region), and 4 (saturation line), plus the B23 boundary between regions 2 and 3.
 * Regions 3 and 5 are not covered and throw SpecError.
 *
 * Units: p in MPa, T in K, h and u in kJ/kg, s in kJ/(kg·K), v in m³/kg.
 * Valid range: 273.15 K <= T <= 1073.15 K, 0 < p <= 100 MPa (excluding region 3).
 */
import { SpecError } from "./types.ts";

/** Specific gas constant of ordinary water in kJ/(kg·K) (IAPWS-IF97 Section 2). */
const R_WATER = 0.461526;

const T_MIN = 273.15;
const T_B13 = 623.15;
const T_CRIT = 647.096;
const T_B23_MAX = 863.15;
const T_MAX = 1073.15;
const P_CRIT = 22.064;
const P_MAX = 100;

/** Relative tolerance on region boundaries to absorb floating-point round-trips. */
const SAT_BOUNDARY_REL_TOL = 1e-9;
/** Relative tolerance on B23 to absorb the 1.1e-8 offset at (863.15 K, 100 MPa). */
const B23_BOUNDARY_REL_TOL = 1e-7;

const MAX_NEWTON_ITERS = 64;
const INV_REL_TOL = 1e-12;

export interface SteamProps {
	v: number;
	h: number;
	s: number;
	u: number;
}

export interface SatProps {
	T: number;
	hf: number;
	hg: number;
	sf: number;
	sg: number;
	vf: number;
	vg: number;
}

interface EvalProps extends SteamProps {
	cp: number;
}

/** IAPWS-IF97 Table 1: B23-equation coefficients (boundary between regions 2 and 3). */
const B23_N1 = 0.34805185628969e3;
const B23_N2 = -0.11671859879975e1;
const B23_N3 = 0.10192970039326e-2;
const B23_N4 = 0.57254459862746e3;
const B23_N5 = 0.13918839778870e2;

/** IAPWS-IF97 Table 2: Region 1 basic equation (I_i, J_i, n_i), 34 terms. */
const REG1_P_STAR = 16.53;
const REG1_T_STAR = 1386;
const REG1_TERMS: readonly (readonly [number, number, number])[] = [
	[0, -2, 0.14632971213167],
	[0, -1, -0.84548187169114],
	[0, 0, -0.37563603672040e1],
	[0, 1, 0.33855169168385e1],
	[0, 2, -0.95791963387872],
	[0, 3, 0.15772038513228],
	[0, 4, -0.16616417199501e-1],
	[0, 5, 0.81214629983568e-3],
	[1, -9, 0.28319080123804e-3],
	[1, -7, -0.60706301565874e-3],
	[1, -1, -0.18990068218419e-1],
	[1, 0, -0.32529748770505e-1],
	[1, 1, -0.21841717175414e-1],
	[1, 3, -0.52838357969930e-4],
	[2, -3, -0.47184321073267e-3],
	[2, 0, -0.30001780793026e-3],
	[2, 1, 0.47661393906987e-4],
	[2, 3, -0.44141845330846e-5],
	[2, 17, -0.72694996297594e-15],
	[3, -4, -0.31679644845054e-4],
	[3, 0, -0.28270797985312e-5],
	[3, 6, -0.85205128120103e-9],
	[4, -5, -0.22425281908000e-5],
	[4, -2, -0.65171222895601e-6],
	[4, 10, -0.14341729937924e-12],
	[5, -8, -0.40516996860117e-6],
	[8, -11, -0.12734301741641e-8],
	[8, -6, -0.17424871230634e-9],
	[21, -29, -0.68762131295531e-18],
	[23, -31, 0.14478307828521e-19],
	[29, -38, 0.26335781662795e-22],
	[30, -39, -0.11947622640071e-22],
	[31, -40, 0.18228094581404e-23],
	[32, -41, -0.93537087292458e-25],
];

/** IAPWS-IF97 Table 10: Region 2 ideal-gas part (J_i^o, n_i^o), 9 terms. */
const REG2_P_STAR = 1;
const REG2_T_STAR = 540;
const REG2_IDEAL_TERMS: readonly (readonly [number, number])[] = [
	[0, -0.96927686500217e1],
	[1, 0.10086655968018e2],
	[-5, -0.56087911283020e-2],
	[-4, 0.71452738081455e-1],
	[-3, -0.40710498223928],
	[-2, 0.14240819171444e1],
	[-1, -0.43839511319450e1],
	[2, -0.28408632460772],
	[3, 0.21268463753307e-1],
];

/** IAPWS-IF97 Table 11: Region 2 residual part (I_i, J_i, n_i), 43 terms. */
const REG2_RES_TERMS: readonly (readonly [number, number, number])[] = [
	[1, 0, -0.17731742473213e-2],
	[1, 1, -0.17834862292358e-1],
	[1, 2, -0.45996013696365e-1],
	[1, 3, -0.57581259083432e-1],
	[1, 6, -0.50325278727930e-1],
	[2, 1, -0.33032641670203e-4],
	[2, 2, -0.18948987516315e-3],
	[2, 4, -0.39392777243355e-2],
	[2, 7, -0.43797295650573e-1],
	[2, 36, -0.26674547914087e-4],
	[3, 0, 0.20481737692309e-7],
	[3, 1, 0.43870667284435e-6],
	[3, 3, -0.32277677238570e-4],
	[3, 6, -0.15033924542148e-2],
	[3, 35, -0.40668253562649e-1],
	[4, 1, -0.78847309559367e-9],
	[4, 2, 0.12790717852285e-7],
	[4, 3, 0.48225372718507e-6],
	[5, 7, 0.22922076337661e-5],
	[6, 3, -0.16714766451061e-10],
	[6, 16, -0.21171472321355e-2],
	[6, 35, -0.23895741934104e2],
	[7, 0, -0.59059564324270e-17],
	[7, 11, -0.12621808899101e-5],
	[7, 25, -0.38946842435739e-1],
	[8, 8, 0.11256211360459e-10],
	[8, 36, -0.82311340897998e1],
	[9, 13, 0.19809712802088e-7],
	[10, 4, 0.10406965210174e-18],
	[10, 10, -0.10234747095929e-12],
	[10, 14, -0.10018179379511e-8],
	[16, 29, -0.80882908646985e-10],
	[16, 50, 0.10693031879409],
	[18, 57, -0.33662250574171],
	[20, 20, 0.89185845355421e-24],
	[20, 35, 0.30629316876232e-12],
	[20, 48, -0.42002467698208e-5],
	[21, 21, -0.59056029685639e-25],
	[22, 53, 0.37826947613457e-5],
	[23, 39, -0.12768608934681e-14],
	[24, 26, 0.73087610595061e-28],
	[24, 40, 0.55414715350778e-16],
	[24, 58, -0.94369707241210e-6],
];

/** IAPWS-IF97 Table 34: Region 4 saturation-pressure equation, 10 terms. */
const SAT_N1 = 0.11670521452767e4;
const SAT_N2 = -0.72421316703206e6;
const SAT_N3 = -0.17073846940092e2;
const SAT_N4 = 0.12020824702470e5;
const SAT_N5 = -0.32325550322333e7;
const SAT_N6 = 0.14915108613530e2;
const SAT_N7 = -0.48232657361591e4;
const SAT_N8 = 0.40511340542057e6;
const SAT_N9 = -0.23855557567849;
const SAT_N10 = 0.65017534844798e3;

function assertFinite(value: number, label: string): void {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new SpecError(`${label} must be a finite number, got ${value}.`);
	}
}

function assertPressureRange(p: number): void {
	assertFinite(p, "Pressure");
	if (p <= 0) {
		throw new SpecError(`Pressure ${p} MPa must be greater than 0 MPa.`);
	}
	if (p > P_MAX) {
		throw new SpecError(`Pressure ${p} MPa exceeds the IAPWS-IF97 upper limit of 100 MPa.`);
	}
}

function assertTemperatureRange(T: number): void {
	assertFinite(T, "Temperature");
	if (T < T_MIN) {
		throw new SpecError(`Temperature ${T} K is below the IAPWS-IF97 lower limit of 273.15 K.`);
	}
	if (T > T_MAX) {
		throw new SpecError(`Temperature ${T} K exceeds 1073.15 K and falls into IAPWS-IF97 region 5 or above, which is not covered.`);
	}
}

function pB23(T: number): number {
	return B23_N1 + B23_N2 * T + B23_N3 * T * T;
}

function TB23(p: number): number {
	return B23_N4 + Math.sqrt((p - B23_N5) / B23_N3);
}

function psatRaw(T: number): number {
	const theta = T + SAT_N9 / (T - SAT_N10);
	const A = theta * theta + SAT_N1 * theta + SAT_N2;
	const B = SAT_N3 * theta * theta + SAT_N4 * theta + SAT_N5;
	const C = SAT_N6 * theta * theta + SAT_N7 * theta + SAT_N8;
	const ratio = (2 * C) / (-B + Math.sqrt(B * B - 4 * A * C));
	const sq = ratio * ratio;
	return sq * sq;
}

function TsatRaw(p: number): number {
	const beta = Math.sqrt(Math.sqrt(p));
	const E = beta * beta + SAT_N3 * beta + SAT_N6;
	const F = SAT_N1 * beta * beta + SAT_N4 * beta + SAT_N7;
	const G = SAT_N2 * beta * beta + SAT_N5 * beta + SAT_N8;
	const D = (2 * G) / (-F - Math.sqrt(F * F - 4 * E * G));
	const sum = SAT_N10 + D;
	const disc = Math.max(0, sum * sum - 4 * (SAT_N9 + SAT_N10 * D));
	return 0.5 * (sum - Math.sqrt(disc));
}

const P_SAT_MIN = psatRaw(T_MIN);
const P_SAT_B13 = psatRaw(T_B13);
const P_SAT_MAX = Math.max(P_CRIT, psatRaw(T_CRIT));

function region1Eval(T: number, p: number): EvalProps {
	const pi = p / REG1_P_STAR;
	const tau = REG1_T_STAR / T;
	const a = 7.1 - pi;
	const b = tau - 1.222;
	const invA = 1 / a;
	const invB = 1 / b;

	let gamma = 0;
	let gammaPi = 0;
	let gammaTau = 0;
	let gammaTauTau = 0;

	for (const [I, J, n] of REG1_TERMS) {
		const term = n * (a ** I) * (b ** J);
		gamma += term;
		if (I !== 0) {
			gammaPi -= term * I * invA;
		}
		if (J !== 0) {
			const dTau = term * J * invB;
			gammaTau += dTau;
			if (J !== 1) {
				gammaTauTau += dTau * (J - 1) * invB;
			}
		}
	}

	const rt = R_WATER * T;
	const tauGammaTau = tau * gammaTau;
	const piGammaPi = pi * gammaPi;

	// p* is in MPa (= 1000 kPa = 1000 kJ/m³), so R*T/(1000*p*) gives m³/kg.
	const v = (rt / (1000 * REG1_P_STAR)) * gammaPi;
	const h = rt * tauGammaTau;
	const u = rt * (tauGammaTau - piGammaPi);
	const s = R_WATER * (tauGammaTau - gamma);
	const cp = -R_WATER * tau * tau * gammaTauTau;

	return { v, h, s, u, cp };
}

function region2Eval(T: number, p: number): EvalProps {
	const pi = p / REG2_P_STAR;
	const tau = REG2_T_STAR / T;
	const invTau = 1 / tau;

	let gamma0 = Math.log(pi);
	let gamma0Tau = 0;
	let gamma0TauTau = 0;

	for (const [J, n] of REG2_IDEAL_TERMS) {
		const term = n * (tau ** J);
		gamma0 += term;
		if (J !== 0) {
			const dTau = term * J * invTau;
			gamma0Tau += dTau;
			if (J !== 1) {
				gamma0TauTau += dTau * (J - 1) * invTau;
			}
		}
	}

	const b = tau - 0.5;
	const invB = 1 / b;

	let gammaR = 0;
	let gammaRPi = 0;
	let gammaRTau = 0;
	let gammaRTauTau = 0;

	for (const [I, J, n] of REG2_RES_TERMS) {
		const piPowM1 = pi ** (I - 1);
		const piPow = piPowM1 * pi;
		const bPow = b ** J;
		const term = n * piPow * bPow;
		gammaR += term;
		gammaRPi += n * I * piPowM1 * bPow;
		if (J !== 0) {
			const dTau = term * J * invB;
			gammaRTau += dTau;
			if (J !== 1) {
				gammaRTauTau += dTau * (J - 1) * invB;
			}
		}
	}

	const rt = R_WATER * T;
	const tauGammaTau = tau * (gamma0Tau + gammaRTau);
	const piGammaPi = 1 + pi * gammaRPi;

	// p is in MPa (= 1000 kPa = 1000 kJ/m³), so R*T/(1000*p) gives m³/kg.
	const v = (rt / (1000 * p)) * piGammaPi;
	const h = rt * tauGammaTau;
	const u = rt * (tauGammaTau - piGammaPi);
	const s = R_WATER * (tauGammaTau - (gamma0 + gammaR));
	const cp = -R_WATER * tau * tau * (gamma0TauTau + gammaRTauTau);

	return { v, h, s, u, cp };
}

function stripCp({ v, h, s, u }: EvalProps): SteamProps {
	return { v, h, s, u };
}

/** Saturation pressure psat(T) in MPa for 273.15 K <= T <= 647.096 K (IAPWS-IF97 region 4). */
export function psat(T: number): number {
	assertFinite(T, "Temperature");
	if (T < T_MIN || T > T_CRIT) {
		throw new SpecError(`Temperature ${T} K is outside the saturation range of 273.15 K to 647.096 K.`);
	}
	return psatRaw(T);
}

/** Saturation temperature Tsat(p) in K for psat(273.15 K) <= p <= 22.064 MPa (IAPWS-IF97 region 4). */
export function Tsat(p: number): number {
	assertFinite(p, "Pressure");
	if (p < P_SAT_MIN * (1 - SAT_BOUNDARY_REL_TOL) || p > P_SAT_MAX * (1 + SAT_BOUNDARY_REL_TOL)) {
		throw new SpecError(`Pressure ${p} MPa is outside the saturation range of ${P_SAT_MIN.toPrecision(6)} MPa to 22.064 MPa.`);
	}
	const clampedP = Math.min(P_SAT_MAX, Math.max(P_SAT_MIN, p));
	return Math.min(T_CRIT, Math.max(T_MIN, TsatRaw(clampedP)));
}

/** Region 1 (compressed liquid) properties { v, h, s, u } at temperature T (K) and pressure p (MPa). */
export function region1(T: number, p: number): SteamProps {
	assertTemperatureRange(T);
	assertPressureRange(p);
	if (T > T_B13) {
		if (T <= T_B23_MAX && p > pB23(T) * (1 + B23_BOUNDARY_REL_TOL)) {
			throw new SpecError(`State (${p} MPa, ${T} K) lies in IAPWS-IF97 region 3, which is not covered.`);
		}
		throw new SpecError(`Temperature ${T} K exceeds the IAPWS-IF97 region 1 upper limit of 623.15 K.`);
	}
	const ps = psatRaw(T);
	if (p < ps * (1 - SAT_BOUNDARY_REL_TOL)) {
		throw new SpecError(`Pressure ${p} MPa is below the saturation pressure at ${T} K for IAPWS-IF97 region 1.`);
	}
	return stripCp(region1Eval(T, p));
}

/** Region 2 (superheated vapour, basic equation) properties { v, h, s, u } at T (K) and p (MPa). */
export function region2(T: number, p: number): SteamProps {
	assertTemperatureRange(T);
	assertPressureRange(p);
	if (T <= T_B13) {
		const ps = psatRaw(T);
		if (p > ps * (1 + SAT_BOUNDARY_REL_TOL)) {
			throw new SpecError(`Pressure ${p} MPa exceeds the saturation pressure at ${T} K for IAPWS-IF97 region 2 (metastable steam is not covered).`);
		}
	} else if (T <= T_B23_MAX && p > pB23(T) * (1 + B23_BOUNDARY_REL_TOL)) {
		throw new SpecError(`State (${p} MPa, ${T} K) lies in IAPWS-IF97 region 3, which is not covered.`);
	}
	return stripCp(region2Eval(T, p));
}

/** Thermodynamic properties { v, h, s, u } at pressure p (MPa) and temperature T (K), picking region 1 or 2. */
export function props_pT(p: number, T: number): SteamProps {
	assertPressureRange(p);
	assertTemperatureRange(T);
	if (T <= T_B13) {
		return stripCp(p >= psatRaw(T) ? region1Eval(T, p) : region2Eval(T, p));
	}
	if (T <= T_B23_MAX && p > pB23(T) * (1 + B23_BOUNDARY_REL_TOL)) {
		throw new SpecError(`State (${p} MPa, ${T} K) lies in IAPWS-IF97 region 3, which is not covered.`);
	}
	return stripCp(region2Eval(T, p));
}

/** Saturated liquid and vapour properties { T, hf, hg, sf, sg, vf, vg } at pressure p (MPa) up to 623.15 K. */
export function sat(p: number): SatProps {
	assertFinite(p, "Pressure");
	if (p < P_SAT_MIN * (1 - SAT_BOUNDARY_REL_TOL)) {
		throw new SpecError(`Pressure ${p} MPa is below the saturation lower limit at 273.15 K.`);
	}
	if (p > P_SAT_MAX * (1 + SAT_BOUNDARY_REL_TOL)) {
		throw new SpecError(`Pressure ${p} MPa exceeds the critical pressure of 22.064 MPa.`);
	}
	if (p > P_SAT_B13 * (1 + SAT_BOUNDARY_REL_TOL)) {
		throw new SpecError(`Saturation properties at ${p} MPa lie above 623.15 K in IAPWS-IF97 region 3, which is not covered.`);
	}
	const clampedP = Math.min(P_SAT_B13, Math.max(P_SAT_MIN, p));
	const T = Math.min(T_B13, Math.max(T_MIN, TsatRaw(clampedP)));
	const liq = region1Eval(T, clampedP);
	const vap = region2Eval(T, clampedP);
	return {
		T,
		hf: liq.h,
		hg: vap.h,
		sf: liq.s,
		sg: vap.s,
		vf: liq.v,
		vg: vap.v,
	};
}

/**
 * Safeguarded Newton-Raphson inversion of a strictly increasing monotonic property
 * f(T) on [tLo, tHi] where f(tLo) <= target <= f(tHi) and df/dT > 0 everywhere.
 */
function invertMonotonicT(
	tLo: number,
	tHi: number,
	fLo: number,
	fHi: number,
	target: number,
	evalValAndDeriv: (T: number) => readonly [number, number],
): number {
	if (target <= fLo || tHi <= tLo) return tLo;
	if (target >= fHi) return tHi;

	let lo = tLo;
	let hi = tHi;
	const span = fHi - fLo;
	let T = span > 0 ? lo + ((target - fLo) / span) * (hi - lo) : 0.5 * (lo + hi);
	if (!(T > lo && T < hi)) T = 0.5 * (lo + hi);

	const fTol = INV_REL_TOL * Math.max(1, Math.abs(target));

	for (let iter = 0; iter < MAX_NEWTON_ITERS; iter++) {
		const [val, deriv] = evalValAndDeriv(T);
		const err = val - target;
		if (Math.abs(err) <= fTol) return T;

		if (err < 0) {
			lo = T;
		} else {
			hi = T;
		}

		if (hi - lo <= INV_REL_TOL * Math.max(1, T)) {
			return 0.5 * (lo + hi);
		}

		const next = deriv > 0 && Number.isFinite(deriv) ? T - err / deriv : NaN;
		T = next > lo && next < hi ? next : 0.5 * (lo + hi);
	}

	return 0.5 * (lo + hi);
}

function invertPropertyT(
	p: number,
	target: number,
	prop: "h" | "s",
	propName: string,
	unit: string,
): number {
	assertPressureRange(p);
	assertFinite(target, `Specific ${propName}`);

	const eval1 = (T: number): readonly [number, number] => {
		const st = region1Eval(T, p);
		return prop === "h" ? [st.h, st.cp] : [st.s, st.cp / T];
	};
	const eval2 = (T: number): readonly [number, number] => {
		const st = region2Eval(T, p);
		return prop === "h" ? [st.h, st.cp] : [st.s, st.cp / T];
	};

	const val1 = (T: number): number => (prop === "h" ? region1Eval(T, p).h : region1Eval(T, p).s);
	const val2 = (T: number): number => (prop === "h" ? region2Eval(T, p).h : region2Eval(T, p).s);

	const fMax = val2(T_MAX);

	// Very low pressure below psat(273.15 K): vapour (region 2) across the entire 273.15-1073.15 K range.
	if (p < P_SAT_MIN) {
		const fMin = val2(T_MIN);
		if (target < fMin) {
			throw new SpecError(`Specific ${propName} ${target} ${unit} at ${p} MPa corresponds to a temperature below 273.15 K.`);
		}
		if (target > fMax) {
			throw new SpecError(`Specific ${propName} ${target} ${unit} at ${p} MPa corresponds to a temperature above 1073.15 K in IAPWS-IF97 region 5 or above, which is not covered.`);
		}
		return invertMonotonicT(T_MIN, T_MAX, fMin, fMax, target, eval2);
	}

	const fMin = val1(T_MIN);
	if (target < fMin) {
		throw new SpecError(`Specific ${propName} ${target} ${unit} at ${p} MPa corresponds to a temperature below 273.15 K.`);
	}
	if (target > fMax) {
		throw new SpecError(`Specific ${propName} ${target} ${unit} at ${p} MPa corresponds to a temperature above 1073.15 K in IAPWS-IF97 region 5 or above, which is not covered.`);
	}

	// Subcritical pressure up to psat(623.15 K): region 1 -> region 4 (two-phase) -> region 2.
	if (p <= P_SAT_B13 * (1 + SAT_BOUNDARY_REL_TOL)) {
		const clampedP = Math.min(P_SAT_B13, p);
		const Ts = Math.min(T_B13, Math.max(T_MIN, TsatRaw(clampedP)));
		const ff = val1(Ts);
		if (target <= ff) {
			return invertMonotonicT(T_MIN, Ts, fMin, ff, target, eval1);
		}
		const fg = val2(Ts);
		if (target <= fg) {
			return Ts;
		}
		return invertMonotonicT(Ts, T_MAX, fg, fMax, target, eval2);
	}

	// High pressure above psat(623.15 K) up to 100 MPa: region 1 -> region 3 (unsupported) -> region 2.
	const f1Max = val1(T_B13);
	if (target <= f1Max) {
		return invertMonotonicT(T_MIN, T_B13, fMin, f1Max, target, eval1);
	}
	const T23 = TB23(p);
	const f2Min = val2(T23);
	if (target < f2Min) {
		throw new SpecError(`Specific ${propName} ${target} ${unit} at ${p} MPa falls in IAPWS-IF97 region 3, which is not covered.`);
	}
	return invertMonotonicT(T23, T_MAX, f2Min, fMax, target, eval2);
}

/** Inverse temperature T(p, h) in K for pressure p (MPa) and specific enthalpy h (kJ/kg). */
export function T_ph(p: number, h: number): number {
	return invertPropertyT(p, h, "h", "enthalpy", "kJ/kg");
}

/** Inverse temperature T(p, s) in K for pressure p (MPa) and specific entropy s (kJ/(kg·K)). */
export function T_ps(p: number, s: number): number {
	return invertPropertyT(p, s, "s", "entropy", "kJ/(kg·K)");
}
