/**
 * Electrical figure `powersys`: power system per-unit conversion, one-line diagram,
 * reactance diagram, and symmetrical 3-phase fault analysis via Y_bus / Z_bus.
 *
 * Units: S in MVA, V in kV (line-to-line), x/r in pu, line X/R in ohms, If_kA and I_base in kA.
 * Sign/base convention: 3-phase symmetrical fault with prefault voltage Vf (default 1.0 pu)
 * on a common base S_base; generator/motor EMFs are shorted to the reference bus for Zth.
 */
import { cAbs, cAdd, cDiv, cSub, complex, complexLU, complexLUSolve } from "./complex.ts";
import type { Complex } from "./complex.ts";
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, oneOf, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

export type ElementType = "gen" | "motor" | "transformer" | "line";

export interface ShuntElement {
	type: "gen" | "motor";
	id: string;
	displayLabel: string;
	bus: string;
	S: number;
	kV?: number;
	x: number;
	r: number;
}

export interface TransformerElement {
	type: "transformer";
	id: string;
	displayLabel: string;
	from: string;
	to: string;
	S: number;
	kV?: [number, number];
	x: number;
	r: number;
}

export interface LineElement {
	type: "line";
	id: string;
	displayLabel: string;
	from: string;
	to: string;
	/** "pu" when given as x (and optional r, S, kV); "ohm" when given as X (and optional R). */
	mode: "pu" | "ohm";
	x: number;
	r: number;
	S?: number;
	kV?: number;
}

export type PowersysElement = ShuntElement | TransformerElement | LineElement;

export interface FaultSpec {
	bus: string;
	type: "3ph";
	Vf: number;
	rf: number;
	xf: number;
}

export interface PowersysSpec {
	kind: "powersys";
	base: {
		S: number;
		kV?: number;
		bus?: string;
	};
	buses: string[];
	elements: PowersysElement[];
	fault?: FaultSpec;
}

const MAX_BUSES = 8;
const MAX_ELEMENTS = 12;
const ZERO_TOL = 1e-12;
const SQRT3 = Math.sqrt(3);
const SHORT_PREFIX: Record<ElementType, string> = {
	gen: "G",
	motor: "M",
	transformer: "T",
	line: "L",
};

// ---------------------------------------------------------------- parse

export function parsePowersys(raw: Raw): PowersysSpec {
	const baseRaw = raw.base;
	if (!isObj(baseRaw)) throw new SpecError(`"base" is missing: use {"S":100} (base MVA).`);
	const baseS = num(baseRaw, "S", { min: 0, open: true });
	const baseKV = optNum(baseRaw, "kV", { min: 0, open: true });
	const baseBus = baseRaw.bus !== undefined && baseRaw.bus !== null ? str(baseRaw, "bus").trim() : undefined;

	if (!Array.isArray(raw.buses) || raw.buses.length === 0) {
		throw new SpecError(`"buses" must be a non-empty list of bus names, e.g. ["1","2"].`);
	}
	if (raw.buses.length > MAX_BUSES) {
		throw new SpecError(`"buses" has ${raw.buses.length} entries; at most ${MAX_BUSES} are drawn.`);
	}
	const buses: string[] = [];
	const busSet = new Set<string>();
	for (let i = 0; i < raw.buses.length; i++) {
		const b = raw.buses[i];
		if (typeof b !== "string" && typeof b !== "number") {
			throw new SpecError(`"buses"[${i}] must be a bus name string.`);
		}
		const name = String(b).trim();
		if (!name) throw new SpecError(`"buses"[${i}] cannot be empty.`);
		if (busSet.has(name)) throw new SpecError(`"buses" lists "${name}" more than once.`);
		busSet.add(name);
		buses.push(name);
	}

	if (baseBus !== undefined && !busSet.has(baseBus)) {
		throw new SpecError(`"base.bus" "${baseBus}" is not in "buses".`);
	}

	const elemRaws = list(raw, "elements", MAX_ELEMENTS);
	if (elemRaws.length === 0) {
		throw new SpecError(`"elements" is empty: add at least one generator, transformer, or line.`);
	}

	const counts: Record<ElementType, number> = { gen: 0, motor: 0, transformer: 0, line: 0 };
	const ids = new Set<string>();
	const elements: PowersysElement[] = [];

	const readBus = (obj: Raw, field: string): string => {
		const v = obj[field];
		if (v === undefined || v === null) throw new SpecError(`"${field}" is missing on an element.`);
		if (typeof v !== "string" && typeof v !== "number") throw new SpecError(`"${field}" must be a bus name.`);
		const name = String(v).trim();
		if (!busSet.has(name)) throw new SpecError(`"${field}" "${name}" is not in "buses".`);
		return name;
	};

	for (const e of elemRaws) {
		const type = oneOf(e, "type", ["gen", "motor", "transformer", "line"] as const);
		counts[type] += 1;
		const customLabelRaw = e.label !== undefined && e.label !== null ? e.label : e.id;
		let id: string;
		let displayLabel: string;
		if (customLabelRaw !== undefined && customLabelRaw !== null) {
			if (typeof customLabelRaw !== "string") throw new SpecError(`"label" must be text.`);
			const trimmed = customLabelRaw.trim();
			if (!trimmed) throw new SpecError(`"label" cannot be empty.`);
			id = trimmed;
			displayLabel = trimmed;
		} else {
			id = `${type}${counts[type]}`;
			displayLabel = `${SHORT_PREFIX[type]}${counts[type]}`;
		}
		if (ids.has(id)) throw new SpecError(`two elements share the name "${id}"; give each a unique "label".`);
		ids.add(id);

		if (type === "gen" || type === "motor") {
			const bus = readBus(e, "bus");
			const S = num(e, "S", { min: 0, open: true });
			const kV = optNum(e, "kV", { min: 0, open: true });
			const x = num(e, "x", { min: 0, open: true });
			const r = optNum(e, "r", { min: 0 }) ?? 0;
			elements.push({ type, id, displayLabel, bus, S, kV, x, r });
		} else if (type === "transformer") {
			const from = readBus(e, "from");
			const to = readBus(e, "to");
			if (from === to) throw new SpecError(`transformer "${id}" must connect two different buses.`);
			const S = num(e, "S", { min: 0, open: true });
			let kV: [number, number] | undefined;
			if (e.kV !== undefined && e.kV !== null) {
				if (!Array.isArray(e.kV) || e.kV.length !== 2) {
					throw new SpecError(`"kV" on transformer "${id}" must be a [from_kV, to_kV] pair.`);
				}
				const v1 = Number(e.kV[0]);
				const v2 = Number(e.kV[1]);
				if (!Number.isFinite(v1) || !(v1 > 0) || !Number.isFinite(v2) || !(v2 > 0)) {
					throw new SpecError(`"kV" on transformer "${id}" must contain two positive numbers.`);
				}
				kV = [v1, v2];
			}
			const x = num(e, "x", { min: 0, open: true });
			const r = optNum(e, "r", { min: 0 }) ?? 0;
			elements.push({ type, id, displayLabel, from, to, S, kV, x, r });
		} else {
			const from = readBus(e, "from");
			const to = readBus(e, "to");
			if (from === to) throw new SpecError(`line "${id}" must connect two different buses.`);
			const hasXOhm = e.X !== undefined && e.X !== null;
			const hasXPu = e.x !== undefined && e.x !== null;
			if (hasXOhm && hasXPu) {
				throw new SpecError(`line "${id}" has both "X" (ohms) and "x" (pu); provide only one.`);
			}
			if (!hasXOhm && !hasXPu) {
				throw new SpecError(`line "${id}" needs "X" (reactance in ohms) or "x" (reactance in pu).`);
			}
			if (hasXOhm) {
				const X = num(e, "X", { min: 0, open: true });
				const R = optNum(e, "R", { min: 0 }) ?? 0;
				const kV = optNum(e, "kV", { min: 0, open: true });
				elements.push({ type, id, displayLabel, from, to, mode: "ohm", x: X, r: R, kV });
			} else {
				const x = num(e, "x", { min: 0, open: true });
				const r = optNum(e, "r", { min: 0 }) ?? 0;
				const S = optNum(e, "S", { min: 0, open: true });
				const kV = optNum(e, "kV", { min: 0, open: true });
				elements.push({ type, id, displayLabel, from, to, mode: "pu", x, r, S, kV });
			}
		}
	}

	let fault: FaultSpec | undefined;
	if (raw.fault !== undefined && raw.fault !== null) {
		if (!isObj(raw.fault)) throw new SpecError(`"fault" must be an object like {"bus":"1","type":"3ph"}.`);
		const bus = readBus(raw.fault, "bus");
		const ftype = oneOf(raw.fault, "type", ["3ph"] as const, "3ph");
		const Vf = optNum(raw.fault, "Vf", { min: 0, open: true }) ?? 1;
		const rf = optNum(raw.fault, "rf", { min: 0 }) ?? 0;
		const xf = optNum(raw.fault, "xf", { min: 0 }) ?? 0;
		fault = { bus, type: ftype, Vf, rf, xf };
	}

	const spec: PowersysSpec = {
		kind: "powersys",
		base: { S: baseS, kV: baseKV, bus: baseBus },
		buses,
		elements,
		fault,
	};

	// Validate solvability (voltage bases for ohm lines, and fault bus connectivity).
	computeAnalysis(spec);

	return spec;
}

// ---------------------------------------------------------------- solve

interface ElementPU {
	el: PowersysElement;
	rPu: number;
	xPu: number;
}

interface PowersysAnalysis {
	busKV: Map<string, number>;
	puElements: ElementPU[];
	fault?: {
		bus: string;
		Zth: Complex;
		ZthMag: number;
		If: Complex;
		IfMag: number;
		S_fault: number;
		V_base?: number;
		I_base?: number;
		If_kA?: number;
	};
}

/** Propagate bus base voltages across lines (same zone) and transformers (turns ratio). */
function computeBusBaseKV(s: PowersysSpec): Map<string, number> {
	const busKV = new Map<string, number>();

	const adj = new Map<string, { to: string; ratio: number }[]>();
	for (const b of s.buses) adj.set(b, []);
	for (const el of s.elements) {
		if (el.type === "line") {
			adj.get(el.from)!.push({ to: el.to, ratio: 1 });
			adj.get(el.to)!.push({ to: el.from, ratio: 1 });
		} else if (el.type === "transformer") {
			// No "kV" means an unknown ratio: no base voltage crosses it.
			if (!el.kV) continue;
			const ratio = el.kV[1] / el.kV[0];
			adj.get(el.from)!.push({ to: el.to, ratio });
			adj.get(el.to)!.push({ to: el.from, ratio: 1 / ratio });
		}
	}

	const propagateFrom = (startBus: string, startKV: number) => {
		if (busKV.has(startBus)) return;
		busKV.set(startBus, startKV);
		const queue: string[] = [startBus];
		for (let head = 0; head < queue.length; head++) {
			const u = queue[head]!;
			const vU = busKV.get(u)!;
			for (const edge of adj.get(u) ?? []) {
				if (!busKV.has(edge.to)) {
					busKV.set(edge.to, vU * edge.ratio);
					queue.push(edge.to);
				}
			}
		}
	};

	// 1. Explicit base.kV
	if (s.base.kV !== undefined) {
		propagateFrom(s.base.bus ?? s.buses[0]!, s.base.kV);
	}

	// 2. Seed from shunt sources (generators/motors) with kV
	for (const el of s.elements) {
		if ((el.type === "gen" || el.type === "motor") && el.kV !== undefined && !busKV.has(el.bus)) {
			propagateFrom(el.bus, el.kV);
		}
	}

	// 3. Seed from transformers with kV pairs
	for (const el of s.elements) {
		if (el.type === "transformer" && el.kV !== undefined) {
			if (!busKV.has(el.from)) propagateFrom(el.from, el.kV[0]);
			if (!busKV.has(el.to)) propagateFrom(el.to, el.kV[1]);
		}
	}

	// 4. Seed from lines with kV
	for (const el of s.elements) {
		if (el.type === "line" && el.kV !== undefined) {
			if (!busKV.has(el.from)) propagateFrom(el.from, el.kV);
			if (!busKV.has(el.to)) propagateFrom(el.to, el.kV);
		}
	}

	return busKV;
}

function computeAnalysis(s: PowersysSpec): PowersysAnalysis {
	const busKV = computeBusBaseKV(s);
	const Sbase = s.base.S;
	const puElements: ElementPU[] = [];

	for (const el of s.elements) {
		if (el.type === "gen" || el.type === "motor") {
			const vBase = busKV.get(el.bus);
			const vFactor = el.kV !== undefined && vBase !== undefined ? (el.kV / vBase) ** 2 : 1;
			const scale = (Sbase / el.S) * vFactor;
			puElements.push({ el, rPu: el.r * scale, xPu: el.x * scale });
		} else if (el.type === "transformer") {
			const vBaseFrom = busKV.get(el.from);
			const vFactor = el.kV !== undefined && vBaseFrom !== undefined ? (el.kV[0] / vBaseFrom) ** 2 : 1;
			const scale = (Sbase / el.S) * vFactor;
			puElements.push({ el, rPu: el.r * scale, xPu: el.x * scale });
		} else if (el.type === "line") {
			const vBase = busKV.get(el.from);
			if (el.mode === "ohm") {
				if (vBase === undefined) {
					throw new SpecError(`line "${el.id}" is given in ohms ("X"), so its base "kV" must be known: give it on "base", a generator, or every transformer in between.`);
				}
				const Zbase = (vBase * vBase) / Sbase;
				puElements.push({ el, rPu: el.r / Zbase, xPu: el.x / Zbase });
			} else {
				const sFactor = el.S !== undefined ? Sbase / el.S : 1;
				const vFactor = el.kV !== undefined && vBase !== undefined ? (el.kV / vBase) ** 2 : 1;
				const scale = sFactor * vFactor;
				puElements.push({ el, rPu: el.r * scale, xPu: el.x * scale });
			}
		}
	}

	if (!s.fault) {
		return { busKV, puElements };
	}

	const n = s.buses.length;
	const busIdx = new Map<string, number>();
	s.buses.forEach((b, i) => busIdx.set(b, i));

	const yRe = new Float64Array(n * n);
	const yIm = new Float64Array(n * n);
	const ONE = complex(1, 0);

	const addY = (r: number, c: number, y: Complex) => {
		const idx = r * n + c;
		yRe[idx] = yRe[idx]! + y.re;
		yIm[idx] = yIm[idx]! + y.im;
	};

	let shuntCount = 0;
	for (const { el, rPu, xPu } of puElements) {
		const z = complex(rPu, xPu);
		if (cAbs(z) <= ZERO_TOL) {
			throw new SpecError(`element "${el.id}" has zero impedance.`);
		}
		const y = cDiv(ONE, z);
		if (el.type === "gen" || el.type === "motor") {
			const i = busIdx.get(el.bus)!;
			addY(i, i, y);
			shuntCount++;
		} else if (el.type === "transformer" || el.type === "line") {
			const i = busIdx.get(el.from)!;
			const j = busIdx.get(el.to)!;
			addY(i, i, y);
			addY(j, j, y);
			const negY = cSub(complex(0, 0), y);
			addY(i, j, negY);
			addY(j, i, negY);
		}
	}

	if (shuntCount === 0) {
		throw new SpecError(`"elements" needs at least one generator ("gen") or motor ("motor") to supply a fault.`);
	}

	const lu = complexLU(n, yRe, yIm);
	if (!lu) {
		throw new SpecError(`network is disconnected from all sources: every bus must have a path to a generator or motor.`);
	}

	const fIdx = busIdx.get(s.fault.bus)!;
	const rhsRe = new Float64Array(n);
	const rhsIm = new Float64Array(n);
	rhsRe[fIdx] = 1;
	const zCol = complexLUSolve(lu, rhsRe, rhsIm);

	const Zth = complex(zCol.re[fIdx]!, zCol.im[fIdx]!);
	const ZthMag = cAbs(Zth);
	if (!Number.isFinite(ZthMag) || ZthMag <= ZERO_TOL) {
		throw new SpecError(`"fault" bus "${s.fault.bus}" has zero or non-finite Thevenin impedance.`);
	}

	const Ztotal = cAdd(Zth, complex(s.fault.rf, s.fault.xf));
	const Vf = complex(s.fault.Vf, 0);
	const If = cDiv(Vf, Ztotal);
	const IfMag = cAbs(If);
	const S_fault = Sbase * s.fault.Vf * IfMag;

	const V_base = busKV.get(s.fault.bus);
	const I_base = V_base !== undefined ? Sbase / (SQRT3 * V_base) : undefined;
	const If_kA = I_base !== undefined ? IfMag * I_base : undefined;

	return {
		busKV,
		puElements,
		fault: {
			bus: s.fault.bus,
			Zth,
			ZthMag,
			If,
			IfMag,
			S_fault,
			V_base,
			I_base,
			If_kA,
		},
	};
}

export function solvePowersys(s: PowersysSpec): Solution {
	const a = computeAnalysis(s);
	const values: Record<string, number> = {};
	const lines: string[] = [];

	for (const { el, xPu } of a.puElements) {
		values[`x_pu_${el.id}`] = xPu;
	}

	// Line 1: base and convention
	const baseParts = [`Base S = ${sig(s.base.S)} MVA`];
	if (a.fault?.V_base !== undefined) {
		baseParts.push(`V_b(${a.fault.bus}) = ${sig(a.fault.V_base)} kV`);
	}
	if (s.fault) {
		baseParts.push(`3-ph sym, Vf = ${sig(s.fault.Vf)} pu`);
	}
	lines.push(baseParts.join(", "));

	// Per-unit table lines (keep total lines <= 6)
	const maxElemLines = s.fault ? 4 : 5;
	if (a.puElements.length <= maxElemLines) {
		for (const { el, rPu, xPu } of a.puElements) {
			const zStr = rPu > ZERO_TOL ? `${sig(rPu)} + j${sig(xPu)}` : `j${sig(xPu)}`;
			lines.push(`${el.id}: x_pu = ${sig(xPu)} pu (${zStr})`);
		}
	} else {
		const perLine = Math.ceil(a.puElements.length / maxElemLines);
		for (let i = 0; i < a.puElements.length; i += perLine) {
			const chunk = a.puElements.slice(i, i + perLine);
			lines.push(chunk.map(({ el, xPu }) => `${el.id}: j${sig(xPu)}`).join(", "));
		}
	}

	if (a.fault) {
		values.Zth = a.fault.ZthMag;
		values.If_pu = a.fault.IfMag;
		values.S_fault = a.fault.S_fault;
		if (a.fault.I_base !== undefined) values.I_base = a.fault.I_base;
		if (a.fault.If_kA !== undefined) values.If_kA = a.fault.If_kA;

		const kAPart = a.fault.If_kA !== undefined ? ` (${sig(a.fault.If_kA)} kA)` : "";
		lines.push(`Fault @ Bus ${a.fault.bus}: Zth = ${sig(a.fault.ZthMag)} pu, If = ${sig(a.fault.IfMag)} pu${kAPart}, Sf = ${sig(a.fault.S_fault)} MVA`);
	}

	return { values, lines, warnings: [] };
}

// ---------------------------------------------------------------- draw

/** Draw a small sine wave inside a generator circle at (cx, cy). */
function drawSineInCircle(sc: Scene, cx: number, cy: number, r: number) {
	sc.circle(cx, cy, r, "body");
	const pts: [number, number][] = [];
	const w = r * 0.62;
	const a = r * 0.34;
	for (let i = 0; i <= 12; i++) {
		const t = i / 12;
		pts.push([cx - w + 2 * w * t, cy - a * Math.sin(2 * Math.PI * t)]);
	}
	sc.poly(pts, "thin");
}

/** Draw a horizontal inductor coil (4 humps) from x0 to x1 at y. */
function drawHCoil(sc: Scene, x0: number, x1: number, y: number, r = 5.5) {
	const mid = (x0 + x1) / 2;
	const bumps = 4;
	const coilW = bumps * 2 * r;
	const c0 = mid - coilW / 2;
	const c1 = mid + coilW / 2;
	if (c0 > x0 + 0.5) sc.line(x0, y, c0, y, "body");
	for (let i = 0; i < bumps; i++) {
		const cx = c0 + r + i * 2 * r;
		sc.arc(cx, y, r, 180, 0, "body");
	}
	if (x1 > c1 + 0.5) sc.line(c1, y, x1, y, "body");
}

/** Draw a vertical inductor coil (3 humps) from y0 to y1 at x. */
function drawVCoil(sc: Scene, x: number, y0: number, y1: number, r = 5) {
	const mid = (y0 + y1) / 2;
	const bumps = 3;
	const coilH = bumps * 2 * r;
	const c0 = mid - coilH / 2;
	const c1 = mid + coilH / 2;
	if (c0 > y0 + 0.5) sc.line(x, y0, x, c0, "body");
	for (let i = 0; i < bumps; i++) {
		const cy = c0 + r + i * 2 * r;
		sc.arc(x, cy, r, 90, -90, "body");
	}
	if (y1 > c1 + 0.5) sc.line(x, c1, x, y1, "body");
}

/** Draw a ground symbol pointing down from (x, y). */
function drawGround(sc: Scene, x: number, y: number) {
	sc.line(x, y, x, y + 6, "thin");
	sc.line(x - 8, y + 6, x + 8, y + 6, "body");
	sc.line(x - 5, y + 10, x + 5, y + 10, "body");
	sc.line(x - 2, y + 14, x + 2, y + 14, "body");
}

/** Draw a lightning bolt fault arrow from (x0, y0) to (x1, y1). */
function drawFaultBolt(sc: Scene, x0: number, y0: number, x1: number, y1: number) {
	const dx = x1 - x0;
	const dy = y1 - y0;
	const len = Math.hypot(dx, dy);
	if (len < 1) return;
	const ux = dx / len;
	const uy = dy / len;
	const px = -uy;
	const py = ux;
	const p1x = x0 + dx * 0.45 + px * 5;
	const p1y = y0 + dy * 0.45 + py * 5;
	const p2x = x0 + dx * 0.35 - px * 5;
	const p2y = y0 + dy * 0.35 - py * 5;
	sc.poly(
		[
			[x0, y0],
			[p1x, p1y],
			[p2x, p2y],
		],
		"reaction",
	);
	sc.arrow(p2x, p2y, x1, y1, "reaction");
}

export function drawPowersys(s: PowersysSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const a = computeAnalysis(s);
	const sc = new Scene();
	const n = s.buses.length;
	const busIdx = new Map<string, number>();
	s.buses.forEach((b, i) => busIdx.set(b, i));

	// Horizontal bus coordinates (kept compact so total viewBox <= 560)
	const xStart = n === 1 ? 180 : 94;
	const dx = n <= 1 ? 0 : n === 2 ? 170 : n === 3 ? 132 : Math.max(72, Math.floor(330 / (n - 1)));
	const bx = (i: number) => xStart + i * dx;

	// Partition elements
	const shuntsByBus = new Map<number, ElementPU[]>();
	for (let i = 0; i < n; i++) shuntsByBus.set(i, []);
	const branchesByPair = new Map<string, ElementPU[]>();
	for (const pu of a.puElements) {
		if (pu.el.type === "gen" || pu.el.type === "motor") {
			shuntsByBus.get(busIdx.get(pu.el.bus)!)!.push(pu);
		} else if (pu.el.type === "transformer" || pu.el.type === "line") {
			const i = busIdx.get(pu.el.from)!;
			const j = busIdx.get(pu.el.to)!;
			const lo = Math.min(i, j);
			const hi = Math.max(i, j);
			const key = `${lo}:${hi}`;
			const arr = branchesByPair.get(key) ?? [];
			arr.push(pu);
			branchesByPair.set(key, arr);
		}
	}

	const faultIdx = s.fault ? busIdx.get(s.fault.bus)! : -1;

	// Check if any middle bus has shunts (affects vertical room below Panel 1)
	let hasBottomShunt = false;
	for (let i = 0; i < n; i++) {
		const sh = shuntsByBus.get(i)!;
		if (sh.length > 0 && i !== 0 && !(i === n - 1 && faultIdx !== n - 1)) {
			hasBottomShunt = true;
		}
	}

	// ================================================================
	// PANEL 1: ONE-LINE DIAGRAM
	// ================================================================
	const yTitle1 = 0;
	const yBusLabel1 = 24;
	const yBranchLabel1 = 44;
	const yBusCenter1 = 76;
	const busHalfH = 22;

	sc.text(Math.min(xStart - 64, 30), yTitle1, "One-line diagram", { anchor: "start", small: true });

	// Draw buses
	for (let i = 0; i < n; i++) {
		const x = bx(i);
		sc.line(x, yBusCenter1 - busHalfH, x, yBusCenter1 + busHalfH, "force");
		const busName = n <= 4 ? `Bus ${s.buses[i]}` : s.buses[i]!;
		sc.text(x, yBusLabel1, busName, { small: true });
		const vk = a.busKV.get(s.buses[i]!);
		if (vk !== undefined && (n <= 4 || i === 0 || i === n - 1 || i === faultIdx)) {
			const kvY = hasBottomShunt && shuntsByBus.get(i)!.length > 0 && i !== 0 ? yBusCenter1 + busHalfH + 54 : yBusCenter1 + busHalfH + 16;
			sc.text(x, kvY, `${sig(vk)} kV`, { small: true });
		}
	}

	// Draw shunts (generators / motors) in Panel 1
	for (let i = 0; i < n; i++) {
		const shunts = shuntsByBus.get(i)!;
		if (shunts.length === 0) continue;
		const x = bx(i);
		const onLeft = i === 0;
		const onRight = !onLeft && i === n - 1 && faultIdx !== n - 1;

		shunts.forEach((pu, k) => {
			const r = 13;
			if (onLeft || onRight) {
				const dir = onLeft ? -1 : 1;
				const cy = yBusCenter1 + (k - (shunts.length - 1) / 2) * 34;
				const cx = x + dir * 48;
				sc.line(x, cy, cx - dir * r, cy, "body");
				if (pu.el.type === "gen") {
					drawSineInCircle(sc, cx, cy, r);
				} else {
					sc.circle(cx, cy, r, "body");
					sc.text(cx, cy, "M", { small: true });
				}
				const lblY = k === 0 ? cy - r - 10 : cy + r + 10;
				sc.text(cx, lblY, pu.el.displayLabel, { small: true });
			} else {
				const cx = x + (k - (shunts.length - 1) / 2) * 32;
				const cy = yBusCenter1 + busHalfH + 26;
				sc.line(x, yBusCenter1 + busHalfH, cx, cy - r, "body");
				if (pu.el.type === "gen") {
					drawSineInCircle(sc, cx, cy, r);
				} else {
					sc.circle(cx, cy, r, "body");
					sc.text(cx, cy, "M", { small: true });
				}
				sc.text(cx + r + 5, cy, pu.el.displayLabel, { anchor: "start", small: true });
			}
		});
	}

	// Draw series branches (transformers / lines) in Panel 1
	let archCount1 = 0;
	for (const [key, group] of branchesByPair.entries()) {
		const [loStr, hiStr] = key.split(":");
		const lo = Number(loStr);
		const hi = Number(hiStr);
		const x0 = bx(lo);
		const x1 = bx(hi);
		const mx = (x0 + x1) / 2;
		const isAdjacent = hi - lo === 1;

		group.forEach((pu, idx) => {
			let y: number;
			if (isAdjacent) {
				y = yBusCenter1 + (idx - (group.length - 1) / 2) * 26;
			} else {
				archCount1++;
				y = yBusCenter1 - busHalfH - 12 - (archCount1 - 1) * 18;
				sc.line(x0, yBusCenter1 - busHalfH, x0, y, "body");
				sc.line(x1, yBusCenter1 - busHalfH, x1, y, "body");
			}

			if (pu.el.type === "transformer") {
				const r = 9.5;
				const sep = 5.5;
				sc.line(x0, y, mx - sep - r, y, "body");
				sc.circle(mx - sep, y, r, "body");
				sc.circle(mx + sep, y, r, "body");
				sc.line(mx + sep + r, y, x1, y, "body");
			} else {
				sc.line(x0, y, x1, y, "body");
			}

			// Branch label: top of first branch, bottom of second parallel branch
			const lblY =
				group.length === 1
					? isAdjacent
						? yBranchLabel1
						: y - 10
					: idx === 0
						? y - 15
						: y + 15;
			sc.text(mx, lblY, pu.el.displayLabel, { small: true });
		});
	}

	// Draw fault bolt in Panel 1
	if (s.fault && faultIdx >= 0) {
		const fx = bx(faultIdx);
		if (faultIdx === n - 1) {
			drawFaultBolt(sc, fx, yBusCenter1, fx + 36, yBusCenter1);
			sc.text(fx + 22, yBranchLabel1, "3φ fault", { anchor: "start", small: true, accent: true });
		} else {
			drawFaultBolt(sc, fx, yBusCenter1 + busHalfH, fx + 22, yBusCenter1 + busHalfH + 24);
			sc.text(fx + 26, yBusCenter1 + busHalfH + 24, "3φ fault", { anchor: "start", small: true, accent: true });
		}
	}

	// ================================================================
	// PANEL 2: REACTANCE DIAGRAM (pu)
	// ================================================================
	const yTitle2 = hasBottomShunt ? 178 : 148;
	const yBusLabel2 = yTitle2 + 24;
	const yBranchLabel2 = yTitle2 + 44;
	const yNode = yTitle2 + 64;
	const yRef = yNode + 82;

	sc.text(Math.min(xStart - 64, 30), yTitle2, `Reactance diagram (S = ${sig(s.base.S)} MVA)`, {
		anchor: "start",
		small: true,
	});

	// Draw reference bus rail
	const xRefLeft = n === 1 ? xStart - 68 : xStart - 46;
	const xRefRight = n === 1 ? xStart + 68 : bx(n - 1) + 46;
	sc.line(xRefLeft, yRef, xRefRight, yRef, "body");
	drawGround(sc, xRefLeft + 14, yRef);
	sc.text(xRefLeft - 4, yRef, "Ref", { anchor: "end", small: true });

	// Draw bus dots and bus labels in Panel 2
	for (let i = 0; i < n; i++) {
		const x = bx(i);
		sc.dot(x, yNode, 3.5);
		sc.text(x, yBusLabel2, s.buses[i]!, { small: true });
	}

	// Draw series branch inductors in Panel 2
	let archCount2 = 0;
	for (const [key, group] of branchesByPair.entries()) {
		const [loStr, hiStr] = key.split(":");
		const lo = Number(loStr);
		const hi = Number(hiStr);
		const x0 = bx(lo);
		const x1 = bx(hi);
		const mx = (x0 + x1) / 2;
		const isAdjacent = hi - lo === 1;

		group.forEach((pu, idx) => {
			let y: number;
			if (isAdjacent) {
				y = yNode + (idx - (group.length - 1) / 2) * 28;
				if (Math.abs(y - yNode) > 1) {
					sc.line(x0, yNode, x0, y, "body");
					sc.line(x1, yNode, x1, y, "body");
				}
			} else {
				archCount2++;
				y = yNode - 24 - (archCount2 - 1) * 22;
				sc.line(x0, yNode, x0, y, "body");
				sc.line(x1, yNode, x1, y, "body");
			}
			drawHCoil(sc, x0, x1, y, 5);
			const zLabel = pu.rPu > ZERO_TOL ? `${sig(pu.rPu)}+j${sig(pu.xPu)}` : `j${sig(pu.xPu)}`;
			const lblY =
				group.length === 1
					? isAdjacent
						? yBranchLabel2
						: y - 12
					: idx === 0
						? y - 14
						: y + 14;
			sc.text(mx, lblY, zLabel, { small: true });
		});
	}

	// Draw shunt branches (generators / motors) in Panel 2
	for (let i = 0; i < n; i++) {
		const shunts = shuntsByBus.get(i)!;
		const x = bx(i);
		const hasFaultHere = i === faultIdx;
		shunts.forEach((pu, k) => {
			let sx = x;
			if (hasFaultHere && shunts.length === 1) {
				sx = x - 26;
			} else if (shunts.length > 1) {
				sx = x + (k - (shunts.length - 1) / 2) * 24 - (hasFaultHere ? 14 : 0);
			}
			if (Math.abs(sx - x) > 0.5) sc.line(x, yNode, sx, yNode, "body");
			drawVCoil(sc, sx, yNode, yNode + 44, 4.5);
			const emfY = yNode + 60;
			const emfR = 9;
			sc.line(sx, yNode + 44, sx, emfY - emfR, "body");
			drawSineInCircle(sc, sx, emfY, emfR);
			sc.line(sx, emfY + emfR, sx, yRef, "body");

			const zLabel = pu.rPu > ZERO_TOL ? `${sig(pu.rPu)}+j${sig(pu.xPu)}` : `j${sig(pu.xPu)}`;
			// Put label to the left of the coil for the leftmost branch, or right if no fault on right
			const placeLeft = i === 0 || hasFaultHere || k === 0;
			if (placeLeft) {
				sc.text(sx - 10, yNode + 24, zLabel, { anchor: "end", small: true });
			} else {
				sc.text(sx + 10, yNode + 24, zLabel, { anchor: "start", small: true });
			}
		});
	}

	// Draw fault current arrow in Panel 2
	if (a.fault && faultIdx >= 0) {
		const x = bx(faultIdx);
		const hasShuntsHere = shuntsByBus.get(faultIdx)!.length > 0;
		const fx = hasShuntsHere ? x + 26 : x;
		if (Math.abs(fx - x) > 0.5) sc.line(x, yNode, fx, yNode, "reaction");
		sc.arrow(fx, yNode, fx, yRef - 2, "reaction");
		const ifStr = `If = ${sig(a.fault.IfMag)} pu`;
		sc.text(fx + 8, yNode + 38, ifStr, { anchor: "start", small: true, accent: true });
	}

	return sc.finish(theme, id);
}

// ---------------------------------------------------------------- controls

function niceBounds(v: number, loMul: number, hiMul: number): { min: number; max: number; step: number } {
	const raw = (v * (hiMul - loMul)) / 60;
	const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-6)));
	const step = [1, 2, 5, 10].map((m) => m * mag).find((c) => c >= raw) ?? mag;
	const round = (x: number) => Number(x.toPrecision(6));
	const min = round(Math.max(step, Math.floor((v * loMul) / step) * step));
	const max = round(Math.max(min + step, Math.ceil((v * hiMul) / step) * step));
	return { min, max, step: round(step) };
}

function firstShuntIndex(s: PowersysSpec): number {
	return s.elements.findIndex((e) => e.type === "gen" || e.type === "motor");
}

function firstBranchIndex(s: PowersysSpec): number {
	return s.elements.findIndex((e) => e.type === "transformer" || e.type === "line");
}

export function powersysControls(s: PowersysSpec): Control[] {
	const out: Control[] = [];

	const gIdx = firstShuntIndex(s);
	if (gIdx >= 0) {
		const g = s.elements[gIdx] as ShuntElement;
		const b = niceBounds(g.x, 0.25, 2.5);
		out.push({ key: "x_gen", label: `Reactance of ${g.displayLabel}`, ...b, value: g.x, unit: "pu" });
	}

	const bIdx = firstBranchIndex(s);
	if (bIdx >= 0) {
		const br = s.elements[bIdx] as TransformerElement | LineElement;
		const b = niceBounds(br.x, 0.25, 2.5);
		const unit = br.type === "line" && br.mode === "ohm" ? "Ω" : "pu";
		out.push({ key: "x_branch", label: `Reactance of ${br.displayLabel}`, ...b, value: br.x, unit });
	}

	const sB = niceBounds(s.base.S, 0.5, 2);
	out.push({ key: "S_base", label: "Base power S", ...sB, value: s.base.S, unit: "MVA" });

	return out.slice(0, 3);
}

export function applyPowersys(s: PowersysSpec, key: string, v: number): PowersysSpec {
	if (!Number.isFinite(v) || !(v > 0)) return s;
	if (key === "S_base") {
		return { ...s, base: { ...s.base, S: v } };
	}
	if (key === "x_gen") {
		const idx = firstShuntIndex(s);
		if (idx < 0) return s;
		const next = s.elements.map((e, i) => (i === idx ? { ...e, x: v } : e));
		return { ...s, elements: next };
	}
	if (key === "x_branch") {
		const idx = firstBranchIndex(s);
		if (idx < 0) return s;
		const next = s.elements.map((e, i) => (i === idx ? { ...e, x: v } : e));
		return { ...s, elements: next };
	}
	return s;
}

export const powersysDef: KindDef<PowersysSpec> = {
	kind: "powersys",
	parse: parsePowersys,
	solve: solvePowersys,
	draw: drawPowersys,
	controls: powersysControls,
	apply: applyPowersys,
	summary: "powersys: power system per-unit conversion, reactance diagram, and 3-phase fault",
	valueNames: ["x_pu_*", "Zth", "If_pu", "If_kA", "S_fault", "I_base"],
	topics: ["power systems", "per-unit", "fault analysis", "Thevenin impedance", "reactance diagram"],
};
