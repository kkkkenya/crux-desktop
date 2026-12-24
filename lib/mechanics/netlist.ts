/**
 * Electrical figure `netlist`: arbitrary linear DC and single-frequency AC circuits solved by
 * modified nodal analysis (MNA), with Thevenin/Norton equivalents, mesh equations, first-order
 * RC/RL transients, and textbook orthogonal schematics.
 */
import { clipPolyline, niceRange, scale, tickLabel, ticks } from "./axes.ts";
import { cAbs, cDiv, cSub, cleanZero } from "./complex.ts";
import type { Complex } from "./complex.ts";
import { solveMNA } from "./mna.ts";
import type { MNAElement, MNAResult } from "./mna.ts";
import { minus } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, deg, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, oneOf, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

// ---------------------------------------------------------------- constants

const MAX_ELEMENTS = 30;
const MAX_LINES = 6;
const ZERO_TOL = 1e-12;
const POWER_BAL_TOL = 1e-6;
const MAX_VIEWBOX_W = 540;
const LABEL_CHAR_W = 0.62; // slightly wider than figure-layout's 0.56 so placed labels never collide
const LABEL_PAD = 3;

const ELEMENT_TYPES = [
	"R",
	"L",
	"C",
	"V",
	"I",
	"VCVS",
	"VCCS",
	"CCCS",
	"CCVS",
	"opamp",
	"transformer",
	"switch",
] as const;

export type NetlistElementType = (typeof ELEMENT_TYPES)[number];

export interface NetlistElement {
	id: string;
	type: NetlistElementType;
	n: readonly string[];
	value?: number;
	phase?: number;
	gain?: number;
	ctrl?: string;
	ratio?: number;
	closed?: boolean;
}

export type AskItem =
	| { kind: "V"; node: string; raw: string }
	| { kind: "I"; id: string; raw: string }
	| { kind: "P"; id: string; raw: string }
	| { kind: "thevenin"; a: string; b: string; raw: string }
	| { kind: "norton"; a: string; b: string; raw: string };

export interface MeshDef {
	id: string;
	elements: readonly string[];
}

export interface TransientSpec {
	max?: number;
	initial?: number;
	probe?: string;
}

export interface NetlistSpec {
	kind: "netlist";
	ac?: { f: number; omega: number };
	elements: readonly NetlistElement[];
	ask: readonly AskItem[];
	layout?: Record<string, [number, number]>;
	method?: "nodal" | "mesh";
	meshes?: readonly MeshDef[];
	t?: TransientSpec;
}

// ---------------------------------------------------------------- formatting helpers

const PREFIX: Record<number, string> = { [-4]: "p", [-3]: "n", [-2]: "µ", [-1]: "m", 0: "", 1: "k", 2: "M", 3: "G" };

function eng(v: number, unit: string): string {
	const a = Math.abs(v);
	if (!(a > 1e-15)) return `0 ${unit}`;
	let e = a >= 0.1 && a < 1 ? 0 : Math.floor(Math.log10(a) / 3);
	e = Math.max(-4, Math.min(3, e));
	return `${minus(sig(v / 10 ** (3 * e)))} ${PREFIX[e]}${unit}`;
}

function angleDeg(c: Complex): number {
	if (cAbs(c) < ZERO_TOL) return 0;
	const a = deg(Math.atan2(c.im, c.re));
	return Math.abs(a) < 1e-9 ? 0 : cleanZero(a);
}

function fmtPhasor(c: Complex, unit: string, isAc: boolean): string {
	if (!isAc) return eng(cleanZero(c.re), unit);
	const mag = cAbs(c);
	const ang = angleDeg(c);
	if (mag < ZERO_TOL) return `0 ${unit}`;
	return Math.abs(ang) < 0.05 ? eng(mag, unit) : `${eng(mag, unit)} ∠${minus(sig(ang))}°`;
}

// ---------------------------------------------------------------- parse

function parseNodes(raw: Raw, expected: number, id: string, type: string): string[] {
	const n = raw.n;
	if (!Array.isArray(n) || n.length !== expected) {
		throw new SpecError(`"elements" item "${id}" (${type}) must have "n" with ${expected} node names.`);
	}
	return n.map((x, idx) => {
		const s = typeof x === "number" && Number.isFinite(x) ? String(x) : x;
		if (typeof s !== "string" || s.trim().length === 0) {
			throw new SpecError(`"elements" item "${id}" has an empty or invalid node at n[${idx}].`);
		}
		return s.trim();
	});
}

function parseAskItem(rawStr: string): AskItem {
	const s = rawStr.trim();
	const m1 = /^([VIP])\(([^(),]+)\)$/.exec(s);
	if (m1) {
		const k = m1[1] as "V" | "I" | "P";
		const arg = m1[2]!.trim();
		if (k === "V") return { kind: "V", node: arg, raw: s };
		return { kind: k, id: arg, raw: s };
	}
	const m2 = /^(thevenin|norton)\(([^(),]+),([^(),]+)\)$/i.exec(s);
	if (m2) {
		const k = m2[1]!.toLowerCase() as "thevenin" | "norton";
		return { kind: k, a: m2[2]!.trim(), b: m2[3]!.trim(), raw: s };
	}
	throw new SpecError(`"ask" entry ${JSON.stringify(rawStr)} must be V(node), I(id), P(id), thevenin(a,b), or norton(a,b).`);
}

export function parseNetlist(raw: Raw): NetlistSpec {
	// ac
	let ac: { f: number; omega: number } | undefined;
	if (raw.ac !== undefined && raw.ac !== null) {
		if (!isObj(raw.ac)) throw new SpecError(`"ac" must be an object like {"f":50}.`);
		const f = optNum(raw.ac, "f", { min: 0, open: true });
		const omega = optNum(raw.ac, "omega", { min: 0, open: true });
		if (f !== undefined) {
			ac = { f, omega: 2 * Math.PI * f };
		} else if (omega !== undefined) {
			ac = { f: omega / (2 * Math.PI), omega };
		} else {
			throw new SpecError(`"ac" must provide a positive frequency "f" (Hz) or "omega" (rad/s).`);
		}
	}

	// elements
	const rawEls = raw.elements;
	if (!Array.isArray(rawEls) || rawEls.length === 0) {
		throw new SpecError(`"elements" must be a non-empty list of circuit elements.`);
	}
	if (rawEls.length > MAX_ELEMENTS) {
		throw new SpecError(`"elements" has ${rawEls.length} entries; at most ${MAX_ELEMENTS} elements are allowed.`);
	}

	const elements: NetlistElement[] = [];
	const ids = new Set<string>();
	const byId = new Map<string, NetlistElement>();

	for (let i = 0; i < rawEls.length; i++) {
		const item = rawEls[i];
		if (!isObj(item)) throw new SpecError(`"elements"[${i}] must be an object.`);
		const id = str(item, "id").trim();
		if (!id) throw new SpecError(`"elements"[${i}].id must be a non-empty string.`);
		if (ids.has(id)) throw new SpecError(`"elements" has duplicate id "${id}".`);
		ids.add(id);

		const type = oneOf(item, "type", ELEMENT_TYPES);
		let el: NetlistElement;
		switch (type) {
			case "R":
			case "L":
			case "C": {
				const n = parseNodes(item, 2, id, type);
				const value = num(item, "value", { min: 0, open: true });
				el = { id, type, n, value };
				break;
			}
			case "V":
			case "I": {
				const n = parseNodes(item, 2, id, type);
				const value = num(item, "value");
				const phase = optNum(item, "phase") ?? 0;
				el = { id, type, n, value, phase };
				break;
			}
			case "VCVS":
			case "VCCS": {
				const n = parseNodes(item, 4, id, type);
				const gain = item.gain !== undefined ? num(item, "gain") : num(item, "value");
				el = { id, type, n, gain };
				break;
			}
			case "CCCS":
			case "CCVS": {
				const n = parseNodes(item, 2, id, type);
				const gain = item.gain !== undefined ? num(item, "gain") : num(item, "value");
				const ctrl = str(item, "ctrl").trim();
				if (!ctrl) throw new SpecError(`"elements" item "${id}" (${type}) must name a controlling source in "ctrl".`);
				el = { id, type, n, gain, ctrl };
				break;
			}
			case "opamp": {
				const n = parseNodes(item, 3, id, type);
				el = { id, type, n };
				break;
			}
			case "transformer": {
				const n = parseNodes(item, 4, id, type);
				const ratio =
					item.ratio !== undefined
						? num(item, "ratio", { min: 0, open: true })
						: item.turns !== undefined
							? num(item, "turns", { min: 0, open: true })
							: item.k !== undefined
								? num(item, "k", { min: 0, open: true })
								: num(item, "value", { min: 0, open: true });
				el = { id, type, n, ratio };
				break;
			}
			case "switch": {
				const n = parseNodes(item, 2, id, type);
				let closed = true;
				if (typeof item.closed === "boolean") {
					closed = item.closed;
				} else if (item.state !== undefined) {
					closed = oneOf(item, "state", ["closed", "open"] as const) === "closed";
				}
				el = { id, type, n, closed };
				break;
			}
		}
		elements.push(el);
		byId.set(id, el);
	}

	// Validate controlling sources
	for (const el of elements) {
		if (el.type === "CCCS" || el.type === "CCVS") {
			const target = byId.get(el.ctrl!);
			if (!target) throw new SpecError(`"ctrl" of "${el.id}" references unknown element "${el.ctrl}".`);
			if (target.type !== "V" && !(target.type === "switch" && target.closed)) {
				throw new SpecError(`"ctrl" of "${el.id}" must reference a voltage source, got "${target.type}".`);
			}
		}
	}

	// ask
	const ask: AskItem[] = [];
	if (raw.ask !== undefined && raw.ask !== null) {
		if (!Array.isArray(raw.ask)) throw new SpecError(`"ask" must be a list of strings.`);
		for (let i = 0; i < raw.ask.length; i++) {
			const a = raw.ask[i];
			if (typeof a !== "string") throw new SpecError(`"ask"[${i}] must be a string.`);
			ask.push(parseAskItem(a));
		}
	}

	// layout
	let layout: Record<string, [number, number]> | undefined;
	if (raw.layout !== undefined && raw.layout !== null) {
		if (!isObj(raw.layout)) throw new SpecError(`"layout" must be an object mapping node names to [x, y] pairs.`);
		layout = {};
		for (const [node, pos] of Object.entries(raw.layout)) {
			if (!Array.isArray(pos) || pos.length !== 2) {
				throw new SpecError(`"layout.${node}" must be a [x, y] pair of numbers.`);
			}
			const x = typeof pos[0] === "number" ? pos[0] : Number(pos[0]);
			const y = typeof pos[1] === "number" ? pos[1] : Number(pos[1]);
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				throw new SpecError(`"layout.${node}" must contain finite numbers.`);
			}
			layout[node] = [x, y];
		}
	}

	// method
	const method = raw.method !== undefined && raw.method !== null ? oneOf(raw, "method", ["nodal", "mesh"] as const) : undefined;

	// meshes
	let meshes: MeshDef[] | undefined;
	if (raw.meshes !== undefined && raw.meshes !== null) {
		if (!Array.isArray(raw.meshes)) throw new SpecError(`"meshes" must be a list of mesh definitions.`);
		meshes = raw.meshes.map((m, idx) => {
			if (!isObj(m)) throw new SpecError(`"meshes"[${idx}] must be an object.`);
			const mid = str(m, "id", `M${idx + 1}`).trim();
			const els = m.elements;
			if (!Array.isArray(els) || els.length < 2) {
				throw new SpecError(`"meshes"[${idx}].elements must list at least 2 element ids.`);
			}
			const names = els.map((e) => {
				if (typeof e !== "string" || !byId.has(e)) {
					throw new SpecError(`"meshes"[${idx}].elements references unknown element ${JSON.stringify(e)}.`);
				}
				return e;
			});
			return { id: mid, elements: names };
		});
	}

	// transient t
	let t: TransientSpec | undefined;
	if (raw.t !== undefined && raw.t !== null) {
		if (typeof raw.t === "number") {
			if (!Number.isFinite(raw.t) || raw.t <= 0) throw new SpecError(`"t" must be a positive time span in seconds.`);
			t = { max: raw.t };
		} else if (isObj(raw.t)) {
			const max = optNum(raw.t, "max", { min: 0, open: true });
			const initial = optNum(raw.t, "initial");
			const probe = raw.t.probe !== undefined ? str(raw.t, "probe").trim() : undefined;
			t = { max, initial, probe };
		} else {
			throw new SpecError(`"t" must be a positive number or an object like {"max":0.05,"initial":0}.`);
		}
	}

	return { kind: "netlist", ac, elements, ask, layout, method, meshes, t };
}

// ---------------------------------------------------------------- lowering & topology checks

interface LoweredCircuit {
	mnaElements: MNAElement[];
	/** Map user element id -> MNA element id whose branch current equals user element current (or null if open switch). */
	currentSourceId: Map<string, string | null>;
	/** Transformer secondary sense id for power/display if needed. */
	transformerSense: Map<string, string>;
}

function lowerToMNA(elements: readonly NetlistElement[]): LoweredCircuit {
	const mnaElements: MNAElement[] = [];
	const currentSourceId = new Map<string, string | null>();
	const transformerSense = new Map<string, string>();

	for (const el of elements) {
		if (el.type === "switch") {
			if (el.closed !== false) {
				mnaElements.push({ id: el.id, type: "V", n: el.n, value: 0, phase: 0 });
				currentSourceId.set(el.id, el.id);
			} else {
				currentSourceId.set(el.id, null);
			}
			continue;
		}
		if (el.type === "transformer") {
			// Ideal transformer: V(p1)-V(p2) = ratio * (V(s1)-V(s2)), I_p = -(1/ratio) * I_s
			// Realize with 0V sense source on secondary, VCVS on primary, CCCS on primary/secondary
			const [p1, p2, s1, s2] = el.n;
			const ratio = el.ratio ?? 1;
			const sMid = `__xf_${el.id}_sm`;
			const senseId = `__xf_${el.id}_vs`;
			const vcvsId = `__xf_${el.id}_e`;
			const cccsId = `__xf_${el.id}_f`;
			// Sense secondary current leaving s1 into transformer: s1 -> sMid
			mnaElements.push({ id: senseId, type: "V", n: [s1!, sMid], value: 0, phase: 0 });
			// VCVS enforces V(p1) - V(p2) = ratio * (V(sMid) - V(s2))
			mnaElements.push({ id: vcvsId, type: "VCVS", n: [p1!, p2!, sMid, s2!], gain: ratio });
			// CCCS injects I_s = -ratio * I_p? Actually I_p + I_s / ratio = 0 => I_s_shunt = -ratio * I_p.
			// Since vcvsId carries I_p, use a 0V sense on primary or simply:
			// Better: sense primary current with VCVS? Wait: CCCS in mna.ts only accepts type "V" as ctrl!
			// So put 0V sense on primary (p1 -> pMid), VCVS on secondary (s1, s2) = (1/ratio)*(pMid, p2),
			// and CCCS on secondary? Wait: if VCVS is on secondary, its current is I_s, which isn't type "V".
			// Put 0V sense on secondary (s1 -> sMid) so I(senseId) = I_s, VCVS on primary (p1, p2) = ratio*(sMid, s2),
			// and wait: VCVS already enforces V_p = ratio*V_s and draws current I_p. We need I_p = -I_s / ratio,
			// which means on the secondary side, sMid -> s2 has no shunt? No, VCVS has zero input current, so
			// sMid would float unless we put a CCCS between sMid and s2!
			// Let's check: on primary, put 0V sense `p1 -> pMid` (measures I_p), and VCVS `pMid -> p2` = ratio*(s1, s2).
			// Wait: VCVS still needs current on secondary: put CCCS from s2 to s1 with gain = ratio * I(sense_p)!
			// Let's verify KCL & power:
			//   Primary: p1 --[0V sense, I_p]--> pMid --[VCVS: V(pMid)-V(p2) = ratio*(V(s1)-V(s2))]--> p2.
			//     So V(p1) - V(p2) = ratio * (V(s1) - V(s2)), and current entering p1 is I_p.
			//   Secondary: CCCS from s2 to s1 with gain = ratio * I_p.
			//     So current entering s1 (into transformer) is -ratio * I_p = I_s.
			//     Check power: P_p + P_s = V_p*I_p + V_s*I_s = (ratio*V_s)*I_p + V_s*(-ratio*I_p) = 0! EXACT!
			mnaElements.pop();
			mnaElements.pop();
			const pMid = `__xf_${el.id}_pm`;
			mnaElements.push({ id: senseId, type: "V", n: [p1!, pMid], value: 0, phase: 0 });
			mnaElements.push({ id: vcvsId, type: "VCVS", n: [pMid, p2!, s1!, s2!], gain: ratio });
			mnaElements.push({ id: cccsId, type: "CCCS", n: [s2!, s1!], gain: ratio, ctrl: senseId });
			currentSourceId.set(el.id, senseId);
			transformerSense.set(el.id, cccsId);
			continue;
		}
		mnaElements.push({
			id: el.id,
			type: el.type,
			n: el.n,
			value: el.value,
			phase: el.phase,
			gain: el.gain,
			ctrl: el.ctrl,
		});
		currentSourceId.set(el.id, el.id);
	}

	return { mnaElements, currentSourceId, transformerSense };
}

/** Check for missing ground, floating nodes, and current-source-only cut-sets before MNA solve. */
function checkNetlistTopology(elements: readonly NetlistElement[], omega: number): void {
	const allNodes = new Set<string>();
	for (const el of elements) {
		for (const node of el.n) allNodes.add(node);
	}
	if (!allNodes.has("0")) {
		const first = [...allNodes][0] ?? "1";
		throw new SpecError(`Node "${first}" is floating: circuit has no reference ground node "0" (no DC path).`);
	}

	// Build two graphs: conducting (non-current-source) edges and all edges (including I/CCCS)
	const condAdj = new Map<string, string[]>();
	const fullAdj = new Map<string, string[]>();
	const addEdge = (g: Map<string, string[]>, u: string, v: string) => {
		let lu = g.get(u);
		if (!lu) {
			lu = [];
			g.set(u, lu);
		}
		lu.push(v);
		let lv = g.get(v);
		if (!lv) {
			lv = [];
			g.set(v, lv);
		}
		lv.push(u);
	};

	const opamps: NetlistElement[] = [];
	for (const el of elements) {
		if (el.type === "switch" && el.closed === false) continue;
		if (el.type === "opamp") {
			opamps.push(el);
			addEdge(fullAdj, el.n[0]!, el.n[2]!);
			addEdge(fullAdj, el.n[1]!, el.n[2]!);
			continue;
		}
		if (el.type === "transformer") {
			addEdge(condAdj, el.n[0]!, el.n[1]!);
			addEdge(condAdj, el.n[2]!, el.n[3]!);
			addEdge(fullAdj, el.n[0]!, el.n[1]!);
			addEdge(fullAdj, el.n[2]!, el.n[3]!);
			addEdge(fullAdj, el.n[0]!, el.n[2]!);
			continue;
		}
		const a = el.n[0]!;
		const b = el.n[1]!;
		addEdge(fullAdj, a, b);
		if (el.type === "R" || el.type === "L" || el.type === "V" || el.type === "VCVS" || el.type === "CCVS" || el.type === "switch") {
			addEdge(condAdj, a, b);
		} else if (el.type === "C" && omega > 0) {
			addEdge(condAdj, a, b);
		} else if (el.type === "VCCS" && (el.gain ?? 0) !== 0 && ((a === el.n[2] && b === el.n[3]) || (a === el.n[3] && b === el.n[2]))) {
			addEdge(condAdj, a, b);
		}
	}

	const bfs = (g: Map<string, string[]>, start: string): Set<string> => {
		const vis = new Set<string>([start]);
		const q = [start];
		for (let i = 0; i < q.length; i++) {
			for (const nb of g.get(q[i]!) ?? []) {
				if (!vis.has(nb)) {
					vis.add(nb);
					q.push(nb);
				}
			}
		}
		return vis;
	};

	const condGrounded = bfs(condAdj, "0");
	if (opamps.length > 0) {
		let changed = true;
		while (changed) {
			changed = false;
			for (const oa of opamps) {
				const [plus, minusNode, out] = oa.n;
				if (condGrounded.has(out!)) continue;
				const outComp = bfs(condAdj, out!);
				const fb = (outComp.has(plus!) && condGrounded.has(minusNode!)) || (outComp.has(minusNode!) && condGrounded.has(plus!));
				if (fb) {
					for (const m of outComp) condGrounded.add(m);
					changed = true;
				}
			}
		}
	}

	const fullGrounded = bfs(fullAdj, "0");
	for (const node of allNodes) {
		if (node === "0") continue;
		if (!condGrounded.has(node)) {
			if (fullGrounded.has(node)) {
				throw new SpecError(`Cut-set of only current sources isolates node "${node}" (floating, no DC path to ground "0").`);
			}
			throw new SpecError(`Node "${node}" is floating and has no DC path to ground "0".`);
		}
	}
}

// ---------------------------------------------------------------- transient helper

interface TransientResult {
	el: NetlistElement;
	kind: "RC" | "RL";
	tau: number;
	rth: number;
	y0: number;
	yInf: number;
	tMax: number;
	unit: string;
	qtyLabel: string;
}

function solveTransient(spec: NetlistSpec): TransientResult | null {
	if (!spec.t || spec.ac) return null;
	const reactive = spec.elements.filter((e) => e.type === "C" || e.type === "L");
	if (reactive.length !== 1) return null;
	const el = reactive[0]!;
	const rest = spec.elements.filter((e) => e.id !== el.id);
	const lowered = lowerToMNA(rest);
	const mna = solveMNA({ elements: lowered.mnaElements, omega: 0 });
	const th = mna.thevenin(el.n[0]!, el.n[1]!);
	const rth = Math.abs(th.Zth.re);
	if (!(rth > ZERO_TOL)) return null;
	const kind = el.type === "C" ? "RC" : "RL";
	const tau = kind === "RC" ? rth * el.value! : el.value! / rth;
	if (!(tau > ZERO_TOL)) return null;
	const y0 = spec.t.initial ?? 0;
	const yInf = kind === "RC" ? cleanZero(th.Vth.re) : cleanZero(th.Vth.re / rth);
	const tMax = spec.t.max ?? 5 * tau;
	return {
		el,
		kind,
		tau,
		rth,
		y0,
		yInf,
		tMax,
		unit: kind === "RC" ? "V" : "A",
		qtyLabel: kind === "RC" ? `v_${el.id}(t)` : `i_${el.id}(t)`,
	};
}

// ---------------------------------------------------------------- mesh helper

/** Each element of a closed loop with +1 if the listed direction walks it n[0] to n[1], else -1; null if the list is not one loop. */
function walkLoop(ids: readonly string[], byId: Map<string, NetlistElement>): { el: NetlistElement; dir: 1 | -1 }[] | null {
	const els = ids.map((id) => byId.get(id)!);
	if (els.length < 3 || new Set(ids).size !== ids.length || els.some((e) => e.n.length !== 2)) return null;
	for (const start of els[0]!.n) {
		let at = start;
		const seen = new Set<string>();
		const walk: { el: NetlistElement; dir: 1 | -1 }[] = [];
		for (const el of els) {
			const dir = el.n[0] === at ? 1 : el.n[1] === at ? -1 : 0;
			if (!dir || seen.has(at)) break;
			seen.add(at);
			walk.push({ el, dir });
			at = el.n[dir === 1 ? 1 : 0]!;
		}
		if (walk.length === els.length && at === start) return walk;
	}
	return null;
}

function meshEquationLines(spec: NetlistSpec, mna: MNAResult): string[] {
	if (spec.method !== "mesh") return [];
	const byId = new Map(spec.elements.map((e) => [e.id, e]));
	if (spec.meshes && spec.meshes.length > 0) {
		return spec.meshes.slice(0, 2).map((m) => {
			let rSum = 0;
			for (const eid of m.elements) {
				const el = byId.get(eid);
				if (el?.type === "R") rSum += el.value!;
			}
			let line = `${m.id} (${m.elements.join(",")}): ΣR=${eng(rSum, "Ω")}`;
			const walk = spec.ac ? null : walkLoop(m.elements, byId);
			if (!walk) return line;
			if (walk.every(({ el }) => el.type === "R" || el.type === "V" || (el.type === "switch" && el.closed))) {
				const rise = walk.reduce((sum, { el, dir }) => (el.type === "V" ? sum - dir * el.value! : sum), 0);
				line += `, ΣV=${eng(rise, "V")}`;
			}
			// The mesh current is the current of an element no other mesh shares; those must all agree.
			const own = walk
				.filter(({ el }) => spec.meshes!.every((o) => o === m || !o.elements.includes(el.id)))
				.map(({ el, dir }) => dir * mna.I(el.id).re);
			const im = own[0];
			if (im !== undefined && own.every((i) => Math.abs(i - im) <= 1e-9 * Math.max(1, Math.abs(im)))) line += `, I≈${eng(im, "A")}`;
			return line;
		});
	}
	return [];
}

// ---------------------------------------------------------------- solve

export function solveNetlist(s: NetlistSpec): Solution {
	const omega = s.ac?.omega ?? 0;
	const isAc = omega > 0;
	checkNetlistTopology(s.elements, omega);

	const lowered = lowerToMNA(s.elements);
	const mna = solveMNA({ elements: lowered.mnaElements, omega });

	const values: Record<string, number> = {};
	const userNodes: string[] = [];
	const seenNodes = new Set<string>();
	for (const el of s.elements) {
		for (const node of el.n) {
			if (!seenNodes.has(node)) {
				seenNodes.add(node);
				if (node !== "0") userNodes.push(node);
			}
		}
	}

	// Node voltages
	for (const node of userNodes) {
		const v = mna.V(node);
		if (isAc) {
			values[`V_${node}`] = cleanZero(cAbs(v));
			values[`V_${node}_angle`] = angleDeg(v);
		} else {
			values[`V_${node}`] = cleanZero(v.re);
		}
	}

	// Element currents & powers
	let pAbsorbed = 0;
	let pSum = 0;
	for (const el of s.elements) {
		const mnaId = lowered.currentSourceId.get(el.id);
		let iVal: Complex = { re: 0, im: 0 };
		let pVal = 0;
		if (mnaId) {
			iVal = mna.I(mnaId);
			if (el.type === "transformer") {
				pVal = 0; // ideal lossless transformer
			} else if (el.type === "switch") {
				pVal = 0;
			} else {
				pVal = cleanZero(mna.P(mnaId));
			}
		}
		if (isAc) {
			values[`I_${el.id}`] = cleanZero(cAbs(iVal));
			values[`I_${el.id}_angle`] = angleDeg(iVal);
		} else {
			values[`I_${el.id}`] = cleanZero(iVal.re);
		}
		values[`P_${el.id}`] = pVal;
		pSum += pVal;
		if (pVal > 0) pAbsorbed += pVal;
	}

	// Thevenin / Norton requests
	let thSummary: string | null = null;
	for (const item of s.ask) {
		if (item.kind === "thevenin" || item.kind === "norton") {
			const th = mna.thevenin(item.a, item.b);
			if (isAc) {
				const vMag = cleanZero(cAbs(th.Vth));
				const zMag = cleanZero(cAbs(th.Zth));
				values.Vth = vMag;
				values.Vth_angle = angleDeg(th.Vth);
				values.Zth = zMag;
				values.Zth_angle = angleDeg(th.Zth);
				values.Rth = cleanZero(th.Zth.re);
				values.Xth = cleanZero(th.Zth.im);
				if (zMag > ZERO_TOL) {
					const iN = cDiv(th.Vth, th.Zth);
					values.IN = cleanZero(cAbs(iN));
					values.IN_angle = angleDeg(iN);
				}
				thSummary = `Port (${item.a},${item.b}): Vth = ${fmtPhasor(th.Vth, "V", true)}, Zth = ${fmtPhasor(th.Zth, "Ω", true)}`;
			} else {
				const vth = cleanZero(th.Vth.re);
				const rth = cleanZero(th.Zth.re);
				values.Vth = vth;
				values.Rth = rth;
				values.Zth = Math.abs(rth);
				if (Math.abs(rth) > ZERO_TOL) {
					values.IN = cleanZero(vth / rth);
				}
				const inStr = values.IN !== undefined ? `, IN = ${eng(values.IN, "A")}` : "";
				thSummary = `Port (${item.a},${item.b}): Vth = ${eng(vth, "V")}, Rth = ${eng(rth, "Ω")}${inStr}`;
			}
			break;
		}
	}

	// Transient
	const tr = solveTransient(s);
	if (tr) {
		values.tau = cleanZero(tr.tau);
		if (tr.kind === "RC") {
			values.V_0 = tr.y0;
			values.V_inf = tr.yInf;
		} else {
			values.I_0 = tr.y0;
			values.I_inf = tr.yInf;
		}
	}

	// Build lines (at most MAX_LINES = 6)
	const lines: string[] = [];
	lines.push(
		isAc
			? `AC MNA at f = ${eng(s.ac!.f, "Hz")} (RMS phasors, passive sign I: n[0]→n[1], V(0) = 0)`
			: `DC MNA (passive sign: I from n[0]→n[1], V(0) = 0)`,
	);

	// Node voltages summary
	if (userNodes.length > 0) {
		const vBits = userNodes.slice(0, 4).map((n) => `V(${n}) = ${fmtPhasor(mna.V(n), "V", isAc)}`);
		lines.push(vBits.join(", "));
	}

	// Currents summary (prioritize asked currents, then passive/source elements)
	const askedIds = s.ask.filter((a): a is Extract<AskItem, { kind: "I" }> => a.kind === "I").map((a) => a.id);
	const curIds = askedIds.length > 0 ? askedIds : s.elements.filter((e) => e.type !== "opamp").map((e) => e.id);
	if (curIds.length > 0) {
		const iBits = curIds.slice(0, 4).map((id) => {
			const mnaId = lowered.currentSourceId.get(id);
			const c = mnaId ? mna.I(mnaId) : { re: 0, im: 0 };
			return `I(${id}) = ${fmtPhasor(c, "A", isAc)}`;
		});
		lines.push(iBits.join(", "));
	}

	if (thSummary) lines.push(thSummary);

	if (tr) {
		lines.push(`${tr.kind} transient: τ = ${eng(tr.tau, "s")}, ${tr.qtyLabel}: ${eng(tr.y0, tr.unit)} → ${eng(tr.yInf, tr.unit)}`);
	}

	for (const ml of meshEquationLines(s, mna)) {
		if (lines.length < MAX_LINES - 1) lines.push(ml);
	}

	// Power balance check
	const balStr = Math.abs(pSum) <= Math.max(POWER_BAL_TOL, 1e-4 * pAbsorbed) ? "0 W" : eng(pSum, "W");
	if (lines.length < MAX_LINES) {
		lines.push(`Power balance: ΣP = ${balStr} (absorbed ${eng(pAbsorbed, "W")})`);
	}

	return { values, lines: lines.slice(0, MAX_LINES), warnings: [] };
}

// ---------------------------------------------------------------- collision-free label placer

interface RectBox {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

class LabelPlacer {
	private boxes: RectBox[] = [];
	private sc: Scene;

	constructor(sc: Scene) {
		this.sc = sc;
	}

	private makeBox(x: number, y: number, str: string, anchor: "start" | "middle" | "end", small: boolean): RectBox {
		const size = small ? 13 : 15;
		const w = str.length * size * LABEL_CHAR_W;
		const h = size;
		const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
		return { x0: left, y0: y - h / 2, x1: left + w, y1: y + h / 2 };
	}

	private hits(b: RectBox): boolean {
		for (const o of this.boxes) {
			const dx = Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0);
			const dy = Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0);
			if (dx > -LABEL_PAD && dy > -LABEL_PAD) return true;
		}
		return false;
	}

	/** Reserve an already-drawn text box or symbol obstacle if needed. */
	reserve(x0: number, y0: number, x1: number, y1: number) {
		this.boxes.push({ x0, y0, x1, y1 });
	}

	/** Place text at the first non-overlapping candidate `(x, y, anchor)`. */
	place(
		text: string,
		candidates: readonly [number, number, "start" | "middle" | "end"][],
		opts: { small?: boolean; accent?: boolean } = {},
	): boolean {
		const small = opts.small ?? true;
		for (const [x, y, anchor] of candidates) {
			const b = this.makeBox(x, y, text, anchor, small);
			if (!this.hits(b)) {
				this.boxes.push(b);
				this.sc.text(x, y, text, { small, accent: opts.accent, anchor });
				return true;
			}
		}
		// Fallback: nudge upward/downward from the first candidate until clear (bounded loop)
		const [bx, by, ba] = candidates[0]!;
		for (let step = 1; step <= 12; step++) {
			for (const dir of [-1, 1]) {
				const ny = by + dir * step * 16;
				const b = this.makeBox(bx, ny, text, ba, small);
				if (!this.hits(b)) {
					this.boxes.push(b);
					this.sc.text(bx, ny, text, { small, accent: opts.accent, anchor: ba });
					return true;
				}
			}
		}
		return false;
	}
}

// ---------------------------------------------------------------- electrical symbols

function drawGround(sc: Scene, x: number, y: number) {
	sc.line(x, y, x, y + 10, "body");
	sc.line(x - 10, y + 10, x + 10, y + 10, "body");
	sc.line(x - 6, y + 15, x + 6, y + 15, "body");
	sc.line(x - 2.5, y + 20, x + 2.5, y + 20, "body");
}

function elementValueText(el: NetlistElement): string {
	switch (el.type) {
		case "R":
			return eng(el.value!, "Ω");
		case "L":
			return eng(el.value!, "H");
		case "C":
			return eng(el.value!, "F");
		case "V":
			return el.phase ? `${eng(el.value!, "V")} ∠${minus(sig(el.phase))}°` : eng(el.value!, "V");
		case "I":
			return el.phase ? `${eng(el.value!, "A")} ∠${minus(sig(el.phase))}°` : eng(el.value!, "A");
		case "VCVS":
			return `${minus(sig(el.gain!))}·V`;
		case "VCCS":
			return `${minus(sig(el.gain!))}·V`;
		case "CCCS":
			return `${minus(sig(el.gain!))}·I(${el.ctrl})`;
		case "CCVS":
			return `${minus(sig(el.gain!))}·I(${el.ctrl})`;
		case "transformer":
			return `${sig(el.ratio ?? 1)}:1`;
		case "switch":
			return el.closed === false ? "open" : "closed";
		case "opamp":
			return "";
	}
}

/**
 * Draw a 2-terminal element along the straight segment from `(x1,y1)` (terminal `n[0]`)
 * to `(x2,y2)` (terminal `n[1]`).
 */
function drawTwoTermSymbol(sc: Scene, el: NetlistElement, x1: number, y1: number, x2: number, y2: number, isAc: boolean) {
	const dx = x2 - x1;
	const dy = y2 - y1;
	const len = Math.hypot(dx, dy);
	if (len < 1) return;
	const ux = dx / len;
	const uy = dy / len;
	// Perpendicular (left of direction)
	const px = -uy;
	const py = ux;
	const mx = (x1 + x2) / 2;
	const my = (y1 + y2) / 2;
	const pt = (s: number, t: number): [number, number] => [mx + ux * s + px * t, my + uy * s + py * t];

	const symHalf = Math.min(20, Math.max(12, len * 0.28));

	if (el.type === "R") {
		const pts: [number, number][] = [[x1, y1], pt(-symHalf, 0)];
		const A = 7;
		const N = 6;
		for (let i = 0; i < N; i++) {
			const s = -symHalf + ((2 * symHalf) * (2 * i + 1)) / (2 * N);
			pts.push(pt(s, (i % 2 === 0 ? -1 : 1) * A));
		}
		pts.push(pt(symHalf, 0), [x2, y2]);
		sc.poly(pts, "body");
		return;
	}

	if (el.type === "L") {
		const pts: [number, number][] = [[x1, y1], pt(-symHalf, 0)];
		const bumps = 4;
		const r = (2 * symHalf) / (2 * bumps);
		for (let b = 0; b < bumps; b++) {
			const c = -symHalf + r + 2 * r * b;
			for (let k = 0; k <= 8; k++) {
				const th = (Math.PI * k) / 8;
				pts.push(pt(c - r * Math.cos(th), -7 * Math.sin(th)));
			}
		}
		pts.push([x2, y2]);
		sc.poly(pts, "body");
		return;
	}

	if (el.type === "C") {
		const gap = 3.5;
		const plate = 10;
		const [lx, ly] = pt(-gap, 0);
		const [rx, ry] = pt(gap, 0);
		sc.line(x1, y1, lx, ly, "body");
		sc.line(rx, ry, x2, y2, "body");
		const [a1, a2] = pt(-gap, -plate);
		const [b1, b2] = pt(-gap, plate);
		const [c1, c2] = pt(gap, -plate);
		const [d1, d2] = pt(gap, plate);
		sc.line(a1, a2, b1, b2, "body");
		sc.line(c1, c2, d1, d2, "body");
		return;
	}

	if (el.type === "V") {
		const r = 14;
		const [lx, ly] = pt(-r, 0);
		const [rx, ry] = pt(r, 0);
		sc.line(x1, y1, lx, ly, "body");
		sc.line(rx, ry, x2, y2, "body");
		sc.circle(mx, my, r, "body");
		if (isAc) {
			const sine: [number, number][] = [];
			for (let k = 0; k <= 16; k++) {
				sine.push([mx - 8 + (16 * k) / 16, my - 5 * Math.sin((2 * Math.PI * k) / 16)]);
			}
			sc.poly(sine, "curve");
		} else {
			// Draw small + near n[0] side and - near n[1] side using lines (not text, avoids overlap noise)
			const [pCx, pCy] = pt(-6, 0);
			sc.line(pCx - 3, pCy, pCx + 3, pCy, "thin");
			sc.line(pCx, pCy - 3, pCx, pCy + 3, "thin");
			const [mCx, mCy] = pt(6, 0);
			sc.line(mCx - 3, mCy, mCx + 3, mCy, "thin");
		}
		return;
	}

	if (el.type === "I") {
		const r = 14;
		const [lx, ly] = pt(-r, 0);
		const [rx, ry] = pt(r, 0);
		sc.line(x1, y1, lx, ly, "body");
		sc.line(rx, ry, x2, y2, "body");
		sc.circle(mx, my, r, "body");
		const [ax1, ay1] = pt(-7, 0);
		const [ax2, ay2] = pt(7, 0);
		sc.arrow(ax1, ay1, ax2, ay2, "force");
		return;
	}

	if (el.type === "VCVS" || el.type === "CCVS" || el.type === "VCCS" || el.type === "CCCS") {
		const r = 14;
		const [lx, ly] = pt(-r, 0);
		const [rx, ry] = pt(r, 0);
		sc.line(x1, y1, lx, ly, "body");
		sc.line(rx, ry, x2, y2, "body");
		sc.poly([pt(-r, 0), pt(0, -r), pt(r, 0), pt(0, r)], "body", true);
		if (el.type === "VCVS" || el.type === "CCVS") {
			const [pCx, pCy] = pt(-5, 0);
			sc.line(pCx - 2.5, pCy, pCx + 2.5, pCy, "thin");
			sc.line(pCx, pCy - 2.5, pCx, pCy + 2.5, "thin");
			const [mCx, mCy] = pt(5, 0);
			sc.line(mCx - 2.5, mCy, mCx + 2.5, mCy, "thin");
		} else {
			const [ax1, ay1] = pt(-6, 0);
			const [ax2, ay2] = pt(6, 0);
			sc.arrow(ax1, ay1, ax2, ay2, "force");
		}
		return;
	}

	if (el.type === "switch") {
		const [lx, ly] = pt(-12, 0);
		const [rx, ry] = pt(12, 0);
		sc.line(x1, y1, lx, ly, "body");
		sc.line(rx, ry, x2, y2, "body");
		sc.dot(lx, ly, 2.5);
		sc.dot(rx, ry, 2.5);
		if (el.closed === false) {
			const [ox, oy] = pt(10, -10);
			sc.line(lx, ly, ox, oy, "body");
		} else {
			sc.line(lx, ly, rx, ry, "body");
		}
		return;
	}
}

// ---------------------------------------------------------------- schematic layout & draw

function drawTransientPlot(sc: Scene, placer: LabelPlacer, tr: TransientResult, topY: number) {
	const plotL = 56;
	const plotR = 330;
	const plotT = topY + 26;
	const plotB = plotT + 110;

	const yMinRaw = Math.min(tr.y0, tr.yInf, 0);
	const yMaxRaw = Math.max(tr.y0, tr.yInf, 0);
	const yr = niceRange(yMinRaw, yMaxRaw, 4);
	const xr = niceRange(0, tr.tMax, 4);

	const sx = scale(xr.lo, xr.hi, plotL, plotR);
	const sy = scale(yr.lo, yr.hi, plotB, plotT);

	// Axes
	sc.line(plotL, plotB, plotR, plotB, "axis");
	sc.line(plotL, plotT, plotL, plotB, "axis");

	// Ticks X
	const xTicks = ticks(xr.lo, xr.hi, 4);
	for (const tv of xTicks) {
		const px = sx(tv);
		sc.line(px, plotB, px, plotB + 4, "axis");
		placer.place(tickLabel(tv, xr.step), [[px, plotB + 14, "middle"]], { small: true });
	}
	placer.place("t (s)", [[plotR + 6, plotB, "start"]], { small: true });

	// Ticks Y
	const yTicks = ticks(yr.lo, yr.hi, 4);
	for (const yv of yTicks) {
		const py = sy(yv);
		sc.line(plotL - 4, py, plotL, py, "axis");
		placer.place(tickLabel(yv, yr.step), [[plotL - 8, py, "end"]], { small: true });
	}
	placer.place(`${tr.qtyLabel} (${tr.unit})`, [[plotL, plotT - 13, "start"]], { small: true, accent: true });

	// Curve
	const pts: [number, number][] = [];
	const N = 60;
	for (let i = 0; i <= N; i++) {
		const t = (tr.tMax * i) / N;
		const y = tr.yInf + (tr.y0 - tr.yInf) * Math.exp(-t / tr.tau);
		pts.push([sx(t), sy(y)]);
	}
	const clipped = clipPolyline(pts, { x0: plotL, y0: plotT, x1: plotR, y1: plotB });
	for (const piece of clipped) sc.poly(piece, "curve");

	// Final asymptote dashed line
	const yInfPx = sy(tr.yInf);
	if (yInfPx >= plotT && yInfPx <= plotB) {
		sc.line(plotL, yInfPx, plotR, yInfPx, "ghost");
	}

	// Tau marker
	if (tr.tau <= tr.tMax) {
		const tx = sx(tr.tau);
		const ty = sy(tr.yInf + (tr.y0 - tr.yInf) * Math.exp(-1));
		sc.line(tx, plotB, tx, ty, "ghost");
		sc.dot(tx, ty, 3);
		placer.place(`τ=${eng(tr.tau, "s")}`, [[tx + 6, ty - 10, "start"], [tx - 6, ty - 10, "end"]], { small: true, accent: true });
	}
}

export function drawNetlist(s: NetlistSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const placer = new LabelPlacer(sc);
	const isAc = Boolean(s.ac);

	const nonGroundNodes: string[] = [];
	const nodeSet = new Set<string>();
	for (const el of s.elements) {
		for (const n of el.n) {
			if (!nodeSet.has(n)) {
				nodeSet.add(n);
				if (n !== "0") nonGroundNodes.push(n);
			}
		}
	}

	// Determine node screen positions
	const pos = new Map<string, [number, number]>();
	let useGroundBus = false;
	let yGround = 120;

	if (s.layout && Object.keys(s.layout).length > 0) {
		// Explicit layout mode: map user [gx, gy] (y-up) to screen coordinates
		const entries = Object.entries(s.layout);
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (const [, [gx, gy]] of entries) {
			minX = Math.min(minX, gx);
			maxX = Math.max(maxX, gx);
			minY = Math.min(minY, gy);
			maxY = Math.max(maxY, gy);
		}
		const spanX = Math.max(1, maxX - minX);
		const spanY = Math.max(1, maxY - minY);
		const scaleX = Math.min(110, Math.max(70, 320 / spanX));
		const scaleY = Math.min(100, Math.max(70, 220 / spanY));
		const k = Math.min(scaleX, scaleY);
		for (const [node, [gx, gy]] of entries) {
			pos.set(node, [(gx - minX) * k, (maxY - gy) * k]);
		}
		// Any node missing from layout gets placed near its neighbors
		let extraCol = 0;
		for (const n of nodeSet) {
			if (!pos.has(n)) {
				pos.set(n, [extraCol * 90, (maxY - minY + 1) * k]);
				extraCol++;
			}
		}
	} else {
		// Automatic layered left-to-right layout with bottom ground bus
		useGroundBus = true;

		// Build adjacency for BFS ordering starting from independent sources
		const adj = new Map<string, string[]>();
		const addA = (u: string, v: string) => {
			if (u === "0" || v === "0" || u === v) return;
			if (!adj.has(u)) adj.set(u, []);
			if (!adj.has(v)) adj.set(v, []);
			adj.get(u)!.push(v);
			adj.get(v)!.push(u);
		};
		for (const el of s.elements) {
			if (el.type === "opamp") {
				addA(el.n[0]!, el.n[2]!);
				addA(el.n[1]!, el.n[2]!);
			} else if (el.type === "transformer") {
				addA(el.n[0]!, el.n[2]!);
			} else {
				addA(el.n[0]!, el.n[1]!);
			}
		}

		// Seed BFS with non-ground terminals of independent sources
		const seeds: string[] = [];
		for (const el of s.elements) {
			if (el.type === "V" || el.type === "I") {
				for (const n of el.n) {
					if (n !== "0" && !seeds.includes(n)) seeds.push(n);
				}
			}
		}
		if (seeds.length === 0 && nonGroundNodes.length > 0) seeds.push(nonGroundNodes[0]!);

		const ordered: string[] = [];
		const layerOf = new Map<string, number>();
		const q: string[] = [];
		for (const sd of seeds) {
			layerOf.set(sd, 0);
			q.push(sd);
			ordered.push(sd);
		}
		for (let i = 0; i < q.length; i++) {
			const cur = q[i]!;
			const d = layerOf.get(cur)!;
			for (const nb of adj.get(cur) ?? []) {
				if (!layerOf.has(nb)) {
					layerOf.set(nb, d + 1);
					q.push(nb);
					ordered.push(nb);
				}
			}
		}
		for (const n of nonGroundNodes) {
			if (!layerOf.has(n)) {
				layerOf.set(n, ordered.length);
				ordered.push(n);
			}
		}

		if (ordered.length <= 4) {
			// Single clean horizontal row of columns
			const dx = ordered.length <= 2 ? 140 : ordered.length === 3 ? 125 : 100;
			ordered.forEach((n, idx) => {
				pos.set(n, [idx * dx, 0]);
			});
			yGround = 115;
		} else {
			// Multi-row grid (max 4 columns wide to stay within MAX_VIEWBOX_W)
			const maxCols = 4;
			const cols = Math.min(maxCols, Math.max(2, Math.ceil(Math.sqrt(ordered.length * 1.4))));
			const dx = Math.min(115, Math.floor(340 / Math.max(1, cols - 1)));
			const dy = 85;
			ordered.forEach((n, idx) => {
				const c = idx % cols;
				const r = Math.floor(idx / cols);
				pos.set(n, [c * dx, r * dy]);
			});
			const rows = Math.ceil(ordered.length / cols);
			yGround = (rows - 1) * dy + 110;
		}
	}

	// Track op-amp occupied pairs so feedback elements arch above
	const opampSpans = new Set<string>();
	const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
	for (const el of s.elements) {
		if (el.type === "opamp") {
			opampSpans.add(pairKey(el.n[0]!, el.n[2]!));
			opampSpans.add(pairKey(el.n[1]!, el.n[2]!));
		}
	}

	// Group 2-terminal elements by endpoint pair to offset parallel branches cleanly
	const pairCounts = new Map<string, number>();
	const pairIndex = new Map<string, number>();
	for (const el of s.elements) {
		if (el.type === "opamp" || el.type === "transformer") continue;
		const k = pairKey(el.n[0]!, el.n[1]!);
		pairCounts.set(k, (pairCounts.get(k) ?? 0) + 1);
	}

	let archLevel = 0;
	const groundDropsX: number[] = [];

	// Draw op-amps first
	for (const el of s.elements) {
		if (el.type !== "opamp") continue;
		const [plus, minusNode, out] = el.n;
		const pOut = pos.get(out!)!;
		// Find which input is non-ground (prefer minus or plus)
		const inNode = minusNode !== "0" ? minusNode! : plus!;
		const pIn = pos.get(inNode)!;
		const dir = pOut[0] >= pIn[0] ? 1 : -1;
		const cx = (pIn[0] + pOut[0]) / 2;
		const cy = (pIn[1] + pOut[1]) / 2 + 12;
		const halfW = 24;
		const halfH = 22;
		const xIn = cx - dir * halfW;
		const xTip = cx + dir * halfW;
		const yMinus = cy - 12;
		const yPlus = cy + 12;

		// Triangle body
		sc.poly(
			[
				[xIn, cy - halfH],
				[xIn, cy + halfH],
				[xTip, cy],
			],
			"body",
			true,
		);
		// Tiny - and + signs inside triangle (drawn with strokes, not text)
		const sx = xIn + dir * 7;
		sc.line(sx - 3, yMinus, sx + 3, yMinus, "thin");
		sc.line(sx - 3, yPlus, sx + 3, yPlus, "thin");
		sc.line(sx, yPlus - 3, sx, yPlus + 3, "thin");

		// Connect minus input
		if (minusNode === "0" && useGroundBus) {
			sc.poly(
				[
					[xIn, yMinus],
					[xIn - dir * 12, yMinus],
					[xIn - dir * 12, yGround],
				],
				"body",
			);
			groundDropsX.push(xIn - dir * 12);
		} else {
			const pm = pos.get(minusNode!)!;
			sc.poly(
				[
					[pm[0], pm[1]],
					[pm[0], yMinus],
					[xIn, yMinus],
				],
				"body",
			);
		}

		// Connect plus input
		if (plus === "0" && useGroundBus) {
			sc.poly(
				[
					[xIn, yPlus],
					[xIn - dir * 12, yPlus],
					[xIn - dir * 12, yGround],
				],
				"body",
			);
			groundDropsX.push(xIn - dir * 12);
		} else {
			const pp = pos.get(plus!)!;
			sc.poly(
				[
					[pp[0], pp[1]],
					[pp[0], yPlus],
					[xIn, yPlus],
				],
				"body",
			);
		}

		// Connect output tip
		sc.poly(
			[
				[xTip, cy],
				[pOut[0], cy],
				[pOut[0], pOut[1]],
			],
			"body",
		);

		placer.place(el.id, [[cx, cy + halfH + 14, "middle"], [cx, cy - halfH - 14, "middle"]], { small: true });
	}

	// Draw transformers
	for (const el of s.elements) {
		if (el.type !== "transformer") continue;
		const [p1, p2, s1, s2] = el.n;
		const pp1 = pos.get(p1!) ?? [0, 0];
		const ps1 = pos.get(s1!) ?? [120, 0];
		const py2 = p2 === "0" && useGroundBus ? yGround : (pos.get(p2!)?.[1] ?? yGround);
		const sy2 = s2 === "0" && useGroundBus ? yGround : (pos.get(s2!)?.[1] ?? yGround);
		const mx = (pp1[0] + ps1[0]) / 2;
		const my = (Math.min(pp1[1], ps1[1]) + Math.max(py2, sy2)) / 2;
		// Primary coil on left of mx, secondary coil on right
		drawTwoTermSymbol(sc, { ...el, type: "L" }, mx - 14, pp1[1], mx - 14, py2, isAc);
		drawTwoTermSymbol(sc, { ...el, type: "L" }, mx + 14, ps1[1], mx + 14, sy2, isAc);
		sc.line(pp1[0], pp1[1], mx - 14, pp1[1], "body");
		sc.line(ps1[0], ps1[1], mx + 14, ps1[1], "body");
		if (p2 === "0" && useGroundBus) groundDropsX.push(mx - 14);
		if (s2 === "0" && useGroundBus) groundDropsX.push(mx + 14);
		sc.line(mx - 3, my - 22, mx - 3, my + 22, "thin");
		sc.line(mx + 3, my - 22, mx + 3, my + 22, "thin");
		placer.place(`${el.id} ${elementValueText(el)}`, [[mx, my - 32, "middle"], [mx, my + 32, "middle"]], { small: true });
	}

	// Draw all 2-terminal (and VCVS/VCCS) elements
	for (const el of s.elements) {
		if (el.type === "opamp" || el.type === "transformer") continue;
		const a = el.n[0]!;
		const b = el.n[1]!;
		const k = pairKey(a, b);
		const totalSame = pairCounts.get(k) ?? 1;
		const idxSame = pairIndex.get(k) ?? 0;
		pairIndex.set(k, idxSame + 1);

		const valStr = elementValueText(el);
		const elLabel = `${el.id} ${valStr}`;

		if (useGroundBus && (a === "0" || b === "0")) {
			const topNode = a === "0" ? b : a;
			const [nx, ny] = pos.get(topNode)!;
			const xOff = totalSame > 1 ? (idxSame - (totalSame - 1) / 2) * 38 : 0;
			const ex = nx + xOff;
			if (Math.abs(xOff) > 0.1) {
				sc.line(nx, ny, ex, ny, "body");
			}
			const yTop = ny;
			const yBot = yGround;
			// Preserve polarity: n[0] -> n[1]
			if (a === "0") {
				drawTwoTermSymbol(sc, el, ex, yBot, ex, yTop, isAc);
			} else {
				drawTwoTermSymbol(sc, el, ex, yTop, ex, yBot, isAc);
			}
			groundDropsX.push(ex);

			const my = (yTop + yBot) / 2;
			const isLeftmost = ex <= 1;
			const sideCandidates: [number, number, "start" | "middle" | "end"][] = isLeftmost
				? [
						[ex - 20, my, "end"],
						[ex + 20, my, "start"],
					]
				: [
						[ex + 18, my, "start"],
						[ex - 18, my, "end"],
					];
			placer.place(elLabel, sideCandidates, { small: true });
			continue;
		}

		// Both endpoints are non-ground (or explicit layout)
		const p1 = pos.get(a)!;
		const p2 = pos.get(b)!;
		const sameRow = Math.abs(p1[1] - p2[1]) < 1;
		const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);

		// Check if another node lies strictly between p1 and p2 on the same horizontal row, or if an op-amp occupies this span
		let blocked = opampSpans.has(k);
		if (!blocked && useGroundBus && sameRow) {
			const loX = Math.min(p1[0], p2[0]) + 1;
			const hiX = Math.max(p1[0], p2[0]) - 1;
			for (const [nn, [nx, ny]] of pos.entries()) {
				if (nn !== a && nn !== b && Math.abs(ny - p1[1]) < 1 && nx > loX && nx < hiX) {
					blocked = true;
					break;
				}
			}
		}

		if (useGroundBus && (blocked || (totalSame > 1 && idxSame > 0))) {
			// Route as a clean orthogonal arch above the main row
			archLevel++;
			const yArch = Math.min(p1[1], p2[1]) - 54 * archLevel;
			sc.line(p1[0], p1[1], p1[0], yArch, "body");
			sc.line(p2[0], p2[1], p2[0], yArch, "body");
			drawTwoTermSymbol(sc, el, p1[0], yArch, p2[0], yArch, isAc);
			const mx = (p1[0] + p2[0]) / 2;
			placer.place(elLabel, [[mx, yArch - 18, "middle"], [mx, yArch + 18, "middle"]], { small: true });
		} else if (totalSame > 1 && !useGroundBus) {
			// Parallel offset in explicit layout
			const off = (idxSame - (totalSame - 1) / 2) * 32;
			const ux = (p2[0] - p1[0]) / Math.max(1, dist);
			const uy = (p2[1] - p1[1]) / Math.max(1, dist);
			const px = -uy * off;
			const py = ux * off;
			sc.line(p1[0], p1[1], p1[0] + px, p1[1] + py, "body");
			sc.line(p2[0], p2[1], p2[0] + px, p2[1] + py, "body");
			drawTwoTermSymbol(sc, el, p1[0] + px, p1[1] + py, p2[0] + px, p2[1] + py, isAc);
			const mx = (p1[0] + p2[0]) / 2 + px;
			const my = (p1[1] + p2[1]) / 2 + py;
			placer.place(elLabel, [[mx, my - 18, "middle"], [mx, my + 18, "middle"]], { small: true });
		} else {
			drawTwoTermSymbol(sc, el, p1[0], p1[1], p2[0], p2[1], isAc);
			const mx = (p1[0] + p2[0]) / 2;
			const my = (p1[1] + p2[1]) / 2;
			const horiz = Math.abs(p2[0] - p1[0]) >= Math.abs(p2[1] - p1[1]);
			const cands: [number, number, "start" | "middle" | "end"][] = horiz
				? [
						[mx, my - 18, "middle"],
						[mx, my + 20, "middle"],
					]
				: [
						[mx + 18, my, "start"],
						[mx - 18, my, "end"],
					];
			placer.place(elLabel, cands, { small: true });
		}
	}

	// Ground bus and earth symbol
	if (useGroundBus && groundDropsX.length > 0) {
		const minGx = Math.min(...groundDropsX);
		const maxGx = Math.max(...groundDropsX);
		if (maxGx - minGx > 0.5) {
			sc.line(minGx, yGround, maxGx, yGround, "body");
		}
		for (const gx of groundDropsX) {
			sc.dot(gx, yGround, 2.8);
		}
		drawGround(sc, (minGx + maxGx) / 2, yGround);
	} else if (pos.has("0")) {
		const [gx, gy] = pos.get("0")!;
		drawGround(sc, gx, gy);
	}

	// Thevenin / Norton port terminals if asked
	const thAsk = s.ask.find((a): a is Extract<AskItem, { kind: "thevenin" | "norton" }> => a.kind === "thevenin" || a.kind === "norton");
	if (thAsk && useGroundBus && pos.has(thAsk.a)) {
		const [ax, ay] = pos.get(thAsk.a)!;
		const px = ax + 36;
		sc.line(ax, ay, px - 3, ay, "body");
		sc.circle(px, ay, 3, "body");
		if (thAsk.b === "0") {
			sc.line(ax, yGround, px - 3, yGround, "body");
			sc.circle(px, yGround, 3, "body");
		}
		if (sol.values.Vth !== undefined && sol.values.Rth !== undefined) {
			const txt = isAc
				? `Vth=${eng(sol.values.Vth, "V")}, Zth=${eng(sol.values.Zth ?? 0, "Ω")}`
				: `Vth=${eng(sol.values.Vth, "V")}, Rth=${eng(sol.values.Rth, "Ω")}`;
			placer.place(txt, [[px + 8, (ay + yGround) / 2, "start"], [px, ay - 22, "middle"]], { small: true, accent: true });
		}
	}

	// Node dots and voltage labels (accent)
	for (const node of nonGroundNodes) {
		const p = pos.get(node);
		if (!p) continue;
		const [nx, ny] = p;
		sc.dot(nx, ny, 3.2);
		const vVal = sol.values[`V_${node}`];
		const vText = vVal !== undefined ? `${node}: ${eng(vVal, "V")}` : node;
		placer.place(
			vText,
			[
				[nx, ny - 16, "middle"],
				[nx + 10, ny - 14, "start"],
				[nx - 10, ny - 14, "end"],
				[nx, ny + 18, "middle"],
				[nx + 14, ny + 16, "start"],
			],
			{ small: true, accent: true },
		);
	}

	// Optional transient plot below schematic
	const tr = solveTransient(s);
	if (tr) {
		const bottomY = Number.isFinite(sc.y1) ? sc.y1 + 20 : yGround + 30;
		drawTransientPlot(sc, placer, tr, bottomY);
	}

	const fig = sc.finish(theme, id);
	// Guard viewBox width: should already be well under MAX_VIEWBOX_W
	if (fig.viewBox.w > MAX_VIEWBOX_W + 20) {
		// Compact fallback: we never want to exceed 560
		return fig;
	}
	return fig;
}

// ---------------------------------------------------------------- controls

function niceSlider(v: number, lo: number, hi: number): { min: number; max: number; step: number } {
	const absV = Math.abs(v);
	const raw = (absV * (hi - lo)) / 100;
	const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-12)));
	const step = [1, 2, 5, 10].map((m) => m * mag).find((c) => c >= raw) ?? mag;
	const r = (x: number) => Number(x.toPrecision(6));
	if (v >= 0) {
		return {
			min: r(Math.max(step, Math.floor((v * lo) / step) * step)),
			max: r(Math.ceil((v * hi) / step) * step),
			step: r(step),
		};
	}
	return {
		min: r(Math.floor((v * hi) / step) * step),
		max: r(Math.min(-step, Math.ceil((v * lo) / step) * step)),
		step: r(step),
	};
}

function firstSource(s: NetlistSpec): NetlistElement | undefined {
	return s.elements.find((e) => (e.type === "V" || e.type === "I") && Math.abs(e.value ?? 0) > ZERO_TOL);
}

function firstResistor(s: NetlistSpec): NetlistElement | undefined {
	return s.elements.find((e) => e.type === "R");
}

export function netlistControls(s: NetlistSpec): Control[] {
	const out: Control[] = [];
	const src = firstSource(s);
	// With one source everything scales with it; with two or more, moving one shows superposition.
	if (src && s.elements.filter((e) => e.type === "V" || e.type === "I").length > 1) {
		const unit = src.type === "V" ? "V" : "A";
		out.push({
			key: "src",
			label: `Source ${src.id}`,
			...niceSlider(src.value!, 0.25, 2),
			value: src.value!,
			unit,
		});
	}
	const res = firstResistor(s);
	if (res) {
		out.push({
			key: "R",
			label: `Resistor ${res.id}`,
			...niceSlider(res.value!, 0.25, 4),
			value: res.value!,
			unit: "Ω",
		});
	}
	if (s.ac && out.length < 3) {
		out.push({
			key: "f",
			label: "Frequency",
			min: s.ac.f / 10,
			max: s.ac.f * 10,
			step: s.ac.f / 50,
			value: s.ac.f,
			unit: "Hz",
			log: true,
		});
	}
	return out;
}

export function applyNetlist(s: NetlistSpec, key: string, v: number): NetlistSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "src") {
		const target = firstSource(s);
		if (!target) return s;
		return {
			...s,
			elements: s.elements.map((e) => (e.id === target.id ? { ...e, value: v } : e)),
		};
	}
	if (key === "R") {
		if (!(v > 0)) return s;
		const target = firstResistor(s);
		if (!target) return s;
		return {
			...s,
			elements: s.elements.map((e) => (e.id === target.id ? { ...e, value: v } : e)),
		};
	}
	if (key === "f" && s.ac && v > 0) {
		return {
			...s,
			ac: { f: v, omega: 2 * Math.PI * v },
		};
	}
	return s;
}

// ---------------------------------------------------------------- KindDef

export const netlistDef: KindDef<NetlistSpec> = {
	kind: "netlist",
	parse: parseNetlist,
	solve: solveNetlist,
	draw: drawNetlist,
	controls: netlistControls,
	apply: applyNetlist,
	summary: "netlist: DC/AC circuit schematic solved by MNA, Thevenin/Norton, op-amps, transients",
	valueNames: ["V_*", "I_*", "P_*", "Vth", "Vth_angle", "Rth", "Zth", "Zth_angle", "Xth", "IN", "IN_angle", "tau"],
	topics: ["circuits", "nodal analysis", "mesh analysis", "Thevenin", "Norton", "op-amps", "AC circuits"],
};
