/**
 * Electrical figure `threephase`: three-phase star/delta source and load solved via complex MNA.
 * Computes line and phase voltages/currents, per-phase and total P/Q/S, power factor, neutral current,
 * and two-wattmeter readings (Aron connection, phase C common), and draws the connection sketch plus
 * a dual-scale voltage/current phasor diagram.
 */
import {
	cAbs,
	cAdd,
	cConj,
	cDiv,
	cFromPolar,
	cMul,
	cSub,
	complex,
	complexLU,
	complexLUSolve,
} from "./complex.ts";
import type { Complex } from "./complex.ts";
import { dashedArrow, minus } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, deg, rad, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, oneOf } from "./util.ts";
import type { Raw } from "./util.ts";

export type Connection = "star" | "delta";
export type PhaseSequence = "ABC" | "ACB";

export interface Impedance {
	r: number;
	x: number;
}

export interface ThreephaseSpec {
	kind: "threephase";
	source: {
		V_line: number;
		f: number;
		connection: Connection;
		sequence: PhaseSequence;
	};
	load: {
		connection: Connection;
		/** Always 3 entries [Za, Zb, Zc] (or [Zab, Zbc, Zca] for delta). */
		Z: [Impedance, Impedance, Impedance];
		balanced: boolean;
		/** Only meaningful for star loads; true = 4-wire neutral return, false = 3-wire floating neutral. */
		neutral: boolean;
		/** True if the user requested neutral on a delta source (handled with a warning). */
		neutralRequestedOnDeltaSource?: boolean;
	};
}

const SQRT3 = Math.sqrt(3);
const ZERO_TOL = 1e-9;
const IMPEDANCE_TOL = 1e-9;
const BALANCE_REL_TOL = 1e-6;
const MNA_PIVOT_TOL = 1e-12;
const LABEL_CHAR_W = 0.64;
const LABEL_PAD_X = 4;
const LABEL_PAD_Y = 3;
const MAX_LABEL_TRIES = 16;

function parseImpedance(raw: Raw, idx: number): Impedance {
	const hasR = raw.r !== undefined && raw.r !== null;
	const hasX = raw.x !== undefined && raw.x !== null;
	const hasMag = raw.mag !== undefined && raw.mag !== null;
	if (hasR || hasX) {
		const r = num(raw, "r", { min: 0, def: 0 });
		const x = num(raw, "x", { def: 0 });
		if (Math.hypot(r, x) <= IMPEDANCE_TOL) {
			throw new SpecError(`"load.Z"[${idx}] impedance cannot be zero (short circuit).`);
		}
		return { r, x };
	}
	if (hasMag) {
		const mag = num(raw, "mag", { min: 0, open: true });
		const angle = num(raw, "angle", { min: -90, max: 90, def: 0 });
		const r = mag * Math.cos(rad(angle));
		const x = mag * Math.sin(rad(angle));
		return { r: Math.abs(r) < ZERO_TOL ? 0 : r, x: Math.abs(x) < ZERO_TOL ? 0 : x };
	}
	throw new SpecError(`"load.Z"[${idx}] needs "r" (and optional "x") in ohms, or "mag" and "angle".`);
}

function sameImpedance(a: Impedance, b: Impedance): boolean {
	const scale = Math.max(1, Math.hypot(a.r, a.x), Math.hypot(b.r, b.x));
	return Math.abs(a.r - b.r) <= BALANCE_REL_TOL * scale && Math.abs(a.x - b.x) <= BALANCE_REL_TOL * scale;
}

export function parseThreephase(raw: Raw): ThreephaseSpec {
	if (!isObj(raw.source)) {
		throw new SpecError(`"source" must be an object like {"V_line":400,"f":50,"connection":"star"}.`);
	}
	const V_line = num(raw.source, "V_line", { min: 0, open: true });
	const f = num(raw.source, "f", { min: 0, open: true, def: 50 });
	const srcConn = oneOf(raw.source, "connection", ["star", "delta"] as const, "star");
	const sequence = oneOf(raw.source, "sequence", ["ABC", "ACB"] as const, "ABC");

	if (!isObj(raw.load)) {
		throw new SpecError(`"load" must be an object like {"connection":"star","Z":[{"r":10,"x":5}]}.`);
	}
	const loadConn = oneOf(raw.load, "connection", ["star", "delta"] as const);
	const zRows = list(raw.load, "Z", 3);
	if (zRows.length !== 1 && zRows.length !== 3) {
		throw new SpecError(`"load.Z" must have 1 impedance (balanced) or 3 impedances (phases A, B, C).`);
	}
	const parsedZ = zRows.map((row, i) => parseImpedance(row, i));

	if (raw.load.balanced !== undefined && typeof raw.load.balanced !== "boolean") {
		throw new SpecError(`"load.balanced" must be true or false.`);
	}
	const zTuple: [Impedance, Impedance, Impedance] =
		parsedZ.length === 1
			? [parsedZ[0]!, { ...parsedZ[0]! }, { ...parsedZ[0]! }]
			: [parsedZ[0]!, parsedZ[1]!, parsedZ[2]!];
	const allEqual = sameImpedance(zTuple[0], zTuple[1]) && sameImpedance(zTuple[0], zTuple[2]);
	if (raw.load.balanced === true && !allEqual) {
		throw new SpecError(`"load.balanced" is true, but the three impedances in "load.Z" differ.`);
	}
	const balanced = raw.load.balanced ?? allEqual;

	if (raw.load.neutral !== undefined && typeof raw.load.neutral !== "boolean") {
		throw new SpecError(`"load.neutral" must be true or false.`);
	}
	let neutral = false;
	let neutralRequestedOnDeltaSource = false;
	if (loadConn === "star") {
		if (srcConn === "delta") {
			neutral = false;
			if (raw.load.neutral === true) neutralRequestedOnDeltaSource = true;
		} else {
			neutral = raw.load.neutral ?? true;
		}
	}

	const spec: ThreephaseSpec = {
		kind: "threephase",
		source: { V_line, f, connection: srcConn, sequence },
		load: {
			connection: loadConn,
			Z: zTuple,
			balanced,
			neutral,
			...(neutralRequestedOnDeltaSource ? { neutralRequestedOnDeltaSource: true } : {}),
		},
	};
	// Validate solvability (e.g. singular floating-neutral LC resonance)
	solveNetwork(spec);
	return spec;
}

interface NetworkState {
	/** Source line-to-neutral voltages Va, Vb, Vc */
	V_src: [Complex, Complex, Complex];
	/** Load phase voltages: [VaN', VbN', VcN'] for star, [Vab, Vbc, Vca] for delta */
	V_ph: [Complex, Complex, Complex];
	/** Load phase currents: [Ia, Ib, Ic] for star, [Iab, Ibc, Ica] for delta */
	I_ph: [Complex, Complex, Complex];
	/** Line currents [Ia, Ib, Ic] leaving source toward load */
	I_L: [Complex, Complex, Complex];
	/** Neutral current I_N = Ia + Ib + Ic (0 for delta or floating-neutral star) */
	I_N: Complex;
	/** Load star-point voltage V_N' relative to source neutral (0 for delta or grounded neutral) */
	V_N: Complex;
	/** Per-phase complex powers [Sa, Sb, Sc] */
	S_ph: [Complex, Complex, Complex];
	/** Total complex power */
	S_tot: Complex;
	/** Two-wattmeter readings (phase C common): W1 = Re(Vac * Ia*), W2 = Re(Vbc * Ib*) */
	W1: number;
	W2: number;
}

function stampAdmittance(
	size: number,
	aRe: Float64Array,
	aIm: Float64Array,
	n1: number,
	n2: number,
	Y: Complex,
) {
	if (n1 >= 0) {
		aRe[n1 * size + n1]! += Y.re;
		aIm[n1 * size + n1]! += Y.im;
	}
	if (n2 >= 0) {
		aRe[n2 * size + n2]! += Y.re;
		aIm[n2 * size + n2]! += Y.im;
	}
	if (n1 >= 0 && n2 >= 0) {
		aRe[n1 * size + n2]! -= Y.re;
		aIm[n1 * size + n2]! -= Y.im;
		aRe[n2 * size + n1]! -= Y.re;
		aIm[n2 * size + n1]! -= Y.im;
	}
}

function stampVoltageSource(
	size: number,
	aRe: Float64Array,
	aIm: Float64Array,
	bRe: Float64Array,
	bIm: Float64Array,
	node: number,
	srcIdx: number,
	V: Complex,
) {
	aRe[node * size + srcIdx]! += 1;
	aRe[srcIdx * size + node]! += 1;
	bRe[srcIdx] = V.re;
	bIm[srcIdx] = V.im;
}

/**
 * Solve the three-phase circuit via Modified Nodal Analysis (MNA).
 * Reference node (ground) is the source neutral N.
 * Nodes 0, 1, 2 are lines A, B, C driven by ideal three-phase voltage sources.
 * For floating-neutral star loads, node 3 is the load star point N'.
 */
function solveNetwork(s: ThreephaseSpec): NetworkState {
	const VphSrc = s.source.V_line / SQRT3;
	const bAng = s.source.sequence === "ABC" ? -120 : 120;
	const cAng = s.source.sequence === "ABC" ? 120 : -120;
	const V_src: [Complex, Complex, Complex] = [
		cFromPolar(VphSrc, 0),
		cFromPolar(VphSrc, bAng),
		cFromPolar(VphSrc, cAng),
	];

	const Zc: [Complex, Complex, Complex] = [
		complex(s.load.Z[0].r, s.load.Z[0].x),
		complex(s.load.Z[1].r, s.load.Z[1].x),
		complex(s.load.Z[2].r, s.load.Z[2].x),
	];
	const Y: [Complex, Complex, Complex] = [
		cDiv(complex(1, 0), Zc[0]),
		cDiv(complex(1, 0), Zc[1]),
		cDiv(complex(1, 0), Zc[2]),
	];

	const hasFloatingNeutral = s.load.connection === "star" && !s.load.neutral;
	const nNodes = hasFloatingNeutral ? 4 : 3;
	const size = nNodes + 3; // node voltages + 3 source branch currents
	const aRe = new Float64Array(size * size);
	const aIm = new Float64Array(size * size);
	const bRe = new Float64Array(size);
	const bIm = new Float64Array(size);

	if (s.load.connection === "star") {
		const nNode = hasFloatingNeutral ? 3 : -1;
		stampAdmittance(size, aRe, aIm, 0, nNode, Y[0]);
		stampAdmittance(size, aRe, aIm, 1, nNode, Y[1]);
		stampAdmittance(size, aRe, aIm, 2, nNode, Y[2]);
	} else {
		// Delta load: Zab between A(0)-B(1), Zbc between B(1)-C(2), Zca between C(2)-A(0)
		stampAdmittance(size, aRe, aIm, 0, 1, Y[0]);
		stampAdmittance(size, aRe, aIm, 1, 2, Y[1]);
		stampAdmittance(size, aRe, aIm, 2, 0, Y[2]);
	}

	stampVoltageSource(size, aRe, aIm, bRe, bIm, 0, nNodes + 0, V_src[0]);
	stampVoltageSource(size, aRe, aIm, bRe, bIm, 1, nNodes + 1, V_src[1]);
	stampVoltageSource(size, aRe, aIm, bRe, bIm, 2, nNodes + 2, V_src[2]);

	const lu = complexLU(size, aRe, aIm, MNA_PIVOT_TOL);
	if (!lu) {
		throw new SpecError(`the three-phase network is singular (check for zero or resonant floating-neutral impedances).`);
	}
	const sol = complexLUSolve(lu, bRe, bIm);

	const vNode = (i: number) => complex(sol.re[i]!, sol.im[i]!);
	const Va = vNode(0);
	const Vb = vNode(1);
	const Vc = vNode(2);
	const V_N = hasFloatingNeutral ? vNode(3) : complex(0, 0);

	// MNA source current enters node from ground; current leaving source into line is -I_src
	const I_L: [Complex, Complex, Complex] = [
		complex(-sol.re[nNodes + 0]!, -sol.im[nNodes + 0]!),
		complex(-sol.re[nNodes + 1]!, -sol.im[nNodes + 1]!),
		complex(-sol.re[nNodes + 2]!, -sol.im[nNodes + 2]!),
	];

	let V_ph: [Complex, Complex, Complex];
	let I_ph: [Complex, Complex, Complex];
	if (s.load.connection === "star") {
		V_ph = [cSub(Va, V_N), cSub(Vb, V_N), cSub(Vc, V_N)];
		I_ph = [I_L[0], I_L[1], I_L[2]];
	} else {
		V_ph = [cSub(Va, Vb), cSub(Vb, Vc), cSub(Vc, Va)];
		I_ph = [cDiv(V_ph[0], Zc[0]), cDiv(V_ph[1], Zc[1]), cDiv(V_ph[2], Zc[2])];
	}

	const rawIN = cAdd(cAdd(I_L[0], I_L[1]), I_L[2]);
	const maxIL = Math.max(cAbs(I_L[0]), cAbs(I_L[1]), cAbs(I_L[2]), ZERO_TOL);
	const I_N = cAbs(rawIN) < 1e-9 * maxIL ? complex(0, 0) : rawIN;

	const S_ph: [Complex, Complex, Complex] = [
		cMul(V_ph[0], cConj(I_ph[0])),
		cMul(V_ph[1], cConj(I_ph[1])),
		cMul(V_ph[2], cConj(I_ph[2])),
	];
	const S_tot = cAdd(cAdd(S_ph[0], S_ph[1]), S_ph[2]);

	// Two-wattmeter method (Aron connection, phase C common): W1 = Re(Vac * Ia*), W2 = Re(Vbc * Ib*)
	const Vac = cSub(Va, Vc);
	const Vbc = cSub(Vb, Vc);
	const W1 = cMul(Vac, cConj(I_L[0])).re;
	const W2 = cMul(Vbc, cConj(I_L[1])).re;

	return { V_src, V_ph, I_ph, I_L, I_N, V_N, S_ph, S_tot, W1, W2 };
}

const cleanNum = (x: number) => (Math.abs(x) < ZERO_TOL ? 0 : x);

function normDeg(a: number): number {
	let x = ((a % 360) + 360) % 360;
	if (x > 180) x -= 360;
	return Math.abs(x) < ZERO_TOL ? 0 : x;
}

function cAngleDeg(c: Complex): number {
	return cAbs(c) < ZERO_TOL ? 0 : normDeg(deg(Math.atan2(c.im, c.re)));
}

function fmtPower(val: number, unit: "W" | "VAr" | "VA"): string {
	const a = Math.abs(val);
	const sign = val < -ZERO_TOL ? "−" : "";
	if (a >= 1e6) return `${sign}${sig(a / 1e6)} M${unit}`;
	if (a >= 1e3) return `${sign}${sig(a / 1e3)} k${unit}`;
	return `${sign}${sig(a)} ${unit}`;
}

function fmtZ(z: Impedance): string {
	const r = cleanNum(z.r);
	const x = cleanNum(z.x);
	if (x === 0) return `${sig(r)} Ω`;
	if (r === 0) return `${x < 0 ? "−" : ""}j${sig(Math.abs(x))} Ω`;
	return `${sig(r)}${x < 0 ? "−" : "+"}j${sig(Math.abs(x))} Ω`;
}

export function solveThreephase(s: ThreephaseSpec): Solution {
	const net = solveNetwork(s);
	const V_ph_a = cAbs(net.V_ph[0]);
	const V_ph_b = cAbs(net.V_ph[1]);
	const V_ph_c = cAbs(net.V_ph[2]);
	const I_ph_a = cAbs(net.I_ph[0]);
	const I_ph_b = cAbs(net.I_ph[1]);
	const I_ph_c = cAbs(net.I_ph[2]);
	const I_L_a = cAbs(net.I_L[0]);
	const I_L_b = cAbs(net.I_L[1]);
	const I_L_c = cAbs(net.I_L[2]);
	const I_N = cleanNum(cAbs(net.I_N));
	const V_N = cleanNum(cAbs(net.V_N));

	const P = cleanNum(net.S_tot.re);
	const Q = cleanNum(net.S_tot.im);
	const S = cleanNum(cAbs(net.S_tot));
	const pf = S > ZERO_TOL ? Math.min(1, Math.max(0, P / S)) : 0;
	const W1 = cleanNum(net.W1);
	const W2 = cleanNum(net.W2);

	const values: Record<string, number> = {
		V_line: s.source.V_line,
		V_ph: V_ph_a,
		V_ph_a,
		V_ph_b,
		V_ph_c,
		V_N,
		I_ph: I_ph_a,
		I_ph_a,
		I_ph_b,
		I_ph_c,
		I_L: I_L_a,
		I_L_a,
		I_L_b,
		I_L_c,
		I_N,
		P,
		P_a: cleanNum(net.S_ph[0].re),
		P_b: cleanNum(net.S_ph[1].re),
		P_c: cleanNum(net.S_ph[2].re),
		Q,
		Q_a: cleanNum(net.S_ph[0].im),
		Q_b: cleanNum(net.S_ph[1].im),
		Q_c: cleanNum(net.S_ph[2].im),
		S,
		S_a: cleanNum(cAbs(net.S_ph[0])),
		S_b: cleanNum(cAbs(net.S_ph[1])),
		S_c: cleanNum(cAbs(net.S_ph[2])),
		pf,
		W1,
		W2,
	};

	const pfSense = Q > ZERO_TOL ? "lagging" : Q < -ZERO_TOL ? "leading" : "unity";
	const wireDesc =
		s.load.connection === "star" ? (s.load.neutral ? ", 4-wire neutral" : ", 3-wire floating") : "";
	const lines: string[] = [
		`${s.load.balanced ? "Balanced" : "Unbalanced"} ${s.load.connection} load${wireDesc} (${s.source.sequence}, Va at 0°, Q > 0 inductive)`,
	];
	if (s.load.balanced) {
		lines.push(`V_L = ${sig(s.source.V_line)} V, V_ph = ${sig(V_ph_a)} V, I_ph = ${sig(I_ph_a)} A, I_L = ${sig(I_L_a)} A`);
	} else {
		lines.push(`V_ph = ${sig(V_ph_a)} / ${sig(V_ph_b)} / ${sig(V_ph_c)} V, I_L = ${sig(I_L_a)} / ${sig(I_L_b)} / ${sig(I_L_c)} A`);
		if (I_N > ZERO_TOL) lines.push(`I_N = ${sig(I_N)} A`);
		else if (V_N > ZERO_TOL) lines.push(`Neutral shift V_N' = ${sig(V_N)} V, I_N = 0 A`);
	}
	lines.push(`P = ${fmtPower(P, "W")}, Q = ${fmtPower(Q, "VAr")}, S = ${fmtPower(S, "VA")}, pf = ${sig(pf)} ${pfSense}`);
	lines.push(`Two-wattmeter (C common): W1 = ${fmtPower(W1, "W")}, W2 = ${fmtPower(W2, "W")} (W1+W2 = ${fmtPower(W1 + W2, "W")})`);

	const warnings: string[] = [];
	if (s.load.neutralRequestedOnDeltaSource) {
		warnings.push("A delta source has no neutral terminal; the star load is solved with a floating neutral.");
	}
	if (I_N > ZERO_TOL) {
		warnings.push("Four-wire unbalanced star has I_N != 0; two wattmeters do not sum to total P (Blondel's theorem requires three).");
	}
	return { values, lines, warnings };
}

interface Box {
	x0: number;
	x1: number;
	y0: number;
	y1: number;
}

function boxesHit(a: Box, b: Box): boolean {
	return (
		a.x0 < b.x1 + LABEL_PAD_X &&
		b.x0 < a.x1 + LABEL_PAD_X &&
		a.y0 < b.y1 + LABEL_PAD_Y &&
		b.y0 < a.y1 + LABEL_PAD_Y
	);
}

function makeTextBox(x: number, y: number, text: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = text.length * size * LABEL_CHAR_W;
	const h = size;
	const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0, x1: x0 + w, y0: y - h / 2, y1: y + h / 2 };
}

/** Draw an impedance block centered along the segment (x1,y1)-(x2,y2). */
function drawImpedance(sc: Scene, x1: number, y1: number, x2: number, y2: number, boxLen = 28, boxHalfW = 6) {
	const dx = x2 - x1;
	const dy = y2 - y1;
	const len = Math.hypot(dx, dy);
	if (len < boxLen + 4) {
		sc.line(x1, y1, x2, y2, "body");
		return;
	}
	const ux = dx / len;
	const uy = dy / len;
	const nx = -uy;
	const ny = ux;
	const mx = (x1 + x2) / 2;
	const my = (y1 + y2) / 2;
	const half = boxLen / 2;
	const ax = mx - ux * half;
	const ay = my - uy * half;
	const bx = mx + ux * half;
	const by = my + uy * half;
	sc.line(x1, y1, ax, ay, "body");
	sc.line(bx, by, x2, y2, "body");
	sc.poly(
		[
			[ax + nx * boxHalfW, ay + ny * boxHalfW],
			[bx + nx * boxHalfW, by + ny * boxHalfW],
			[bx - nx * boxHalfW, by - ny * boxHalfW],
			[ax - nx * boxHalfW, ay - ny * boxHalfW],
		],
		"body",
		true,
	);
}

export function drawThreephase(s: ThreephaseSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const net = solveNetwork(s);
	const placed: Box[] = [];

	const addText = (
		x: number,
		y: number,
		text: string,
		opts: { anchor?: "start" | "middle" | "end"; small?: boolean; accent?: boolean } = {},
	) => {
		const anchor = opts.anchor ?? "middle";
		const small = opts.small ?? false;
		placed.push(makeTextBox(x, y, text, anchor, small));
		sc.text(x, y, text, opts);
	};

	// --- Panel 1: Three-phase connection sketch ---
	const srcTag = s.source.connection === "star" ? "Y" : "Δ";
	const loadTag =
		s.load.connection === "star" ? (s.load.neutral ? "Y (4-wire)" : "Y (3-wire)") : "Δ";
	addText(180, 14, `${srcTag} → ${loadTag} (${sig(s.source.V_line)} V, ${sig(s.source.f)} Hz)`, { small: true });

	const yA = 50;
	const yB = 88;
	const yC = 126;
	const xSrc = 54;
	const xLoad = 186;

	// Source symbol (left)
	if (s.source.connection === "star") {
		const sx = 28;
		sc.line(sx, yB, xSrc, yA, "body");
		sc.line(sx, yB, xSrc, yB, "body");
		sc.line(sx, yB, xSrc, yC, "body");
		sc.dot(sx, yB, 3);
		addText(16, yB, "Y", { anchor: "end", small: true });
	} else {
		const sx = 28;
		sc.poly(
			[
				[xSrc, yA],
				[sx, yB],
				[xSrc, yC],
			],
			"body",
			true,
		);
		sc.line(sx, yB, xSrc, yB, "thin");
		addText(16, yB, "Δ", { anchor: "end", small: true });
	}

	// Three line conductors
	const lineEndB = s.load.connection === "delta" ? 196 : xLoad;
	const lineEndAC = s.load.connection === "delta" ? 268 : xLoad;
	sc.line(xSrc, yA, lineEndAC, yA, "body");
	sc.line(xSrc, yB, lineEndB, yB, "body");
	sc.line(xSrc, yC, lineEndAC, yC, "body");

	// Phase labels near source
	addText(xSrc + 8, yA - 10, "A", { anchor: "start", small: true });
	addText(xSrc + 8, yB - 10, "B", { anchor: "start", small: true });
	addText(xSrc + 8, yC - 10, "C", { anchor: "start", small: true });

	// Line current arrow(s)
	sc.arrow(98, yA, 144, yA, "reaction");
	if (s.load.balanced) {
		addText(121, yA - 11, `I_L=${sig(sol.values.I_L!)} A`, { small: true, accent: true });
	} else {
		sc.arrow(98, yB, 144, yB, "reaction");
		sc.arrow(98, yC, 144, yC, "reaction");
		addText(121, yA - 11, `Ia=${sig(sol.values.I_L_a!)} A`, { small: true, accent: true });
		addText(121, yB - 11, `Ib=${sig(sol.values.I_L_b!)} A`, { small: true, accent: true });
		addText(121, yC - 11, `Ic=${sig(sol.values.I_L_c!)} A`, { small: true, accent: true });
	}

	let sketchBottom = yC + 14;

	// Load symbol (right)
	if (s.load.connection === "star") {
		const xN = 262;
		drawImpedance(sc, xLoad, yA, 240, yA, 32, 6);
		drawImpedance(sc, xLoad, yB, 240, yB, 32, 6);
		drawImpedance(sc, xLoad, yC, 240, yC, 32, 6);
		sc.line(240, yA, xN, yB, "body");
		sc.line(240, yB, xN, yB, "body");
		sc.line(240, yC, xN, yB, "body");
		sc.dot(xN, yB, 3);
		addText(xN + 8, yB, "N'", { anchor: "start", small: true });

		if (s.load.balanced) {
			addText(213, yA - 14, `Z=${fmtZ(s.load.Z[0])}`, { small: true });
		} else {
			addText(213, yA - 14, `Za=${fmtZ(s.load.Z[0])}`, { small: true });
			addText(213, yB - 14, `Zb=${fmtZ(s.load.Z[1])}`, { small: true });
			addText(213, yC - 14, `Zc=${fmtZ(s.load.Z[2])}`, { small: true });
		}

		if (s.load.neutral) {
			const yN = 152;
			sc.poly(
				[
					[28, yB],
					[28, yN],
					[xN, yN],
					[xN, yB],
				],
				"ghost",
			);
			addText(62, yN - 9, "N", { anchor: "start", small: true });
			const hasIN = (sol.values.I_N ?? 0) > ZERO_TOL;
			addText(145, yN - 9, `I_N=${sig(sol.values.I_N!)} A`, { small: true, accent: hasIN });
			sketchBottom = yN + 10;
		}
	} else {
		// Delta load: B at left (196, yB), A at top-right (268, yA), C at bottom-right (268, yC) — zero crossings
		const xLeft = 196;
		const xRight = 268;
		drawImpedance(sc, xRight, yA, xLeft, yB, 26, 5.5);
		drawImpedance(sc, xLeft, yB, xRight, yC, 26, 5.5);
		drawImpedance(sc, xRight, yC, xRight, yA, 28, 5.5);
		sc.dot(xRight, yA, 3);
		sc.dot(xLeft, yB, 3);
		sc.dot(xRight, yC, 3);

		if (s.load.balanced) {
			addText(xRight + 10, yB, `Z=${fmtZ(s.load.Z[0])}`, { anchor: "start", small: true });
		} else {
			addText(232, yA - 13, `Zab=${fmtZ(s.load.Z[0])}`, { small: true });
			addText(xRight + 10, yB, `Zca=${fmtZ(s.load.Z[2])}`, { anchor: "start", small: true });
			addText(232, yC + 14, `Zbc=${fmtZ(s.load.Z[1])}`, { small: true });
			sketchBottom = yC + 24;
		}
	}

	// --- Panel 2: Dual-scale phasor diagram (phasor.ts style) ---
	const R_V = 80;
	const R_I = 58;
	const cx = 180;
	const cy = sketchBottom + R_V + 30;

	// Polar background
	sc.circle(cx, cy, R_V, "ghost");
	sc.line(cx - R_V - 10, cy, cx + R_V + 10, cy, "thin");
	sc.line(cx, cy - R_V - 10, cx, cy + R_V + 10, "thin");

	const vNames = s.load.connection === "star" ? (["Va", "Vb", "Vc"] as const) : (["Vab", "Vbc", "Vca"] as const);
	const iNames = ["Ia", "Ib", "Ic"] as const;

	const maxV = Math.max(cAbs(net.V_ph[0]), cAbs(net.V_ph[1]), cAbs(net.V_ph[2]), ZERO_TOL);
	const hasIN = cAbs(net.I_N) > ZERO_TOL;
	const maxI = Math.max(
		cAbs(net.I_L[0]),
		cAbs(net.I_L[1]),
		cAbs(net.I_L[2]),
		hasIN ? cAbs(net.I_N) : 0,
		ZERO_TOL,
	);

	// Helper to place a phasor label without overlapping any existing label
	const placePhasorLabel = (
		tx: number,
		ty: number,
		dx: number,
		dy: number,
		label: string,
		accent: boolean,
	) => {
		const anchor: "start" | "middle" | "end" = dx > 0.25 ? "start" : dx < -0.25 ? "end" : "middle";
		const baseX = tx + dx * 12 + (anchor === "start" ? 3 : anchor === "end" ? -3 : 0);
		const baseY = ty + dy * 12;

		// Candidate offsets: try preferred spot first, then tangential/vertical/radial nudges
		const txN = -dy;
		const tyN = dx;
		const candidates: [number, number][] = [
			[baseX, baseY],
			[baseX, baseY + (dy >= 0 ? 15 : -15)],
			[baseX, baseY + (dy >= 0 ? -15 : 15)],
			[baseX + txN * 16, baseY + tyN * 16],
			[baseX - txN * 16, baseY - tyN * 16],
			[baseX + dx * 14, baseY + dy * 14],
			[baseX, baseY + (dy >= 0 ? 30 : -30)],
			[baseX, baseY + (dy >= 0 ? -30 : 30)],
			[baseX + txN * 28, baseY + tyN * 28],
			[baseX - txN * 28, baseY - tyN * 28],
			[baseX + dx * 26, baseY + dy * 26],
			[baseX, baseY + 45],
			[baseX, baseY - 45],
			[baseX + (dx >= 0 ? 22 : -22), baseY + 20],
			[baseX + (dx >= 0 ? 22 : -22), baseY - 20],
			[baseX, baseY + 60],
		];

		let chosenX = baseX;
		let chosenY = baseY;
		let chosenBox = makeTextBox(baseX, baseY, label, anchor, true);
		for (let i = 0; i < Math.min(MAX_LABEL_TRIES, candidates.length); i++) {
			const [px, py] = candidates[i]!;
			const box = makeTextBox(px, py, label, anchor, true);
			if (!placed.some((b) => boxesHit(b, box))) {
				chosenX = px;
				chosenY = py;
				chosenBox = box;
				break;
			}
		}
		placed.push(chosenBox);
		sc.text(chosenX, chosenY, label, { anchor, small: true, accent });
	};

	// Draw voltage phasors (outer scale, fg)
	for (let k = 0; k < 3; k++) {
		const v = net.V_ph[k]!;
		const mag = cAbs(v);
		const ang = cAngleDeg(v);
		const L = (mag / maxV) * R_V;
		const dx = Math.cos(rad(ang));
		const dy = -Math.sin(rad(ang));
		if (L > 1) sc.arrow(cx, cy, cx + dx * L, cy + dy * L, "force");
		placePhasorLabel(cx + dx * L, cy + dy * L, dx, dy, `${vNames[k]} ∠${minus(sig(ang))}°`, false);
	}

	// Draw line current phasors (inner scale, accent)
	for (let k = 0; k < 3; k++) {
		const cur = net.I_L[k]!;
		const mag = cAbs(cur);
		const ang = cAngleDeg(cur);
		const L = (mag / maxI) * R_I;
		const dx = Math.cos(rad(ang));
		const dy = -Math.sin(rad(ang));
		if (L > 1) sc.arrow(cx, cy, cx + dx * L, cy + dy * L, "reaction");
		placePhasorLabel(cx + dx * L, cy + dy * L, dx, dy, `${iNames[k]} ∠${minus(sig(ang))}°`, true);
	}

	// Draw neutral current phasor if non-zero
	if (hasIN) {
		const mag = cAbs(net.I_N);
		const ang = cAngleDeg(net.I_N);
		const L = (mag / maxI) * R_I;
		const dx = Math.cos(rad(ang));
		const dy = -Math.sin(rad(ang));
		if (L > 2) dashedArrow(sc, cx, cy, cx + dx * L, cy + dy * L);
		placePhasorLabel(cx + dx * L, cy + dy * L, dx, dy, `IN ${sig(mag)}A`, true);
	}

	sc.dot(cx, cy, 3);

	// Bottom captions positioned dynamically below the lowest phasor label
	const maxLabelY = placed.reduce((m, b) => Math.max(m, b.y1), cy + R_V);
	const capY = Math.max(cy + R_V + 20, maxLabelY + 14);
	addText(cx, capY, `V scale: ${sig(maxV)} V · I scale (accent): ${sig(maxI)} A`, { small: true });
	addText(
		cx,
		capY + 18,
		`P=${fmtPower(sol.values.P!, "W")}, Q=${fmtPower(sol.values.Q!, "VAr")}, pf=${sig(sol.values.pf!)}`,
		{ small: true, accent: true },
	);

	return sc.finish(theme, id);
}

function roundStep(v: number, step: number): number {
	return Math.round(v / step) * step;
}

export function threephaseControls(s: ThreephaseSpec): Control[] {
	const v0 = s.source.V_line;
	const vStep = v0 >= 200 ? 10 : v0 >= 50 ? 5 : 1;
	const vMin = Math.max(vStep, roundStep(v0 * 0.25, vStep));
	const vMax = Math.max(vMin + vStep * 4, roundStep(v0 * 2, vStep));

	const z0 = s.load.Z[0];
	const zMag = Math.hypot(z0.r, z0.x);
	const zStep = zMag >= 50 ? 2 : zMag >= 10 ? 0.5 : 0.2;

	const rMin = z0.r >= 0.1 ? Math.max(zStep, roundStep(z0.r * 0.2, zStep)) : 0;
	const rMax = Math.max(rMin + zStep * 4, roundStep(Math.max(z0.r, zMag) * 2, zStep));
	const rVal = Math.min(rMax, Math.max(rMin, roundStep(z0.r, zStep)));

	let xMin: number;
	let xMax: number;
	if (z0.r < 0.1) {
		// Purely reactive initial load: keep X away from 0 so |Z| stays positive
		const ax = Math.abs(z0.x);
		const lo = Math.max(zStep, roundStep(ax * 0.25, zStep));
		const hi = Math.max(lo + zStep * 4, roundStep(ax * 2, zStep));
		if (z0.x >= 0) {
			xMin = lo;
			xMax = hi;
		} else {
			xMin = -hi;
			xMax = -lo;
		}
	} else {
		const span = Math.max(zStep * 4, roundStep(Math.max(zMag, Math.abs(z0.x)) * 1.5, zStep));
		xMin = -span;
		xMax = span;
	}
	const xVal = Math.min(xMax, Math.max(xMin, roundStep(z0.x, zStep)));

	const rLabel = s.load.balanced ? "R" : "Ra";
	const xLabel = s.load.balanced ? "X" : "Xa";

	return [
		{ key: "V_line", label: "V_line", min: vMin, max: vMax, step: vStep, value: roundStep(v0, vStep), unit: "V" },
		{ key: "R", label: rLabel, min: rMin, max: rMax, step: zStep, value: rVal, unit: "Ω" },
		{ key: "X", label: xLabel, min: xMin, max: xMax, step: zStep, value: xVal, unit: "Ω" },
	];
}

export function applyThreephase(s: ThreephaseSpec, key: string, v: number): ThreephaseSpec {
	if (key === "V_line") {
		return { ...s, source: { ...s.source, V_line: Math.max(1e-3, v) } };
	}
	if (key === "R") {
		const r = Math.max(0, v);
		const nextZ: [Impedance, Impedance, Impedance] = s.load.balanced
			? [
					{ r, x: s.load.Z[0].x },
					{ r, x: s.load.Z[1].x },
					{ r, x: s.load.Z[2].x },
				]
			: [{ r, x: s.load.Z[0].x }, s.load.Z[1], s.load.Z[2]];
		return { ...s, load: { ...s.load, Z: nextZ } };
	}
	if (key === "X") {
		const nextZ: [Impedance, Impedance, Impedance] = s.load.balanced
			? [
					{ r: s.load.Z[0].r, x: v },
					{ r: s.load.Z[1].r, x: v },
					{ r: s.load.Z[2].r, x: v },
				]
			: [{ r: s.load.Z[0].r, x: v }, s.load.Z[1], s.load.Z[2]];
		return { ...s, load: { ...s.load, Z: nextZ } };
	}
	return s;
}

export const threephaseDef: KindDef<ThreephaseSpec> = {
	kind: "threephase",
	parse: parseThreephase,
	solve: solveThreephase,
	draw: drawThreephase,
	controls: threephaseControls,
	apply: applyThreephase,
	summary: "threephase: three-phase star/delta circuits, phasors, power, neutral & two-wattmeter",
	valueNames: [
		"V_line",
		"V_ph",
		"V_ph_*",
		"V_N",
		"I_ph",
		"I_ph_*",
		"I_L",
		"I_L_*",
		"I_N",
		"P",
		"P_*",
		"Q",
		"Q_*",
		"S",
		"S_*",
		"pf",
		"W1",
		"W2",
	],
	topics: ["three-phase", "star-delta", "AC power", "two-wattmeter", "neutral current"],
};
