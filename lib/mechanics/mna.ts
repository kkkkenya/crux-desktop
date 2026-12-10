/**
 * Modified nodal analysis (MNA) solver for linear DC and single-frequency AC circuits.
 *
 * Sign conventions:
 * - Reference ground is node `"0"` with `V("0") = 0`.
 * - Passive sign convention: `I(id)` flows from `n[0]` to `n[1]` inside every two-terminal or
 *   controlled element (`R`, `L`, `C`, `V`, `I`, `VCVS`, `VCCS`, `CCCS`, `CCVS`).
 * - Element voltage is `V(n[0]) - V(n[1])`; voltage sources enforce `V(n[0]) - V(n[1]) = Vs`
 *   (or `gain * Vctrl` / `gain * Ictrl`). Source phase is in degrees (`value * exp(j * phase)`).
 * - Ideal op-amp `n = [plus, minus, out]` enforces `V(plus) - V(minus) = 0` with zero input
 *   currents and output current `I(id)` entering the op-amp at `out` (toward `"0"`).
 * - Real power absorbed `P(id) = Re(V_branch * conj(I(id)))` (positive = absorbed, negative =
 *   delivered; exact average power at DC and for RMS AC phasors).
 * - Thevenin `thevenin(a, b)`: `Vth = V(a) - V(b)` open-circuit; `Zth = V_test(a) - V_test(b)`
 *   under a 1 A test current injected into `a` and drawn from `b` with independent sources zeroed.
 */
import { SpecError } from "./types.ts";
import {
	cFromPolar,
	cMul,
	cScale,
	cSub,
	cleanZero,
	complex,
	complexLU,
	complexLUSolve,
} from "./complex.ts";
import type { Complex, ComplexLU } from "./complex.ts";

export type { Complex };

/** Relative pivot threshold (vs. row infinity-norm) for detecting a singular MNA matrix. */
const MNA_PIVOT_REL_TOL = 1e-12;

export type MNAElementType =
	| "R"
	| "L"
	| "C"
	| "V"
	| "I"
	| "VCVS"
	| "VCCS"
	| "CCCS"
	| "CCVS"
	| "opamp";

export interface MNAElement {
	id: string;
	type: MNAElementType;
	n: readonly string[];
	value?: number;
	phase?: number;
	gain?: number;
	ctrl?: string;
}

export interface MNASpec {
	elements: readonly MNAElement[];
	/** Angular frequency in rad/s; 0 or omitted means DC. */
	omega?: number;
}

export interface TheveninResult {
	Vth: Complex;
	Zth: Complex;
}

export interface MNAResult {
	V(node: string): Complex;
	I(id: string): Complex;
	P(id: string): number;
	thevenin(a: string, b: string): TheveninResult;
}

interface ParsedR {
	readonly kind: "R";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly value: number;
}

interface ParsedL {
	readonly kind: "L";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly value: number;
}

interface ParsedC {
	readonly kind: "C";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly value: number;
}

interface ParsedV {
	readonly kind: "V";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly phasor: Complex;
}

interface ParsedI {
	readonly kind: "I";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly phasor: Complex;
}

interface ParsedVCVS {
	readonly kind: "VCVS";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly c: string;
	readonly d: string;
	readonly gain: number;
}

interface ParsedVCCS {
	readonly kind: "VCCS";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly c: string;
	readonly d: string;
	readonly gain: number;
}

interface ParsedCCCS {
	readonly kind: "CCCS";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly gain: number;
	readonly ctrl: string;
}

interface ParsedCCVS {
	readonly kind: "CCVS";
	readonly id: string;
	readonly a: string;
	readonly b: string;
	readonly gain: number;
	readonly ctrl: string;
}

interface ParsedOpAmp {
	readonly kind: "opamp";
	readonly id: string;
	readonly plus: string;
	readonly minus: string;
	readonly out: string;
}

type ParsedElement =
	| ParsedR
	| ParsedL
	| ParsedC
	| ParsedV
	| ParsedI
	| ParsedVCVS
	| ParsedVCCS
	| ParsedCCCS
	| ParsedCCVS
	| ParsedOpAmp;

function assertFinite(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new SpecError(`${label} must be a finite number.`);
	}
	return value;
}

function assertPositive(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		throw new SpecError(`${label} must be a positive finite number.`);
	}
	return value;
}

function assertNodes(n: unknown, expected: number, id: string, type: string): readonly string[] {
	if (!Array.isArray(n) || n.length !== expected) {
		throw new SpecError(`Element "${id}" (${type}) must specify exactly ${expected} terminal nodes.`);
	}
	for (const node of n) {
		if (typeof node !== "string" || node.length === 0) {
			throw new SpecError(`Element "${id}" contains an empty or non-string node name.`);
		}
	}
	return n as readonly string[];
}

function parseElements(spec: MNASpec): { elements: ParsedElement[]; omega: number } {
	if (typeof spec !== "object" || spec === null) {
		throw new SpecError("Circuit specification must be an object.");
	}
	if (!Array.isArray(spec.elements) || spec.elements.length === 0) {
		throw new SpecError("Circuit specification must contain at least one element.");
	}

	const omega = spec.omega === undefined ? 0 : assertFinite(spec.omega, "Angular frequency omega");
	if (omega < 0) {
		throw new SpecError(`Angular frequency omega must be non-negative, got ${omega}.`);
	}

	const parsed: ParsedElement[] = [];
	const byId = new Map<string, ParsedElement>();

	for (const raw of spec.elements) {
		if (typeof raw !== "object" || raw === null) {
			throw new SpecError("Each circuit element must be an object.");
		}
		if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
			throw new SpecError("Each circuit element must have a non-empty string id.");
		}
		if (byId.has(raw.id)) {
			throw new SpecError(`Duplicate element id "${raw.id}".`);
		}
		let el: ParsedElement;
		switch (raw.type) {
			case "R": {
				const nodes = assertNodes(raw.n, 2, raw.id, "R");
				const value = assertPositive(raw.value, `Resistance of "${raw.id}"`);
				el = { kind: "R", id: raw.id, a: nodes[0]!, b: nodes[1]!, value };
				break;
			}
			case "L": {
				const nodes = assertNodes(raw.n, 2, raw.id, "L");
				const value = assertPositive(raw.value, `Inductance of "${raw.id}"`);
				el = { kind: "L", id: raw.id, a: nodes[0]!, b: nodes[1]!, value };
				break;
			}
			case "C": {
				const nodes = assertNodes(raw.n, 2, raw.id, "C");
				const value = assertPositive(raw.value, `Capacitance of "${raw.id}"`);
				el = { kind: "C", id: raw.id, a: nodes[0]!, b: nodes[1]!, value };
				break;
			}
			case "V": {
				const nodes = assertNodes(raw.n, 2, raw.id, "V");
				const value = assertFinite(raw.value, `Voltage of "${raw.id}"`);
				const phase = raw.phase === undefined ? 0 : assertFinite(raw.phase, `Phase of "${raw.id}"`);
				el = { kind: "V", id: raw.id, a: nodes[0]!, b: nodes[1]!, phasor: cFromPolar(value, phase) };
				break;
			}
			case "I": {
				const nodes = assertNodes(raw.n, 2, raw.id, "I");
				const value = assertFinite(raw.value, `Current of "${raw.id}"`);
				const phase = raw.phase === undefined ? 0 : assertFinite(raw.phase, `Phase of "${raw.id}"`);
				el = { kind: "I", id: raw.id, a: nodes[0]!, b: nodes[1]!, phasor: cFromPolar(value, phase) };
				break;
			}
			case "VCVS": {
				const nodes = assertNodes(raw.n, 4, raw.id, "VCVS");
				const gain = assertFinite(raw.gain, `Gain of "${raw.id}"`);
				el = {
					kind: "VCVS",
					id: raw.id,
					a: nodes[0]!,
					b: nodes[1]!,
					c: nodes[2]!,
					d: nodes[3]!,
					gain,
				};
				break;
			}
			case "VCCS": {
				const nodes = assertNodes(raw.n, 4, raw.id, "VCCS");
				const gain = assertFinite(raw.gain, `Gain of "${raw.id}"`);
				el = {
					kind: "VCCS",
					id: raw.id,
					a: nodes[0]!,
					b: nodes[1]!,
					c: nodes[2]!,
					d: nodes[3]!,
					gain,
				};
				break;
			}
			case "CCCS": {
				const nodes = assertNodes(raw.n, 2, raw.id, "CCCS");
				const gain = assertFinite(raw.gain, `Gain of "${raw.id}"`);
				if (typeof raw.ctrl !== "string" || raw.ctrl.trim().length === 0) {
					throw new SpecError(`CCCS "${raw.id}" must name a controlling voltage source in "ctrl".`);
				}
				el = { kind: "CCCS", id: raw.id, a: nodes[0]!, b: nodes[1]!, gain, ctrl: raw.ctrl };
				break;
			}
			case "CCVS": {
				const nodes = assertNodes(raw.n, 2, raw.id, "CCVS");
				const gain = assertFinite(raw.gain, `Gain of "${raw.id}"`);
				if (typeof raw.ctrl !== "string" || raw.ctrl.trim().length === 0) {
					throw new SpecError(`CCVS "${raw.id}" must name a controlling voltage source in "ctrl".`);
				}
				el = { kind: "CCVS", id: raw.id, a: nodes[0]!, b: nodes[1]!, gain, ctrl: raw.ctrl };
				break;
			}
			case "opamp": {
				const nodes = assertNodes(raw.n, 3, raw.id, "opamp");
				el = { kind: "opamp", id: raw.id, plus: nodes[0]!, minus: nodes[1]!, out: nodes[2]! };
				break;
			}
			default:
				throw new SpecError(`Element "${raw.id}" has unsupported type "${String(raw.type)}".`);
		}

		parsed.push(el);
		byId.set(el.id, el);
	}

	for (const el of parsed) {
		if (el.kind === "CCCS" || el.kind === "CCVS") {
			const target = byId.get(el.ctrl);
			if (!target) {
				throw new SpecError(`Controlled source "${el.id}" references unknown source "${el.ctrl}".`);
			}
			if (target.kind !== "V") {
				throw new SpecError(`Controlling element "${el.ctrl}" for "${el.id}" must be a voltage source.`);
			}
		}
	}

	return { elements: parsed, omega };
}

function elementTerminals(el: ParsedElement): readonly string[] {
	switch (el.kind) {
		case "VCVS":
		case "VCCS":
			return [el.a, el.b, el.c, el.d];
		case "opamp":
			return [el.plus, el.minus, el.out];
		default:
			return [el.a, el.b];
	}
}

/**
 * Verify every non-ground node has a conducting path to ground `"0"` at frequency `omega`.
 * At DC (`omega === 0`), capacitors do not conduct. Ideal current sources (`I`, `CCCS`) and
 * open-circuited `VCCS` ports do not provide a voltage reference path; op-amps can reference
 * their output component when one input is in that component and the other is already grounded.
 */
function checkConnectivity(
	elements: readonly ParsedElement[],
	nonGroundNodes: readonly string[],
	omega: number,
): void {
	const adj = new Map<string, string[]>();
	const addEdge = (u: string, v: string): void => {
		let lu = adj.get(u);
		if (!lu) {
			lu = [];
			adj.set(u, lu);
		}
		lu.push(v);

		let lv = adj.get(v);
		if (!lv) {
			lv = [];
			adj.set(v, lv);
		}
		lv.push(u);
	};

	const opamps: ParsedOpAmp[] = [];
	for (const el of elements) {
		switch (el.kind) {
			case "R":
			case "L":
			case "V":
			case "VCVS":
			case "CCVS":
				addEdge(el.a, el.b);
				break;
			case "C":
				if (omega > 0) {
					addEdge(el.a, el.b);
				}
				break;
			case "VCCS":
				if (
					el.gain !== 0 &&
					((el.a === el.c && el.b === el.d) || (el.a === el.d && el.b === el.c))
				) {
					addEdge(el.a, el.b);
				}
				break;
			case "opamp":
				opamps.push(el);
				break;
			case "I":
			case "CCCS":
				break;
		}
	}

	const compOf = new Map<string, number>();
	const compMembers: string[][] = [];
	const allNodes = ["0", ...nonGroundNodes];

	for (const start of allNodes) {
		if (compOf.has(start)) {
			continue;
		}
		const cid = compMembers.length;
		const members: string[] = [];
		const queue: string[] = [start];
		compOf.set(start, cid);
		let head = 0;
		while (head < queue.length) {
			const cur = queue[head++]!;
			members.push(cur);
			const neighbors = adj.get(cur);
			if (!neighbors) {
				continue;
			}
			for (const next of neighbors) {
				if (!compOf.has(next)) {
					compOf.set(next, cid);
					queue.push(next);
				}
			}
		}
		compMembers.push(members);
	}

	const grounded = new Set<string>(compMembers[compOf.get("0")!]!);

	if (opamps.length > 0) {
		let changed = true;
		while (changed) {
			changed = false;
			for (const oa of opamps) {
				if (grounded.has(oa.out)) {
					continue;
				}
				const outComp = compOf.get(oa.out);
				const plusComp = compOf.get(oa.plus);
				const minusComp = compOf.get(oa.minus);
				const feedbackGrounds =
					(plusComp === outComp && grounded.has(oa.minus)) ||
					(minusComp === outComp && grounded.has(oa.plus));
				if (feedbackGrounds && outComp !== undefined) {
					for (const member of compMembers[outComp]!) {
						grounded.add(member);
					}
					changed = true;
				}
			}
		}
	}

	for (const node of nonGroundNodes) {
		if (!grounded.has(node)) {
			throw new SpecError(`Node "${node}" is floating and has no path to ground "0".`);
		}
	}
}

function hasCycle(edges: readonly [string, string][]): boolean {
	const parent = new Map<string, string>();
	const find = (x: string): string => {
		let root = x;
		while (parent.has(root) && parent.get(root) !== root) {
			root = parent.get(root)!;
		}
		let cur = x;
		while (cur !== root) {
			const next = parent.get(cur)!;
			parent.set(cur, root);
			cur = next;
		}
		return root;
	};

	for (const [u, v] of edges) {
		if (!parent.has(u)) {
			parent.set(u, u);
		}
		if (!parent.has(v)) {
			parent.set(v, v);
		}
		const ru = find(u);
		const rv = find(v);
		if (ru === rv) {
			return true;
		}
		parent.set(ru, rv);
	}
	return false;
}

function diagnoseSingularity(elements: readonly ParsedElement[], omega: number): never {
	const vEdges: [string, string][] = [];
	const dcInductorEdges: [string, string][] = [];

	for (const el of elements) {
		if (el.kind === "V" || el.kind === "VCVS" || el.kind === "CCVS") {
			vEdges.push([el.a, el.b]);
		} else if (el.kind === "L" && omega === 0) {
			dcInductorEdges.push([el.a, el.b]);
		}
	}

	if (hasCycle(vEdges)) {
		throw new SpecError("Voltage sources form a loop.");
	}
	if (omega === 0 && dcInductorEdges.length > 0) {
		if (hasCycle(dcInductorEdges)) {
			throw new SpecError("Inductors form a short-circuit loop at DC.");
		}
		if (hasCycle([...vEdges, ...dcInductorEdges])) {
			throw new SpecError("Voltage sources form a loop through an inductor short at DC.");
		}
	}

	for (const el of elements) {
		if (el.kind === "opamp") {
			if (el.plus === el.minus) {
				throw new SpecError(`Op-amp "${el.id}" has both inputs connected to the same node "${el.plus}".`);
			}
			if (el.out === "0") {
				throw new SpecError(`Op-amp "${el.id}" output cannot be connected directly to ground "0".`);
			}
		}
	}

	throw new SpecError("Circuit equations are singular and have no unique solution.");
}

/**
 * Solve a linear DC (`omega = 0` or omitted) or single-frequency AC (`omega > 0`) circuit
 * using modified nodal analysis.
 */
export function solveMNA(spec: MNASpec): MNAResult {
	const { elements, omega } = parseElements(spec);

	const nodeIndex = new Map<string, number>();
	const nonGroundNodes: string[] = [];
	const knownNodes = new Set<string>(["0"]);

	for (const el of elements) {
		for (const node of elementTerminals(el)) {
			knownNodes.add(node);
			if (node !== "0" && !nodeIndex.has(node)) {
				nodeIndex.set(node, nonGroundNodes.length);
				nonGroundNodes.push(node);
			}
		}
	}

	checkConnectivity(elements, nonGroundNodes, omega);

	const numNodes = nonGroundNodes.length;
	const extraIndex = new Map<string, number>();
	let nextExtra = numNodes;

	for (const el of elements) {
		if (
			el.kind === "V" ||
			el.kind === "VCVS" ||
			el.kind === "CCVS" ||
			el.kind === "opamp" ||
			(el.kind === "L" && omega === 0)
		) {
			extraIndex.set(el.id, nextExtra++);
		}
	}

	const dim = nextExtra;
	const aRe = new Float64Array(dim * dim);
	const aIm = new Float64Array(dim * dim);
	const bRe = new Float64Array(dim);
	const bIm = new Float64Array(dim);

	const idxOf = (node: string): number => (node === "0" ? -1 : nodeIndex.get(node)!);
	const addA = (row: number, col: number, re: number, im = 0): void => {
		if (row < 0 || col < 0) {
			return;
		}
		const pos = row * dim + col;
		aRe[pos] = aRe[pos]! + re;
		aIm[pos] = aIm[pos]! + im;
	};
	const addB = (row: number, re: number, im = 0): void => {
		if (row < 0) {
			return;
		}
		bRe[row] = bRe[row]! + re;
		bIm[row] = bIm[row]! + im;
	};

	for (const el of elements) {
		switch (el.kind) {
			case "R": {
				const g = 1 / el.value;
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				addA(a, a, g);
				addA(a, b, -g);
				addA(b, a, -g);
				addA(b, b, g);
				break;
			}
			case "C": {
				if (omega > 0) {
					const bC = omega * el.value;
					const a = idxOf(el.a);
					const b = idxOf(el.b);
					addA(a, a, 0, bC);
					addA(a, b, 0, -bC);
					addA(b, a, 0, -bC);
					addA(b, b, 0, bC);
				}
				break;
			}
			case "L": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				if (omega > 0) {
					const bL = -1 / (omega * el.value);
					addA(a, a, 0, bL);
					addA(a, b, 0, -bL);
					addA(b, a, 0, -bL);
					addA(b, b, 0, bL);
				} else {
					const k = extraIndex.get(el.id)!;
					addA(a, k, 1);
					addA(b, k, -1);
					addA(k, a, 1);
					addA(k, b, -1);
				}
				break;
			}
			case "V": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				const k = extraIndex.get(el.id)!;
				addA(a, k, 1);
				addA(b, k, -1);
				addA(k, a, 1);
				addA(k, b, -1);
				addB(k, el.phasor.re, el.phasor.im);
				break;
			}
			case "I": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				addB(a, -el.phasor.re, -el.phasor.im);
				addB(b, el.phasor.re, el.phasor.im);
				break;
			}
			case "VCVS": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				const c = idxOf(el.c);
				const d = idxOf(el.d);
				const k = extraIndex.get(el.id)!;
				addA(a, k, 1);
				addA(b, k, -1);
				addA(k, a, 1);
				addA(k, b, -1);
				addA(k, c, -el.gain);
				addA(k, d, el.gain);
				break;
			}
			case "VCCS": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				const c = idxOf(el.c);
				const d = idxOf(el.d);
				addA(a, c, el.gain);
				addA(a, d, -el.gain);
				addA(b, c, -el.gain);
				addA(b, d, el.gain);
				break;
			}
			case "CCCS": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				const ctrlIdx = extraIndex.get(el.ctrl)!;
				addA(a, ctrlIdx, el.gain);
				addA(b, ctrlIdx, -el.gain);
				break;
			}
			case "CCVS": {
				const a = idxOf(el.a);
				const b = idxOf(el.b);
				const k = extraIndex.get(el.id)!;
				const ctrlIdx = extraIndex.get(el.ctrl)!;
				addA(a, k, 1);
				addA(b, k, -1);
				addA(k, a, 1);
				addA(k, b, -1);
				addA(k, ctrlIdx, -el.gain);
				break;
			}
			case "opamp": {
				const plus = idxOf(el.plus);
				const minus = idxOf(el.minus);
				const out = idxOf(el.out);
				const k = extraIndex.get(el.id)!;
				addA(out, k, 1);
				addA(k, plus, 1);
				addA(k, minus, -1);
				break;
			}
		}
	}

	let lu: ComplexLU | null = null;
	let solRe: Float64Array = new Float64Array(0);
	let solIm: Float64Array = new Float64Array(0);

	if (dim > 0) {
		lu = complexLU(dim, aRe, aIm, MNA_PIVOT_REL_TOL);
		if (!lu) {
			diagnoseSingularity(elements, omega);
		}
		const solved = complexLUSolve(lu, bRe, bIm);
		solRe = solved.re;
		solIm = solved.im;
		for (let i = 0; i < dim; i++) {
			if (!Number.isFinite(solRe[i]!) || !Number.isFinite(solIm[i]!)) {
				throw new SpecError("Circuit solution overflowed to a non-finite value.");
			}
		}
	}

	const elementById = new Map<string, ParsedElement>();
	for (const el of elements) {
		elementById.set(el.id, el);
	}

	const nodeVoltage = (node: string): Complex => {
		if (!knownNodes.has(node)) {
			throw new SpecError(`Unknown node "${node}".`);
		}
		if (node === "0") {
			return complex(0, 0);
		}
		const i = nodeIndex.get(node)!;
		return complex(solRe[i]!, solIm[i]!);
	};

	const extraCurrent = (id: string): Complex => {
		const k = extraIndex.get(id)!;
		return complex(solRe[k]!, solIm[k]!);
	};

	const branchCurrent = (id: string): Complex => {
		const el = elementById.get(id);
		if (!el) {
			throw new SpecError(`Unknown element "${id}".`);
		}
		switch (el.kind) {
			case "R":
				return cScale(cSub(nodeVoltage(el.a), nodeVoltage(el.b)), 1 / el.value);
			case "C":
				return omega === 0
					? complex(0, 0)
					: cMul(complex(0, omega * el.value), cSub(nodeVoltage(el.a), nodeVoltage(el.b)));
			case "L":
				return omega === 0
					? extraCurrent(el.id)
					: cMul(complex(0, -1 / (omega * el.value)), cSub(nodeVoltage(el.a), nodeVoltage(el.b)));
			case "V":
			case "VCVS":
			case "CCVS":
			case "opamp":
				return extraCurrent(el.id);
			case "I":
				return complex(el.phasor.re, el.phasor.im);
			case "VCCS":
				return cScale(cSub(nodeVoltage(el.c), nodeVoltage(el.d)), el.gain);
			case "CCCS":
				return cScale(extraCurrent(el.ctrl), el.gain);
		}
	};

	const absorbedPower = (id: string): number => {
		const el = elementById.get(id);
		if (!el) {
			throw new SpecError(`Unknown element "${id}".`);
		}
		const v =
			el.kind === "opamp"
				? nodeVoltage(el.out)
				: cSub(nodeVoltage(el.a), nodeVoltage(el.b));
		const i = branchCurrent(id);
		return cleanZero(v.re * i.re + v.im * i.im);
	};

	const thevenin = (a: string, b: string): TheveninResult => {
		const va = nodeVoltage(a);
		const vb = nodeVoltage(b);
		const Vth = cSub(va, vb);
		if (a === b || dim === 0 || !lu) {
			return { Vth, Zth: complex(0, 0) };
		}

		const testRe = new Float64Array(dim);
		const testIm = new Float64Array(dim);
		const idxA = idxOf(a);
		const idxB = idxOf(b);
		if (idxA >= 0) {
			testRe[idxA] = 1;
		}
		if (idxB >= 0) {
			testRe[idxB] = -1;
		}

		const solved = complexLUSolve(lu, testRe, testIm);
		const vtA = idxA >= 0 ? complex(solved.re[idxA]!, solved.im[idxA]!) : complex(0, 0);
		const vtB = idxB >= 0 ? complex(solved.re[idxB]!, solved.im[idxB]!) : complex(0, 0);
		const Zth = cSub(vtA, vtB);
		if (!Number.isFinite(Zth.re) || !Number.isFinite(Zth.im)) {
			throw new SpecError(`Thevenin impedance between "${a}" and "${b}" is not finite.`);
		}
		return { Vth, Zth };
	};

	return {
		V: nodeVoltage,
		I: branchCurrent,
		P: absorbedPower,
		thevenin,
	};
}
