/**
 * 2D direct-stiffness structural solver for frames, continuous beams, and trusses.
 *
 * Sign conventions:
 * - Global axes: +x right, +y up, counter-clockwise rotations (rz) and moments (M) positive.
 * - Supports: "fixed" holds ux, uy, rz; "pin" holds ux, uy; "roller" holds uy (free along x).
 * - Member loads: w (per unit member length) and P act downward (global -y); M is counter-clockwise
 *   positive; `at` is distance along the member from `from`.
 * - Local member axes: +x from `from` to `to`, +y is +x rotated +90° counter-clockwise.
 * - Section queries at(member, s): N tension positive, V = dM/ds (positive shear pushes the left
 *   segment down on the cut face), M sagging positive (M = EI d²v/ds²), v along local +y.
 */
import { solveSymmetricEquilibrated } from "./linalg.ts";
import { SpecError } from "./types.ts";

const DEFAULT_E = 1;
const DEFAULT_A_FRAME = 1e6;
const DEFAULT_A_TRUSS = 1;
const DEFAULT_I = 1;

const MIN_MEMBER_LENGTH = 1e-9;
const POSITION_TOL = 1e-9;
const LOAD_ZERO_TOL = 1e-15;
const SINGULAR_TOL = 1e-12;
const NULL_TRANS_TOL = 1e-12;

const MAX_NODES = 128;
const MAX_MEMBERS = 256;
const MAX_LOADS = 256;

export type SupportType = "fixed" | "pin" | "roller";

export interface MemberInput {
	id: string;
	from: string;
	to: string;
	E?: number;
	A?: number;
	I?: number;
	truss?: boolean;
	hingeStart?: boolean;
	hingeEnd?: boolean;
}

export interface NodeLoadInput {
	node: string;
	Fx?: number;
	Fy?: number;
	M?: number;
}

export type MemberLoadInput =
	| { member: string; type: "udl"; w: number }
	| { member: string; type: "point"; at: number; P: number }
	| { member: string; type: "moment"; at: number; M: number };

export interface StructureInput {
	nodes: Record<string, readonly [number, number]>;
	members: readonly MemberInput[];
	supports: Record<string, SupportType>;
	nodeLoads?: readonly NodeLoadInput[];
	memberLoads?: readonly MemberLoadInput[];
}

export interface NodeReaction {
	Fx: number;
	Fy: number;
	M: number;
}

export interface NodeDisp {
	ux: number;
	uy: number;
	rz: number;
}

export interface SectionForces {
	N: number;
	V: number;
	M: number;
	v: number;
}

export interface StructureResult {
	reactions: Record<string, NodeReaction>;
	disp: Record<string, NodeDisp>;
	at(member: string, s: number): SectionForces;
	force(member: string): number;
	indeterminacy: number;
}

type LocalLoad =
	| { readonly type: "udl"; readonly qx: number; readonly qy: number }
	| {
			readonly type: "point";
			readonly a: number;
			readonly px: number;
			readonly py: number;
			readonly fy1Fef: number;
			readonly m1Fef: number;
			readonly fy2Fef: number;
			readonly m2Fef: number;
	  }
	| {
			readonly type: "moment";
			readonly a: number;
			readonly m: number;
			readonly fy1Fef: number;
			readonly m1Fef: number;
			readonly fy2Fef: number;
			readonly m2Fef: number;
	  };

interface ParsedMember {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromIdx: number;
	readonly toIdx: number;
	readonly L: number;
	readonly cos: number;
	readonly sin: number;
	readonly E: number;
	readonly A: number;
	readonly I: number;
	readonly truss: boolean;
	readonly hingeStart: boolean;
	readonly hingeEnd: boolean;
	readonly loads: LocalLoad[];
}

interface SolvedMember {
	readonly def: ParsedMember;
	readonly dLocal: Float64Array; // [u1, v1, th1, u2, v2, th2] actual member end displacements
	readonly fEndLocal: Float64Array; // [fx1, fy1, m1, fx2, fy2, m2] forces exerted by nodes on member
}

type DofKind = "ux" | "uy" | "rz";

interface DofMeta {
	readonly nodeId: string;
	readonly nodeIdx: number;
	readonly kind: DofKind;
}

function cleanZero(v: number): number {
	return v === 0 ? 0 : v;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkPositiveOpt(val: number | undefined, fallback: number, label: string): number {
	if (val === undefined) return fallback;
	if (typeof val !== "number" || !Number.isFinite(val) || !(val > 0)) {
		throw new SpecError(`${label} must be a positive finite number.`);
	}
	return val;
}

function checkFiniteOpt(val: number | undefined, fallback: number, label: string): number {
	if (val === undefined) return fallback;
	if (typeof val !== "number" || !Number.isFinite(val)) {
		throw new SpecError(`${label} must be a finite number.`);
	}
	return val;
}

function checkBoolOpt(val: boolean | undefined, label: string): boolean {
	if (val === undefined) return false;
	if (typeof val !== "boolean") {
		throw new SpecError(`${label} must be true or false.`);
	}
	return val;
}

function supportReactionsCount(s: SupportType): number {
	if (s === "fixed") return 3;
	if (s === "pin") return 2;
	return 1;
}

/** Build the 6x6 uncondensed local stiffness matrix for a frame or truss member. */
function buildLocalStiffness(m: ParsedMember): Float64Array {
	const k = new Float64Array(36);
	const ea = (m.E * m.A) / m.L;
	k[0 * 6 + 0] = ea;
	k[0 * 6 + 3] = -ea;
	k[3 * 6 + 0] = -ea;
	k[3 * 6 + 3] = ea;
	if (m.truss) return k;

	const ei = m.E * m.I;
	const L = m.L;
	const L2 = L * L;
	const L3 = L2 * L;
	const k12 = (12 * ei) / L3;
	const k6 = (6 * ei) / L2;
	const k4 = (4 * ei) / L;
	const k2 = (2 * ei) / L;

	k[1 * 6 + 1] = k12;
	k[1 * 6 + 2] = k6;
	k[1 * 6 + 4] = -k12;
	k[1 * 6 + 5] = k6;

	k[2 * 6 + 1] = k6;
	k[2 * 6 + 2] = k4;
	k[2 * 6 + 4] = -k6;
	k[2 * 6 + 5] = k2;

	k[4 * 6 + 1] = -k12;
	k[4 * 6 + 2] = -k6;
	k[4 * 6 + 4] = k12;
	k[4 * 6 + 5] = -k6;

	k[5 * 6 + 1] = k6;
	k[5 * 6 + 2] = k2;
	k[5 * 6 + 4] = -k6;
	k[5 * 6 + 5] = k4;

	return k;
}

/** Sum fixed-end reactions (exerted by fixed ends on the member) in local axes. */
function buildFixedEndForces(m: ParsedMember): Float64Array {
	const f = new Float64Array(6);
	const L = m.L;
	for (let idx = 0; idx < m.loads.length; idx++) {
		const load = m.loads[idx]!;
		if (load.type === "udl") {
			f[0] = f[0]! - (load.qx * L) / 2;
			f[1] = f[1]! - (load.qy * L) / 2;
			f[2] = f[2]! - (load.qy * L * L) / 12;
			f[3] = f[3]! - (load.qx * L) / 2;
			f[4] = f[4]! - (load.qy * L) / 2;
			f[5] = f[5]! + (load.qy * L * L) / 12;
		} else if (load.type === "point") {
			const a = load.a;
			const b = L - a;
			f[0] = f[0]! - (load.px * b) / L;
			f[1] = f[1]! + load.fy1Fef;
			f[2] = f[2]! + load.m1Fef;
			f[3] = f[3]! - (load.px * a) / L;
			f[4] = f[4]! + load.fy2Fef;
			f[5] = f[5]! + load.m2Fef;
		} else {
			f[1] = f[1]! + load.fy1Fef;
			f[2] = f[2]! + load.m1Fef;
			f[4] = f[4]! + load.fy2Fef;
			f[5] = f[5]! + load.m2Fef;
		}
	}
	return f;
}

/**
 * Statically condense out one or both end rotational DOFs (indices 2 and/or 5)
 * for internal hinges on a frame member so the released end moment is identically zero.
 */
function condenseHinges(
	k: Float64Array,
	f: Float64Array,
	hingeStart: boolean,
	hingeEnd: boolean,
): { kCond: Float64Array; fCond: Float64Array } {
	const kCond = new Float64Array(k);
	const fCond = new Float64Array(f);

	const condenseOne = (idx: number): void => {
		const piv = kCond[idx * 6 + idx]!;
		if (piv === 0) return;
		for (let i = 0; i < 6; i++) {
			if (i === idx) continue;
			const factor = kCond[i * 6 + idx]! / piv;
			if (factor === 0) continue;
			fCond[i] = fCond[i]! - factor * fCond[idx]!;
			for (let j = 0; j < 6; j++) {
				if (j === idx) continue;
				kCond[i * 6 + j] = kCond[i * 6 + j]! - factor * kCond[idx * 6 + j]!;
			}
		}
		for (let i = 0; i < 6; i++) {
			kCond[i * 6 + idx] = 0;
			kCond[idx * 6 + i] = 0;
		}
		fCond[idx] = 0;
	};

	if (hingeStart) condenseOne(2);
	if (hingeEnd) condenseOne(5);
	return { kCond, fCond };
}

/** Transform local 6x6 stiffness matrix and 6-vector into global coordinates (T^T k T, T^T f). */
function transformToGlobal(
	kLocal: Float64Array,
	fLocal: Float64Array,
	cos: number,
	sin: number,
): { kGlobal: Float64Array; fGlobal: Float64Array } {
	// R maps global [ux, uy, rz] -> local [u, v, th].
	// T = diag(R, R).
	const T = new Float64Array(36);
	T[0 * 6 + 0] = cos;
	T[0 * 6 + 1] = sin;
	T[1 * 6 + 0] = -sin;
	T[1 * 6 + 1] = cos;
	T[2 * 6 + 2] = 1;
	T[3 * 6 + 3] = cos;
	T[3 * 6 + 4] = sin;
	T[4 * 6 + 3] = -sin;
	T[4 * 6 + 4] = cos;
	T[5 * 6 + 5] = 1;

	// tmp = kLocal * T
	const tmp = new Float64Array(36);
	for (let i = 0; i < 6; i++) {
		for (let j = 0; j < 6; j++) {
			let sum = 0;
			for (let p = 0; p < 6; p++) {
				sum += kLocal[i * 6 + p]! * T[p * 6 + j]!;
			}
			tmp[i * 6 + j] = sum;
		}
	}

	// kGlobal = T^T * tmp
	const kGlobal = new Float64Array(36);
	for (let i = 0; i < 6; i++) {
		for (let j = 0; j < 6; j++) {
			let sum = 0;
			for (let p = 0; p < 6; p++) {
				sum += T[p * 6 + i]! * tmp[p * 6 + j]!;
			}
			kGlobal[i * 6 + j] = sum;
		}
	}

	// fGlobal = T^T * fLocal
	const fGlobal = new Float64Array(6);
	for (let i = 0; i < 6; i++) {
		let sum = 0;
		for (let p = 0; p < 6; p++) {
			sum += T[p * 6 + i]! * fLocal[p]!;
		}
		fGlobal[i] = sum;
	}

	return { kGlobal, fGlobal };
}

/** Recover actual member end displacements (solving for condensed hinge rotations) and end forces. */
function recoverMemberState(
	m: ParsedMember,
	kUncondensed: Float64Array,
	fFef: Float64Array,
	fromDisp: NodeDisp,
	toDisp: NodeDisp,
): SolvedMember {
	const dLocal = new Float64Array(6);
	dLocal[0] = m.cos * fromDisp.ux + m.sin * fromDisp.uy;
	dLocal[1] = -m.sin * fromDisp.ux + m.cos * fromDisp.uy;
	dLocal[2] = fromDisp.rz;
	dLocal[3] = m.cos * toDisp.ux + m.sin * toDisp.uy;
	dLocal[4] = -m.sin * toDisp.ux + m.cos * toDisp.uy;
	dLocal[5] = toDisp.rz;

	if (!m.truss) {
		if (m.hingeStart && m.hingeEnd) {
			// Solve 2x2 rotational system K_rr * [th1, th2]^T = -(K_rc * d_c + f_FEF_r).
			const a11 = kUncondensed[2 * 6 + 2]!;
			const a12 = kUncondensed[2 * 6 + 5]!;
			const a21 = kUncondensed[5 * 6 + 2]!;
			const a22 = kUncondensed[5 * 6 + 5]!;
			const r1 = -(
				kUncondensed[2 * 6 + 1]! * dLocal[1]! +
				kUncondensed[2 * 6 + 4]! * dLocal[4]! +
				fFef[2]!
			);
			const r2 = -(
				kUncondensed[5 * 6 + 1]! * dLocal[1]! +
				kUncondensed[5 * 6 + 4]! * dLocal[4]! +
				fFef[5]!
			);
			const det = a11 * a22 - a12 * a21;
			dLocal[2] = (a22 * r1 - a12 * r2) / det;
			dLocal[5] = (-a21 * r1 + a11 * r2) / det;
		} else if (m.hingeStart) {
			let sum = fFef[2]!;
			for (let j = 0; j < 6; j++) {
				if (j === 2) continue;
				sum += kUncondensed[2 * 6 + j]! * dLocal[j]!;
			}
			dLocal[2] = -sum / kUncondensed[2 * 6 + 2]!;
		} else if (m.hingeEnd) {
			let sum = fFef[5]!;
			for (let j = 0; j < 6; j++) {
				if (j === 5) continue;
				sum += kUncondensed[5 * 6 + j]! * dLocal[j]!;
			}
			dLocal[5] = -sum / kUncondensed[5 * 6 + 5]!;
		}
	}

	const fEndLocal = new Float64Array(6);
	for (let i = 0; i < 6; i++) {
		let sum = fFef[i]!;
		for (let j = 0; j < 6; j++) {
			sum += kUncondensed[i * 6 + j]! * dLocal[j]!;
		}
		fEndLocal[i] = sum;
	}

	return { def: m, dLocal, fEndLocal };
}

/** Evaluate N, V, M, and transverse deflection v at position s along a solved member. */
function evaluateSection(sm: SolvedMember, rawS: number): SectionForces {
	const m = sm.def;
	if (typeof rawS !== "number" || !Number.isFinite(rawS)) {
		throw new SpecError(`Position s on member "${m.id}" must be a finite number.`);
	}
	if (rawS < -POSITION_TOL || rawS > m.L + POSITION_TOL) {
		throw new SpecError(`Position ${rawS} on member "${m.id}" is outside [0, ${m.L}].`);
	}
	const s = Math.min(m.L, Math.max(0, rawS));
	const L = m.L;

	if (m.truss) {
		const N = (m.E * m.A / L) * (sm.dLocal[3]! - sm.dLocal[0]!);
		const xi = s / L;
		const v = sm.dLocal[1]! * (1 - xi) + sm.dLocal[4]! * xi;
		return { N: cleanZero(N), V: 0, M: 0, v: cleanZero(v) };
	}

	const fx1 = sm.fEndLocal[0]!;
	const fy1 = sm.fEndLocal[1]!;
	const m1 = sm.fEndLocal[2]!;

	let N = -fx1;
	let V = fy1;
	let M = -m1 + fy1 * s;

	const xi = s / L;
	const xi2 = xi * xi;
	const xi3 = xi2 * xi;
	const v1 = sm.dLocal[1]!;
	const th1 = sm.dLocal[2]!;
	const v2 = sm.dLocal[4]!;
	const th2 = sm.dLocal[5]!;

	// Homogeneous deflection from Hermite cubic shape functions.
	let v =
		(1 - 3 * xi2 + 2 * xi3) * v1 +
		L * (xi - 2 * xi2 + xi3) * th1 +
		(3 * xi2 - 2 * xi3) * v2 +
		L * (-xi2 + xi3) * th2;

	const ei = m.E * m.I;
	const t = L - s;

	for (let idx = 0; idx < m.loads.length; idx++) {
		const load = m.loads[idx]!;
		if (load.type === "udl") {
			N -= load.qx * s;
			V += load.qy * s;
			M += 0.5 * load.qy * s * s;
			v += (load.qy / (24 * ei)) * s * s * t * t;
		} else if (load.type === "point") {
			if (s > load.a || (load.a === 0 && s === 0)) {
				N -= load.px;
				V += load.py;
				M += load.py * (s - load.a);
			}
			if (s <= load.a) {
				v += (-load.m1Fef * 0.5 * s * s + load.fy1Fef * (s * s * s) / 6) / ei;
			} else {
				v += (load.m2Fef * 0.5 * t * t + load.fy2Fef * (t * t * t) / 6) / ei;
			}
		} else {
			if (s > load.a || (load.a === 0 && s === 0)) {
				M -= load.m;
			}
			if (s <= load.a) {
				v += (-load.m1Fef * 0.5 * s * s + load.fy1Fef * (s * s * s) / 6) / ei;
			} else {
				v += (load.m2Fef * 0.5 * t * t + load.fy2Fef * (t * t * t) / 6) / ei;
			}
		}
	}

	return { N: cleanZero(N), V: cleanZero(V), M: cleanZero(M), v: cleanZero(v) };
}

/** Pick the most informative node name from a mechanism nullspace vector. */
function pickMovingNode(
	nullVec: Float64Array,
	freeDofs: readonly DofMeta[],
	nodeIds: readonly string[],
	fallbackIndex: number,
): string {
	const transAmp = new Float64Array(nodeIds.length);
	const rotAmp = new Float64Array(nodeIds.length);

	for (let i = 0; i < freeDofs.length; i++) {
		const meta = freeDofs[i]!;
		const amp = Math.abs(nullVec[i]!);
		if (meta.kind === "rz") {
			if (amp > rotAmp[meta.nodeIdx]!) rotAmp[meta.nodeIdx] = amp;
		} else {
			transAmp[meta.nodeIdx] = Math.hypot(transAmp[meta.nodeIdx]!, amp);
		}
	}

	let bestTrans = 0;
	let bestTransNode = -1;
	let bestRot = 0;
	let bestRotNode = -1;
	for (let i = 0; i < nodeIds.length; i++) {
		if (transAmp[i]! > bestTrans) {
			bestTrans = transAmp[i]!;
			bestTransNode = i;
		}
		if (rotAmp[i]! > bestRot) {
			bestRot = rotAmp[i]!;
			bestRotNode = i;
		}
	}

	if (bestTrans > NULL_TRANS_TOL && bestTransNode >= 0) return nodeIds[bestTransNode]!;
	if (bestRot > 0 && bestRotNode >= 0) return nodeIds[bestRotNode]!;
	return freeDofs[fallbackIndex]?.nodeId ?? nodeIds[0] ?? "unknown";
}

function dofKindLabel(kind: DofKind): string {
	if (kind === "ux") return "horizontal movement";
	if (kind === "uy") return "vertical movement";
	return "rotation";
}

/** Solve a 2D frame, continuous beam, or truss by the direct stiffness method. */
export function solveStructure(input: StructureInput): StructureResult {
	if (!isPlainObject(input)) {
		throw new SpecError("Structure input must be an object.");
	}
	if (!isPlainObject(input.nodes)) {
		throw new SpecError("Structure must define a nodes object.");
	}
	if (!Array.isArray(input.members)) {
		throw new SpecError("Structure must define a members array.");
	}
	if (!isPlainObject(input.supports)) {
		throw new SpecError("Structure must define a supports object.");
	}

	// 1. Parse and validate nodes.
	const nodeEntries = Object.entries(input.nodes);
	if (nodeEntries.length === 0) {
		throw new SpecError("Structure must define at least one node.");
	}
	if (nodeEntries.length > MAX_NODES) {
		throw new SpecError(`Structure has ${nodeEntries.length} nodes; at most ${MAX_NODES} are supported.`);
	}

	const nodeIds: string[] = [];
	const nodeIndex = new Map<string, number>();
	const nodeX = new Float64Array(nodeEntries.length);
	const nodeY = new Float64Array(nodeEntries.length);

	for (let i = 0; i < nodeEntries.length; i++) {
		const [id, coord] = nodeEntries[i]!;
		if (!Array.isArray(coord) || coord.length !== 2) {
			throw new SpecError(`Node "${id}" must specify [x, y] coordinates.`);
		}
		const x = coord[0];
		const y = coord[1];
		if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
			throw new SpecError(`Node "${id}" must have finite [x, y] coordinates.`);
		}
		nodeIds.push(id);
		nodeIndex.set(id, i);
		nodeX[i] = x;
		nodeY[i] = y;
	}

	// 2. Parse and validate supports.
	const supportMap = new Map<string, SupportType>();
	const supportEntries = Object.entries(input.supports);
	if (supportEntries.length > MAX_NODES) {
		throw new SpecError(`Structure has too many supports (at most ${MAX_NODES}).`);
	}
	let totalReactionComponents = 0;
	for (let i = 0; i < supportEntries.length; i++) {
		const [nodeId, kind] = supportEntries[i]!;
		if (!nodeIndex.has(nodeId)) {
			throw new SpecError(`Support references unknown node "${nodeId}".`);
		}
		if (kind !== "fixed" && kind !== "pin" && kind !== "roller") {
			throw new SpecError(`Support at node "${nodeId}" must be "fixed", "pin", or "roller".`);
		}
		supportMap.set(nodeId, kind);
		totalReactionComponents += supportReactionsCount(kind);
	}

	// 3. Parse and validate members.
	if (input.members.length === 0) {
		throw new SpecError("Structure must define at least one member.");
	}
	if (input.members.length > MAX_MEMBERS) {
		throw new SpecError(`Structure has ${input.members.length} members; at most ${MAX_MEMBERS} are supported.`);
	}

	const members: ParsedMember[] = [];
	const memberMap = new Map<string, ParsedMember>();
	const hasRotationalMember = new Uint8Array(nodeIds.length);
	let allTruss = true;
	let frameCount = 0;
	let trussCount = 0;
	let totalHingedEnds = 0;

	for (let i = 0; i < input.members.length; i++) {
		const raw: unknown = input.members[i];
		if (!isPlainObject(raw)) {
			throw new SpecError(`Member at index ${i} must be an object.`);
		}
		const id = raw.id;
		if (typeof id !== "string" || id.trim() === "") {
			throw new SpecError(`Member at index ${i} must have a non-empty string id.`);
		}
		if (memberMap.has(id)) {
			throw new SpecError(`Duplicate member id "${id}".`);
		}
		const from: unknown = raw.from;
		const to: unknown = raw.to;
		if (typeof from !== "string" || !nodeIndex.has(from)) {
			throw new SpecError(`Member "${id}" references unknown start node "${String(from)}".`);
		}
		if (typeof to !== "string" || !nodeIndex.has(to)) {
			throw new SpecError(`Member "${id}" references unknown end node "${String(to)}".`);
		}
		const fromIdx = nodeIndex.get(from)!;
		const toIdx = nodeIndex.get(to)!;
		const dx = nodeX[toIdx]! - nodeX[fromIdx]!;
		const dy = nodeY[toIdx]! - nodeY[fromIdx]!;
		const L = Math.hypot(dx, dy);
		if (!(L > MIN_MEMBER_LENGTH)) {
			throw new SpecError(`Member "${id}" has zero length between "${from}" and "${to}".`);
		}

		const truss = checkBoolOpt(raw.truss as boolean | undefined, `Member "${id}" truss flag`);
		const hingeStart = checkBoolOpt(raw.hingeStart as boolean | undefined, `Member "${id}" hingeStart flag`);
		const hingeEnd = checkBoolOpt(raw.hingeEnd as boolean | undefined, `Member "${id}" hingeEnd flag`);
		const E = checkPositiveOpt(raw.E as number | undefined, DEFAULT_E, `Member "${id}" E`);
		const A = checkPositiveOpt(
			raw.A as number | undefined,
			truss ? DEFAULT_A_TRUSS : DEFAULT_A_FRAME,
			`Member "${id}" A`,
		);
		const I = checkPositiveOpt(raw.I as number | undefined, DEFAULT_I, `Member "${id}" I`);

		const parsed: ParsedMember = {
			id,
			from,
			to,
			fromIdx,
			toIdx,
			L,
			cos: dx / L,
			sin: dy / L,
			E,
			A,
			I,
			truss,
			hingeStart: truss ? false : hingeStart,
			hingeEnd: truss ? false : hingeEnd,
			loads: [],
		};
		members.push(parsed);
		memberMap.set(id, parsed);

		if (truss) {
			trussCount++;
		} else {
			allTruss = false;
			frameCount++;
			if (parsed.hingeStart) totalHingedEnds++;
			else hasRotationalMember[fromIdx] = 1;
			if (parsed.hingeEnd) totalHingedEnds++;
			else hasRotationalMember[toIdx] = 1;
		}
	}

	// 4. Parse and accumulate nodal loads.
	const nodalFx = new Float64Array(nodeIds.length);
	const nodalFy = new Float64Array(nodeIds.length);
	const nodalM = new Float64Array(nodeIds.length);
	const hasNodalMoment = new Uint8Array(nodeIds.length);

	if (input.nodeLoads !== undefined) {
		if (!Array.isArray(input.nodeLoads)) {
			throw new SpecError("nodeLoads must be an array.");
		}
		if (input.nodeLoads.length > MAX_LOADS) {
			throw new SpecError(`Structure has ${input.nodeLoads.length} nodal loads; at most ${MAX_LOADS} are supported.`);
		}
		for (let i = 0; i < input.nodeLoads.length; i++) {
			const load: unknown = input.nodeLoads[i];
			if (!isPlainObject(load)) {
				throw new SpecError(`Nodal load at index ${i} must be an object.`);
			}
			const nodeId: unknown = load.node;
			if (typeof nodeId !== "string" || !nodeIndex.has(nodeId)) {
				throw new SpecError(`Nodal load references unknown node "${String(nodeId)}".`);
			}
			const idx = nodeIndex.get(nodeId)!;
			const fx = checkFiniteOpt(load.Fx as number | undefined, 0, `Nodal load Fx at "${nodeId}"`);
			const fy = checkFiniteOpt(load.Fy as number | undefined, 0, `Nodal load Fy at "${nodeId}"`);
			const m = checkFiniteOpt(load.M as number | undefined, 0, `Nodal load M at "${nodeId}"`);
			nodalFx[idx] = nodalFx[idx]! + fx;
			nodalFy[idx] = nodalFy[idx]! + fy;
			nodalM[idx] = nodalM[idx]! + m;
			if (Math.abs(m) > LOAD_ZERO_TOL) hasNodalMoment[idx] = 1;
		}
	}

	// 5. Parse and attach member loads (projected into each member's local axes).
	if (input.memberLoads !== undefined) {
		if (!Array.isArray(input.memberLoads)) {
			throw new SpecError("memberLoads must be an array.");
		}
		if (input.memberLoads.length > MAX_LOADS) {
			throw new SpecError(`Structure has ${input.memberLoads.length} member loads; at most ${MAX_LOADS} are supported.`);
		}
		for (let i = 0; i < input.memberLoads.length; i++) {
			const load = input.memberLoads[i];
			if (!isPlainObject(load)) {
				throw new SpecError(`Member load at index ${i} must be an object.`);
			}
			const memberId = load.member;
			if (typeof memberId !== "string" || !memberMap.has(memberId)) {
				throw new SpecError(`Member load references unknown member "${String(memberId)}".`);
			}
			const m = memberMap.get(memberId)!;
			if (m.truss) {
				throw new SpecError(`Member loads cannot be applied to truss member "${memberId}".`);
			}
			const type = load.type;
			const L = m.L;
			const L2 = L * L;
			const L3 = L2 * L;

			if (type === "udl") {
				const w = load.w;
				if (typeof w !== "number" || !Number.isFinite(w)) {
					throw new SpecError(`UDL load w on member "${memberId}" must be a finite number.`);
				}
				m.loads.push({ type: "udl", qx: -w * m.sin, qy: -w * m.cos });
			} else if (type === "point") {
				const P = load.P;
				const rawAt = load.at;
				if (typeof P !== "number" || !Number.isFinite(P)) {
					throw new SpecError(`Point load P on member "${memberId}" must be a finite number.`);
				}
				if (typeof rawAt !== "number" || !Number.isFinite(rawAt)) {
					throw new SpecError(`Point load position on member "${memberId}" must be a finite number.`);
				}
				if (rawAt < -POSITION_TOL || rawAt > L + POSITION_TOL) {
					throw new SpecError(`Point load position ${rawAt} on member "${memberId}" is outside [0, ${L}].`);
				}
				const a = Math.min(L, Math.max(0, rawAt));
				const b = L - a;
				const px = -P * m.sin;
				const py = -P * m.cos;
				m.loads.push({
					type: "point",
					a,
					px,
					py,
					fy1Fef: (-py * b * b * (3 * a + b)) / L3,
					m1Fef: (-py * a * b * b) / L2,
					fy2Fef: (-py * a * a * (a + 3 * b)) / L3,
					m2Fef: (py * a * a * b) / L2,
				});
			} else if (type === "moment") {
				const M = load.M;
				const rawAt = load.at;
				if (typeof M !== "number" || !Number.isFinite(M)) {
					throw new SpecError(`Applied moment M on member "${memberId}" must be a finite number.`);
				}
				if (typeof rawAt !== "number" || !Number.isFinite(rawAt)) {
					throw new SpecError(`Applied moment position on member "${memberId}" must be a finite number.`);
				}
				if (rawAt < -POSITION_TOL || rawAt > L + POSITION_TOL) {
					throw new SpecError(`Applied moment position ${rawAt} on member "${memberId}" is outside [0, ${L}].`);
				}
				const a = Math.min(L, Math.max(0, rawAt));
				const b = L - a;
				m.loads.push({
					type: "moment",
					a,
					m: M,
					fy1Fef: (6 * M * a * b) / L3,
					m1Fef: (M * b * (2 * a - b)) / L2,
					fy2Fef: (-6 * M * a * b) / L3,
					m2Fef: (M * a * (2 * b - a)) / L2,
				});
			} else {
				throw new SpecError(`Member load type on "${memberId}" must be "udl", "point", or "moment".`);
			}
		}
	}

	// 6. Number global DOFs (3 slots per node: 3*i+0=ux, 3*i+1=uy, 3*i+2=rz) and partition free DOFs.
	const totalSlots = 3 * nodeIds.length;
	const freeIndexOfSlot = new Int32Array(totalSlots).fill(-1);
	const freeDofs: DofMeta[] = [];
	let rotationalEqNodes = 0;

	for (let i = 0; i < nodeIds.length; i++) {
		const nodeId = nodeIds[i]!;
		const sup = supportMap.get(nodeId);
		const holdX = sup === "fixed" || sup === "pin";
		const holdY = sup === "fixed" || sup === "pin" || sup === "roller";
		const holdR = sup === "fixed";
		const rotActive = hasRotationalMember[i] === 1 || holdR || hasNodalMoment[i] === 1;

		if (hasRotationalMember[i] === 1 || holdR) {
			rotationalEqNodes++;
		}

		if (!holdX) {
			freeIndexOfSlot[3 * i + 0] = freeDofs.length;
			freeDofs.push({ nodeId, nodeIdx: i, kind: "ux" });
		}
		if (!holdY) {
			freeIndexOfSlot[3 * i + 1] = freeDofs.length;
			freeDofs.push({ nodeId, nodeIdx: i, kind: "uy" });
		}
		if (rotActive && !holdR) {
			freeIndexOfSlot[3 * i + 2] = freeDofs.length;
			freeDofs.push({ nodeId, nodeIdx: i, kind: "rz" });
		}
	}

	// 7. Assemble reduced stiffness matrix K_ff and reduced load vector F_f.
	const nFree = freeDofs.length;
	const Kff = new Float64Array(nFree * nFree);
	const Ff = new Float64Array(nFree);

	for (let i = 0; i < nFree; i++) {
		const meta = freeDofs[i]!;
		if (meta.kind === "ux") Ff[i] = nodalFx[meta.nodeIdx]!;
		else if (meta.kind === "uy") Ff[i] = nodalFy[meta.nodeIdx]!;
		else Ff[i] = nodalM[meta.nodeIdx]!;
	}

	const memberKUncondensed: Float64Array[] = [];
	const memberFFef: Float64Array[] = [];

	for (let idx = 0; idx < members.length; idx++) {
		const m = members[idx]!;
		const kUncondensed = buildLocalStiffness(m);
		const fFef = buildFixedEndForces(m);
		memberKUncondensed.push(kUncondensed);
		memberFFef.push(fFef);

		const { kCond, fCond } =
			!m.truss && (m.hingeStart || m.hingeEnd)
				? condenseHinges(kUncondensed, fFef, m.hingeStart, m.hingeEnd)
				: { kCond: kUncondensed, fCond: fFef };

		const { kGlobal, fGlobal } = transformToGlobal(kCond, fCond, m.cos, m.sin);

		const slots = [
			3 * m.fromIdx + 0,
			3 * m.fromIdx + 1,
			3 * m.fromIdx + 2,
			3 * m.toIdx + 0,
			3 * m.toIdx + 1,
			3 * m.toIdx + 2,
		];

		for (let a = 0; a < 6; a++) {
			const fa = freeIndexOfSlot[slots[a]!]!;
			if (fa < 0) continue;
			Ff[fa] = Ff[fa]! - fGlobal[a]!;
			for (let b = 0; b < 6; b++) {
				const fb = freeIndexOfSlot[slots[b]!]!;
				if (fb < 0) continue;
				Kff[fa * nFree + fb] = Kff[fa * nFree + fb]! + kGlobal[a * 6 + b]!;
			}
		}
	}

	// 8. Check diagonal stiffness and solve K_ff * u_f = F_f with diagonal equilibration.
	for (let i = 0; i < nFree; i++) {
		if (!(Kff[i * nFree + i]! > 0)) {
			const meta = freeDofs[i]!;
			throw new SpecError(
				`The structure can move because node "${meta.nodeId}" is not restrained against ${dofKindLabel(meta.kind)}.`,
			);
		}
	}

	const solved = solveSymmetricEquilibrated(Kff, Ff, nFree, SINGULAR_TOL);
	if (!solved.ok) {
		const movingNode = pickMovingNode(solved.nullVector, freeDofs, nodeIds, solved.singularIndex);
		throw new SpecError(`The structure is a mechanism and can move at node "${movingNode}".`);
	}

	// 9. Reconstruct nodal displacements for every node.
	const dispByIdx: NodeDisp[] = [];
	const disp: Record<string, NodeDisp> = {};
	for (let i = 0; i < nodeIds.length; i++) {
		const fx = freeIndexOfSlot[3 * i + 0]!;
		const fy = freeIndexOfSlot[3 * i + 1]!;
		const fr = freeIndexOfSlot[3 * i + 2]!;
		const d: NodeDisp = {
			ux: cleanZero(fx >= 0 ? solved.x[fx]! : 0),
			uy: cleanZero(fy >= 0 ? solved.x[fy]! : 0),
			rz: cleanZero(fr >= 0 ? solved.x[fr]! : 0),
		};
		dispByIdx.push(d);
		disp[nodeIds[i]!] = d;
	}

	// 10. Recover member end forces (and condensed hinge end rotations) and sum global reactions.
	const netGlobalFx = new Float64Array(nodeIds.length);
	const netGlobalFy = new Float64Array(nodeIds.length);
	const netGlobalM = new Float64Array(nodeIds.length);
	const solvedMemberMap = new Map<string, SolvedMember>();

	for (let idx = 0; idx < members.length; idx++) {
		const m = members[idx]!;
		const sm = recoverMemberState(
			m,
			memberKUncondensed[idx]!,
			memberFFef[idx]!,
			dispByIdx[m.fromIdx]!,
			dispByIdx[m.toIdx]!,
		);
		solvedMemberMap.set(m.id, sm);

		// Transform local end forces [fx1, fy1, m1, fx2, fy2, m2] into global axes (T^T * fEndLocal).
		const fx1 = sm.fEndLocal[0]!;
		const fy1 = sm.fEndLocal[1]!;
		const m1 = sm.fEndLocal[2]!;
		const fx2 = sm.fEndLocal[3]!;
		const fy2 = sm.fEndLocal[4]!;
		const m2 = sm.fEndLocal[5]!;

		netGlobalFx[m.fromIdx] = netGlobalFx[m.fromIdx]! + (m.cos * fx1 - m.sin * fy1);
		netGlobalFy[m.fromIdx] = netGlobalFy[m.fromIdx]! + (m.sin * fx1 + m.cos * fy1);
		netGlobalM[m.fromIdx] = netGlobalM[m.fromIdx]! + m1;

		netGlobalFx[m.toIdx] = netGlobalFx[m.toIdx]! + (m.cos * fx2 - m.sin * fy2);
		netGlobalFy[m.toIdx] = netGlobalFy[m.toIdx]! + (m.sin * fx2 + m.cos * fy2);
		netGlobalM[m.toIdx] = netGlobalM[m.toIdx]! + m2;
	}

	const reactions: Record<string, NodeReaction> = {};
	for (let i = 0; i < supportEntries.length; i++) {
		const [nodeId, sup] = supportEntries[i]!;
		const idx = nodeIndex.get(nodeId)!;
		const rx = sup === "fixed" || sup === "pin" ? netGlobalFx[idx]! - nodalFx[idx]! : 0;
		const ry = netGlobalFy[idx]! - nodalFy[idx]!;
		const rm = sup === "fixed" ? netGlobalM[idx]! - nodalM[idx]! : 0;
		reactions[nodeId] = { Fx: cleanZero(rx), Fy: cleanZero(ry), M: cleanZero(rm) };
	}

	// 11. Compute static indeterminacy.
	const j = nodeIds.length;
	const indeterminacy = allTruss
		? members.length + totalReactionComponents - 2 * j
		: 3 * frameCount + trussCount + totalReactionComponents - totalHingedEnds - (2 * j + rotationalEqNodes);

	return {
		reactions,
		disp,
		at(member: string, s: number): SectionForces {
			const sm = solvedMemberMap.get(member);
			if (!sm) {
				throw new SpecError(`Unknown member "${member}".`);
			}
			return evaluateSection(sm, s);
		},
		force(member: string): number {
			const sm = solvedMemberMap.get(member);
			if (!sm) {
				throw new SpecError(`Unknown member "${member}".`);
			}
			if (sm.def.truss) {
				const N = (sm.def.E * sm.def.A / sm.def.L) * (sm.dLocal[3]! - sm.dLocal[0]!);
				return cleanZero(N);
			}
			return evaluateSection(sm, 0).N;
		},
		indeterminacy,
	};
}
