/**
 * 2D frames and continuous beams (`frame`): direct stiffness solve via stiffness.ts,
 * plus Hardy Cross moment distribution (beams and non-sway frames) and slope-deflection.
 * Draws the loaded structure with supports, reactions, dashed deflected shape, tension-side
 * (or compression-side) bending moment diagram, and optional shear force diagram.
 */
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, rad, sig } from "./scene.ts";
import { solveStructure } from "./stiffness.ts";
import type { MemberInput, MemberLoadInput, NodeLoadInput, StructureResult, SupportType } from "./stiffness.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, oneOf, optNum, str, toMm, toN } from "./util.ts";
import type { Raw } from "./util.ts";

export type FrameMethod = "stiffness" | "moment_distribution" | "slope_deflection";
export type BmdSide = "tension" | "compression";

export interface FrameMemberSpec {
	id: string;
	from: string;
	to: string;
	/** Young's modulus in GPa (optional; defaults to top-level E or relative EI = 1). */
	E?: number;
	/** Second moment of area in unit^4 (or relative when E and EI are omitted). */
	I?: number;
	/** Flexural rigidity in force_unit·unit^2 (alternative to E and I). */
	EI?: number;
	/** Cross-sectional area in unit^2 (optional; defaults to axially stiff). */
	A?: number;
	hingeStart: boolean;
	hingeEnd: boolean;
}

export type FrameLoad =
	| { kind: "node"; node: string; Fx: number; Fy: number; M: number; label: string }
	| { kind: "udl"; member: string; w: number; label: string }
	| { kind: "point"; member: string; at: number; value: number; label: string }
	| { kind: "moment"; member: string; at: number; value: number; label: string };

export interface FrameSpec {
	kind: "frame";
	unit: string;
	forceUnit: string;
	E?: number;
	I?: number;
	EI?: number;
	A?: number;
	hasPhysicalEI: boolean;
	nodes: Record<string, [number, number]>;
	members: FrameMemberSpec[];
	supports: Record<string, SupportType>;
	hinges: string[];
	loads: FrameLoad[];
	method: FrameMethod;
	bmdSide: BmdSide;
	sfd: boolean;
	deflected: boolean;
	diagrams: boolean;
}

// ─── Named tolerances and bounds ───

const MAX_NODES = 32;
const MAX_MEMBERS = 40;
const MAX_LOADS = 40;
const MIN_MEMBER_LEN = 1e-9;
const POS_TOL = 1e-9;
const ZERO_TOL = 1e-9;
const REL_ZERO_TOL = 1e-6;
const COLLINEAR_TOL = 1e-6;
const DEFAULT_AXIAL_RATIO = 1e6;

const MD_CONVERGENCE_TOL = 1e-4; // 0.01% (< 0.1% spec)
const MD_AGREEMENT_TOL = 0.005; // 0.5% required agreement with direct stiffness
const MD_MAX_CYCLES = 200;
const GOLDEN_PHI = (Math.sqrt(5) - 1) / 2;
const GOLDEN_ITERS = 40;
const DEFLECTION_SAMPLES = 80;
const DIAGRAM_SAMPLES = 36;
const NODE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,5}$/;

const BEAM_WIDTH = 360;
const FRAME_MAX_W = 280;
const FRAME_MAX_H = 175;
const FRAME_BMD_MAX_H = 155;
const CONTENT_MIN_X = 6;
const CONTENT_MAX_X = 504; // + 28px Scene margin <= 532 < 560

// ─── Internal geometry & analysis types ───

interface MemberGeom {
	spec: FrameMemberSpec;
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	L: number;
	cos: number;
	sin: number;
	E: number;
	I: number;
	A: number;
	EI: number;
}

interface MomentDistResult {
	dfStart: number[];
	dfEnd: number[];
	femStart: number[];
	femEnd: number[];
	endMStart: number[]; // CCW moment exerted by `from` node on member
	endMEnd: number[]; // CCW moment exerted by `to` node on member
	cycles: number;
}

interface ExtremumPt {
	value: number;
	memberId: string;
	s: number;
	gx: number;
	gy: number;
}

interface FrameAnalysis {
	res: StructureResult;
	geoms: MemberGeom[];
	isHorizBeam: boolean;
	md?: MomentDistResult;
	nodeMoments: Record<string, number>;
	mMax: ExtremumPt;
	vMax: ExtremumPt;
	dMax: ExtremumPt;
	memberEndM: { start: number; end: number }[]; // internal sagging-positive M at s=0 and s=L
}

// ─── Parsing ───

function optBool(raw: Raw, key: string, def: boolean): boolean {
	const v = raw[key];
	if (v === undefined || v === null) return def;
	if (typeof v !== "boolean") throw new SpecError(`"${key}" must be true or false.`);
	return v;
}

function gpaToConsistent(eGpa: number, forceUnit: string, unit: string): number {
	const mPerUnit = toMm(unit) / 1000;
	return eGpa * (1e9 / toN(forceUnit)) * mPerUnit * mPerUnit;
}

export function parseFrame(raw: Raw): FrameSpec {
	const unit = str(raw, "unit", "m");
	toMm(unit);
	const forceUnit = str(raw, "force_unit", "kN");
	toN(forceUnit);

	const E = optNum(raw, "E", { min: 0, open: true });
	const I = optNum(raw, "I", { min: 0, open: true });
	const EI = optNum(raw, "EI", { min: 0, open: true });
	const A = optNum(raw, "A", { min: 0, open: true });
	if (EI !== undefined && (E !== undefined || I !== undefined)) {
		throw new SpecError(`Give either "EI" or "E" and "I", not both.`);
	}

	if (!isObj(raw.nodes)) {
		throw new SpecError(`"nodes" must be an object of [x, y] coordinates like {"A":[0,0],"B":[6,0]}.`);
	}
	const nodeEntries = Object.entries(raw.nodes);
	if (nodeEntries.length < 2) {
		throw new SpecError(`"nodes" must define at least 2 nodes.`);
	}
	if (nodeEntries.length > MAX_NODES) {
		throw new SpecError(`"nodes" has ${nodeEntries.length} entries; at most ${MAX_NODES} are supported.`);
	}
	const nodes: Record<string, [number, number]> = {};
	for (const [id, coord] of nodeEntries) {
		if (!NODE_NAME_RE.test(id)) {
			throw new SpecError(`Node name "${id}" in "nodes" must be a short label like "A" or "N1".`);
		}
		if (!Array.isArray(coord) || coord.length !== 2) {
			throw new SpecError(`Node "${id}" in "nodes" must be a pair of numbers [x, y].`);
		}
		const x = typeof coord[0] === "string" && coord[0].trim() !== "" ? Number(coord[0]) : coord[0];
		const y = typeof coord[1] === "string" && coord[1].trim() !== "" ? Number(coord[1]) : coord[1];
		if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
			throw new SpecError(`Node "${id}" in "nodes" must have two finite numbers [x, y].`);
		}
		nodes[id] = [x, y];
	}

	if (!isObj(raw.supports)) {
		throw new SpecError(`"supports" must be an object mapping node names to "fixed", "pin", or "roller".`);
	}
	const supportEntries = Object.entries(raw.supports);
	if (supportEntries.length === 0) {
		throw new SpecError(`"supports" must define at least one support.`);
	}
	const supports: Record<string, SupportType> = {};
	for (const [nid, kind] of supportEntries) {
		if (!(nid in nodes)) {
			throw new SpecError(`Support in "supports" references unknown node "${nid}".`);
		}
		if (kind !== "fixed" && kind !== "pin" && kind !== "roller") {
			throw new SpecError(`Support at "${nid}" in "supports" must be "fixed", "pin", or "roller".`);
		}
		supports[nid] = kind;
	}

	const hinges: string[] = [];
	const hingeSet = new Set<string>();
	if (raw.hinges !== undefined && raw.hinges !== null) {
		if (!Array.isArray(raw.hinges)) {
			throw new SpecError(`"hinges" must be a list of node names like ["B"].`);
		}
		if (raw.hinges.length > MAX_NODES) {
			throw new SpecError(`"hinges" has too many entries.`);
		}
		for (const h of raw.hinges) {
			if (typeof h !== "string" || !(h in nodes)) {
				throw new SpecError(`"hinges" references unknown node "${String(h)}".`);
			}
			if (!hingeSet.has(h)) {
				hingeSet.add(h);
				hinges.push(h);
			}
		}
	}

	const rawMembers = list(raw, "members", MAX_MEMBERS);
	if (rawMembers.length === 0) {
		throw new SpecError(`"members" must contain at least one member like {"from":"A","to":"B"}.`);
	}
	const members: FrameMemberSpec[] = [];
	const memberById = new Map<string, { len: number; spec: FrameMemberSpec }>();
	const connectedNodes = new Set<string>();
	let anyMemberPhysicalEI = false;

	for (let i = 0; i < rawMembers.length; i++) {
		const m = rawMembers[i]!;
		const from = str(m, "from");
		const to = str(m, "to");
		if (!(from in nodes)) {
			throw new SpecError(`Member ${i} in "members" references unknown node "${from}".`);
		}
		if (!(to in nodes)) {
			throw new SpecError(`Member ${i} in "members" references unknown node "${to}".`);
		}
		const id = str(m, "id", `${from}${to}`).trim();
		if (!id) throw new SpecError(`Member ${i} in "members" needs a non-empty "id".`);
		if (memberById.has(id)) {
			throw new SpecError(`Duplicate member id "${id}" in "members".`);
		}
		const p1 = nodes[from]!;
		const p2 = nodes[to]!;
		const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
		if (!(len > MIN_MEMBER_LEN)) {
			throw new SpecError(`Member "${id}" in "members" has zero length between "${from}" and "${to}".`);
		}
		const mE = optNum(m, "E", { min: 0, open: true });
		const mI = optNum(m, "I", { min: 0, open: true });
		const mEI = optNum(m, "EI", { min: 0, open: true });
		const mA = optNum(m, "A", { min: 0, open: true });
		if (mEI !== undefined && (mE !== undefined || mI !== undefined)) {
			throw new SpecError(`Member "${id}" must specify either "EI" or "E" and "I", not both.`);
		}
		if (mE !== undefined || mEI !== undefined) anyMemberPhysicalEI = true;
		const hingeStart = optBool(m, "hingeStart", false) || hingeSet.has(from);
		const hingeEnd = optBool(m, "hingeEnd", false) || hingeSet.has(to);

		const spec: FrameMemberSpec = {
			id,
			from,
			to,
			...(mE !== undefined ? { E: mE } : {}),
			...(mI !== undefined ? { I: mI } : {}),
			...(mEI !== undefined ? { EI: mEI } : {}),
			...(mA !== undefined ? { A: mA } : {}),
			hingeStart,
			hingeEnd,
		};
		members.push(spec);
		memberById.set(id, { len, spec });
		connectedNodes.add(from);
		connectedNodes.add(to);
	}

	for (const nid of Object.keys(nodes)) {
		if (!connectedNodes.has(nid)) {
			throw new SpecError(`Node "${nid}" in "nodes" is not connected to any member.`);
		}
	}

	const rawLoads = list(raw, "loads", MAX_LOADS);
	const loads: FrameLoad[] = [];
	const counts = { P: 0, w: 0, M: 0, F: 0 };
	for (let i = 0; i < rawLoads.length; i++) {
		const l = rawLoads[i]!;
		const hasNode = l.node !== undefined && l.node !== null;
		const hasMember = l.member !== undefined && l.member !== null;
		if (hasNode && hasMember) {
			throw new SpecError(`Load ${i} in "loads" must specify either "node" or "member", not both.`);
		}
		if (!hasNode && !hasMember) {
			throw new SpecError(`Load ${i} in "loads" must specify either "node" or "member".`);
		}
		if (hasNode) {
			const node = str(l, "node");
			if (!(node in nodes)) {
				throw new SpecError(`Load ${i} in "loads" references unknown node "${node}".`);
			}
			const Fx = optNum(l, "Fx");
			const Fy = optNum(l, "Fy");
			const M = optNum(l, "M");
			if (Fx === undefined && Fy === undefined && M === undefined) {
				throw new SpecError(`Nodal load at "${node}" in "loads" must specify "Fx", "Fy", or "M".`);
			}
			const label = str(l, "label", counts.F === 0 ? "F" : `F${counts.F + 1}`);
			counts.F++;
			loads.push({ kind: "node", node, Fx: Fx ?? 0, Fy: Fy ?? 0, M: M ?? 0, label });
		} else {
			const member = str(l, "member");
			const entry = memberById.get(member);
			if (!entry) {
				throw new SpecError(`Load ${i} in "loads" references unknown member "${member}".`);
			}
			const type = oneOf(l, "type", ["udl", "point", "moment"] as const);
			if (type === "udl") {
				const w = num(l, "w");
				const label = str(l, "label", counts.w === 0 ? "w" : `w${counts.w + 1}`);
				counts.w++;
				loads.push({ kind: "udl", member, w, label });
			} else if (type === "point") {
				const at = num(l, "at");
				if (at < -POS_TOL || at > entry.len + POS_TOL) {
					throw new SpecError(`Point load "at" = ${at} on "${member}" must be between 0 and ${sig(entry.len)}.`);
				}
				const val = optNum(l, "value");
				const pAlt = optNum(l, "P");
				if (val === undefined && pAlt === undefined) {
					throw new SpecError(`Point load on "${member}" in "loads" needs "value" (or "P").`);
				}
				const label = str(l, "label", counts.P === 0 ? "P" : `P${counts.P + 1}`);
				counts.P++;
				loads.push({ kind: "point", member, at: Math.min(entry.len, Math.max(0, at)), value: val ?? pAlt!, label });
			} else {
				const at = num(l, "at");
				if (at < -POS_TOL || at > entry.len + POS_TOL) {
					throw new SpecError(`Moment load "at" = ${at} on "${member}" must be between 0 and ${sig(entry.len)}.`);
				}
				const val = optNum(l, "value");
				const mAlt = optNum(l, "M");
				if (val === undefined && mAlt === undefined) {
					throw new SpecError(`Moment load on "${member}" in "loads" needs "value" (or "M").`);
				}
				const label = str(l, "label", counts.M === 0 ? "M" : `M${counts.M + 1}`);
				counts.M++;
				loads.push({ kind: "moment", member, at: Math.min(entry.len, Math.max(0, at)), value: val ?? mAlt!, label });
			}
		}
	}

	// Stiffness must be unambiguous: a missing or half-given value would silently become 1.
	const physical = EI !== undefined || E !== undefined || anyMemberPhysicalEI;
	for (const m of members) {
		if (m.EI !== undefined) continue;
		if (EI !== undefined) {
			if ((m.E === undefined) !== (m.I === undefined)) {
				throw new SpecError(`Member "${m.id}" gives only "E" or "I" but the frame gives "EI". Give the member its own "EI" (twice the frame's for "2I").`);
			}
		} else if ((m.E ?? E) !== undefined) {
			if ((m.I ?? I) === undefined) throw new SpecError(`Member "${m.id}" has "E" but no "I". Give "I" in unit^4, or "EI".`);
		} else if (physical) {
			throw new SpecError(`Member "${m.id}" has no "EI" or "E" while other members do. Give every member its stiffness, or use "I" ratios only.`);
		}
	}

	const method = oneOf(raw, "method", ["stiffness", "moment_distribution", "slope_deflection"] as const, "stiffness");
	const bmdSide = oneOf(raw, "bmd_side", ["tension", "compression"] as const, "tension");
	const sfd = optBool(raw, "sfd", false);
	const deflected = optBool(raw, "deflected", true);
	const diagrams = optBool(raw, "diagrams", true);
	const hasPhysicalEI = E !== undefined || EI !== undefined || anyMemberPhysicalEI;

	return {
		kind: "frame",
		unit,
		forceUnit,
		...(E !== undefined ? { E } : {}),
		...(I !== undefined ? { I } : {}),
		...(EI !== undefined ? { EI } : {}),
		...(A !== undefined ? { A } : {}),
		hasPhysicalEI,
		nodes,
		members,
		supports,
		hinges,
		loads,
		method,
		bmdSide,
		sfd,
		deflected,
		diagrams,
	};
}

// ─── Solver helpers ───

function buildGeoms(s: FrameSpec): MemberGeom[] {
	return s.members.map((m) => {
		const p1 = s.nodes[m.from]!;
		const p2 = s.nodes[m.to]!;
		const dx = p2[0] - p1[0];
		const dy = p2[1] - p1[1];
		const L = Math.hypot(dx, dy);
		const useEI = m.EI ?? (m.E === undefined && m.I === undefined ? s.EI : undefined);
		let E: number;
		let I: number;
		let EI: number;
		let A: number;
		if (useEI !== undefined) {
			E = 1;
			I = useEI;
			EI = useEI;
			A = m.A ?? s.A ?? DEFAULT_AXIAL_RATIO * useEI;
		} else {
			const eGpa = m.E ?? s.E;
			E = eGpa !== undefined ? gpaToConsistent(eGpa, s.forceUnit, s.unit) : 1;
			I = m.I ?? s.I ?? 1;
			EI = E * I;
			A = m.A ?? s.A ?? DEFAULT_AXIAL_RATIO * I;
		}
		return { spec: m, x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], L, cos: dx / L, sin: dy / L, E, I, A, EI };
	});
}

function isHorizontalBeam(s: FrameSpec): boolean {
	const coords = Object.values(s.nodes);
	const xs = coords.map((c) => c[0]);
	const ys = coords.map((c) => c[1]);
	const spanX = Math.max(...xs) - Math.min(...xs);
	const spanY = Math.max(...ys) - Math.min(...ys);
	return spanX > MIN_MEMBER_LEN && spanY <= COLLINEAR_TOL * spanX;
}

function runStiffness(s: FrameSpec, geoms: MemberGeom[]): StructureResult {
	const memberInputs: MemberInput[] = geoms.map((g) => ({
		id: g.spec.id,
		from: g.spec.from,
		to: g.spec.to,
		E: g.E,
		A: g.A,
		I: g.I,
		hingeStart: g.spec.hingeStart,
		hingeEnd: g.spec.hingeEnd,
	}));
	const nodeLoads: NodeLoadInput[] = [];
	const memberLoads: MemberLoadInput[] = [];
	for (const l of s.loads) {
		if (l.kind === "node") {
			nodeLoads.push({ node: l.node, Fx: l.Fx, Fy: l.Fy, M: l.M });
		} else if (l.kind === "udl") {
			memberLoads.push({ member: l.member, type: "udl", w: l.w });
		} else if (l.kind === "point") {
			memberLoads.push({ member: l.member, type: "point", at: l.at, P: l.value });
		} else {
			memberLoads.push({ member: l.member, type: "moment", at: l.at, M: l.value });
		}
	}
	return solveStructure({
		nodes: s.nodes,
		members: memberInputs,
		supports: s.supports,
		nodeLoads,
		memberLoads,
	});
}

/**
 * Hardy Cross moment distribution for continuous beams and non-sway frames.
 * Sign convention: end moment M_ij is the moment exerted BY joint i ON member ij, CCW positive.
 */
function runMomentDistribution(s: FrameSpec, geoms: MemberGeom[], stiffRes: StructureResult): MomentDistResult {
	const nM = geoms.length;
	const nodeDegree = new Map<string, number>();
	for (const nid of Object.keys(s.nodes)) nodeDegree.set(nid, 0);
	for (const g of geoms) {
		nodeDegree.set(g.spec.from, (nodeDegree.get(g.spec.from) ?? 0) + 1);
		nodeDegree.set(g.spec.to, (nodeDegree.get(g.spec.to) ?? 0) + 1);
	}

	const nodalFx = new Map<string, number>();
	const nodalFy = new Map<string, number>();
	const nodalM = new Map<string, number>();
	for (const nid of Object.keys(s.nodes)) {
		nodalFx.set(nid, 0);
		nodalFy.set(nid, 0);
		nodalM.set(nid, 0);
	}
	for (const l of s.loads) {
		if (l.kind === "node") {
			nodalFx.set(l.node, (nodalFx.get(l.node) ?? 0) + l.Fx);
			nodalFy.set(l.node, (nodalFy.get(l.node) ?? 0) + l.Fy);
			nodalM.set(l.node, (nodalM.get(l.node) ?? 0) + l.M);
		}
	}

	const femStart = new Array<number>(nM).fill(0);
	const femEnd = new Array<number>(nM).fill(0);
	const kStart = new Array<number>(nM).fill(0);
	const kEnd = new Array<number>(nM).fill(0);
	const cofToEnd = new Array<number>(nM).fill(0);
	const cofToStart = new Array<number>(nM).fill(0);

	for (let mi = 0; mi < nM; mi++) {
		const g = geoms[mi]!;
		const L = g.L;
		const L2 = L * L;
		const freeStart = (nodeDegree.get(g.spec.from) ?? 0) === 1 && !(g.spec.from in s.supports);
		const freeEnd = (nodeDegree.get(g.spec.to) ?? 0) === 1 && !(g.spec.to in s.supports);

		if (freeEnd && !freeStart) {
			// Statically determinate cantilever overhang free at `to`.
			let mDet = 0;
			for (const l of s.loads) {
				if (l.kind === "udl" && l.member === g.spec.id) {
					const qy = -l.w * g.cos;
					mDet -= (qy * L2) / 2;
				} else if (l.kind === "point" && l.member === g.spec.id) {
					const py = -l.value * g.cos;
					mDet -= py * l.at;
				} else if (l.kind === "moment" && l.member === g.spec.id) {
					mDet -= l.value;
				}
			}
			const fxTip = nodalFx.get(g.spec.to) ?? 0;
			const fyTip = nodalFy.get(g.spec.to) ?? 0;
			const mTip = nodalM.get(g.spec.to) ?? 0;
			const pyTip = -g.sin * fxTip + g.cos * fyTip;
			mDet -= pyTip * L + mTip;
			femStart[mi] = mDet;
			femEnd[mi] = 0;
			continue;
		}
		if (freeStart && !freeEnd) {
			let mDet = 0;
			for (const l of s.loads) {
				if (l.kind === "udl" && l.member === g.spec.id) {
					const qy = -l.w * g.cos;
					mDet += (qy * L2) / 2;
				} else if (l.kind === "point" && l.member === g.spec.id) {
					const py = -l.value * g.cos;
					mDet += py * (L - l.at);
				} else if (l.kind === "moment" && l.member === g.spec.id) {
					mDet -= l.value;
				}
			}
			const fxTip = nodalFx.get(g.spec.from) ?? 0;
			const fyTip = nodalFy.get(g.spec.from) ?? 0;
			const mTip = nodalM.get(g.spec.from) ?? 0;
			const pyTip = -g.sin * fxTip + g.cos * fyTip;
			mDet += pyTip * L - mTip;
			femStart[mi] = 0;
			femEnd[mi] = mDet;
			continue;
		}

		let m1 = 0;
		let m2 = 0;
		for (const l of s.loads) {
			if (l.kind === "udl" && l.member === g.spec.id) {
				const qy = -l.w * g.cos;
				m1 += (-qy * L2) / 12;
				m2 += (qy * L2) / 12;
			} else if (l.kind === "point" && l.member === g.spec.id) {
				const a = l.at;
				const b = L - a;
				const py = -l.value * g.cos;
				m1 += (-py * a * b * b) / L2;
				m2 += (py * a * a * b) / L2;
			} else if (l.kind === "moment" && l.member === g.spec.id) {
				const a = l.at;
				const b = L - a;
				m1 += (l.value * b * (2 * a - b)) / L2;
				m2 += (l.value * a * (2 * b - a)) / L2;
			}
		}

		if (g.spec.hingeStart && g.spec.hingeEnd) {
			femStart[mi] = 0;
			femEnd[mi] = 0;
		} else if (g.spec.hingeEnd) {
			femStart[mi] = m1 - 0.5 * m2;
			femEnd[mi] = 0;
			kStart[mi] = (3 * g.EI) / L;
		} else if (g.spec.hingeStart) {
			femStart[mi] = 0;
			femEnd[mi] = m2 - 0.5 * m1;
			kEnd[mi] = (3 * g.EI) / L;
		} else {
			femStart[mi] = m1;
			femEnd[mi] = m2;
			kStart[mi] = (4 * g.EI) / L;
			kEnd[mi] = (4 * g.EI) / L;
			cofToEnd[mi] = 0.5;
			cofToStart[mi] = 0.5;
		}
	}

	// Distribution factors at each joint
	type EndRef = { mi: number; end: "start" | "end" };
	const endsAtNode = new Map<string, EndRef[]>();
	for (const nid of Object.keys(s.nodes)) endsAtNode.set(nid, []);
	for (let mi = 0; mi < nM; mi++) {
		const g = geoms[mi]!;
		endsAtNode.get(g.spec.from)!.push({ mi, end: "start" });
		endsAtNode.get(g.spec.to)!.push({ mi, end: "end" });
	}

	const dfStart = new Array<number>(nM).fill(0);
	const dfEnd = new Array<number>(nM).fill(0);
	for (const [nid, ends] of endsAtNode) {
		if (s.supports[nid] === "fixed") continue;
		let sumK = 0;
		for (const e of ends) sumK += e.end === "start" ? kStart[e.mi]! : kEnd[e.mi]!;
		if (sumK <= 0) continue;
		for (const e of ends) {
			const k = e.end === "start" ? kStart[e.mi]! : kEnd[e.mi]!;
			if (e.end === "start") dfStart[e.mi] = k / sumK;
			else dfEnd[e.mi] = k / sumK;
		}
	}

	const totalStart = [...femStart];
	const totalEnd = [...femEnd];
	let pendStart = [...femStart];
	let pendEnd = [...femEnd];

	let refMoment = 0;
	for (let mi = 0; mi < nM; mi++) {
		refMoment = Math.max(refMoment, Math.abs(femStart[mi]!), Math.abs(femEnd[mi]!));
	}
	for (const m of nodalM.values()) refMoment = Math.max(refMoment, Math.abs(m));
	if (refMoment < ZERO_TOL) refMoment = 1;

	let cycles = 0;
	for (let c = 1; c <= MD_MAX_CYCLES; c++) {
		cycles = c;
		const distStart = new Array<number>(nM).fill(0);
		const distEnd = new Array<number>(nM).fill(0);
		let maxDist = 0;

		for (const [nid, ends] of endsAtNode) {
			if (s.supports[nid] === "fixed") continue;
			let unbal = c === 1 ? -(nodalM.get(nid) ?? 0) : 0;
			for (const e of ends) unbal += e.end === "start" ? pendStart[e.mi]! : pendEnd[e.mi]!;
			for (const e of ends) {
				const df = e.end === "start" ? dfStart[e.mi]! : dfEnd[e.mi]!;
				const d = -df * unbal;
				if (e.end === "start") {
					distStart[e.mi] = d;
					totalStart[e.mi] = totalStart[e.mi]! + d;
				} else {
					distEnd[e.mi] = d;
					totalEnd[e.mi] = totalEnd[e.mi]! + d;
				}
				if (Math.abs(d) > maxDist) maxDist = Math.abs(d);
			}
		}

		if (maxDist <= MD_CONVERGENCE_TOL * refMoment || c === MD_MAX_CYCLES) break;

		const nextStart = new Array<number>(nM).fill(0);
		const nextEnd = new Array<number>(nM).fill(0);
		for (let mi = 0; mi < nM; mi++) {
			const coS = cofToStart[mi]! * distEnd[mi]!;
			const coE = cofToEnd[mi]! * distStart[mi]!;
			nextStart[mi] = coS;
			nextEnd[mi] = coE;
			totalStart[mi] = totalStart[mi]! + coS;
			totalEnd[mi] = totalEnd[mi]! + coE;
		}
		pendStart = nextStart;
		pendEnd = nextEnd;
	}

	// Verify agreement with direct stiffness (detects sway frames where non-sway Hardy Cross does not apply).
	let stiffRef = 0;
	let maxDiff = 0;
	for (let mi = 0; mi < nM; mi++) {
		const g = geoms[mi]!;
		const mAtZeroExtra = s.loads
			.filter((l) => l.kind === "moment" && l.member === g.spec.id && l.at <= POS_TOL)
			.reduce((acc, l) => acc + (l.kind === "moment" ? l.value : 0), 0);
		const mdM0 = -totalStart[mi]! - mAtZeroExtra;
		const mdML = totalEnd[mi]!;
		const stM0 = stiffRes.at(g.spec.id, 0).M;
		const stML = stiffRes.at(g.spec.id, g.L).M;
		stiffRef = Math.max(stiffRef, Math.abs(stM0), Math.abs(stML));
		maxDiff = Math.max(maxDiff, Math.abs(mdM0 - stM0), Math.abs(mdML - stML));
	}
	if (stiffRef > ZERO_TOL && maxDiff > MD_AGREEMENT_TOL * stiffRef) {
		throw new SpecError(`"method":"moment_distribution" applies to beams and non-sway frames; this frame sways — use "method":"stiffness".`);
	}

	return {
		dfStart,
		dfEnd,
		femStart,
		femEnd,
		endMStart: totalStart,
		endMEnd: totalEnd,
		cycles,
	};
}

function memberBreakpoints(s: FrameSpec, g: MemberGeom): number[] {
	const pts = new Set<number>([0, g.L]);
	for (const l of s.loads) {
		if ((l.kind === "point" || l.kind === "moment") && l.member === g.spec.id) {
			pts.add(l.at);
		}
	}
	return [...pts].sort((a, b) => a - b);
}

function netLocalQy(s: FrameSpec, g: MemberGeom): number {
	let qy = 0;
	for (const l of s.loads) {
		if (l.kind === "udl" && l.member === g.spec.id) qy += -l.w * g.cos;
	}
	return qy;
}

/** Global displacement (dx, dy) and magnitude at local position s along member g. */
function dispAt(res: StructureResult, g: MemberGeom, s: number): { dx: number; dy: number; mag: number } {
	const d1 = res.disp[g.spec.from]!;
	const d2 = res.disp[g.spec.to]!;
	const u1 = g.cos * d1.ux + g.sin * d1.uy;
	const u2 = g.cos * d2.ux + g.sin * d2.uy;
	const xi = s / g.L;
	const u = u1 * (1 - xi) + u2 * xi;
	const v = res.at(g.spec.id, s).v;
	const dx = g.cos * u - g.sin * v;
	const dy = g.sin * u + g.cos * v;
	return { dx, dy, mag: Math.hypot(u, v) };
}

function refineMaxDisp(res: StructureResult, g: MemberGeom, a: number, b: number): { s: number; mag: number } {
	let lo = a;
	let hi = b;
	let c = hi - GOLDEN_PHI * (hi - lo);
	let d = lo + GOLDEN_PHI * (hi - lo);
	let fc = dispAt(res, g, c).mag;
	let fd = dispAt(res, g, d).mag;
	for (let i = 0; i < GOLDEN_ITERS; i++) {
		if (fc >= fd) {
			hi = d;
			d = c;
			fd = fc;
			c = hi - GOLDEN_PHI * (hi - lo);
			fc = dispAt(res, g, c).mag;
		} else {
			lo = c;
			c = d;
			fc = fd;
			d = lo + GOLDEN_PHI * (hi - lo);
			fd = dispAt(res, g, d).mag;
		}
	}
	const mid = (lo + hi) / 2;
	const fMid = dispAt(res, g, mid).mag;
	const fa = dispAt(res, g, a).mag;
	const fb = dispAt(res, g, b).mag;
	if (fa >= fMid && fa >= fb) return { s: a, mag: fa };
	if (fb >= fMid && fb >= fa) return { s: b, mag: fb };
	return { s: mid, mag: fMid };
}

function analyzeFrame(s: FrameSpec): FrameAnalysis {
	const geoms = buildGeoms(s);
	const res = runStiffness(s, geoms);
	const isHorizBeam = isHorizontalBeam(s);
	const md = s.method === "moment_distribution" ? runMomentDistribution(s, geoms, res) : undefined;

	const memberEndM: { start: number; end: number }[] = [];
	const nodeMoments: Record<string, number> = {};
	for (const nid of Object.keys(s.nodes)) nodeMoments[nid] = 0;

	let mMax: ExtremumPt = { value: 0, memberId: geoms[0]!.spec.id, s: 0, gx: geoms[0]!.x1, gy: geoms[0]!.y1 };
	let vMax: ExtremumPt = { value: 0, memberId: geoms[0]!.spec.id, s: 0, gx: geoms[0]!.x1, gy: geoms[0]!.y1 };
	let dMax: ExtremumPt = { value: 0, memberId: geoms[0]!.spec.id, s: 0, gx: geoms[0]!.x1, gy: geoms[0]!.y1 };

	const considerM = (g: MemberGeom, pos: number, val: number) => {
		if (Math.abs(val) > Math.abs(mMax.value) + ZERO_TOL) {
			mMax = { value: val, memberId: g.spec.id, s: pos, gx: g.x1 + g.cos * pos, gy: g.y1 + g.sin * pos };
		}
	};
	const considerV = (g: MemberGeom, pos: number, val: number) => {
		if (Math.abs(val) > Math.abs(vMax.value) + ZERO_TOL) {
			vMax = { value: Math.abs(val), memberId: g.spec.id, s: pos, gx: g.x1 + g.cos * pos, gy: g.y1 + g.sin * pos };
		}
	};
	const considerD = (g: MemberGeom, pos: number, mag: number) => {
		if (mag > dMax.value + 1e-15) {
			dMax = { value: mag, memberId: g.spec.id, s: pos, gx: g.x1 + g.cos * pos, gy: g.y1 + g.sin * pos };
		}
	};

	for (let mi = 0; mi < geoms.length; mi++) {
		const g = geoms[mi]!;
		const mStart = md ? -md.endMStart[mi]! : res.at(g.spec.id, 0).M;
		const mEnd = md ? md.endMEnd[mi]! : res.at(g.spec.id, g.L).M;
		memberEndM.push({ start: mStart, end: mEnd });

		if (Math.abs(mStart) > Math.abs(nodeMoments[g.spec.from]!)) nodeMoments[g.spec.from] = mStart;
		if (Math.abs(mEnd) > Math.abs(nodeMoments[g.spec.to]!)) nodeMoments[g.spec.to] = mEnd;

		const bp = memberBreakpoints(s, g);
		const qy = netLocalQy(s, g);
		const eps = g.L * 1e-9;

		for (let i = 0; i < bp.length; i++) {
			const pos = bp[i]!;
			const left = res.at(g.spec.id, pos);
			considerM(g, pos, left.M);
			considerV(g, pos, left.V);
			if (pos < g.L - eps) {
				const right = res.at(g.spec.id, Math.min(g.L, pos + eps));
				considerM(g, pos, right.M);
				considerV(g, pos, right.V);
				const next = bp[i + 1];
				if (next !== undefined && Math.abs(qy) > ZERO_TOL) {
					const sZero = pos - right.V / qy;
					if (sZero > pos && sZero < next) {
						const peak = res.at(g.spec.id, sZero);
						considerM(g, sZero, peak.M);
					}
				}
			}
		}

		// Deflection maximum: sample then refine with golden-section search inside containing sub-interval
		for (let i = 0; i < bp.length - 1; i++) {
			const a = bp[i]!;
			const b = bp[i + 1]!;
			const subN = Math.max(8, Math.round((DEFLECTION_SAMPLES * (b - a)) / g.L));
			let bestK = 0;
			let bestMag = -1;
			for (let k = 0; k <= subN; k++) {
				const pos = a + ((b - a) * k) / subN;
				const mag = dispAt(res, g, pos).mag;
				if (mag > bestMag) {
					bestMag = mag;
					bestK = k;
				}
			}
			const lo = a + ((b - a) * Math.max(0, bestK - 1)) / subN;
			const hi = a + ((b - a) * Math.min(subN, bestK + 1)) / subN;
			const ref = refineMaxDisp(res, g, lo, hi);
			considerD(g, ref.s, ref.mag);
		}
	}

	return { res, geoms, isHorizBeam, md, nodeMoments, mMax, vMax, dMax, memberEndM };
}

function cleanZero(v: number): number {
	return Math.abs(v) < 1e-12 ? 0 : v;
}

export function solveFrame(s: FrameSpec): Solution {
	const a = analyzeFrame(s);
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;
	const values: Record<string, number> = {};

	// Reactions per supported node
	const reactionParts: string[] = [];
	const supportNodes = Object.keys(s.supports);
	for (const nid of supportNodes) {
		const sup = s.supports[nid]!;
		const r = a.res.reactions[nid]!;
		const rx = cleanZero(r.Fx);
		const ry = cleanZero(r.Fy);
		const rm = cleanZero(r.M);
		if (sup === "fixed" || sup === "pin") values[`${nid}x`] = rx;
		values[`${nid}y`] = ry;
		if (sup === "fixed") values[`M${nid}`] = rm;

		const comps: string[] = [];
		if ((sup === "fixed" || sup === "pin") && Math.abs(rx) > ZERO_TOL) comps.push(`${nid}x = ${sig(rx)}`);
		comps.push(`${nid}y = ${sig(ry)}`);
		if (sup === "fixed" && Math.abs(rm) > ZERO_TOL) comps.push(`M${nid} = ${sig(rm)} ${mu}`);
		reactionParts.push(comps.join(", "));
	}

	// Nodal internal bending moments (sagging positive)
	for (const [nid, mVal] of Object.entries(a.nodeMoments)) {
		values[`M_${nid}`] = cleanZero(mVal);
	}

	// Extrema & indeterminacy
	values.Mmax = cleanZero(a.mMax.value);
	values.Mmax_x = cleanZero(a.isHorizBeam ? a.mMax.gx : a.mMax.s);
	values.Vmax = cleanZero(a.vMax.value);
	values.dmax = cleanZero(a.dMax.value);
	values.dmax_at = cleanZero(a.isHorizBeam ? a.dMax.gx : a.dMax.s);
	values.DI = a.res.indeterminacy;

	// Nodal rotations (CCW positive) for non-hinged nodes
	const hingeSet = new Set(s.hinges);
	for (const nid of Object.keys(s.nodes)) {
		if (!hingeSet.has(nid)) {
			values[`theta_${nid}`] = cleanZero(a.res.disp[nid]!.rz);
		}
	}

	// Build at most 6 concise check lines stating the sign convention
	const lines: string[] = [];
	const diLabel = a.res.indeterminacy === 0 ? "determinate (DI = 0)" : `indeterminate (DI = ${a.res.indeterminacy})`;

	if (s.method === "moment_distribution" && a.md) {
		const md = a.md;
		lines.push(`Reactions (${fu}, +x right, +y up, M CCW +): ${reactionParts.join("; ")} — ${diLabel}`);
		const dfList: string[] = [];
		const femList: string[] = [];
		const endList: string[] = [];
		for (let mi = 0; mi < a.geoms.length; mi++) {
			const m = a.geoms[mi]!.spec;
			const k1 = `${m.from}${m.to}`;
			const k2 = `${m.to}${m.from}`;
			dfList.push(`${k1} ${sig(md.dfStart[mi]!)}`, `${k2} ${sig(md.dfEnd[mi]!)}`);
			femList.push(`${k1} ${sig(md.femStart[mi]!)}`, `${k2} ${sig(md.femEnd[mi]!)}`);
			endList.push(`${k1} ${sig(md.endMStart[mi]!)}`, `${k2} ${sig(md.endMEnd[mi]!)}`);
		}
		lines.push(`Moment distribution factors (DF): ${dfList.slice(0, 8).join(", ")}`);
		lines.push(`Fixed-end moments (FEM, CCW + ${mu}): ${femList.slice(0, 8).join(", ")}`);
		lines.push(`Balanced after ${md.cycles} cycle${md.cycles === 1 ? "" : "s"} (COF = 0.5): ${endList.slice(0, 8).join(", ")} ${mu}`);
		const atWhere = a.isHorizBeam ? `x = ${sig(a.mMax.gx)} ${s.unit}` : `${a.mMax.memberId} s = ${sig(a.mMax.s)} ${s.unit}`;
		lines.push(`BMD (sagging +): Mmax = ${sig(values.Mmax)} ${mu} at ${atWhere}, Vmax = ${sig(values.Vmax)} ${fu}`);
	} else if (s.method === "slope_deflection") {
		lines.push(`Reactions (${fu}, +x right, +y up, M CCW +): ${reactionParts.join("; ")} — ${diLabel}`);
		lines.push(`Slope-deflection (CCW +): M_ij = FEM_ij + (2EI/L)(2θ_i + θ_j − 3ψ_ij)`);
		const rotUnit = s.hasPhysicalEI ? " rad" : "/EI";
		const rotParts = Object.keys(s.nodes)
			.filter((nid) => !hingeSet.has(nid))
			.slice(0, 6)
			.map((nid) => `θ_${nid} = ${sig(a.res.disp[nid]!.rz)}${rotUnit}`);
		lines.push(`Rotations (CCW +): ${rotParts.join(", ")}`);
		const endParts = a.geoms.slice(0, 4).map((g, i) => `M_${g.spec.from}${g.spec.to} = ${sig(-a.memberEndM[i]!.start)}, M_${g.spec.to}${g.spec.from} = ${sig(a.memberEndM[i]!.end)}`);
		lines.push(`End moments (CCW + ${mu}): ${endParts.join("; ")}`);
		const atWhere = a.isHorizBeam ? `x = ${sig(a.mMax.gx)} ${s.unit}` : `${a.mMax.memberId} s = ${sig(a.mMax.s)} ${s.unit}`;
		lines.push(`BMD (sagging +): Mmax = ${sig(values.Mmax)} ${mu} at ${atWhere}, Vmax = ${sig(values.Vmax)} ${fu}`);
	} else {
		lines.push(`Reactions (${fu}, +x right, +y up, M CCW +): ${reactionParts.join("; ")} — ${diLabel}`);
		const mNodeParts = Object.entries(a.nodeMoments)
			.filter(([, v]) => Math.abs(v) > ZERO_TOL)
			.slice(0, 6)
			.map(([nid, v]) => `M_${nid} = ${sig(v)}`);
		if (mNodeParts.length) {
			lines.push(`Joint moments (sagging + ${mu}): ${mNodeParts.join(", ")}`);
		}
		const atWhere = a.isHorizBeam ? `x = ${sig(a.mMax.gx)} ${s.unit}` : `${a.mMax.memberId} s = ${sig(a.mMax.s)} ${s.unit}`;
		lines.push(`max |M| = ${sig(Math.abs(values.Mmax))} ${mu} (Mmax = ${sig(values.Mmax)}) at ${atWhere}, Vmax = ${sig(values.Vmax)} ${fu}`);
		const dWhere = a.isHorizBeam ? `x = ${sig(a.dMax.gx)} ${s.unit}` : `${a.dMax.memberId} s = ${sig(a.dMax.s)} ${s.unit}`;
		if (s.hasPhysicalEI) {
			lines.push(`Max deflection dmax = ${sig(values.dmax)} ${s.unit} at ${dWhere} (direct stiffness)`);
		} else {
			lines.push(`Relative deflection dmax = ${sig(values.dmax)}/EI at ${dWhere} (EI = 1, direct stiffness)`);
		}
	}

	return { values, lines: lines.slice(0, 6), warnings: [] };
}

// ─── Collision-aware label placement ───

type Pt = [number, number];
type Seg = [number, number, number, number];
interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

const TEXT_CHAR_W = 0.64; // matches Scene's conservative bound (> layout test's 0.56)

function textBox(x: number, y: number, strVal: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = strVal.length * size * TEXT_CHAR_W;
	const h = size * 1.25;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - 2, y0: y - h / 2 - 2, x1: left + w + 2, y1: y + h / 2 + 2 };
}

const boxesOverlap = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function boxHitsSeg(b: Box, [x1, y1, x2, y2]: Seg): boolean {
	const steps = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 4));
	for (let i = 0; i <= steps; i++) {
		const x = x1 + ((x2 - x1) * i) / steps;
		const y = y1 + ((y2 - y1) * i) / steps;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
}

interface LabelOpts {
	small?: boolean;
	accent?: boolean;
	minY?: number;
	maxY?: number;
	anchor?: "start" | "middle" | "end";
	radii?: number[];
	angles?: number[];
}

class Layout {
	readonly sc = new Scene();
	readonly placed: Box[] = [];
	readonly segs: Seg[] = [];

	addSeg(x1: number, y1: number, x2: number, y2: number) {
		this.segs.push([x1, y1, x2, y2]);
	}

	/** Place a fixed-position label, shifting vertically if needed so it never overlaps an existing label. */
	fixedText(x: number, y: number, text: string, o: { anchor?: "start" | "middle" | "end"; small?: boolean; accent?: boolean; shiftDir?: 1 | -1 } = {}): Box {
		const anchor = o.anchor ?? "middle";
		const small = !!o.small;
		const dir = o.shiftDir ?? 1;
		let cx = x;
		// Clamp horizontally into [CONTENT_MIN_X, CONTENT_MAX_X]
		const initBox = textBox(cx, y, text, anchor, small);
		if (initBox.x0 < CONTENT_MIN_X) cx += CONTENT_MIN_X - initBox.x0;
		else if (initBox.x1 > CONTENT_MAX_X) cx -= initBox.x1 - CONTENT_MAX_X;

		let cy = y;
		for (let step = 0; step < 12; step++) {
			const b = textBox(cx, cy, text, anchor, small);
			if (!this.placed.some((p) => boxesOverlap(b, p))) {
				this.placed.push(b);
				this.sc.text(cx, cy, text, { anchor, small, accent: o.accent });
				return b;
			}
			cy += dir * 16;
		}
		const b = textBox(cx, cy, text, anchor, small);
		this.placed.push(b);
		this.sc.text(cx, cy, text, { anchor, small, accent: o.accent });
		return b;
	}

	/** Place a label near (px, py) pushed along (dx, dy), strictly avoiding overlaps and viewBox overflow. */
	place(px: number, py: number, dx: number, dy: number, text: string, o: LabelOpts = {}): Box {
		const radii = o.radii ?? [14, 22, 32, 44, 58, 74];
		const angles = o.angles ?? [0, 28, -28, 60, -60, 95, -95, 135, -135, 180];
		const base = Math.atan2(dy, dx);
		const small = !!o.small;

		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;

		search: for (let ri = 0; ri < radii.length; ri++) {
			const r = radii[ri]!;
			for (let ai = 0; ai < angles.length; ai++) {
				const a = base + rad(angles[ai]!);
				const cx = Math.cos(a);
				const cy = Math.sin(a);
				const anchor = o.anchor ?? (r === 0 ? "middle" : cx > 0.35 ? "start" : cx < -0.35 ? "end" : "middle");
				let x = px + cx * r + (anchor === "start" ? 2 : anchor === "end" ? -2 : 0);
				const y = py + cy * r;
				// Gently keep within horizontal budget
				const rawBox = textBox(x, y, text, anchor, small);
				if (rawBox.x0 < CONTENT_MIN_X) x += CONTENT_MIN_X - rawBox.x0;
				else if (rawBox.x1 > CONTENT_MAX_X) x -= rawBox.x1 - CONTENT_MAX_X;
				const box = textBox(x, y, text, anchor, small);

				let score = 0;
				for (const p of this.placed) {
					if (boxesOverlap(box, p)) score += 10000;
				}
				for (const g of this.segs) {
					if (boxHitsSeg(box, g)) score += 18;
				}
				if (box.x0 < CONTENT_MIN_X) score += 2000 + (CONTENT_MIN_X - box.x0) * 5;
				if (box.x1 > CONTENT_MAX_X) score += 2000 + (box.x1 - CONTENT_MAX_X) * 5;
				if (o.minY !== undefined && box.y0 < o.minY) score += 150 + (o.minY - box.y0) * 3;
				if (o.maxY !== undefined && box.y1 > o.maxY) score += 150 + (box.y1 - o.maxY) * 3;
				score += ri * 1.2 + ai * 0.25;

				if (score < bestScore) {
					bestScore = score;
					best = { x, y, anchor, box };
				}
				if (score < 0.01) break search;
			}
		}

		// Guaranteed fallback: if every candidate overlapped a placed box, push vertically until clear
		if (best && bestScore >= 10000) {
			const anchor = o.anchor ?? "middle";
			let x = Math.min(CONTENT_MAX_X - 40, Math.max(CONTENT_MIN_X + 40, px));
			const initB = textBox(x, py, text, anchor, small);
			if (initB.x0 < CONTENT_MIN_X) x += CONTENT_MIN_X - initB.x0;
			else if (initB.x1 > CONTENT_MAX_X) x -= initB.x1 - CONTENT_MAX_X;
			const stepDir = dy < 0 ? -1 : 1;
			for (let k = 1; k <= 20; k++) {
				const y = py + stepDir * (14 + k * 16);
				const box = textBox(x, y, text, anchor, small);
				if (!this.placed.some((p) => boxesOverlap(box, p))) {
					best = { x, y, anchor, box };
					break;
				}
			}
		}

		const c = best!;
		this.placed.push(c.box);
		this.sc.text(c.x, c.y, text, { anchor: c.anchor, small, accent: o.accent });
		return c.box;
	}
}

// ─── Support and member drawing primitives ───

function drawSupport(L: Layout, x: number, y: number, kind: SupportType, fixedDir: "left" | "right" | "bottom" | "top") {
	const sc = L.sc;
	if (kind === "fixed") {
		if (fixedDir === "left" || fixedDir === "right") {
			const side = fixedDir === "left" ? -1 : 1;
			sc.line(x, y - 20, x, y + 20, "body");
			L.addSeg(x, y - 20, x, y + 20);
			for (let i = -18; i <= 18; i += 7) {
				sc.line(x, y + i, x + side * 7, y + i + 5, "thin");
			}
		} else {
			const side = fixedDir === "bottom" ? 1 : -1;
			sc.line(x - 16, y, x + 16, y, "body");
			L.addSeg(x - 16, y, x + 16, y);
			for (let i = -14; i <= 14; i += 6) {
				sc.line(x + i, y, x + i - 4, y + side * 6, "thin");
			}
		}
		return;
	}
	if (kind === "pin") {
		const bw = 9;
		const bh = 13;
		sc.poly([[x, y + 1], [x - bw, y + bh], [x + bw, y + bh]], "thin", true);
		sc.line(x - bw - 4, y + bh, x + bw + 4, y + bh, "axis");
		L.addSeg(x - bw - 4, y + bh, x + bw + 4, y + bh);
		for (let i = -bw - 1; i <= bw + 1; i += 5.5) {
			sc.line(x + i, y + bh, x + i - 3.5, y + bh + 5, "thin");
		}
		return;
	}
	// Roller: triangle + two rollers + ground line
	const bw = 9;
	const bh = 11;
	sc.poly([[x, y + 1], [x - bw, y + bh], [x + bw, y + bh]], "thin", true);
	sc.circle(x - 4.5, y + bh + 2.8, 2.5, "thin");
	sc.circle(x + 4.5, y + bh + 2.8, 2.5, "thin");
	const yg = y + bh + 5.6;
	sc.line(x - bw - 4, yg, x + bw + 4, yg, "axis");
	L.addSeg(x - bw - 4, yg, x + bw + 4, yg);
	for (let i = -bw - 1; i <= bw + 1; i += 5.5) {
		sc.line(x + i, yg, x + i - 3.5, yg + 5, "thin");
	}
}

function fixedOrientation(s: FrameSpec, nid: string, geoms: MemberGeom[], isHoriz: boolean): "left" | "right" | "bottom" | "top" {
	let dx = 0;
	let dy = 0;
	for (const g of geoms) {
		if (g.spec.from === nid) {
			dx += g.cos;
			dy += g.sin;
		} else if (g.spec.to === nid) {
			dx -= g.cos;
			dy -= g.sin;
		}
	}
	if (isHoriz) {
		if (dx > 0.5) return "left";
		if (dx < -0.5) return "right";
		return "bottom";
	}
	if (Math.abs(dy) >= Math.abs(dx)) return dy >= 0 ? "bottom" : "top";
	return dx >= 0 ? "left" : "right";
}

function drawMemberLine(L: Layout, p1: Pt, p2: Pt, hingeStart: boolean, hingeEnd: boolean, width = 3) {
	const dx = p2[0] - p1[0];
	const dy = p2[1] - p1[1];
	const len = Math.hypot(dx, dy);
	if (len < 1e-6) return;
	const ux = dx / len;
	const uy = dy / len;
	const t1 = hingeStart && len > 14 ? 4.8 : 0;
	const t2 = hingeEnd && len > 14 ? 4.8 : 0;
	styledLine(L.sc, p1[0] + ux * t1, p1[1] + uy * t1, p2[0] - ux * t2, p2[1] - uy * t2, "body", `stroke-width:${width};stroke-linecap:round`);
	L.addSeg(p1[0], p1[1], p2[0], p2[1]);
}

function drawNodesAndHinges(L: Layout, s: FrameSpec, ptOf: (nid: string) => Pt) {
	const hingeSet = new Set(s.hinges);
	for (const nid of Object.keys(s.nodes)) {
		const [x, y] = ptOf(nid);
		if (hingeSet.has(nid)) {
			L.sc.circle(x, y, 4.5, "body");
		} else {
			L.sc.dot(x, y, 3.2);
		}
	}
}

function drawDeflectedOverlay(L: Layout, a: FrameAnalysis, ptOf: (nid: string) => Pt, maxPx: number) {
	if (a.dMax.value <= ZERO_TOL) return;
	const exag = maxPx / a.dMax.value;
	for (const g of a.geoms) {
		const p1 = ptOf(g.spec.from);
		const p2 = ptOf(g.spec.to);
		const pts: Pt[] = [];
		const N = 24;
		for (let k = 0; k <= N; k++) {
			const sPos = (g.L * k) / N;
			const xi = k / N;
			const bx = p1[0] + (p2[0] - p1[0]) * xi;
			const by = p1[1] + (p2[1] - p1[1]) * xi;
			const d = dispAt(a.res, g, sPos);
			pts.push([bx + d.dx * exag, by - d.dy * exag]);
		}
		L.sc.poly(pts, "ghost", false);
	}
}

function fmtSigned(v: number): string {
	return minus(sig(cleanZero(v)));
}

/** Find interior moment peak on member g if it strictly exceeds ends and is significant. */
function memberSpanPeak(s: FrameSpec, a: FrameAnalysis, g: MemberGeom): { s: number; M: number } | null {
	const bp = memberBreakpoints(s, g);
	const qy = netLocalQy(s, g);
	const eps = g.L * 1e-9;
	let best: { s: number; M: number } | null = null;
	const endMax = Math.max(Math.abs(a.res.at(g.spec.id, 0).M), Math.abs(a.res.at(g.spec.id, g.L).M));

	const check = (pos: number) => {
		if (pos <= g.L * 0.04 || pos >= g.L * 0.96) return;
		const m = a.res.at(g.spec.id, pos).M;
		if (!best || Math.abs(m) > Math.abs(best.M)) best = { s: pos, M: m };
	};

	for (let i = 0; i < bp.length; i++) {
		const pos = bp[i]!;
		if (i > 0 && i < bp.length - 1) check(pos);
		const next = bp[i + 1];
		if (next !== undefined && Math.abs(qy) > ZERO_TOL) {
			const right = a.res.at(g.spec.id, Math.min(g.L, pos + eps));
			const sZero = pos - right.V / qy;
			if (sZero > pos && sZero < next) check(sZero);
		}
	}
	if (!best) return null;
	const found: { s: number; M: number } = best;
	const globalMax = Math.max(Math.abs(a.mMax.value), ZERO_TOL);
	// Show span peak if it's at least 8% of global max and differs meaningfully from a linear interpolation of ends
	const m0 = a.res.at(g.spec.id, 0).M;
	const m1 = a.res.at(g.spec.id, g.L).M;
	const lin = m0 + (m1 - m0) * (found.s / g.L);
	if (Math.abs(found.M) < 0.08 * globalMax) return null;
	if (Math.abs(found.M - lin) < 0.05 * Math.max(globalMax, endMax)) return null;
	return found;
}

// ─── Drawing: Horizontal Continuous Beam Layout ───

function drawHorizBeam(s: FrameSpec, a: FrameAnalysis, theme: Theme, id: string): Figure {
	const L = new Layout();
	const sc = L.sc;
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;

	const xs = Object.values(s.nodes).map((p) => p[0]);
	const minX = Math.min(...xs);
	const maxX = Math.max(...xs);
	const spanX = Math.max(maxX - minX, MIN_MEMBER_LEN);
	const xLeft = 72;
	const X = (wx: number) => xLeft + ((wx - minX) / spanX) * BEAM_WIDTH;
	const yBeam = 0;
	const ptOf = (nid: string): Pt => [X(s.nodes[nid]![0]), yBeam];

	// Panel 1: Members, supports, hinges, deflected shape
	for (const g of a.geoms) {
		drawMemberLine(L, ptOf(g.spec.from), ptOf(g.spec.to), g.spec.hingeStart, g.spec.hingeEnd, 3.6);
	}
	if (s.diagrams && s.deflected) {
		drawDeflectedOverlay(L, a, ptOf, 20);
	}
	for (const [nid, sup] of Object.entries(s.supports)) {
		const [nx, ny] = ptOf(nid);
		drawSupport(L, nx, ny, sup, fixedOrientation(s, nid, a.geoms, true));
	}
	drawNodesAndHinges(L, s, ptOf);

	// Loads
	const udlMembers = new Set<string>();
	for (const l of s.loads) {
		if (l.kind !== "udl") continue;
		udlMembers.add(l.member);
		const g = a.geoms.find((m) => m.spec.id === l.member)!;
		const x1 = X(g.x1);
		const x2 = X(g.x2);
		const lo = Math.min(x1, x2);
		const hi = Math.max(x1, x2);
		const down = l.w >= 0;
		const h = 30;
		const nArr = Math.max(2, Math.round((hi - lo) / 36));
		const yBar = down ? yBeam - h : yBeam + h;
		sc.line(lo, yBar, hi, yBar, "body");
		L.addSeg(lo, yBar, hi, yBar);
		for (let i = 0; i <= nArr; i++) {
			const ax = lo + ((hi - lo) * i) / nArr;
			sc.arrow(ax, yBar, ax, down ? yBeam - 3 : yBeam + 3, "force");
		}
		L.place((lo + hi) / 2, yBar, 0, down ? -1 : 1, `${l.label} = ${sig(Math.abs(l.w))} ${fu}/${s.unit}`, {
			small: true,
			radii: [13, 27, 42],
			angles: [0, 35, -35, 70, -70],
		});
	}

	let ptIdx = 0;
	for (const l of s.loads) {
		if (l.kind === "point") {
			const g = a.geoms.find((m) => m.spec.id === l.member)!;
			const px = X(g.x1 + g.cos * l.at);
			const down = l.value >= 0;
			const len = (udlMembers.has(l.member) ? 54 : 44) + 14 * (ptIdx % 2);
			ptIdx++;
			if (down) {
				sc.arrow(px, yBeam - len, px, yBeam - 3, "force");
				L.addSeg(px, yBeam - len, px, yBeam - 3);
				L.place(px, yBeam - len, 0, -1, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`, { small: true, radii: [13, 26, 40] });
			} else {
				sc.arrow(px, yBeam + len, px, yBeam + 3, "force");
				L.addSeg(px, yBeam + len, px, yBeam + 3);
				L.place(px, yBeam + len, 0, 1, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`, { small: true, radii: [13, 26, 40] });
			}
		} else if (l.kind === "moment") {
			const g = a.geoms.find((m) => m.spec.id === l.member)!;
			const px = X(g.x1 + g.cos * l.at);
			const ccw = l.value >= 0;
			sc.arc(px, yBeam, 18, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
			L.place(px, yBeam - 22, 0, -1, `${l.label} = ${sig(Math.abs(l.value))} ${mu}`, { small: true });
		} else if (l.kind === "node") {
			const [nx, ny] = ptOf(l.node);
			if (Math.abs(l.Fy) > ZERO_TOL) {
				const down = l.Fy < 0;
				const len = 52;
				if (down) {
					sc.arrow(nx, ny - len, nx, ny - 4, "force");
					L.addSeg(nx, ny - len, nx, ny - 4);
					L.place(nx, ny - len, 0, -1, `${sig(Math.abs(l.Fy))} ${fu}`, { small: true, radii: [13, 28, 44] });
				} else {
					sc.arrow(nx, ny + len, nx, ny + 4, "force");
					L.addSeg(nx, ny + len, nx, ny + 4);
					L.place(nx, ny + len, 0, 1, `${sig(Math.abs(l.Fy))} ${fu}`, { small: true, radii: [13, 28, 44] });
				}
			}
			if (Math.abs(l.Fx) > ZERO_TOL) {
				const right = l.Fx > 0;
				sc.arrow(nx - (right ? 42 : -42), ny, nx - (right ? 5 : -5), ny, "force");
				L.place(nx - (right ? 42 : -42), ny, right ? -1 : 1, 0, `${sig(Math.abs(l.Fx))} ${fu}`, { small: true });
			}
			if (Math.abs(l.M) > ZERO_TOL) {
				const ccw = l.M > 0;
				sc.arc(nx, ny, 18, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
				L.place(nx, ny - 22, 0, -1, `${sig(Math.abs(l.M))} ${mu}`, { small: true });
			}
		}
	}

	// Node labels
	const sortedNodes = Object.keys(s.nodes).sort((p, q) => s.nodes[p]![0] - s.nodes[q]![0]);
	for (const nid of sortedNodes) {
		const [nx, ny] = ptOf(nid);
		const isLeft = Math.abs(nx - xLeft) < 2;
		const isRight = Math.abs(nx - (xLeft + BEAM_WIDTH)) < 2;
		const dx = isLeft ? -1 : isRight ? 1 : 0.7;
		const dy = isLeft || isRight ? -0.8 : 0.8;
		L.place(nx, ny, dx, dy, nid, { radii: [16, 24, 34] });
	}

	// Reactions below supports
	const maxForce = Math.max(
		ZERO_TOL,
		...Object.values(a.res.reactions).flatMap((r) => [Math.abs(r.Fx), Math.abs(r.Fy)]),
	);
	const maxMom = Math.max(ZERO_TOL, Math.abs(a.mMax.value), ...Object.values(a.res.reactions).map((r) => Math.abs(r.M)));
	let maxReacY = yBeam + 34;

	for (const nid of sortedNodes) {
		const sup = s.supports[nid];
		if (!sup) continue;
		const [nx] = ptOf(nid);
		const r = a.res.reactions[nid]!;
		const yTopArr = yBeam + 25;
		const yBotArr = yBeam + 58;
		if (r.Fy >= -ZERO_TOL) sc.arrow(nx, yBotArr, nx, yTopArr, "reaction");
		else sc.arrow(nx, yTopArr, nx, yBotArr, "reaction");
		L.addSeg(nx, yTopArr, nx, yBotArr);

		const isLeft = Math.abs(nx - xLeft) < 2;
		const isRight = Math.abs(nx - (xLeft + BEAM_WIDTH)) < 2;
		const prefAnchor = sortedNodes.length <= 2 ? (isLeft ? "start" : isRight ? "end" : "middle") : "middle";
		const b = L.place(nx, yBotArr, 0, 1, `${nid}y = ${sig(r.Fy)} ${fu}`, {
			small: true,
			accent: true,
			anchor: prefAnchor,
			minY: yBotArr + 3,
			radii: [13, 28, 44],
			angles: [0, 30, -30, 60, -60],
		});
		if (b.y1 > maxReacY) maxReacY = b.y1;

		if ((sup === "fixed" || sup === "pin") && Math.abs(r.Fx) > REL_ZERO_TOL * maxForce) {
			const right = r.Fx > 0;
			const dir = isLeft ? -1 : 1;
			sc.arrow(nx + dir * (right ? 38 : 6), yBeam, nx + dir * (right ? 6 : 38), yBeam, "reaction");
			L.place(nx + dir * 24, yBeam, dir, 0.7, `${nid}x = ${sig(r.Fx)} ${fu}`, { small: true, accent: true });
		}
		if (sup === "fixed" && Math.abs(r.M) > REL_ZERO_TOL * maxMom) {
			const ccw = r.M >= 0;
			sc.arc(nx, yBeam, 22, ccw ? -125 : 125, ccw ? 125 : -125, "curve", true);
			const dirX = isLeft ? -1 : isRight ? 1 : 0;
			const mb = L.place(nx + dirX * 22, yBeam + 16, dirX, 0.8, `M${nid} = ${fmtSigned(r.M)}`, {
				small: true,
				accent: true,
				radii: [16, 28, 42],
			});
			if (mb.y1 > maxReacY) maxReacY = mb.y1;
		}
	}

	// Span dimensions
	const yDim = Math.ceil(maxReacY) + 18;
	for (let i = 0; i < sortedNodes.length - 1; i++) {
		const x1 = X(s.nodes[sortedNodes[i]!]![0]);
		const x2 = X(s.nodes[sortedNodes[i + 1]!]![0]);
		const span = s.nodes[sortedNodes[i + 1]!]![0] - s.nodes[sortedNodes[i]!]![0];
		if (x2 - x1 < 8) continue;
		sc.dim(x1, yDim, x2, yDim);
		L.addSeg(x1, yDim, x2, yDim);
		if (x2 - x1 >= 34) {
			L.fixedText((x1 + x2) / 2, yDim - 11, `${sig(span)} ${s.unit}`, { small: true, shiftDir: -1 });
		}
	}
	for (const nid of sortedNodes) {
		const nx = X(s.nodes[nid]![0]);
		sc.line(nx, yDim - 6, nx, yDim + 6, "thin");
	}

	let yCursor = yDim + 16;

	// Panel 2: BMD
	if (s.diagrams) {
		const bmdTitleBox = L.fixedText(xLeft, yCursor + 10, `BMD (${s.bmdSide} side, ${mu})`, {
			anchor: "start",
			small: true,
			accent: true,
		});
		const bmdAmp = 42;
		const yBmd = Math.ceil(bmdTitleBox.y1) + 18 + bmdAmp;
		const mScale = Math.max(Math.abs(a.mMax.value), ZERO_TOL);
		const sideSign = s.bmdSide === "tension" ? 1 : -1;

		// Ghost vertical guides at nodes
		for (const nid of sortedNodes) {
			const nx = X(s.nodes[nid]![0]);
			sc.line(nx, yDim + 8, nx, yBmd + bmdAmp + 10, "ghost");
		}

		for (const g of a.geoms) {
			const bp = memberBreakpoints(s, g);
			const polyPts: Pt[] = [[X(g.x1), yBmd]];
			for (let i = 0; i < bp.length - 1; i++) {
				const s0 = bp[i]!;
				const s1 = bp[i + 1]!;
				const steps = Math.max(6, Math.round((DIAGRAM_SAMPLES * (s1 - s0)) / g.L));
				for (let k = 0; k <= steps; k++) {
					const sPos = s0 + ((s1 - s0) * k) / steps;
					const evalPos = k === 0 && s0 > 0 ? Math.min(g.L, s0 + g.L * 1e-9) : sPos;
					const m = a.res.at(g.spec.id, evalPos).M;
					const wx = g.x1 + g.cos * sPos;
					polyPts.push([X(wx), yBmd + sideSign * (m / mScale) * bmdAmp]);
				}
			}
			polyPts.push([X(g.x2), yBmd]);
			sc.poly(polyPts, "fill", true);
		}
		sc.line(xLeft, yBmd, xLeft + BEAM_WIDTH, yBmd, "thin");
		L.addSeg(xLeft, yBmd, xLeft + BEAM_WIDTH, yBmd);
		L.fixedText(xLeft - 10, yBmd, "M", { anchor: "end", accent: true });

		let bmdBottom = yBmd + bmdAmp;
		// Label significant joint moments
		for (const nid of sortedNodes) {
			const mv = a.nodeMoments[nid]!;
			if (Math.abs(mv) <= 0.01 * mScale) continue;
			const nx = X(s.nodes[nid]![0]);
			const py = yBmd + sideSign * (mv / mScale) * bmdAmp;
			sc.dot(nx, py, 3);
			const dirY = py <= yBmd ? -1 : 1;
			const b = L.place(nx, py, 0, dirY, fmtSigned(mv), {
				small: true,
				accent: true,
				minY: bmdTitleBox.y1 + 2,
				radii: [13, 24, 36],
			});
			if (b.y1 > bmdBottom) bmdBottom = b.y1;
		}
		// Label interior span peaks
		for (const g of a.geoms) {
			const peak = memberSpanPeak(s, a, g);
			if (!peak) continue;
			const px = X(g.x1 + g.cos * peak.s);
			const py = yBmd + sideSign * (peak.M / mScale) * bmdAmp;
			sc.dot(px, py, 3);
			const dirY = py <= yBmd ? -1 : 1;
			const b = L.place(px, py, 0, dirY, fmtSigned(peak.M), {
				small: true,
				minY: bmdTitleBox.y1 + 2,
				radii: [13, 24, 36],
			});
			if (b.y1 > bmdBottom) bmdBottom = b.y1;
		}
		yCursor = Math.ceil(bmdBottom) + 12;

		// Optional SFD panel
		if (s.sfd) {
			const sfdTitleBox = L.fixedText(xLeft, yCursor + 10, `SFD (${fu})`, {
				anchor: "start",
				small: true,
				accent: true,
			});
			const sfdAmp = 34;
			const ySfd = Math.ceil(sfdTitleBox.y1) + 16 + sfdAmp;
			const vScale = Math.max(a.vMax.value, ZERO_TOL);
			for (const g of a.geoms) {
				const bp = memberBreakpoints(s, g);
				const polyPts: Pt[] = [[X(g.x1), ySfd]];
				for (let i = 0; i < bp.length - 1; i++) {
					const s0 = bp[i]!;
					const s1 = bp[i + 1]!;
					const v0 = a.res.at(g.spec.id, Math.min(g.L, s0 + g.L * 1e-9)).V;
					const v1 = a.res.at(g.spec.id, s1).V;
					polyPts.push([X(g.x1 + g.cos * s0), ySfd - (v0 / vScale) * sfdAmp]);
					polyPts.push([X(g.x1 + g.cos * s1), ySfd - (v1 / vScale) * sfdAmp]);
				}
				polyPts.push([X(g.x2), ySfd]);
				sc.poly(polyPts, "fill", true);
			}
			sc.line(xLeft, ySfd, xLeft + BEAM_WIDTH, ySfd, "thin");
			L.fixedText(xLeft - 10, ySfd, "V", { anchor: "end", accent: true });

			let sfdBottom = ySfd + sfdAmp;
			for (const g of a.geoms) {
				const v0 = a.res.at(g.spec.id, Math.min(g.L, g.L * 1e-9)).V;
				const v1 = a.res.at(g.spec.id, g.L).V;
				for (const [wx, v] of [[g.x1, v0], [g.x2, v1]] as [number, number][]) {
					if (Math.abs(v) <= 0.05 * vScale) continue;
					const py = ySfd - (v / vScale) * sfdAmp;
					const b = L.place(X(wx), py, 0, v >= 0 ? -1 : 1, fmtSigned(v), {
						small: true,
						minY: sfdTitleBox.y1 + 2,
						radii: [13, 24, 36],
					});
					if (b.y1 > sfdBottom) sfdBottom = b.y1;
				}
			}
			yCursor = Math.ceil(sfdBottom) + 12;
		}
	}

	// Short footer
	const footer =
		s.method === "moment_distribution" && a.md
			? `Moment distribution (${a.md.cycles} cycles, COF 0.5) · DI = ${a.res.indeterminacy}`
			: `DI = ${a.res.indeterminacy} · M sagging +${s.diagrams && s.deflected ? " · deflected dashed" : ""}`;
	L.fixedText(xLeft + BEAM_WIDTH / 2, yCursor + 10, footer, { small: true });

	return sc.finish(theme, id);
}

// ─── Drawing: General 2D Frame Layout ───

function draw2DFrame(s: FrameSpec, a: FrameAnalysis, theme: Theme, id: string): Figure {
	const L = new Layout();
	const sc = L.sc;
	const fu = s.forceUnit;
	const mu = `${fu}·${s.unit}`;

	const coords = Object.values(s.nodes);
	const minX = Math.min(...coords.map((c) => c[0]));
	const maxX = Math.max(...coords.map((c) => c[0]));
	const minY = Math.min(...coords.map((c) => c[1]));
	const maxY = Math.max(...coords.map((c) => c[1]));
	const spanX = Math.max(maxX - minX, MIN_MEMBER_LEN);
	const spanY = Math.max(maxY - minY, MIN_MEMBER_LEN);

	const scale1 = Math.min(FRAME_MAX_W / spanX, FRAME_MAX_H / spanY);
	const drawW1 = spanX * scale1;
	const drawH1 = spanY * scale1;
	const cx = 252;
	const ox1 = cx - drawW1 / 2;

	// Panel 1 title
	const t1 = L.fixedText(24, 12, `Frame & reactions (${s.unit}, ${fu})`, { anchor: "start", small: true });
	const oy1 = Math.ceil(t1.y1) + 56 + drawH1; // screen y of world minY
	const toP1 = (wx: number, wy: number): Pt => [ox1 + (wx - minX) * scale1, oy1 - (wy - minY) * scale1];
	const pt1 = (nid: string): Pt => toP1(s.nodes[nid]![0], s.nodes[nid]![1]);

	// Centroid of frame nodes (helps push labels cleanly outside the frame)
	let centX = 0;
	let centY = 0;
	for (const nid of Object.keys(s.nodes)) {
		const [x, y] = pt1(nid);
		centX += x;
		centY += y;
	}
	centX /= coords.length;
	centY /= coords.length;

	// Members, deflected overlay, supports, hinges
	for (const g of a.geoms) {
		drawMemberLine(L, pt1(g.spec.from), pt1(g.spec.to), g.spec.hingeStart, g.spec.hingeEnd, 3.2);
	}
	if (s.diagrams && s.deflected) {
		drawDeflectedOverlay(L, a, pt1, 18);
	}
	for (const [nid, sup] of Object.entries(s.supports)) {
		const [nx, ny] = pt1(nid);
		drawSupport(L, nx, ny, sup, fixedOrientation(s, nid, a.geoms, false));
	}
	drawNodesAndHinges(L, s, pt1);

	// Loads
	for (const l of s.loads) {
		if (l.kind === "udl") {
			const g = a.geoms.find((m) => m.spec.id === l.member)!;
			const p1 = pt1(g.spec.from);
			const p2 = pt1(g.spec.to);
			const down = l.w >= 0;
			const h = 24;
			const dy = down ? -h : h;
			const lenPx = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
			const nArr = Math.max(2, Math.round(lenPx / 38));
			sc.line(p1[0], p1[1] + dy, p2[0], p2[1] + dy, "body");
			L.addSeg(p1[0], p1[1] + dy, p2[0], p2[1] + dy);
			for (let i = 0; i <= nArr; i++) {
				const t = i / nArr;
				const ax = p1[0] + (p2[0] - p1[0]) * t;
				const ay = p1[1] + (p2[1] - p1[1]) * t;
				sc.arrow(ax, ay + dy, ax, ay + (down ? -3 : 3), "force");
			}
			L.place((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2 + dy, 0, down ? -1 : 1, `${l.label} = ${sig(Math.abs(l.w))} ${fu}/${s.unit}`, {
				small: true,
				minY: t1.y1 + 2,
				radii: [13, 24, 36],
			});
		} else if (l.kind === "point") {
			const g = a.geoms.find((m) => m.spec.id === l.member)!;
			const [px, py] = toP1(g.x1 + g.cos * l.at, g.y1 + g.sin * l.at);
			const down = l.value >= 0;
			const len = 38;
			const tailY = down ? py - len : py + len;
			sc.arrow(px, tailY, px, py + (down ? -3 : 3), "force");
			L.addSeg(px, tailY, px, py);
			L.place(px, tailY, 0, down ? -1 : 1, `${l.label} = ${sig(Math.abs(l.value))} ${fu}`, { small: true, minY: t1.y1 + 2 });
		} else if (l.kind === "moment") {
			const g = a.geoms.find((m) => m.spec.id === l.member)!;
			const [px, py] = toP1(g.x1 + g.cos * l.at, g.y1 + g.sin * l.at);
			const ccw = l.value >= 0;
			sc.arc(px, py, 16, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
			L.place(px, py, 0, -1, `${l.label} = ${sig(Math.abs(l.value))} ${mu}`, { small: true, minY: t1.y1 + 2 });
		} else {
			const [nx, ny] = pt1(l.node);
			if (Math.abs(l.Fx) > ZERO_TOL) {
				const right = l.Fx > 0;
				const tx = right ? nx - 44 : nx + 44;
				sc.arrow(tx, ny, nx + (right ? -4 : 4), ny, "force");
				L.addSeg(tx, ny, nx, ny);
				L.place(tx, ny, right ? -1 : 1, -0.5, `${sig(Math.abs(l.Fx))} ${fu}`, { small: true, minY: t1.y1 + 2 });
			}
			if (Math.abs(l.Fy) > ZERO_TOL) {
				const down = l.Fy < 0;
				const ty = down ? ny - 42 : ny + 42;
				sc.arrow(nx, ty, nx, ny + (down ? -4 : 4), "force");
				L.addSeg(nx, ty, nx, ny);
				L.place(nx, ty, 0, down ? -1 : 1, `${sig(Math.abs(l.Fy))} ${fu}`, { small: true, minY: t1.y1 + 2 });
			}
			if (Math.abs(l.M) > ZERO_TOL) {
				const ccw = l.M > 0;
				sc.arc(nx, ny, 16, ccw ? -130 : 130, ccw ? 130 : -130, "curve", true);
				L.place(nx, ny, 0, -1, `${sig(Math.abs(l.M))} ${mu}`, { small: true, minY: t1.y1 + 2 });
			}
		}
	}

	// Node letters
	for (const nid of Object.keys(s.nodes)) {
		const [nx, ny] = pt1(nid);
		const dx = nx - centX;
		const dy = ny - centY;
		const d = Math.hypot(dx, dy) || 1;
		L.place(nx, ny, dx / d, dy / d, nid, { radii: [14, 22, 32], minY: t1.y1 + 2 });
	}

	// Reactions at supports
	const maxForce = Math.max(
		ZERO_TOL,
		...Object.values(a.res.reactions).flatMap((r) => [Math.abs(r.Fx), Math.abs(r.Fy)]),
	);
	const maxMom = Math.max(ZERO_TOL, Math.abs(a.mMax.value), ...Object.values(a.res.reactions).map((r) => Math.abs(r.M)));
	let p1Bottom = oy1 + 24;

	for (const [nid, sup] of Object.entries(s.supports)) {
		const [nx, ny] = pt1(nid);
		const r = a.res.reactions[nid]!;
		const outX = nx <= centX ? -1 : 1;

		// Vertical reaction
		if (Math.abs(r.Fy) > REL_ZERO_TOL * maxForce || sup === "roller") {
			const y0 = ny + 18;
			const y1 = ny + 48;
			if (r.Fy >= 0) sc.arrow(nx, y1, nx, y0, "reaction");
			else sc.arrow(nx, y0, nx, y1, "reaction");
			L.addSeg(nx, y0, nx, y1);
			const b = L.place(nx, y1, outX * 0.25, 1, `${nid}y = ${sig(r.Fy)} ${fu}`, {
				small: true,
				accent: true,
				minY: y1 + 2,
				radii: [13, 26, 40],
			});
			if (b.y1 > p1Bottom) p1Bottom = b.y1;
		}

		// Horizontal reaction
		if ((sup === "fixed" || sup === "pin") && Math.abs(r.Fx) > REL_ZERO_TOL * maxForce) {
			const xOuter = nx + outX * 42;
			const xInner = nx + outX * 8;
			const pointsRight = r.Fx > 0;
			const tailX = pointsRight ? Math.min(xOuter, xInner) : Math.max(xOuter, xInner);
			const tipX = pointsRight ? Math.max(xOuter, xInner) : Math.min(xOuter, xInner);
			sc.arrow(tailX, ny, tipX, ny, "reaction");
			L.addSeg(tailX, ny, tipX, ny);
			const b = L.place(xOuter, ny, outX, -0.3, `${nid}x = ${sig(r.Fx)}`, {
				small: true,
				accent: true,
				minY: t1.y1 + 2,
				radii: [10, 22, 36],
			});
			if (b.y1 > p1Bottom) p1Bottom = b.y1;
		}

		// Moment reaction at fixed support
		if (sup === "fixed" && Math.abs(r.M) > REL_ZERO_TOL * maxMom) {
			const ccw = r.M >= 0;
			sc.arc(nx, ny, 16, ccw ? -125 : 125, ccw ? 125 : -125, "curve", true);
			const b = L.place(nx + outX * 18, ny + 18, outX, 0.6, `M${nid} = ${fmtSigned(r.M)}`, {
				small: true,
				accent: true,
				minY: t1.y1 + 2,
				radii: [14, 28, 44],
			});
			if (b.y1 > p1Bottom) p1Bottom = b.y1;
		}
	}

	let yCursor = Math.ceil(p1Bottom) + 18;

	// Helper to render BMD or SFD on a clean 2D frame skeleton
	const draw2DDiagram = (kind: "bmd" | "sfd") => {
		const isBmd = kind === "bmd";
		const titleText = isBmd ? `BMD (${s.bmdSide} side, ${mu})` : `SFD (${fu})`;
		const titleBox = L.fixedText(24, yCursor + 8, titleText, { anchor: "start", small: true, accent: true });

		const scale2 = Math.min(FRAME_MAX_W / spanX, FRAME_BMD_MAX_H / spanY);
		const drawW2 = spanX * scale2;
		const drawH2 = spanY * scale2;
		const ox2 = cx - drawW2 / 2;
		const minLenPx = Math.min(...a.geoms.map((g) => g.L * scale2));
		const amp = Math.max(18, Math.min(34, minLenPx * 0.34));
		const oy2 = Math.ceil(titleBox.y1) + amp + 26 + drawH2;
		const toP2 = (wx: number, wy: number): Pt => [ox2 + (wx - minX) * scale2, oy2 - (wy - minY) * scale2];
		const pt2 = (nid: string): Pt => toP2(s.nodes[nid]![0], s.nodes[nid]![1]);

		const maxVal = Math.max(isBmd ? Math.abs(a.mMax.value) : a.vMax.value, ZERO_TOL);
		const sideSign = isBmd ? (s.bmdSide === "tension" ? 1 : -1) : -1;

		let diagBottom = oy2 + amp + 6;
		const labelledNodeM = new Set<string>();

		// Filled polygons first, then crisp frame lines on top
		for (const g of a.geoms) {
			const p1 = pt2(g.spec.from);
			const p2 = pt2(g.spec.to);
			// Screen offset direction for tension side: (sin, cos)
			const nxScr = sideSign * g.sin;
			const nyScr = sideSign * g.cos;
			const bp = memberBreakpoints(s, g);
			const polyPts: Pt[] = [p1];
			for (let i = 0; i < bp.length - 1; i++) {
				const s0 = bp[i]!;
				const s1 = bp[i + 1]!;
				const steps = isBmd ? Math.max(6, Math.round((DIAGRAM_SAMPLES * (s1 - s0)) / g.L)) : 2;
				for (let k = 0; k <= steps; k++) {
					const sPos = s0 + ((s1 - s0) * k) / steps;
					const evalPos = k === 0 && s0 > 0 ? Math.min(g.L, s0 + g.L * 1e-9) : sPos;
					const sec = a.res.at(g.spec.id, evalPos);
					const val = isBmd ? sec.M : sec.V;
					const basePt = toP2(g.x1 + g.cos * sPos, g.y1 + g.sin * sPos);
					const off = (val / maxVal) * amp;
					const px = basePt[0] + nxScr * off;
					const py = basePt[1] + nyScr * off;
					polyPts.push([px, py]);
					if (py > diagBottom) diagBottom = py;
				}
			}
			polyPts.push(p2);
			sc.poly(polyPts, "fill", true);
		}

		for (const g of a.geoms) {
			drawMemberLine(L, pt2(g.spec.from), pt2(g.spec.to), g.spec.hingeStart, g.spec.hingeEnd, 2.4);
		}
		drawNodesAndHinges(L, s, pt2);

		if (isBmd) {
			// Label each node moment once if continuous (or per distinct member end)
			for (const g of a.geoms) {
				const nxScr = sideSign * g.sin;
				const nyScr = sideSign * g.cos;
				const ends: [string, number, number][] = [
					[g.spec.from, 0, a.res.at(g.spec.id, 0).M],
					[g.spec.to, g.L, a.res.at(g.spec.id, g.L).M],
				];
				for (const [nid, sPos, mv] of ends) {
					if (Math.abs(mv) <= 0.03 * maxVal) continue;
					const key = `${nid}:${sig(mv)}`;
					if (labelledNodeM.has(key)) continue;
					labelledNodeM.add(key);
					const basePt = toP2(g.x1 + g.cos * sPos, g.y1 + g.sin * sPos);
					const off = (mv / maxVal) * amp;
					const px = basePt[0] + nxScr * off;
					const py = basePt[1] + nyScr * off;
					sc.dot(px, py, 2.8);
					const b = L.place(px, py, nxScr * (mv >= 0 ? 1 : -1), nyScr * (mv >= 0 ? 1 : -1), fmtSigned(mv), {
						small: true,
						accent: true,
						minY: titleBox.y1 + 2,
						radii: [12, 22, 34, 48],
					});
					if (b.y1 > diagBottom) diagBottom = b.y1;
				}
				const peak = memberSpanPeak(s, a, g);
				if (peak) {
					const basePt = toP2(g.x1 + g.cos * peak.s, g.y1 + g.sin * peak.s);
					const off = (peak.M / maxVal) * amp;
					const px = basePt[0] + nxScr * off;
					const py = basePt[1] + nyScr * off;
					sc.dot(px, py, 2.8);
					const b = L.place(px, py, nxScr * (peak.M >= 0 ? 1 : -1), nyScr * (peak.M >= 0 ? 1 : -1), fmtSigned(peak.M), {
						small: true,
						minY: titleBox.y1 + 2,
						radii: [12, 22, 34],
					});
					if (b.y1 > diagBottom) diagBottom = b.y1;
				}
			}
		} else {
			for (const g of a.geoms) {
				const nxScr = sideSign * g.sin;
				const nyScr = sideSign * g.cos;
				const midS = g.L / 2;
				const v = a.res.at(g.spec.id, midS).V;
				if (Math.abs(v) <= 0.05 * maxVal) continue;
				const basePt = toP2(g.x1 + g.cos * midS, g.y1 + g.sin * midS);
				const off = (v / maxVal) * amp;
				const b = L.place(basePt[0] + nxScr * off, basePt[1] + nyScr * off, nxScr * (v >= 0 ? 1 : -1), nyScr * (v >= 0 ? 1 : -1), fmtSigned(v), {
					small: true,
					minY: titleBox.y1 + 2,
					radii: [12, 22, 34],
				});
				if (b.y1 > diagBottom) diagBottom = b.y1;
			}
		}

		yCursor = Math.ceil(diagBottom) + 14;
	};

	if (s.diagrams) {
		draw2DDiagram("bmd");
		if (s.sfd) draw2DDiagram("sfd");
	}

	const footer = `DI = ${a.res.indeterminacy} · M sagging +${s.diagrams && s.deflected ? " · deflected dashed" : ""}`;
	L.fixedText(cx, yCursor + 8, footer, { small: true });

	return sc.finish(theme, id);
}

export function drawFrame(s: FrameSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const a = analyzeFrame(s);
	return a.isHorizBeam ? drawHorizBeam(s, a, theme, id) : draw2DFrame(s, a, theme, id);
}

// ─── Controls & apply ───

function movableLoadIndex(s: FrameSpec): number {
	const pt = s.loads.findIndex((l) => l.kind === "point");
	if (pt >= 0) return pt;
	return s.loads.findIndex((l) => l.kind === "moment");
}

function iRatioMemberIndex(s: FrameSpec): number {
	if (s.members.length < 2) return 0;
	const firstI = s.members[0]!.EI ?? s.members[0]!.I;
	const diff = s.members.findIndex((m, idx) => idx > 0 && (m.EI ?? m.I) !== firstI);
	return diff >= 0 ? diff : 1;
}

export function frameControls(s: FrameSpec): Control[] {
	const out: Control[] = [];
	if (s.loads.length > 0) {
		out.push({ key: "scale", label: "Load size", min: 0.1, max: 2.5, step: 0.05, value: 1, unit: "x", multiplier: true });
	}
	const moveIdx = movableLoadIndex(s);
	if (moveIdx >= 0) {
		const load = s.loads[moveIdx]!;
		if (load.kind === "point" || load.kind === "moment") {
			const m = s.members.find((mm) => mm.id === load.member)!;
			const p1 = s.nodes[m.from]!;
			const p2 = s.nodes[m.to]!;
			const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
			out.push({
				key: "pos",
				label: `${load.label} on ${m.id}`,
				min: 0,
				max: L,
				step: niceStep(L, 50),
				value: load.at,
				unit: s.unit,
			});
		}
	}
	if (s.members.length >= 2 || s.hasPhysicalEI) {
		const idx = iRatioMemberIndex(s);
		const m = s.members[idx]!;
		out.push({
			key: "i_ratio",
			label: `I(${m.id}) scale`,
			min: 0.25,
			max: 4,
			step: 0.05,
			value: 1,
			unit: "x",
			multiplier: true,
		});
	}
	return out.slice(0, 3);
}

export function applyFrame(s: FrameSpec, key: string, v: number): FrameSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "scale") {
		const f = Math.max(0.05, v);
		return {
			...s,
			loads: s.loads.map((l) => {
				if (l.kind === "node") return { ...l, Fx: l.Fx * f, Fy: l.Fy * f, M: l.M * f };
				if (l.kind === "udl") return { ...l, w: l.w * f };
				return { ...l, value: l.value * f };
			}),
		};
	}
	if (key === "pos") {
		const idx = movableLoadIndex(s);
		if (idx < 0) return s;
		const load = s.loads[idx]!;
		if (load.kind !== "point" && load.kind !== "moment") return s;
		const m = s.members.find((mm) => mm.id === load.member)!;
		const p1 = s.nodes[m.from]!;
		const p2 = s.nodes[m.to]!;
		const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
		const clamped = Math.min(L, Math.max(0, v));
		return {
			...s,
			loads: s.loads.map((l, i) => (i === idx && (l.kind === "point" || l.kind === "moment") ? { ...l, at: clamped } : l)),
		};
	}
	if (key === "i_ratio") {
		const f = Math.max(0.05, v);
		const idx = iRatioMemberIndex(s);
		return {
			...s,
			members: s.members.map((m, i) => {
				if (i !== idx) return m;
				const useEI = m.EI ?? (m.E === undefined && m.I === undefined ? s.EI : undefined);
				if (useEI !== undefined) return { ...m, EI: useEI * f };
				return { ...m, I: (m.I ?? s.I ?? 1) * f };
			}),
		};
	}
	return s;
}

export const frameDef: KindDef<FrameSpec> = {
	kind: "frame",
	parse: parseFrame,
	solve: solveFrame,
	draw: drawFrame,
	controls: frameControls,
	apply: applyFrame,
	summary: "frame: 2D frames and continuous beams with BMD, reactions, hinges, moment distribution",
	valueNames: [
		"Ax",
		"Ay",
		"Bx",
		"By",
		"Cx",
		"Cy",
		"Dx",
		"Dy",
		"Ex",
		"Ey",
		"Fx",
		"Fy",
		"M*",
		"M_*",
		"Mmax",
		"Mmax_x",
		"Vmax",
		"dmax",
		"dmax_at",
		"theta_*",
		"DI",
	],
	topics: [
		"frames",
		"continuous beams",
		"direct stiffness",
		"moment distribution",
		"Hardy Cross",
		"slope-deflection",
		"indeterminate structures",
		"portal frame",
	],
};
