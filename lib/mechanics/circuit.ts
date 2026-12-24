/**
 * Electrical figure `circuit`: a series/parallel network of R, L and C on a DC or single-frequency AC source.
 * The tutor writes {"kind":"circuit","source":{"type":"dc","V":12},"network":{"series":[{"R":4},{"parallel":[{"R":6},{"R":3}]}]}}
 * (SI units). This file parses it, solves it with complex impedances, and draws a textbook schematic.
 *
 * Layout: every node is measured as a box in (u, v) coordinates, u along the current's flow and v across it, with the
 * flow line at v = p. A series chains its children along u; a parallel group stacks its branches across v between two
 * rails. The same code runs along x (flow left to right) or along y (flow downward, used when the whole network is
 * one parallel group, so its branches are vertical columns between a top and a bottom rail).
 */
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, oneOf, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

type ElType = "R" | "L" | "C";

export type CircuitNode = { t: "series" | "parallel"; items: CircuitNode[] } | { t: "el"; type: ElType; value: number; label: string };

export type CircuitSource = { type: "dc"; V: number } | { type: "ac"; V: number; f: number; phase: number };

export interface CircuitSpec {
	kind: "circuit";
	source: CircuitSource;
	network: CircuitNode;
}

const MAX_ELEMENTS = 12;
const MAX_DEPTH = 4;
const UNIT: Record<ElType, string> = { R: "Ω", L: "H", C: "F" };

// ---------------------------------------------------------------- parse

interface Ctx {
	counts: Record<ElType, number>;
	total: number;
	labels: Set<string>;
}

export function parseCircuit(raw: Raw): CircuitSpec {
	const src = raw.source;
	if (!isObj(src)) throw new SpecError(`"source" is missing: use {"type":"dc","V":12} or {"type":"ac","V":230,"f":50}.`);
	const type = oneOf(src, "type", ["dc", "ac"] as const);
	const V = num(src, "V", { min: 0, open: true });
	const source: CircuitSource = type === "dc" ? { type, V } : { type, V, f: num(src, "f", { min: 0, open: true }), phase: optNum(src, "phase") ?? 0 };
	if (raw.network === undefined || raw.network === null) throw new SpecError(`"network" is missing: use {"series":[...]}, {"parallel":[...]} or an element like {"R":4}.`);
	const ctx: Ctx = { counts: { R: 0, L: 0, C: 0 }, total: 0, labels: new Set() };
	const network = parseNode(raw.network, 0, ctx);
	if (ctx.total > MAX_ELEMENTS) throw new SpecError(`the network has ${ctx.total} elements; at most ${MAX_ELEMENTS} are drawn.`);
	const spec: CircuitSpec = { kind: "circuit", source, network };
	const z = impedance(network, source.type === "ac" ? 2 * Math.PI * source.f : 0);
	if (isOpen(z)) throw new SpecError(`no current can flow: a capacitor blocks DC, so a loop with a capacitor in series carries nothing. Add a resistor path or use an AC source.`);
	if (isShort(z)) throw new SpecError(`the source is shorted: at DC an inductor is a plain wire, so a loop with no resistance draws unlimited current. Add a resistor.`);
	return spec;
}

function parseNode(n: unknown, depth: number, ctx: Ctx): CircuitNode {
	if (!isObj(n)) throw new SpecError(`each part of the network must be an object: {"series":[...]}, {"parallel":[...]} or an element like {"R":4}.`);
	const keys = (["series", "parallel", "R", "L", "C"] as const).filter((k) => n[k] !== undefined && n[k] !== null);
	if (keys.length === 0) throw new SpecError(`a part of the network has no "series", "parallel", "R", "L" or "C".`);
	if (keys.length > 1) throw new SpecError(`a part of the network has both "${keys[0]}" and "${keys[1]}"; use one per part.`);
	const k = keys[0] as (typeof keys)[number];
	if (k === "series" || k === "parallel") {
		const arr = n[k];
		if (!Array.isArray(arr)) throw new SpecError(`"${k}" must be a list of parts.`);
		if (arr.length === 0) throw new SpecError(`"${k}" is empty: list at least one element or group in it.`);
		if (depth + 1 > MAX_DEPTH) throw new SpecError(`the groups are nested more than ${MAX_DEPTH} deep; simplify the network.`);
		return { t: k, items: arr.map((c) => parseNode(c, depth + 1, ctx)) };
	}
	const value = num(n, k, { min: 0, open: true });
	ctx.counts[k] += 1;
	ctx.total += 1;
	if (ctx.total > MAX_ELEMENTS) throw new SpecError(`the network has more than ${MAX_ELEMENTS} elements; at most ${MAX_ELEMENTS} are drawn.`);
	const label = str(n, "label", `${k}${ctx.counts[k]}`).trim();
	if (!label) throw new SpecError(`"label" cannot be empty.`);
	if (ctx.labels.has(label)) throw new SpecError(`two elements are both called "${label}"; give each a different "label".`);
	ctx.labels.add(label);
	return { t: "el", type: k, value, label };
}

// ---------------------------------------------------------------- complex numbers and impedance

interface C {
	re: number;
	im: number;
}
const OPEN: C = { re: Infinity, im: 0 };
const isOpen = (z: C) => z.re === Infinity;
const isShort = (z: C) => !isOpen(z) && Math.hypot(z.re, z.im) < 1e-12;
const add = (a: C, b: C): C => ({ re: a.re + b.re, im: a.im + b.im });
const sub = (a: C, b: C): C => ({ re: a.re - b.re, im: a.im - b.im });
const mul = (a: C, b: C): C => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
const inv = (a: C): C => {
	const d = a.re * a.re + a.im * a.im;
	return { re: a.re / d, im: -a.im / d };
};
const div = (a: C, b: C): C => mul(a, inv(b));
const abs = (a: C) => Math.hypot(a.re, a.im);

/** Impedance of a node; w = 0 means DC (inductor short, capacitor open). */
function impedance(n: CircuitNode, w: number): C {
	if (n.t === "el") {
		if (n.type === "R") return { re: n.value, im: 0 };
		if (n.type === "L") return { re: 0, im: w * n.value };
		return w > 0 ? { re: 0, im: -1 / (w * n.value) } : OPEN;
	}
	if (n.t === "series") {
		let acc: C = { re: 0, im: 0 };
		for (const c of n.items) {
			const z = impedance(c, w);
			if (isOpen(z)) return OPEN;
			acc = add(acc, z);
		}
		return acc;
	}
	let y: C = { re: 0, im: 0 };
	let live = 0;
	for (const c of n.items) {
		const z = impedance(c, w);
		if (isOpen(z)) continue;
		if (isShort(z)) return { re: 0, im: 0 };
		y = add(y, inv(z));
		live++;
	}
	return live === 0 ? OPEN : inv(y);
}

interface Share {
	node: Extract<CircuitNode, { t: "el" }>;
	V: C;
	I: C;
}

/** Push the voltage across and current through a node down to its elements. */
function distribute(n: CircuitNode, V: C, I: C, w: number, out: Share[]) {
	if (n.t === "el") {
		out.push({ node: n, V, I });
		return;
	}
	const zs = n.items.map((c) => impedance(c, w));
	if (n.t === "series") {
		const vs = zs.map((z) => (isOpen(z) ? null : mul(I, z)));
		let used: C = { re: 0, im: 0 };
		for (const v of vs) if (v) used = add(used, v);
		let spare = sub(V, used);
		n.items.forEach((c, i) => {
			let v = vs[i];
			if (!v) {
				v = spare;
				spare = { re: 0, im: 0 };
			}
			distribute(c, v, I, w, out);
		});
		return;
	}
	let used: C = { re: 0, im: 0 };
	const is = zs.map((z) => (isOpen(z) ? { re: 0, im: 0 } : isShort(z) ? null : div(V, z)));
	for (const i of is) if (i) used = add(used, i);
	let spare = sub(I, used);
	n.items.forEach((c, i) => {
		let cur = is[i];
		if (!cur) {
			cur = spare;
			spare = { re: 0, im: 0 };
		}
		distribute(c, V, cur, w, out);
	});
}

// ---------------------------------------------------------------- formatting

const PREFIX: Record<number, string> = { [-4]: "p", [-3]: "n", [-2]: "µ", [-1]: "m", 0: "", 1: "k", 2: "M", 3: "G" };

/** 31.8 mH, 100 µF, 4.7 kΩ, 0.667 A: engineering prefixes, plain units from 0.1 up to 1000. */
function eng(v: number, unit: string): string {
	const a = Math.abs(v);
	if (!(a > 1e-15)) return `0 ${unit}`;
	let e = a >= 0.1 && a < 1 ? 0 : Math.floor(Math.log10(a) / 3);
	e = Math.max(-4, Math.min(3, e));
	return `${sig(v / 10 ** (3 * e))} ${PREFIX[e]}${unit}`;
}

function elems(n: CircuitNode, out: Extract<CircuitNode, { t: "el" }>[] = []) {
	if (n.t === "el") out.push(n);
	else for (const c of n.items) elems(c, out);
	return out;
}

// ---------------------------------------------------------------- solve

export function solveCircuit(s: CircuitSpec): Solution {
	const ac = s.source.type === "ac";
	const w = s.source.type === "ac" ? 2 * Math.PI * s.source.f : 0;
	const Z = impedance(s.network, w);
	if (isOpen(Z) || isShort(Z)) throw new SpecError(`the network draws no usable current (open or shorted).`);
	const Vs: C = { re: s.source.V, im: 0 };
	const I = div(Vs, Z);
	const angle = (Math.atan2(Z.im, Z.re) * 180) / Math.PI;
	const P = Vs.re * I.re;
	const values: Record<string, number> = { Z: abs(Z), Z_angle: Math.abs(angle) < 1e-9 ? 0 : angle, I: abs(I), P };
	const lines: string[] = [];
	const ztxt = ac ? `Z = ${eng(abs(Z), "Ω")} ∠ ${sig(angle)}°` : `Z = ${eng(abs(Z), "Ω")}`;
	lines.push(ztxt);
	lines.push(`I = ${eng(abs(I), "A")}${ac ? " (rms)" : ""}`);
	if (ac) {
		const pf = Math.abs(Math.cos((angle * Math.PI) / 180));
		values.pf = pf;
		const kind = Math.abs(angle) < 0.5 ? "unity" : angle > 0 ? "lagging" : "leading";
		lines.push(`P = ${eng(P, "W")}, pf = ${sig(pf)} ${kind}`);
	} else {
		lines.push(`P = ${eng(P, "W")}`);
	}
	const shares: Share[] = [];
	distribute(s.network, Vs, I, w, shares);
	const bits: string[] = [];
	for (const sh of shares) {
		const lab = sh.node.label;
		values[`V_${lab}`] = abs(sh.V);
		values[`I_${lab}`] = abs(sh.I);
		let x = "";
		if (ac && sh.node.type !== "R") {
			const X = sh.node.type === "L" ? w * sh.node.value : 1 / (w * sh.node.value);
			values[`X_${lab}`] = X;
			x = ` (X = ${eng(X, "Ω")})`;
		}
		bits.push(`${lab}${x} ${eng(abs(sh.V), "V")}, ${eng(abs(sh.I), "A")}`);
	}
	for (let i = 0; i < bits.length; i += 3) lines.push(bits.slice(i, i + 3).join("; "));
	return { values, lines, warnings: [] };
}

// ---------------------------------------------------------------- layout

type Orient = "H" | "V";

/** u: length along the flow, v: extent across it, p: where the flow line sits across the box. */
interface Box {
	u: number;
	v: number;
	p: number;
}

const SYM = 48; // length of a resistor or inductor symbol
const AMP = 12; // half-height used to clear labels
const RAIL = 22; // gap between a group's rail and its widest branch
const GAP = 6; // between stacked branches
const CW = 8.4; // estimated width of one 13px label character
const WIRE = 12; // minimum lead on each side of a symbol

function labelOf(e: Extract<CircuitNode, { t: "el" }>) {
	return { name: e.label, val: eng(e.value, UNIT[e.type]) };
}

function measure(n: CircuitNode, o: Orient): Box {
	if (n.t === "el") {
		const { name, val } = labelOf(n);
		const tw = Math.max(name.length, val.length) * CW;
		if (o === "H") return { u: Math.max(SYM + 2 * WIRE, tw + 14), v: 72, p: 36 };
		return { u: SYM + 2 * WIRE, v: 12 + 18 + tw + 4, p: 12 };
	}
	const bs = n.items.map((c) => measure(c, o));
	if (n.t === "series") {
		const p = Math.max(...bs.map((b) => b.p));
		const below = Math.max(...bs.map((b) => b.v - b.p));
		return { u: bs.reduce((a, b) => a + b.u, 0), v: p + below, p };
	}
	const umax = Math.max(...bs.map((b) => b.u));
	const v = bs.reduce((a, b) => a + b.v, 0) + GAP * (bs.length - 1);
	return { u: umax + 2 * RAIL, v, p: (bs[0] as Box).p };
}

type Map2 = (u: number, v: number) => [number, number];

function place(sc: Scene, M: Map2, o: Orient, n: CircuitNode, u0: number, v0: number) {
	const seg = (ua: number, va: number, ub: number, vb: number) => {
		if (Math.abs(ua - ub) < 0.01 && Math.abs(va - vb) < 0.01) return;
		const [x1, y1] = M(ua, va);
		const [x2, y2] = M(ub, vb);
		sc.line(x1, y1, x2, y2, "body");
	};
	const box = measure(n, o);
	if (n.t === "el") {
		const line = v0 + box.p;
		const us = u0 + (box.u - SYM) / 2; // symbol start
		const uc = u0 + box.u / 2;
		const pts = (list: [number, number][]) => sc.poly(list.map(([u, v]) => M(u, v)), "body");
		if (n.type === "R") {
			const A = 9;
			const zig: [number, number][] = [[u0, line], [us, line]];
			[-1, 1, -1, 1, -1, 1].forEach((sg, i) => zig.push([us + (SYM * (2 * i + 1)) / 12, line + sg * A]));
			zig.push([us + SYM, line], [u0 + box.u, line]);
			pts(zig);
		} else if (n.type === "L") {
			const r = SYM / 8;
			const coil: [number, number][] = [[u0, line], [us, line]];
			for (let b = 0; b < 4; b++) {
				const c = us + r + 2 * r * b;
				for (let k = 0; k <= 12; k++) {
					const th = (Math.PI * k) / 12;
					coil.push([c - r * Math.cos(th), line - 9 * Math.sin(th)]);
				}
			}
			coil.push([u0 + box.u, line]);
			pts(coil);
		} else {
			seg(u0, line, uc - 4, line);
			seg(uc + 4, line, u0 + box.u, line);
			seg(uc - 4, line - AMP, uc - 4, line + AMP);
			seg(uc + 4, line - AMP, uc + 4, line + AMP);
		}
		const { name, val } = labelOf(n);
		const [cx, cy] = M(uc, line);
		if (o === "H") {
			sc.text(cx, cy - 27, name, { small: true, accent: true });
			sc.text(cx, cy + 27, val, { small: true });
		} else {
			sc.text(cx + 18, cy - 9, name, { small: true, accent: true, anchor: "start" });
			sc.text(cx + 18, cy + 9, val, { small: true, anchor: "start" });
		}
		return;
	}
	if (n.t === "series") {
		let cu = u0;
		for (const c of n.items) {
			const b = measure(c, o);
			place(sc, M, o, c, cu, v0 + box.p - b.p);
			cu += b.u;
		}
		return;
	}
	const bs = n.items.map((c) => measure(c, o));
	const umax = Math.max(...bs.map((b) => b.u));
	let vv = v0;
	const lines: number[] = [];
	n.items.forEach((c, i) => {
		const b = bs[i] as Box;
		const line = vv + b.p;
		lines.push(line);
		const du = RAIL + (umax - b.u) / 2;
		seg(u0, line, u0 + du, line);
		seg(u0 + du + b.u, line, u0 + box.u, line);
		place(sc, M, o, c, u0 + du, vv);
		vv += b.v + GAP;
	});
	const first = lines[0] as number;
	const last = lines[lines.length - 1] as number;
	seg(u0, first, u0, last);
	seg(u0 + box.u, first, u0 + box.u, last);
	for (let i = 0; i < lines.length - 1; i++) {
		for (const u of [u0, u0 + box.u]) {
			const [x, y] = M(u, lines[i] as number);
			sc.dot(x, y);
		}
	}
}

// ---------------------------------------------------------------- draw

const FIT = 560;

export function drawCircuit(s: CircuitSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const o: Orient = s.network.t === "parallel" ? "V" : "H";
	const b = measure(s.network, o);
	const X0 = 120;
	const M: Map2 = o === "H" ? (u, v) => [u, v] : (u, v) => [X0 + v, u];
	let yb: number;
	let top: [number, number][];
	let bottom: [number, number][];
	let cy: number;
	if (o === "H") {
		place(sc, M, o, s.network, X0, -b.p);
		yb = Math.max(100, b.v - b.p + 28);
		const xr = X0 + b.u + 22;
		cy = yb / 2;
		top = [[0, cy - 6], [0, 0], [X0, 0]];
		bottom = [[0, cy + 6], [0, yb], [xr, yb], [xr, 0], [X0 + b.u, 0]];
	} else {
		place(sc, M, o, s.network, 0, 0);
		yb = b.u;
		cy = yb / 2;
		top = [[0, cy - 6], [0, 0], [X0 + b.p, 0]];
		bottom = [[0, cy + 6], [0, yb], [X0 + b.p, yb]];
	}
	// source on the left
	const src = s.source;
	if (src.type === "dc") {
		top[0] = [0, cy - 6];
		bottom[0] = [0, cy + 6];
		sc.line(-14, cy - 6, 14, cy - 6, "body");
		sc.line(-8, cy + 6, 8, cy + 6, "body");
		sc.text(22, cy - 12, "+", { small: true });
		sc.text(22, cy + 18, "−", { small: true });
		sc.text(-22, cy, `${sig(src.V)} V`, { anchor: "end", accent: true });
	} else {
		top[0] = [0, cy - 20];
		bottom[0] = [0, cy + 20];
		sc.circle(0, cy, 20, "body");
		const sine: [number, number][] = [];
		for (let k = 0; k <= 24; k++) sine.push([-11 + (22 * k) / 24, cy - 7 * Math.sin((2 * Math.PI * k) / 24)]);
		sc.poly(sine, "curve");
		const ph = src.phase ? ` ∠${sig(src.phase)}°` : "";
		sc.text(-28, cy, `${sig(src.V)} V, ${sig(src.f)} Hz${ph}`, { anchor: "end", accent: true });
	}
	sc.poly(top, "body");
	sc.poly(bottom, "body");
	// current arrow near the source, on the top wire
	sc.arrow(34, 0, 82, 0, "force");
	sc.text(58, -16, `I = ${eng(sol.values.I ?? 0, "A")}`, { small: true });
	return fit(sc.finish(theme, id), id);
}

/** Scale a wide figure down to about FIT px by wrapping its drawing in a scaled group. */
function fit(fig: Figure, _id: string): Figure {
	const { x, y, w, h } = fig.viewBox;
	if (w <= FIT) return fig;
	const k = Math.max(0.55, FIT / w);
	const f = (n: number) => String(Math.round(n * 100) / 100);
	const head = new RegExp(`viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}"`);
	let svg = fig.svg.replace(head, `viewBox="${f(x * k)} ${f(y * k)} ${f(w * k)} ${f(h * k)}" width="${f(w * k)}" height="${f(h * k)}"`);
	svg = svg.replace("</defs>", `</defs><g transform="scale(${f(k)})">`).replace(/<\/svg>$/, "</g></svg>");
	const bd = fig.bounds;
	return {
		svg,
		bounds: { x0: bd.x0 * k, y0: bd.y0 * k, x1: bd.x1 * k, y1: bd.y1 * k },
		viewBox: { x: x * k, y: y * k, w: w * k, h: h * k },
	};
}

// ---------------------------------------------------------------- controls

function nice(v: number, lo: number, hi: number): { min: number; max: number; step: number } {
	const raw = (v * (hi - lo)) / 100;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 5, 10].map((m) => m * mag).find((c) => c >= raw) ?? mag;
	const r = (x: number) => Number(x.toPrecision(6));
	return { min: r(Math.max(step, Math.floor((v * lo) / step) * step)), max: r(Math.ceil((v * hi) / step) * step), step: r(step) };
}

function firstR(n: CircuitNode): Extract<CircuitNode, { t: "el" }> | undefined {
	return elems(n).find((e) => e.type === "R");
}

/** The frequency where X_L = X_C, for a circuit with one inductor and one capacitor. */
export function resonance(s: CircuitSpec): number | undefined {
	const L = elems(s.network).filter((e) => e.type === "L");
	const C = elems(s.network).filter((e) => e.type === "C");
	if (s.source.type !== "ac" || L.length !== 1 || C.length !== 1) return undefined;
	return 1 / (2 * Math.PI * Math.sqrt(L[0]!.value * C[0]!.value));
}

export function circuitControls(s: CircuitSpec): Control[] {
	const out: Control[] = [];
	if (s.source.type === "ac") {
		const f0 = resonance(s) ?? s.source.f;
		const near = f0 / s.source.f < 100 && f0 / s.source.f > 0.01 ? f0 : s.source.f;
		out.push({ key: "f", label: "Frequency", min: Math.min(s.source.f, near) / 10, max: Math.max(s.source.f, near) * 10, step: s.source.f / 50, value: s.source.f, unit: "Hz", log: true });
	} else {
		const r = firstR(s.network);
		if (r) out.push({ key: "R", label: `Resistor ${r.label}`, ...nice(r.value, 0.25, 4), value: r.value, unit: "Ω" });
	}
	return out;
}

export function applyCircuit(s: CircuitSpec, key: string, v: number): CircuitSpec {
	if (!(v > 0) || !Number.isFinite(v)) return s;
	if (key === "V") return { ...s, source: { ...s.source, V: v } };
	if (key === "f" && s.source.type === "ac") return { ...s, source: { ...s.source, f: v } };
	if (key === "R") {
		const target = firstR(s.network);
		if (!target) return s;
		const swap = (n: CircuitNode): CircuitNode => (n === target ? { ...target, value: v } : n.t === "el" ? n : { ...n, items: n.items.map(swap) });
		return { ...s, network: swap(s.network) };
	}
	return s;
}

export const circuitDef: KindDef<CircuitSpec> = {
	kind: "circuit",
	parse: parseCircuit,
	solve: solveCircuit,
	draw: drawCircuit,
	controls: circuitControls,
	apply: applyCircuit,
	summary: "circuit: series-parallel RLC schematic on DC or AC source with node shares",
	valueNames: ["Z", "Z_angle", "I", "P", "pf", "V_*", "I_*", "X_*"],
	topics: ["circuits", "Ohm's law", "Kirchhoff's laws", "impedance", "RLC networks"],
};

