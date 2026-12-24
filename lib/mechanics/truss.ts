/**
 * Planar pin-jointed truss figure (`truss`): solved by 2D direct stiffness
 * (`solveStructure`), reporting reactions, axial member forces (tension +,
 * compression −, zero-force), static determinacy (m + r vs 2j), optional
 * method-of-sections three-equation working, and optional nodal displacement.
 */
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, rad, sig } from "./scene.ts";
import { solveStructure } from "./stiffness.ts";
import type { StructureResult } from "./stiffness.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, optNum, scaleLen, str } from "./util.ts";
import type { Raw } from "./util.ts";

export type TrussSupport = "pin" | "roller";

export interface TrussMember {
	id: string;
	from: string;
	to: string;
	E?: number;
	A?: number;
}

export interface TrussLoad {
	node: string;
	Fx: number;
	Fy: number;
	label?: string;
}

export interface TrussSpec {
	kind: "truss";
	unit: string;
	forceUnit: string;
	E?: number;
	A?: number;
	nodes: Record<string, [number, number]>;
	members: TrussMember[];
	supports: Record<string, TrussSupport>;
	loads: TrussLoad[];
	section?: string[];
	/** The student is still solving it: draw the question only. */
	practice?: boolean;
	/** The member whose force is wanted (method of sections). */
	find?: string;
}

const MAX_NODES = 32;
const MAX_MEMBERS = 64;
const MAX_LOADS = 32;
const MAX_SECTION_MEMBERS = 6;
const MIN_MEMBER_LENGTH = 1e-9;
const ZERO_FORCE_REL_TOL = 1e-9;
const ZERO_FORCE_ABS_TOL = 1e-9;
const PARALLEL_TOL = 1e-6;
const NODE_MATCH_TOL = 1e-5;
const NODE_ID_RE = /^[A-Za-z0-9_]{1,8}$/;

const LABEL_CHAR_W = 0.64;
const LABEL_TEXT_H = 1.3;
const LABEL_PAD = 3;
const MAX_DRAW_W = 480;

type Pt = [number, number];
type Seg = [number, number, number, number];
interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

function cleanZero(v: number): number {
	return Math.abs(v) < ZERO_FORCE_ABS_TOL ? 0 : v;
}

function pairKey(a: string, b: string): string {
	return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

function parseCoordValue(v: unknown, nodeId: string, axis: "x" | "y"): number {
	const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
	if (typeof n !== "number" || !Number.isFinite(n)) {
		throw new SpecError(`node "${nodeId}" in "nodes" must have a finite ${axis} coordinate.`);
	}
	return n;
}

function parseMemberString(rawStr: string, nodeNames: Set<string>): TrussMember {
	const s = rawStr.trim();
	if (!s) {
		throw new SpecError(`each entry in "members" must be a non-empty string like "AB" or an object {"from":"A","to":"B"}.`);
	}
	if (s.includes("-")) {
		const parts = s.split("-");
		if (parts.length !== 2 || !parts[0] || !parts[1]) {
			throw new SpecError(`member "${s}" in "members" must connect two nodes like "A-B".`);
		}
		const [from, to] = parts as [string, string];
		if (!nodeNames.has(from)) {
			throw new SpecError(`member "${s}" in "members" references unknown node "${from}".`);
		}
		if (!nodeNames.has(to)) {
			throw new SpecError(`member "${s}" in "members" references unknown node "${to}".`);
		}
		return { id: s, from, to };
	}

	const splits: [string, string][] = [];
	for (let k = 1; k < s.length; k++) {
		const left = s.slice(0, k);
		const right = s.slice(k);
		if (nodeNames.has(left) && nodeNames.has(right)) {
			splits.push([left, right]);
		}
	}
	if (splits.length > 0) {
		const chosen = splits.find(([a, b]) => a !== b) ?? splits[0]!;
		return { id: s, from: chosen[0], to: chosen[1] };
	}

	// Identify which endpoint node is undefined to produce a clear message naming it.
	let bestPrefix = "";
	for (const n of nodeNames) {
		if (s.startsWith(n) && n.length < s.length && n.length > bestPrefix.length) {
			bestPrefix = n;
		}
	}
	if (bestPrefix) {
		const missing = s.slice(bestPrefix.length);
		throw new SpecError(`member "${s}" in "members" references unknown node "${missing}".`);
	}
	let bestSuffix = "";
	for (const n of nodeNames) {
		if (s.endsWith(n) && n.length < s.length && n.length > bestSuffix.length) {
			bestSuffix = n;
		}
	}
	if (bestSuffix) {
		const missing = s.slice(0, s.length - bestSuffix.length);
		throw new SpecError(`member "${s}" in "members" references unknown node "${missing}".`);
	}
	if (s.length === 2) {
		throw new SpecError(`member "${s}" in "members" references unknown nodes "${s[0]}" and "${s[1]}".`);
	}
	throw new SpecError(`member "${s}" in "members" does not match two defined nodes in "nodes".`);
}

export function parseTruss(raw: Raw): TrussSpec {
	const unit = str(raw, "unit", "m").trim();
	if (!unit) throw new SpecError(`"unit" must not be empty.`);
	const forceUnit = str(raw, "force_unit", "kN").trim();
	if (!forceUnit) throw new SpecError(`"force_unit" must not be empty.`);

	const E = optNum(raw, "E", { min: 0, open: true });
	const A = optNum(raw, "A", { min: 0, open: true });

	if (!isObj(raw.nodes)) {
		throw new SpecError(`"nodes" must be an object mapping node names to [x, y] coordinates, like {"A":[0,0],"B":[4,0]}.`);
	}
	const nodeEntries = Object.entries(raw.nodes);
	if (nodeEntries.length < 2) {
		throw new SpecError(`"nodes" must define at least 2 nodes.`);
	}
	if (nodeEntries.length > MAX_NODES) {
		throw new SpecError(`"nodes" has ${nodeEntries.length} nodes; at most ${MAX_NODES} are supported.`);
	}

	const nodes: Record<string, [number, number]> = {};
	const nodeNames = new Set<string>();
	for (let i = 0; i < nodeEntries.length; i++) {
		const [id, coord] = nodeEntries[i]!;
		if (!NODE_ID_RE.test(id)) {
			throw new SpecError(`node name "${id}" in "nodes" must be 1 to 8 letters, digits, or underscores.`);
		}
		if (!Array.isArray(coord) || coord.length !== 2) {
			throw new SpecError(`node "${id}" in "nodes" must have [x, y] coordinates.`);
		}
		const x = parseCoordValue(coord[0], id, "x");
		const y = parseCoordValue(coord[1], id, "y");
		nodes[id] = [x, y];
		nodeNames.add(id);
	}

	if (!Array.isArray(raw.members)) {
		throw new SpecError(`"members" must be a list of member names like ["AB","BC"] or objects {"from":"A","to":"B"}.`);
	}
	if (raw.members.length === 0) {
		throw new SpecError(`"members" must define at least one member.`);
	}
	if (raw.members.length > MAX_MEMBERS) {
		throw new SpecError(`"members" has ${raw.members.length} entries; at most ${MAX_MEMBERS} are supported.`);
	}

	const members: TrussMember[] = [];
	const memberById = new Map<string, TrussMember>();
	const memberByPair = new Map<string, TrussMember>();

	for (let i = 0; i < raw.members.length; i++) {
		const entry: unknown = raw.members[i];
		let m: TrussMember;
		if (typeof entry === "string") {
			m = parseMemberString(entry, nodeNames);
		} else if (isObj(entry)) {
			const from = str(entry, "from").trim();
			const to = str(entry, "to").trim();
			if (!nodeNames.has(from)) {
				throw new SpecError(`"members"[${i}] references unknown node "${from}".`);
			}
			if (!nodeNames.has(to)) {
				throw new SpecError(`"members"[${i}] references unknown node "${to}".`);
			}
			const id = entry.id !== undefined && entry.id !== null ? str(entry, "id").trim() : `${from}${to}`;
			if (!id) throw new SpecError(`"members"[${i}] "id" must not be empty.`);
			const mE = optNum(entry, "E", { min: 0, open: true });
			const mA = optNum(entry, "A", { min: 0, open: true });
			m = {
				id,
				from,
				to,
				...(mE !== undefined ? { E: mE } : {}),
				...(mA !== undefined ? { A: mA } : {}),
			};
		} else {
			throw new SpecError(`"members"[${i}] must be a member string like "AB" or an object {"from":"A","to":"B"}.`);
		}

		if (memberById.has(m.id)) {
			throw new SpecError(`duplicate member "${m.id}" in "members".`);
		}
		const pk = pairKey(m.from, m.to);
		if (memberByPair.has(pk)) {
			throw new SpecError(`duplicate member between "${m.from}" and "${m.to}" in "members".`);
		}

		const p1 = nodes[m.from]!;
		const p2 = nodes[m.to]!;
		const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
		if (!(len > MIN_MEMBER_LENGTH)) {
			throw new SpecError(`member "${m.id}" in "members" has zero length between "${m.from}" and "${m.to}".`);
		}

		members.push(m);
		memberById.set(m.id, m);
		memberByPair.set(pk, m);
	}

	if (!isObj(raw.supports)) {
		throw new SpecError(`"supports" must be an object mapping node names to "pin" or "roller", like {"A":"pin","C":"roller"}.`);
	}
	const supportEntries = Object.entries(raw.supports);
	if (supportEntries.length === 0) {
		throw new SpecError(`"supports" must define at least one support.`);
	}
	const supports: Record<string, TrussSupport> = {};
	for (let i = 0; i < supportEntries.length; i++) {
		const [nodeId, sup] = supportEntries[i]!;
		if (!nodeNames.has(nodeId)) {
			throw new SpecError(`"supports" references unknown node "${nodeId}".`);
		}
		if (sup !== "pin" && sup !== "roller") {
			throw new SpecError(`support at node "${nodeId}" in "supports" must be "pin" or "roller", got ${JSON.stringify(sup)}.`);
		}
		supports[nodeId] = sup;
	}

	const rawLoads = list(raw, "loads", MAX_LOADS);
	const loads: TrussLoad[] = [];
	for (let i = 0; i < rawLoads.length; i++) {
		const l = rawLoads[i]!;
		if (l.member !== undefined && l.member !== null) {
			const memName = typeof l.member === "string" ? l.member : String(l.member);
			if (!memberById.has(memName)) {
				throw new SpecError(`"loads"[${i}] references unknown member "${memName}"; truss loads act at a "node".`);
			}
			throw new SpecError(`"loads"[${i}] applies a load to member "${memName}", but truss members are axial-only; apply loads at a "node".`);
		}
		const node = str(l, "node").trim();
		if (!nodeNames.has(node)) {
			throw new SpecError(`"loads"[${i}] references unknown node "${node}".`);
		}
		if (l.M !== undefined && l.M !== null) {
			throw new SpecError(`"loads"[${i}] specifies moment "M", but truss pin joints carry only "Fx" and "Fy".`);
		}
		const Fx = optNum(l, "Fx");
		const Fy = optNum(l, "Fy");
		if (Fx === undefined && Fy === undefined) {
			throw new SpecError(`"loads"[${i}] at node "${node}" must specify "Fx" or "Fy".`);
		}
		const label = l.label !== undefined && l.label !== null ? str(l, "label").trim() || undefined : undefined;
		loads.push({
			node,
			Fx: Fx ?? 0,
			Fy: Fy ?? 0,
			...(label ? { label } : {}),
		});
	}

	let section: string[] | undefined;
	if (raw.section !== undefined && raw.section !== null) {
		if (!Array.isArray(raw.section)) {
			throw new SpecError(`"section" must be a list of member names to cut, like ["BC","BD","AD"].`);
		}
		if (raw.section.length === 0) {
			throw new SpecError(`"section" must list at least one member.`);
		}
		if (raw.section.length > MAX_SECTION_MEMBERS) {
			throw new SpecError(`"section" has ${raw.section.length} members; at most ${MAX_SECTION_MEMBERS} are supported.`);
		}
		const seenSec = new Set<string>();
		section = [];
		for (let i = 0; i < raw.section.length; i++) {
			const item: unknown = raw.section[i];
			if (typeof item !== "string" || !item.trim()) {
				throw new SpecError(`"section"[${i}] must be a member name string.`);
			}
			const key = item.trim();
			let resolved = memberById.get(key);
			if (!resolved) {
				// Also accept reversed node order (e.g. "DA" for member "AD") if it resolves cleanly.
				try {
					const parsed = parseMemberString(key, nodeNames);
					resolved = memberByPair.get(pairKey(parsed.from, parsed.to));
				} catch {
					resolved = undefined;
				}
			}
			if (!resolved) {
				throw new SpecError(`"section" references unknown member "${key}".`);
			}
			if (seenSec.has(resolved.id)) {
				throw new SpecError(`duplicate member "${resolved.id}" in "section".`);
			}
			seenSec.add(resolved.id);
			section.push(resolved.id);
		}
	}

	if (raw.practice !== undefined && typeof raw.practice !== "boolean") throw new SpecError(`"practice" must be true or false.`);
	let find: string | undefined;
	if (raw.find !== undefined && raw.find !== null) {
		const want = str(raw, "find").trim();
		const back = members.find((m) => m.id === want || `${m.to}${m.from}` === want || `${m.to}-${m.from}` === want);
		if (!back) throw new SpecError(`"find" references unknown member "${want}".`);
		find = back.id;
	}

	return {
		kind: "truss",
		unit,
		forceUnit,
		...(E !== undefined ? { E } : {}),
		...(A !== undefined ? { A } : {}),
		nodes,
		members,
		supports,
		loads,
		...(section ? { section } : {}),
		...(raw.practice === true ? { practice: true } : {}),
		...(find ? { find } : {}),
	};
}

// ─── Solver and method-of-sections working ───

function runStiffness(s: TrussSpec): StructureResult {
	return solveStructure({
		nodes: s.nodes,
		members: s.members.map((m) => ({
			id: m.id,
			from: m.from,
			to: m.to,
			truss: true,
			E: m.E ?? s.E,
			A: m.A ?? s.A,
		})),
		supports: s.supports,
		nodeLoads: s.loads.map((l) => ({ node: l.node, Fx: l.Fx, Fy: l.Fy })),
	});
}

function formatSignedForce(f: number): string {
	if (f === 0) return "0";
	return f > 0 ? `+${sig(f)} (T)` : `−${sig(Math.abs(f))} (C)`;
}

function formatSignedNum(v: number): string {
	return v === 0 ? "0" : minus(sig(v));
}

interface CutMemberOutward {
	id: string;
	u: string;
	v: string;
	px: number;
	py: number;
	dx: number;
	dy: number;
	force: number;
}

/** Partition nodes into connected components after removing `cutIds`. */
function partitionByCut(s: TrussSpec, cutIds: Set<string>): string[][] {
	const adj = new Map<string, string[]>();
	const nodeIds = Object.keys(s.nodes);
	for (const id of nodeIds) adj.set(id, []);
	for (const m of s.members) {
		if (cutIds.has(m.id)) continue;
		adj.get(m.from)!.push(m.to);
		adj.get(m.to)!.push(m.from);
	}
	const visited = new Set<string>();
	const comps: string[][] = [];
	for (const id of nodeIds) {
		if (visited.has(id)) continue;
		const comp: string[] = [];
		const stack = [id];
		visited.add(id);
		while (stack.length > 0) {
			const cur = stack.pop()!;
			comp.push(cur);
			for (const nb of adj.get(cur)!) {
				if (!visited.has(nb)) {
					visited.add(nb);
					stack.push(nb);
				}
			}
		}
		comps.push(comp);
	}
	return comps;
}

/** Build a concise method-of-sections working line for `s.section`. */
function buildSectionLine(s: TrussSpec, forces: Map<string, number>): string | null {
	if (!s.section || s.section.length === 0) return null;
	const cutSet = new Set(s.section);
	const memberMap = new Map(s.members.map((m) => [m.id, m]));
	const comps = partitionByCut(s, cutSet);

	const fallback = () => {
		const parts = s.section!.map((id) => `F_${id} = ${formatSignedForce(forces.get(id) ?? 0)}`);
		return `Section [${s.section!.join(", ")}] (${s.forceUnit}): ${parts.join(", ")}`;
	};

	if (comps.length !== 2) return fallback();

	const avgX = (c: string[]) => c.reduce((acc, id) => acc + s.nodes[id]![0], 0) / c.length;
	const [c0, c1] = comps as [string[], string[]];
	// Isolate the smaller side (breaking ties by left side).
	const keptList =
		c0.length < c1.length ? c0 : c1.length < c0.length ? c1 : avgX(c0) <= avgX(c1) ? c0 : c1;
	const kept = new Set(keptList);

	// Verify every cut member crosses between kept and the other side.
	const cut: CutMemberOutward[] = [];
	for (const id of s.section) {
		const m = memberMap.get(id)!;
		const inFrom = kept.has(m.from);
		const inTo = kept.has(m.to);
		if (inFrom === inTo) return fallback();
		const u = inFrom ? m.from : m.to;
		const v = inFrom ? m.to : m.from;
		const pu = s.nodes[u]!;
		const pv = s.nodes[v]!;
		const len = Math.hypot(pv[0] - pu[0], pv[1] - pu[1]);
		cut.push({
			id: m.id,
			u,
			v,
			px: pu[0],
			py: pu[1],
			dx: (pv[0] - pu[0]) / len,
			dy: (pv[1] - pu[1]) / len,
			force: forces.get(m.id) ?? 0,
		});
	}

	const nodeEntries = Object.entries(s.nodes);
	let span = 1;
	for (let i = 0; i < nodeEntries.length; i++) {
		for (let j = i + 1; j < nodeEntries.length; j++) {
			const d = Math.hypot(
				nodeEntries[j]![1][0] - nodeEntries[i]![1][0],
				nodeEntries[j]![1][1] - nodeEntries[i]![1][1],
			);
			if (d > span) span = d;
		}
	}

	const namePoint = (x: number, y: number): string => {
		for (const [id, [nx, ny]] of nodeEntries) {
			if (Math.hypot(x - nx, y - ny) <= NODE_MATCH_TOL * span) return id;
		}
		return `(${formatSignedNum(x)},${formatSignedNum(y)})`;
	};

	const sideTag = keptList.join(",");

	if (cut.length === 2) {
		const [a, b] = cut as [CutMemberOutward, CutMemberOutward];
		const eqA = Math.abs(a.dy) > PARALLEL_TOL && Math.abs(b.dy) <= PARALLEL_TOL ? "ΣFy = 0" : "ΣFx = 0";
		const eqB = eqA === "ΣFy = 0" ? "ΣFx = 0" : "ΣFy = 0";
		return `Section (side ${sideTag}): ${eqA} → F_${a.id} = ${formatSignedForce(a.force)}; ${eqB} → F_${b.id} = ${formatSignedForce(b.force)} ${s.forceUnit}`;
	}

	if (cut.length !== 3) return fallback();

	// For a 3-member cut, choose clean single-unknown equilibrium equations (moments at intersections + ΣFy / ΣFx).
	interface EqChoice {
		memberIdx: number;
		eq: string;
		priority: number;
		kind: "M" | "Fx" | "Fy" | "Fn";
	}

	const directChoices: EqChoice[] = [];
	for (let k = 0; k < 3; k++) {
		const target = cut[k]!;
		const others = cut.filter((_, idx) => idx !== k) as [CutMemberOutward, CutMemberOutward];
		const [a, b] = others;
		const det = a.dx * b.dy - a.dy * b.dx;

		if (Math.abs(det) <= PARALLEL_TOL) {
			// The other two members are parallel: projecting perpendicular to them isolates `target`.
			const perp = Math.abs(target.dx * (-a.dy) + target.dy * a.dx);
			if (perp > PARALLEL_TOL) {
				if (Math.abs(a.dy) <= PARALLEL_TOL) {
					directChoices.push({ memberIdx: k, eq: "ΣFy = 0", priority: 1, kind: "Fy" });
				} else if (Math.abs(a.dx) <= PARALLEL_TOL) {
					directChoices.push({ memberIdx: k, eq: "ΣFx = 0", priority: 1, kind: "Fx" });
				} else {
					directChoices.push({ memberIdx: k, eq: "ΣF⊥ = 0", priority: 2, kind: "Fn" });
				}
			}
		} else {
			// Line intersection: P_a + t * d_a = P_b + s * d_b
			const rx = b.px - a.px;
			const ry = b.py - a.py;
			const t = (rx * b.dy - ry * b.dx) / det;
			const ix = a.px + t * a.dx;
			const iy = a.py + t * a.dy;
			const arm = (target.px - ix) * target.dy - (target.py - iy) * target.dx;
			if (Math.abs(arm) > NODE_MATCH_TOL * span) {
				const ptName = namePoint(ix, iy);
				const isNode = !ptName.startsWith("(");
				directChoices.push({
					memberIdx: k,
					eq: `ΣM_${ptName} = 0`,
					priority: isNode ? 2 : 4,
					kind: "M",
				});
			}
		}
	}

	// Pick up to 2 direct equations first (preferring ΣFy/ΣFx and named-node moments), then close with ΣFy or ΣFx if valid.
	directChoices.sort((p, q) => p.priority - q.priority);
	const chosen: { idx: number; eq: string; kind: string }[] = [];
	const solvedIdx = new Set<number>();

	for (const ch of directChoices) {
		if (solvedIdx.has(ch.memberIdx)) continue;
		if (chosen.length === 2 && ch.kind === "M") {
			// Before taking a 3rd moment equation, prefer ΣFy = 0 or ΣFx = 0 for the last unknown.
			const rem = cut[ch.memberIdx]!;
			const hasFy = chosen.some((c) => c.kind === "Fy");
			const hasFx = chosen.some((c) => c.kind === "Fx");
			if (!hasFy && Math.abs(rem.dy) > PARALLEL_TOL) {
				chosen.push({ idx: ch.memberIdx, eq: "ΣFy = 0", kind: "Fy" });
				solvedIdx.add(ch.memberIdx);
				continue;
			}
			if (!hasFx && Math.abs(rem.dx) > PARALLEL_TOL) {
				chosen.push({ idx: ch.memberIdx, eq: "ΣFx = 0", kind: "Fx" });
				solvedIdx.add(ch.memberIdx);
				continue;
			}
		}
		chosen.push({ idx: ch.memberIdx, eq: ch.eq, kind: ch.kind });
		solvedIdx.add(ch.memberIdx);
	}

	// Fill any unsolved member using ΣFy = 0 or ΣFx = 0 (back-substitution).
	for (let k = 0; k < 3; k++) {
		if (solvedIdx.has(k)) continue;
		const rem = cut[k]!;
		const hasFy = chosen.some((c) => c.kind === "Fy");
		const hasFx = chosen.some((c) => c.kind === "Fx");
		if (!hasFy && Math.abs(rem.dy) > PARALLEL_TOL) {
			chosen.push({ idx: k, eq: "ΣFy = 0", kind: "Fy" });
		} else if (!hasFx && Math.abs(rem.dx) > PARALLEL_TOL) {
			chosen.push({ idx: k, eq: "ΣFx = 0", kind: "Fx" });
		} else {
			chosen.push({ idx: k, eq: `ΣM_${rem.u} = 0`, kind: "M" });
		}
		solvedIdx.add(k);
	}

	const steps = chosen.map((c) => {
		const m = cut[c.idx]!;
		return `${c.eq} → F_${m.id} = ${formatSignedForce(m.force)}`;
	});
	return `Section (side ${sideTag}): ${steps.join("; ")} (${s.forceUnit})`;
}

export function solveTruss(s: TrussSpec): Solution {
	const res = runStiffness(s);

	const rawForces: number[] = [];
	for (const m of s.members) rawForces.push(res.force(m.id));
	for (const [nodeId, sup] of Object.entries(s.supports)) {
		const r = res.reactions[nodeId]!;
		if (sup === "pin") rawForces.push(r.Fx);
		rawForces.push(r.Fy);
	}
	const forceScale = Math.max(1, ...rawForces.map(Math.abs));
	const cleanF = (v: number): number => (Math.abs(v) <= ZERO_FORCE_REL_TOL * forceScale ? 0 : v);

	const values: Record<string, number> = {};
	const reactionParts: string[] = [];
	let reactionCount = 0;

	for (const [nodeId, sup] of Object.entries(s.supports)) {
		const r = res.reactions[nodeId]!;
		const ry = cleanF(r.Fy);
		if (sup === "pin") {
			const rx = cleanF(r.Fx);
			values[`${nodeId}x`] = rx;
			values[`${nodeId}y`] = ry;
			reactionParts.push(`${nodeId}x = ${formatSignedNum(rx)}`, `${nodeId}y = ${formatSignedNum(ry)}`);
			reactionCount += 2;
		} else {
			values[`${nodeId}y`] = ry;
			reactionParts.push(`${nodeId}y = ${formatSignedNum(ry)}`);
			reactionCount += 1;
		}
	}

	const memberForces = new Map<string, number>();
	for (const m of s.members) {
		const f = cleanF(res.force(m.id));
		values[`F_${m.id}`] = f;
		memberForces.set(m.id, f);
	}

	const di = res.indeterminacy;
	values.DI = di;

	// Indeterminate member forces depend on the stiffness ratios, so a half-given E or A cannot be filled with 1.
	const warnings: string[] = [];
	if (di > 0) {
		const assumed: string[] = [];
		for (const key of ["E", "A"] as const) {
			const given = s.members.filter((m) => (m[key] ?? s[key]) !== undefined).length;
			if (given > 0 && given < s.members.length) throw new SpecError(`this truss is indeterminate, so give "${key}" for every member or for none.`);
			if (given === 0) assumed.push(key);
		}
		if (assumed.length) warnings.push(`Indeterminate truss: the member forces assume equal ${assumed.join("")} in every member.`);
	}

	const hasEA = s.members.every((m) => (m.E ?? s.E) !== undefined && (m.A ?? s.A) !== undefined);
	let dmax = 0;
	let dmaxNode = Object.keys(s.nodes)[0] ?? "";
	for (const [nodeId, d] of Object.entries(res.disp)) {
		const mag = Math.hypot(d.ux, d.uy);
		if (mag > dmax) {
			dmax = mag;
			dmaxNode = nodeId;
		}
	}
	dmax = cleanZero(dmax);
	if (hasEA) {
		values.dmax = dmax;
	}

	const fu = s.forceUnit;
	const jCount = Object.keys(s.nodes).length;
	const mCount = s.members.length;
	const lines: string[] = [];

	if (s.practice) {
		lines.push(`${mCount} members, ${jCount} joints, ${reactionCount} support forces${s.find ? `; find the force in ${s.find}` : ""}`);
		return { values, lines, warnings };
	}

	// Line 1: Reactions & sign convention.
	lines.push(`Reactions (${fu}, +x right, +y up): ${reactionParts.join(", ")}`);

	// Line 2: Determinacy check (m + r vs 2j).
	const detLabel = di === 0 ? "statically determinate" : `statically indeterminate (DI = ${di})`;
	lines.push(`Determinacy: m + r = ${mCount} + ${reactionCount} = ${mCount + reactionCount} vs 2j = ${2 * jCount} → ${detLabel}`);

	// Line 3 (and 4 if 7–12 members): Member forces (+T / −C).
	const memberStrings = s.members.map((m) => `${m.id} = ${formatSignedForce(memberForces.get(m.id) ?? 0)}`);
	if (memberStrings.length <= 6) {
		lines.push(`Members (${fu}, +T / −C): ${memberStrings.join(", ")}`);
	} else if (memberStrings.length <= 12) {
		const mid = Math.ceil(memberStrings.length / 2);
		lines.push(`Members (${fu}, +T / −C): ${memberStrings.slice(0, mid).join(", ")}`);
		lines.push(`Members cont.: ${memberStrings.slice(mid).join(", ")}`);
	} else {
		let maxT: { id: string; f: number } | null = null;
		let maxC: { id: string; f: number } | null = null;
		const zeros: string[] = [];
		for (const m of s.members) {
			const f = memberForces.get(m.id) ?? 0;
			if (f === 0) zeros.push(m.id);
			else if (f > 0 && (!maxT || f > maxT.f)) maxT = { id: m.id, f };
			else if (f < 0 && (!maxC || f < maxC.f)) maxC = { id: m.id, f };
		}
		const summary: string[] = [];
		if (maxT) summary.push(`max tension ${maxT.id} = +${sig(maxT.f)} ${fu}`);
		if (maxC) summary.push(`max compression ${maxC.id} = −${sig(Math.abs(maxC.f))} ${fu}`);
		if (zeros.length) summary.push(`zero-force: ${zeros.join(", ")}`);
		lines.push(`Members (+T / −C): ${summary.join("; ") || "all zero"}`);
	}

	// Optional section cut working.
	const secLine = buildSectionLine(s, memberForces);
	if (secLine) lines.push(secLine);

	// Optional max displacement when EA is given.
	if (hasEA) {
		lines.push(`Max displacement: dmax = ${sig(dmax)} ${s.unit} at node ${dmaxNode}`);
	}

	return { values, lines: lines.slice(0, 6), warnings };
}

// ─── Collision-aware label placement (conservative over Scene.text and layout test) ───

function boxOf(x: number, y: number, text: string, anchor: "start" | "middle" | "end", small: boolean): Box {
	const size = small ? 13 : 15;
	const w = text.length * size * LABEL_CHAR_W;
	const h = size * LABEL_TEXT_H;
	const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
	return { x0: left - LABEL_PAD, y0: y - h / 2 - LABEL_PAD, x1: left + w + LABEL_PAD, y1: y + h / 2 + LABEL_PAD };
}

const hitsBox = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function hitsSeg(b: Box, [x1, y1, x2, y2]: Seg): boolean {
	const len = Math.hypot(x2 - x1, y2 - y1);
	const n = Math.min(60, Math.max(2, Math.ceil(len / 4)));
	for (let i = 0; i <= n; i++) {
		const x = x1 + ((x2 - x1) * i) / n;
		const y = y1 + ((y2 - y1) * i) / n;
		if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return true;
	}
	return false;
}

function segDistToSeg(a: Seg, b: Seg): number {
	// Approximate distance between segments via midpoint and endpoint samples (fast, bounded).
	const ptsA: Pt[] = [
		[(a[0] + a[2]) / 2, (a[1] + a[3]) / 2],
		[a[0] + (a[2] - a[0]) * 0.25, a[1] + (a[3] - a[1]) * 0.25],
		[a[0] + (a[2] - a[0]) * 0.75, a[1] + (a[3] - a[1]) * 0.75],
	];
	let best = Infinity;
	const bx = b[2] - b[0];
	const by = b[3] - b[1];
	const bLen2 = bx * bx + by * by;
	for (const [px, py] of ptsA) {
		const t = bLen2 > 1e-9 ? Math.max(0, Math.min(1, ((px - b[0]) * bx + (py - b[1]) * by) / bLen2)) : 0;
		const d = Math.hypot(px - (b[0] + t * bx), py - (b[1] + t * by));
		if (d < best) best = d;
	}
	return best;
}

interface PlaceOpts {
	small?: boolean;
	accent?: boolean;
	minY?: number;
	preferAnchor?: "start" | "middle" | "end";
	extraAnchors?: Pt[];
}

function makePlacer(sc: Scene, segs: Seg[], placed: Box[], minX: number, maxX: number) {
	return (
		px: number,
		py: number,
		dx: number,
		dy: number,
		text: string,
		radii: number[],
		o: PlaceOpts = {},
	): Box => {
		const base = Math.atan2(dy, dx);
		const angles = [0, 25, -25, 55, -55, 90, -90, 130, -130, 180];
		const centers: Pt[] = [[px, py], ...(o.extraAnchors ?? [])];
		const allRadii = [...radii, radii[radii.length - 1]! + 16, radii[radii.length - 1]! + 34];

		let best: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Box } | null = null;
		let bestScore = Infinity;

		search: for (let ci = 0; ci < centers.length; ci++) {
			const [cx0, cy0] = centers[ci]!;
			for (let ri = 0; ri < allRadii.length; ri++) {
				const r = allRadii[ri]!;
				for (let ai = 0; ai < angles.length; ai++) {
					const a = base + rad(angles[ai]!);
					const ux = Math.cos(a);
					const uy = Math.sin(a);
					const anchor: "start" | "middle" | "end" =
						o.preferAnchor ?? (r === 0 ? "middle" : ux > 0.35 ? "start" : ux < -0.35 ? "end" : "middle");
					const x = cx0 + ux * r + (anchor === "start" ? 3 : anchor === "end" ? -3 : 0);
					const y = cy0 + uy * r;
					const box = boxOf(x, y, text, anchor, !!o.small);

					let boxHits = 0;
					for (const q of placed) if (hitsBox(box, q)) boxHits++;
					let segHits = 0;
					for (const g of segs) if (hitsSeg(box, g)) segHits++;

					let score = boxHits * 10000 + segHits * 35 + ci * 4 + ri * 1.4 + ai * 0.2;
					if (box.x0 < minX) score += 600 + (minX - box.x0) * 4;
					if (box.x1 > maxX) score += 600 + (box.x1 - maxX) * 4;
					if (o.minY !== undefined && box.y0 < o.minY) score += 600 + (o.minY - box.y0) * 4;

					if (score < bestScore) {
						bestScore = score;
						best = { x, y, anchor, box };
					}
					if (boxHits === 0 && segHits === 0 && box.x0 >= minX && box.x1 <= maxX && (o.minY === undefined || box.y0 >= o.minY)) {
						break search;
					}
				}
			}
		}

		// Guaranteed zero-overlap fallback: step downward in the clear margin if everything nearby collided.
		let chosen = best!;
		if (placed.some((q) => hitsBox(chosen.box, q))) {
			const fallbackX = Math.max(minX + 40, Math.min(maxX - 40, px));
			let fy = Math.max(py + 16, o.minY ?? 26);
			for (let step = 0; step < 30; step++) {
				const candBox = boxOf(fallbackX, fy, text, "middle", !!o.small);
				if (!placed.some((q) => hitsBox(candBox, q))) {
					chosen = { x: fallbackX, y: fy, anchor: "middle", box: candBox };
					break;
				}
				fy += 18;
			}
		}

		placed.push(chosen.box);
		sc.text(chosen.x, chosen.y, text, { anchor: chosen.anchor, small: o.small, accent: o.accent });
		return chosen.box;
	};
}

// ─── Support & Joint Primitives ───

function drawPinSupport(sc: Scene, segs: Seg[], cx: number, cy: number): number {
	const bw = 10;
	const bh = 14;
	const yBase = cy + bh;
	sc.line(cx, cy + 4, cx - bw, yBase, "thin");
	sc.line(cx, cy + 4, cx + bw, yBase, "thin");
	sc.line(cx - bw - 4, yBase, cx + bw + 4, yBase, "axis");
	segs.push([cx, cy, cx - bw, yBase], [cx, cy, cx + bw, yBase], [cx - bw - 4, yBase, cx + bw + 4, yBase]);
	for (let i = 0; i < 5; i++) {
		const hx = cx - bw - 1 + i * 5.5;
		sc.line(hx, yBase, hx - 4.5, yBase + 6, "thin");
	}
	return yBase + 6;
}

function drawRollerSupport(sc: Scene, segs: Seg[], cx: number, cy: number): number {
	const bw = 9;
	const bh = 11;
	const yTri = cy + bh;
	const rWheel = 2.6;
	const yWheel = yTri + rWheel;
	const yGround = yWheel + rWheel;
	sc.line(cx, cy + 4, cx - bw, yTri, "thin");
	sc.line(cx, cy + 4, cx + bw, yTri, "thin");
	sc.line(cx - bw, yTri, cx + bw, yTri, "thin");
	sc.circle(cx - 5, yWheel, rWheel, "thin");
	sc.circle(cx + 5, yWheel, rWheel, "thin");
	sc.line(cx - bw - 5, yGround, cx + bw + 5, yGround, "axis");
	segs.push([cx, cy, cx - bw, yGround], [cx, cy, cx + bw, yGround], [cx - bw - 5, yGround, cx + bw + 5, yGround]);
	for (let i = 0; i < 5; i++) {
		const hx = cx - bw - 1 + i * 5.5;
		sc.line(hx, yGround, hx - 4.5, yGround + 6, "thin");
	}
	return yGround + 6;
}

function drawPinJoint(sc: Scene, p: Pt, r = 4.2) {
	sc.circle(p[0], p[1], r, "body");
	sc.dot(p[0], p[1], 1.7);
}

/** Pick the largest empty angular gap around a joint for placing its node label. */
function bestGapDir(rays: number[], fallback: Pt): Pt {
	if (rays.length === 0) return fallback;
	const sorted = [...rays].sort((a, b) => a - b);
	let bestGap = -1;
	let bestAngle = Math.atan2(fallback[1], fallback[0]);
	for (let i = 0; i < sorted.length; i++) {
		const a0 = sorted[i]!;
		const a1 = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + 2 * Math.PI;
		const gap = a1 - a0;
		if (gap > bestGap) {
			bestGap = gap;
			bestAngle = a0 + gap / 2;
		}
	}
	return [Math.cos(bestAngle), Math.sin(bestAngle)];
}

// ─── Main Drawing Function ───

export function drawTruss(s: TrussSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const segs: Seg[] = [];
	const placed: Box[] = [];
	const W = 440;
	const place = makePlacer(sc, segs, placed, 6, MAX_DRAW_W);

	const nodeEntries = Object.entries(s.nodes);
	let wxMin = Infinity;
	let wxMax = -Infinity;
	let wyMin = Infinity;
	let wyMax = -Infinity;
	for (const [, [wx, wy]] of nodeEntries) {
		if (wx < wxMin) wxMin = wx;
		if (wx > wxMax) wxMax = wx;
		if (wy < wyMin) wyMin = wy;
		if (wy > wyMax) wyMax = wy;
	}
	const spanX = wxMax - wxMin;
	const spanY = wyMax - wyMin;

	// Header
	const di = sol.values.DI ?? 0;
	const headLeft = `Truss (${s.forceUnit}, ${s.unit})`;
	const headRight = s.practice ? (s.find ? `Find the force in ${s.find}` : "") : di === 0 ? "Determinate (DI = 0)" : `Indeterminate (DI = ${di})`;
	sc.text(10, 14, headLeft, { anchor: "start", small: true });
	placed.push(boxOf(10, 14, headLeft, "start", true));
	sc.text(W - 10, 14, headRight, { anchor: "end", small: true });
	placed.push(boxOf(W - 10, 14, headRight, "end", true));

	// Uniform isotropic scale
	const boxX0 = 60;
	const boxX1 = W - 60;
	const boxW = boxX1 - boxX0;
	const boxHMax = 185;
	const scFactor =
		spanX > 1e-9 && spanY > 1e-9
			? Math.min(boxW / spanX, boxHMax / spanY)
			: spanX > 1e-9
				? boxW / spanX
				: boxHMax / Math.max(spanY, 1e-9);
	const actualW = spanX * scFactor;
	const actualH = spanY * scFactor;
	const ox = (boxX0 + boxX1 - actualW) / 2;
	const oy = 92;

	const screen = new Map<string, Pt>();
	let centX = 0;
	let centY = 0;
	for (const [nodeId, [wx, wy]] of nodeEntries) {
		const pt: Pt = [ox + (wx - wxMin) * scFactor, oy + (wyMax - wy) * scFactor];
		screen.set(nodeId, pt);
		centX += pt[0];
		centY += pt[1];
	}
	centX /= nodeEntries.length;
	centY /= nodeEntries.length;

	// Track incident rays at every node (in SVG screen angle radians) so node labels sit in open space.
	const nodeRays = new Map<string, number[]>();
	for (const [nodeId] of nodeEntries) nodeRays.set(nodeId, []);
	const addRay = (nodeId: string, dx: number, dy: number) => {
		if (Math.hypot(dx, dy) > 1e-6) nodeRays.get(nodeId)!.push(Math.atan2(dy, dx));
	};

	// Support symbols
	const supportBottom = new Map<string, number>();
	let maxDrawY = oy + actualH;
	for (const [nodeId, sup] of Object.entries(s.supports)) {
		const [px, py] = screen.get(nodeId)!;
		const yb = sup === "pin" ? drawPinSupport(sc, segs, px, py) : drawRollerSupport(sc, segs, px, py);
		supportBottom.set(nodeId, yb);
		if (yb > maxDrawY) maxDrawY = yb;
		addRay(nodeId, 0, 1);
	}

	// Member forces and styling (Theme colours only: accent for tension, bold fg for compression, dashed muted for zero-force)
	const memberSegs: Seg[] = [];
	const forces = s.members.map((m) => sol.values[`F_${m.id}`] ?? 0);
	const maxMemberF = Math.max(1e-12, ...forces.map(Math.abs));
	const jointR = 4.2;

	for (let i = 0; i < s.members.length; i++) {
		const m = s.members[i]!;
		const f = forces[i]!;
		const p1 = screen.get(m.from)!;
		const p2 = screen.get(m.to)!;
		const dx = p2[0] - p1[0];
		const dy = p2[1] - p1[1];
		const len = Math.hypot(dx, dy);
		const ux = dx / len;
		const uy = dy / len;
		const t = len > 2 * jointR + 2 ? jointR : 0;
		const x1 = p1[0] + ux * t;
		const y1 = p1[1] + uy * t;
		const x2 = p2[0] - ux * t;
		const y2 = p2[1] - uy * t;

		const isZero = Math.abs(f) <= ZERO_FORCE_REL_TOL * maxMemberF;
		if (s.practice) {
			styledLine(sc, x1, y1, x2, y2, m.id === s.find ? "curve" : "body", `stroke-width:${m.id === s.find ? 4 : 2.6};stroke-linecap:round`);
		} else if (isZero) {
			styledLine(sc, x1, y1, x2, y2, "ghost", "stroke-width:1.8;stroke-dasharray:5 4");
		} else if (f > 0) {
			styledLine(sc, x1, y1, x2, y2, "curve", "stroke-width:2.8;stroke-linecap:round");
		} else {
			styledLine(sc, x1, y1, x2, y2, "body", "stroke-width:4.2;stroke-linecap:round");
		}

		const seg: Seg = [p1[0], p1[1], p2[0], p2[1]];
		segs.push(seg);
		memberSegs.push(seg);
		addRay(m.from, dx, dy);
		addRay(m.to, -dx, -dy);
	}

	// Section cut dashed path (when s.section is provided)
	let cutLabelAnchor: { pt: Pt; dir: Pt } | null = null;
	if (!s.practice && s.section && s.section.length > 0) {
		const memberById = new Map(s.members.map((m) => [m.id, m]));
		const mids: Pt[] = s.section.map((mid) => {
			const m = memberById.get(mid)!;
			const p1 = screen.get(m.from)!;
			const p2 = screen.get(m.to)!;
			return [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
		});
		let cutPts: Pt[];
		if (mids.length === 1) {
			const m = memberById.get(s.section[0]!)!;
			const p1 = screen.get(m.from)!;
			const p2 = screen.get(m.to)!;
			const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
			const nx = -(p2[1] - p1[1]) / len;
			const ny = (p2[0] - p1[0]) / len;
			const c = mids[0]!;
			cutPts = [
				[c[0] - nx * 22, c[1] - ny * 22],
				[c[0] + nx * 22, c[1] + ny * 22],
			];
		} else {
			// Order midpoints along the axis between the two farthest midpoints, then extend both ends.
			let bestA = 0;
			let bestB = 1;
			let bestD = -1;
			for (let i = 0; i < mids.length; i++) {
				for (let j = i + 1; j < mids.length; j++) {
					const d = Math.hypot(mids[j]![0] - mids[i]![0], mids[j]![1] - mids[i]![1]);
					if (d > bestD) {
						bestD = d;
						bestA = i;
						bestB = j;
					}
				}
			}
			const pa = mids[bestA]!;
			const pb = mids[bestB]!;
			const axLen = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
			const axX = (pb[0] - pa[0]) / axLen;
			const axY = (pb[1] - pa[1]) / axLen;
			const ordered = [...mids].sort(
				(p, q) => (p[0] - pa[0]) * axX + (p[1] - pa[1]) * axY - ((q[0] - pa[0]) * axX + (q[1] - pa[1]) * axY),
			);
			const first = ordered[0]!;
			const last = ordered[ordered.length - 1]!;
			const ext = 20;
			cutPts = [
				[first[0] - axX * ext, first[1] - axY * ext],
				...ordered,
				[last[0] + axX * ext, last[1] + axY * ext],
			];
		}
		styledPath(sc, cutPts, "curve", `stroke:${theme.accent};stroke-width:1.8;stroke-dasharray:7 4`);
		for (let i = 0; i < cutPts.length - 1; i++) {
			segs.push([cutPts[i]![0], cutPts[i]![1], cutPts[i + 1]![0], cutPts[i + 1]![1]]);
		}
		// Prefer the upper end of the cut line for the "Section" label.
		const start = cutPts[0]!;
		const end = cutPts[cutPts.length - 1]!;
		const topEnd = start[1] <= end[1] ? start : end;
		const otherEnd = start[1] <= end[1] ? end : start;
		const dLen = Math.hypot(topEnd[0] - otherEnd[0], topEnd[1] - otherEnd[1]) || 1;
		cutLabelAnchor = { pt: topEnd, dir: [(topEnd[0] - otherEnd[0]) / dLen, (topEnd[1] - otherEnd[1]) / dLen] };
	}

	// Pin joints
	for (const [, pt] of screen) drawPinJoint(sc, pt, jointR);

	// Aggregate external loads per node
	const netLoad = new Map<string, { Fx: number; Fy: number; label?: string }>();
	for (const l of s.loads) {
		const cur = netLoad.get(l.node) ?? { Fx: 0, Fy: 0 };
		cur.Fx += l.Fx;
		cur.Fy += l.Fy;
		if (l.label && !cur.label) cur.label = l.label;
		netLoad.set(l.node, cur);
	}

	const extMags: number[] = [];
	for (const [, l] of netLoad) {
		if (Math.abs(l.Fx) > ZERO_FORCE_ABS_TOL) extMags.push(Math.abs(l.Fx));
		if (Math.abs(l.Fy) > ZERO_FORCE_ABS_TOL) extMags.push(Math.abs(l.Fy));
	}
	for (const [nodeId, sup] of Object.entries(s.practice ? {} : s.supports)) {
		if (sup === "pin") extMags.push(Math.abs(sol.values[`${nodeId}x`] ?? 0));
		extMags.push(Math.abs(sol.values[`${nodeId}y`] ?? 0));
	}
	const maxExtF = Math.max(1e-12, ...extMags);

	// Helper: pick pushing-in vs pulling-out side of a node to avoid overlapping incident truss bars.
	const drawExternalArrow = (
		nodeId: string,
		ux: number,
		uy: number,
		mag: number,
		cls: "force" | "reaction",
		preferPush: boolean,
	): { tail: Pt; tip: Pt; freeEnd: Pt; outDir: Pt } => {
		const [px, py] = screen.get(nodeId)!;
		const len = scaleLen(mag, maxExtF, 36, 52);
		const gap = 6;
		const pushSeg: Seg = [px - ux * (gap + len), py - uy * (gap + len), px - ux * gap, py - uy * gap];
		const pullSeg: Seg = [px + ux * gap, py + uy * gap, px + ux * (gap + len), py + uy * (gap + len)];

		const minDist = (cand: Seg): number => {
			let d = Infinity;
			for (const ms of memberSegs) {
				const cur = segDistToSeg(cand, ms);
				if (cur < d) d = cur;
			}
			return d;
		};

		const dPush = minDist(pushSeg);
		const dPull = minDist(pullSeg);
		const usePush = preferPush ? dPush >= dPull - 6 : dPush > dPull + 6;
		const chosen = usePush ? pushSeg : pullSeg;
		sc.arrow(chosen[0], chosen[1], chosen[2], chosen[3], cls);
		segs.push(chosen);
		if (usePush) {
			addRay(nodeId, -ux, -uy);
		} else {
			addRay(nodeId, ux, uy);
		}
		const freeEnd: Pt = usePush ? [chosen[0], chosen[1]] : [chosen[2], chosen[3]];
		const outDir: Pt = usePush ? [-ux, -uy] : [ux, uy];
		if (chosen[1] > maxDrawY) maxDrawY = chosen[1];
		if (chosen[3] > maxDrawY) maxDrawY = chosen[3];
		return { tail: [chosen[0], chosen[1]], tip: [chosen[2], chosen[3]], freeEnd, outDir };
	};

	// Draw external loads and queue their labels
	const pendingLoadLabels: { pt: Pt; dir: Pt; text: string }[] = [];
	for (const [nodeId, l] of netLoad) {
		const hasX = Math.abs(l.Fx) > ZERO_FORCE_REL_TOL * maxExtF;
		const hasY = Math.abs(l.Fy) > ZERO_FORCE_REL_TOL * maxExtF;
		if (hasY) {
			const uy = l.Fy > 0 ? -1 : 1; // SVG +y is down
			const arr = drawExternalArrow(nodeId, 0, uy, Math.abs(l.Fy), "force", true);
			const prefix = l.label && !hasX ? `${l.label} = ` : "";
			pendingLoadLabels.push({ pt: arr.freeEnd, dir: arr.outDir, text: `${prefix}${sig(Math.abs(l.Fy))} ${s.forceUnit}` });
		}
		if (hasX) {
			const ux = l.Fx > 0 ? 1 : -1;
			const arr = drawExternalArrow(nodeId, ux, 0, Math.abs(l.Fx), "force", true);
			const prefix = l.label && !hasY ? `${l.label} = ` : "";
			pendingLoadLabels.push({ pt: arr.freeEnd, dir: arr.outDir, text: `${prefix}${sig(Math.abs(l.Fx))} ${s.forceUnit}` });
		}
	}

	// Draw support reaction arrows and queue their labels
	const pendingReactionLabels: { pt: Pt; dir: Pt; text: string }[] = [];
	for (const [nodeId, sup] of Object.entries(s.supports)) {
		const [px, py] = screen.get(nodeId)!;
		const ySupBot = supportBottom.get(nodeId) ?? py + 18;
		if (s.practice) continue;
		const ry = sol.values[`${nodeId}y`] ?? 0;
		if (Math.abs(ry) > ZERO_FORCE_REL_TOL * maxExtF) {
			const len = scaleLen(Math.abs(ry), maxExtF, 34, 46);
			const yStart = ySupBot + 4;
			const yEnd = yStart + len;
			if (ry > 0) {
				sc.arrow(px, yEnd, px, yStart, "reaction");
			} else {
				sc.arrow(px, yStart, px, yEnd, "reaction");
			}
			segs.push([px, yStart, px, yEnd]);
			if (yEnd > maxDrawY) maxDrawY = yEnd;
			pendingReactionLabels.push({
				pt: [px, yEnd],
				dir: [0, 1],
				text: `${nodeId}y = ${formatSignedNum(ry)} ${s.forceUnit}`,
			});
		}
		if (sup === "pin") {
			const rx = sol.values[`${nodeId}x`] ?? 0;
			if (Math.abs(rx) > ZERO_FORCE_REL_TOL * maxExtF) {
				const ux = rx > 0 ? 1 : -1;
				const arr = drawExternalArrow(nodeId, ux, 0, Math.abs(rx), "reaction", true);
				pendingReactionLabels.push({
					pt: arr.freeEnd,
					dir: arr.outDir,
					text: `${nodeId}x = ${formatSignedNum(rx)} ${s.forceUnit}`,
				});
			}
		}
	}

	// 1. Place node letters cleanly in the largest angular gap at each pin
	for (const [nodeId, pt] of screen) {
		const dxC = pt[0] - centX;
		const dyC = pt[1] - centY;
		const dC = Math.hypot(dxC, dyC) || 1;
		const dir = bestGapDir(nodeRays.get(nodeId)!, [dxC / dC, dyC / dC]);
		const b = place(pt[0], pt[1], dir[0], dir[1], nodeId, [14, 21, 28], { minY: 28 });
		if (b.y1 > maxDrawY) maxDrawY = b.y1;
	}

	// 2. Place external load labels
	for (const lbl of pendingLoadLabels) {
		const b = place(lbl.pt[0], lbl.pt[1], lbl.dir[0], lbl.dir[1], lbl.text, [12, 20, 30], { small: true, minY: 28 });
		if (b.y1 > maxDrawY) maxDrawY = b.y1;
	}

	// 3. Place reaction labels
	for (const lbl of pendingReactionLabels) {
		const b = place(lbl.pt[0], lbl.pt[1], lbl.dir[0], lbl.dir[1], lbl.text, [12, 20, 30], {
			small: true,
			accent: true,
			minY: 28,
		});
		if (b.y1 > maxDrawY) maxDrawY = b.y1;
	}

	// 4. Place member force labels ("16.7 (C)", "13.3 (T)", "0")
	for (let i = 0; i < s.members.length && !s.practice; i++) {
		const m = s.members[i]!;
		const f = forces[i]!;
		const p1 = screen.get(m.from)!;
		const p2 = screen.get(m.to)!;
		const dx = p2[0] - p1[0];
		const dy = p2[1] - p1[1];
		const len = Math.hypot(dx, dy) || 1;
		const mx = (p1[0] + p2[0]) / 2;
		const my = (p1[1] + p2[1]) / 2;
		let nx = -dy / len;
		let ny = dx / len;
		if (nx * (mx - centX) + ny * (my - centY) < 0) {
			nx = -nx;
			ny = -ny;
		}
		const isZero = Math.abs(f) <= ZERO_FORCE_REL_TOL * maxMemberF;
		const txt = isZero ? "0" : f > 0 ? `${sig(f)} (T)` : `${sig(Math.abs(f))} (C)`;
		const extraAnchors: Pt[] = [
			[p1[0] + dx * 0.4, p1[1] + dy * 0.4],
			[p1[0] + dx * 0.6, p1[1] + dy * 0.6],
		];
		const b = place(mx, my, nx, ny, txt, [12, 19, 28], {
			small: true,
			accent: !isZero && f > 0,
			minY: 28,
			extraAnchors,
		});
		if (b.y1 > maxDrawY) maxDrawY = b.y1;
	}

	// 5. Place section cut tag
	if (cutLabelAnchor) {
		const b = place(
			cutLabelAnchor.pt[0],
			cutLabelAnchor.pt[1],
			cutLabelAnchor.dir[0],
			cutLabelAnchor.dir[1],
			"Section",
			[12, 20, 30],
			{ small: true, accent: true, minY: 28 },
		);
		if (b.y1 > maxDrawY) maxDrawY = b.y1;
	}

	// Span dimensions along the bottom (bay lengths along bottom-most nodes when clear, else total span)
	let yFooterBase = Math.ceil(maxDrawY);
	if (spanX > 1e-9) {
		const yDim = yFooterBase + 16;
		const bottomXs = [...new Set(
			nodeEntries
				.filter(([, [, wy]]) => Math.abs(wy - wyMin) <= 1e-6 * Math.max(1, spanY))
				.map(([, [wx]]) => wx),
		)].sort((a, b) => a - b);
		const marks = bottomXs.length >= 2 && Math.abs(bottomXs[0]! - wxMin) < 1e-6 && Math.abs(bottomXs[bottomXs.length - 1]! - wxMax) < 1e-6
			? bottomXs
			: [wxMin, wxMax];
		const minBayPx = marks.length > 2
			? Math.min(...marks.slice(1).map((x, idx) => (x - marks[idx]!) * scFactor))
			: actualW;
		const dimMarks = minBayPx >= 52 && marks.length <= 6 ? marks : [wxMin, wxMax];

		for (let i = 0; i < dimMarks.length - 1; i++) {
			const x0 = ox + (dimMarks[i]! - wxMin) * scFactor;
			const x1 = ox + (dimMarks[i + 1]! - wxMin) * scFactor;
			if (x1 - x0 < 6) continue;
			sc.dim(x0, yDim, x1, yDim);
			const lbl = `${sig(dimMarks[i + 1]! - dimMarks[i]!)} ${s.unit}`;
			sc.text((x0 + x1) / 2, yDim + 14, lbl, { small: true });
			placed.push(boxOf((x0 + x1) / 2, yDim + 14, lbl, "middle", true));
		}
		for (const mx of dimMarks) {
			const sx = ox + (mx - wxMin) * scFactor;
			sc.line(sx, yDim - 5, sx, yDim + 5, "thin");
		}
		yFooterBase = yDim + 24;
	}

	if (s.practice) return sc.finish(theme, id);

	// Compact visual legend row (Tension, Compression, Zero-force)
	const yLeg = yFooterBase + 18;
	const legItems: { label: string; kind: "T" | "C" | "0" }[] = [
		{ label: "Tension (T)", kind: "T" },
		{ label: "Compression (C)", kind: "C" },
		{ label: "Zero-force", kind: "0" },
	];
	const swatchW = 16;
	const swatchGap = 6;
	const itemGap = 16;
	const itemWidths = legItems.map((it) => swatchW + swatchGap + it.label.length * 13 * LABEL_CHAR_W);
	const totalLegW = itemWidths.reduce((a, b) => a + b, 0) + itemGap * (legItems.length - 1);
	let lx = Math.max(8, (W - totalLegW) / 2);

	for (let i = 0; i < legItems.length; i++) {
		const it = legItems[i]!;
		if (it.kind === "T") {
			styledLine(sc, lx, yLeg, lx + swatchW, yLeg, "curve", "stroke-width:2.8;stroke-linecap:round");
		} else if (it.kind === "C") {
			styledLine(sc, lx, yLeg, lx + swatchW, yLeg, "body", "stroke-width:4.2;stroke-linecap:round");
		} else {
			styledLine(sc, lx, yLeg, lx + swatchW, yLeg, "ghost", "stroke-width:1.8;stroke-dasharray:5 4");
		}
		sc.text(lx + swatchW + swatchGap, yLeg, it.label, { anchor: "start", small: true, accent: it.kind === "T" });
		lx += itemWidths[i]! + itemGap;
	}

	return sc.finish(theme, id);
}

// ─── Interactive controls ───

export function trussControls(s: TrussSpec): Control[] {
	const out: Control[] = [];
	if (s.practice) return out;
	const ys = Object.values(s.nodes).map((p) => p[1]);
	const spanY = Math.max(...ys) - Math.min(...ys);
	if (spanY > MIN_MEMBER_LENGTH) {
		out.push({ key: "height", label: "Truss height", min: spanY * 0.5, max: spanY * 2, step: niceStep(spanY, 20), value: spanY, unit: s.unit });
	}
	return out;
}

export function applyTruss(s: TrussSpec, key: string, v: number): TrussSpec {
	if (!Number.isFinite(v)) return s;
	if (key === "scale") {
		const k = Math.max(0.05, v);
		return {
			...s,
			loads: s.loads.map((l) => ({ ...l, Fx: l.Fx * k, Fy: l.Fy * k })),
		};
	}
	if (key === "height" && v > 0) {
		const ys = Object.values(s.nodes).map((p) => p[1]);
		return applyTruss(s, "depth", v / (Math.max(...ys) - Math.min(...ys)));
	}
	if (key === "depth") {
		const k = Math.max(0.2, v);
		const yMin = Math.min(...Object.values(s.nodes).map((p) => p[1]));
		const nodes: Record<string, [number, number]> = {};
		for (const [id, [x, y]] of Object.entries(s.nodes)) {
			nodes[id] = [x, yMin + (y - yMin) * k];
		}
		return { ...s, nodes };
	}
	return s;
}

export const trussDef: KindDef<TrussSpec> = {
	kind: "truss",
	parse: parseTruss,
	solve: solveTruss,
	draw: drawTruss,
	controls: trussControls,
	apply: applyTruss,
	summary: "truss: 2D pin-jointed truss with reactions, T/C member forces, and method of sections",
	valueNames: ["F_*", "Ax", "Ay", "Bx", "By", "Cx", "Cy", "Dx", "Dy", "dmax", "DI", "*"],
	topics: ["trusses", "method of joints", "method of sections", "tension and compression", "determinacy"],
};
