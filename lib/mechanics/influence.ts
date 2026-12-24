/**
 * Structural influence lines (`influence`): reactions, shear, and bending moment
 * influence lines for statically determinate beams (closed-form Müller-Breslau)
 * and continuous / compound beams (200-point unit-load sweep via stiffness.ts),
 * plus moving point-load trains and moving UDLs.
 */
import { minus, niceStep } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import { solveStructure } from "./stiffness.ts";
import type { MemberInput, MemberLoadInput, NodeLoadInput, SupportType } from "./stiffness.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, oneOf, optNum, str, toMm, toN } from "./util.ts";
import type { Raw } from "./util.ts";

// ─── Named tolerances & limits ───

const ZERO_TOL = 1e-9;
const POS_TOL = 1e-9;
const JUMP_SHIFT_FRAC = 1e-6;
const NODE_SNAP_FRAC = 1e-8;
const COINCIDE_FRAC = 1e-7;
const SWEEP_SAMPLES = 200;
const MOVING_GRID_STEPS = 400;
const GOLDEN_ITERS = 40;
const MAX_SUPPORTS = 12;
const MAX_HINGES = 6;
const MAX_POINTS = 10;
const MAX_TRAIN_LOADS = 10;
const CACHE_LIMIT = 32;
const PHI = (Math.sqrt(5) - 1) / 2;

const NAME_RE = /^[A-Za-z][A-Za-z0-9]{0,2}$/;

// ─── Types ───

export interface InfluenceSupport {
	name: string;
	x: number;
	type: SupportType;
}

export interface InfluenceSpanProp {
	from: number;
	to: number;
	EI: number;
}

export interface TrainLoad {
	P: number;
	gap: number;
	offset: number;
}

export interface MovingUdl {
	w: number;
	length?: number;
}

export type InfluenceQuantity =
	| { kind: "R"; support: string }
	| { kind: "MR"; support: string }
	| { kind: "V"; at: number; atName?: string; side?: "left" | "right" }
	| { kind: "M"; at: number; atName?: string };

export interface InfluenceSpec {
	kind: "influence";
	length: number;
	unit: string;
	forceUnit: string;
	supports: InfluenceSupport[];
	hinges: number[];
	spans?: InfluenceSpanProp[];
	quantity: InfluenceQuantity;
	points: { name: string; x: number }[];
	train?: TrainLoad[];
	udl?: MovingUdl;
	/** Active slider position (unit load x, train lead load x, or UDL lead edge x). Undefined = auto worst position. */
	loadX?: number;
}

// ─── Parsing ───

function nextSupportLetter(used: Set<string>): string {
	for (let i = 0; i < 26; i++) {
		const c = String.fromCharCode(65 + i);
		if (!used.has(c)) {
			used.add(c);
			return c;
		}
	}
	for (let i = 1; i <= 99; i++) {
		const c = `S${i}`;
		if (!used.has(c)) {
			used.add(c);
			return c;
		}
	}
	throw new SpecError(`too many supports to name.`);
}

function parsePointsMap(rawPts: unknown, length: number, fieldName: string): { name: string; x: number }[] {
	if (rawPts === undefined || rawPts === null) return [];
	if (!isObj(rawPts)) throw new SpecError(`"${fieldName}" must be an object mapping letters to positions, like {"C":5}.`);
	const entries = Object.entries(rawPts);
	if (entries.length > MAX_POINTS) throw new SpecError(`"${fieldName}" can name at most ${MAX_POINTS} points.`);
	const out: { name: string; x: number }[] = [];
	for (const [name, v] of entries) {
		if (!NAME_RE.test(name)) throw new SpecError(`"${fieldName}" point name "${name}" must be a short letter label like "C".`);
		const x = typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
		if (typeof x !== "number" || !Number.isFinite(x)) throw new SpecError(`"${fieldName}.${name}" must be a finite number.`);
		if (x < -POS_TOL || x > length + POS_TOL) {
			throw new SpecError(`"${fieldName}.${name}" = ${x} is outside the beam (0 to ${length}).`);
		}
		out.push({ name, x: Math.min(length, Math.max(0, x)) });
	}
	return out;
}

function parseBeamGeometry(beam: Raw): {
	length: number;
	supports: InfluenceSupport[];
	hinges: number[];
	spans?: InfluenceSpanProp[];
	extraPoints: { name: string; x: number }[];
} {
	// Frame-on-a-line format: { nodes, members, supports }
	if (beam.nodes !== undefined && beam.length === undefined) {
		if (!isObj(beam.nodes)) throw new SpecError(`"beam.nodes" must be an object like {"A":[0,0],"B":[6,0]}.`);
		const nodeEntries = Object.entries(beam.nodes);
		if (nodeEntries.length < 2) throw new SpecError(`"beam.nodes" needs at least two nodes along a horizontal line.`);
		const parsedNodes: { name: string; x: number; y: number }[] = [];
		for (const [name, coord] of nodeEntries) {
			if (!Array.isArray(coord) || coord.length !== 2) throw new SpecError(`"beam.nodes.${name}" must be an [x, y] pair.`);
			const x = coord[0];
			const y = coord[1];
			if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
				throw new SpecError(`"beam.nodes.${name}" must contain two finite numbers.`);
			}
			parsedNodes.push({ name, x, y });
		}
		const y0 = parsedNodes[0]!.y;
		for (const n of parsedNodes) {
			if (Math.abs(n.y - y0) > 1e-6) {
				throw new SpecError(`"beam.nodes" must all lie on one horizontal line for an influence line.`);
			}
		}
		parsedNodes.sort((a, b) => a.x - b.x);
		const xMin = parsedNodes[0]!.x;
		const xMax = parsedNodes[parsedNodes.length - 1]!.x;
		const length = xMax - xMin;
		if (!(length > POS_TOL)) throw new SpecError(`"beam.nodes" must span a positive length.`);
		const nodeXMap = new Map<string, number>();
		for (const n of parsedNodes) nodeXMap.set(n.name, n.x - xMin);

		if (!isObj(beam.supports)) throw new SpecError(`"beam.supports" must map node names to "pin", "roller", or "fixed".`);
		const supports: InfluenceSupport[] = [];
		for (const [name, kind] of Object.entries(beam.supports)) {
			const x = nodeXMap.get(name);
			if (x === undefined) throw new SpecError(`"beam.supports" references unknown node "${name}".`);
			if (kind !== "pin" && kind !== "roller" && kind !== "fixed") {
				throw new SpecError(`"beam.supports.${name}" must be "pin", "roller", or "fixed".`);
			}
			supports.push({ name, x, type: kind });
		}
		supports.sort((a, b) => a.x - b.x);

		const hinges: number[] = [];
		const spans: InfluenceSpanProp[] = [];
		if (beam.members !== undefined) {
			const mems = list(beam, "members", MAX_SUPPORTS + MAX_HINGES + 4);
			for (const m of mems) {
				const from = str(m, "from");
				const to = str(m, "to");
				const xf = nodeXMap.get(from);
				const xt = nodeXMap.get(to);
				if (xf === undefined || xt === undefined) {
					throw new SpecError(`"beam.members" references unknown node "${xf === undefined ? from : to}".`);
				}
				const a = Math.min(xf, xt);
				const b = Math.max(xf, xt);
				const E = optNum(m, "E", { min: 0, open: true }) ?? 1;
				const I = optNum(m, "I", { min: 0, open: true }) ?? 1;
				spans.push({ from: a, to: b, EI: E * I });
				if (m.hingeStart === true && xf > POS_TOL && xf < length - POS_TOL) hinges.push(xf);
				if (m.hingeEnd === true && xt > POS_TOL && xt < length - POS_TOL) hinges.push(xt);
			}
		}
		const uniqHinges = [...new Set(hinges.map((h) => Number(h.toPrecision(12))))].sort((a, b) => a - b);
		const supNames = new Set(supports.map((s) => s.name));
		const extraPoints = parsedNodes
			.filter((n) => !supNames.has(n.name) && NAME_RE.test(n.name))
			.map((n) => ({ name: n.name, x: n.x - xMin }));
		const hasCustomEI = spans.some((sp) => Math.abs(sp.EI - 1) > ZERO_TOL);
		return { length, supports, hinges: uniqHinges, ...(hasCustomEI ? { spans } : {}), extraPoints };
	}

	// Standard beam format: { length, supports: [{x, type, name?}] } or beam.ts shorthand { length, support }
	const length = num(beam, "length", { min: 0, open: true });
	const supports: InfluenceSupport[] = [];

	if (beam.supports !== undefined && beam.supports !== null) {
		const rawSups = list(beam, "supports", MAX_SUPPORTS);
		if (rawSups.length === 0) throw new SpecError(`"beam.supports" needs at least one support.`);
		const explicitNames = new Set<string>();
		let optionalNamesList: string[] | undefined;
		if (beam.names !== undefined) {
			if (!Array.isArray(beam.names) || beam.names.length !== rawSups.length || !beam.names.every((n) => typeof n === "string" && NAME_RE.test(n))) {
				throw new SpecError(`"beam.names" must list one short letter per support.`);
			}
			optionalNamesList = beam.names as string[];
		}
		const items: { x: number; type: SupportType; name?: string }[] = rawSups.map((r, i) => {
			const x = num(r, "x", { min: 0, max: length });
			const type = oneOf(r, "type", ["pin", "roller", "fixed"] as const);
			let name: string | undefined;
			if (r.name !== undefined && r.name !== null) {
				name = str(r, "name").trim();
				if (!NAME_RE.test(name)) throw new SpecError(`"beam.supports[${i}].name" must be a short letter label like "A".`);
			} else if (optionalNamesList) {
				name = optionalNamesList[i];
			}
			if (name) {
				if (explicitNames.has(name)) throw new SpecError(`duplicate support name "${name}" in "beam.supports".`);
				explicitNames.add(name);
			}
			return { x, type, ...(name ? { name } : {}) };
		});
		items.sort((a, b) => a.x - b.x);
		for (let i = 1; i < items.length; i++) {
			if (Math.abs(items[i]!.x - items[i - 1]!.x) <= COINCIDE_FRAC * length) {
				throw new SpecError(`two supports in "beam.supports" are at the same position x = ${items[i]!.x}.`);
			}
		}
		for (const item of items) {
			supports.push({
				name: item.name ?? nextSupportLetter(explicitNames),
				x: item.x,
				type: item.type,
			});
		}
	} else if (beam.support !== undefined && beam.support !== null) {
		const supKind = oneOf(beam, "support", ["simple", "cantilever"] as const);
		const nSup = supKind === "simple" ? 2 : 1;
		let names = ["A", "B"].slice(0, nSup);
		if (beam.names !== undefined) {
			if (!Array.isArray(beam.names) || beam.names.length !== nSup || !beam.names.every((n) => typeof n === "string" && NAME_RE.test(n)) || new Set(beam.names).size !== nSup) {
				throw new SpecError(`"beam.names" must provide ${nSup} distinct letter(s).`);
			}
			names = beam.names as string[];
		}
		if (supKind === "simple") {
			const a = num(beam, "a", { min: 0, max: length, def: 0 });
			const b = num(beam, "b", { min: 0, max: length, def: length });
			if (!(b > a)) throw new SpecError(`"beam.b" must be greater than "beam.a".`);
			supports.push({ name: names[0]!, x: a, type: "pin" }, { name: names[1]!, x: b, type: "roller" });
		} else {
			const fixed = oneOf(beam, "fixed", ["left", "right"] as const, "left");
			supports.push({ name: names[0]!, x: fixed === "left" ? 0 : length, type: "fixed" });
		}
	} else {
		throw new SpecError(`"beam.supports" is missing (give supports like [{"x":0,"type":"pin"},{"x":10,"type":"roller"}]).`);
	}

	const hinges: number[] = [];
	if (beam.hinges !== undefined && beam.hinges !== null) {
		if (!Array.isArray(beam.hinges)) throw new SpecError(`"beam.hinges" must be a list of x positions.`);
		if (beam.hinges.length > MAX_HINGES) throw new SpecError(`"beam.hinges" can have at most ${MAX_HINGES} hinges.`);
		for (let i = 0; i < beam.hinges.length; i++) {
			const v = beam.hinges[i];
			if (typeof v !== "number" || !Number.isFinite(v)) throw new SpecError(`"beam.hinges[${i}]" must be a finite number.`);
			if (!(v > POS_TOL && v < length - POS_TOL)) {
				throw new SpecError(`"beam.hinges[${i}]" = ${v} must lie strictly inside the beam (between 0 and ${length}).`);
			}
			if (supports.some((s) => s.type === "fixed" && Math.abs(s.x - v) <= COINCIDE_FRAC * length)) {
				throw new SpecError(`a hinge at x = ${v} cannot coincide with a fixed support.`);
			}
			if (hinges.some((h) => Math.abs(h - v) <= COINCIDE_FRAC * length)) {
				throw new SpecError(`duplicate hinge at x = ${v} in "beam.hinges".`);
			}
			hinges.push(v);
		}
		hinges.sort((a, b) => a - b);
	}

	const extraPoints = parsePointsMap(beam.points, length, "beam.points");
	return { length, supports, hinges, extraPoints };
}

function checkBeamStability(length: number, supports: InfluenceSupport[], hinges: number[], spans?: InfluenceSpanProp[]) {
	const hasHoriz = supports.some((s) => s.type === "pin" || s.type === "fixed");
	if (!hasHoriz) {
		throw new SpecError(`"beam.supports" needs at least one "pin" or "fixed" support so the beam cannot move horizontally.`);
	}
	const rv = supports.reduce((sum, s) => sum + (s.type === "fixed" ? 2 : 1), 0);
	if (rv - hinges.length < 2) {
		throw new SpecError(`the beam is a mechanism and can move (add supports or remove hinges).`);
	}
	// If it is not a simple 2-support or single cantilever determinate beam, probe stiffness.ts once to catch local hinge mechanisms.
	if (!isClosedFormDeterminate(supports, hinges, spans)) {
		const model = buildStiffnessTopology(length, supports, hinges, spans);
		solveStiffnessAt(model, length / 2);
	}
}

export function parseInfluence(raw: Raw): InfluenceSpec {
	if (!isObj(raw.beam)) {
		throw new SpecError(`"beam" is missing (give an object with "length" and "supports").`);
	}
	const beamRaw = raw.beam;
	const { length, supports, hinges, spans, extraPoints } = parseBeamGeometry(beamRaw);

	const unit = raw.unit !== undefined && raw.unit !== null ? str(raw, "unit") : str(beamRaw, "unit", "m");
	toMm(unit);
	const forceUnit = raw.force_unit !== undefined && raw.force_unit !== null ? str(raw, "force_unit") : str(beamRaw, "force_unit", "kN");
	toN(forceUnit);

	// Merge beam.points and top-level points (top-level wins on duplicate name)
	const topPoints = parsePointsMap(raw.points, length, "points");
	const pointsMap = new Map<string, number>();
	for (const p of extraPoints) pointsMap.set(p.name, p.x);
	for (const p of topPoints) pointsMap.set(p.name, p.x);
	const points = [...pointsMap.entries()].map(([name, x]) => ({ name, x })).sort((a, b) => a.x - b.x);

	// Quantity and optional section location `at`
	const qRaw = str(raw, "quantity").trim();
	let quantity: InfluenceQuantity;
	if (qRaw.startsWith("R_")) {
		const supName = qRaw.slice(2);
		if (!supports.some((s) => s.name === supName)) {
			throw new SpecError(`"quantity" references unknown support "${supName}" (available: ${supports.map((s) => s.name).join(", ")}).`);
		}
		quantity = { kind: "R", support: supName };
	} else if (qRaw.startsWith("M_")) {
		const supName = qRaw.slice(2);
		const hit = supports.find((s) => s.name === supName);
		if (!hit || hit.type !== "fixed") {
			throw new SpecError(`"quantity" "${qRaw}" needs a fixed support named "${supName}".`);
		}
		quantity = { kind: "MR", support: supName };
	} else if (qRaw === "V" || qRaw === "M") {
		if (raw.at === undefined || raw.at === null) {
			throw new SpecError(`"at" is missing (give a position in [0, ${length}] or a lettered point for "${qRaw}").`);
		}
		let at: number;
		let atName: string | undefined;
		if (typeof raw.at === "string") {
			const trimmed = raw.at.trim();
			const ptHit = points.find((p) => p.name === trimmed) ?? supports.find((s) => s.name === trimmed);
			if (ptHit) {
				at = ptHit.x;
				atName = ptHit.name;
			} else if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
				at = Number(trimmed);
				if (at < -POS_TOL || at > length + POS_TOL) {
					throw new SpecError(`"at" = ${at} is outside the beam (0 to ${length}).`);
				}
				at = Math.min(length, Math.max(0, at));
			} else {
				throw new SpecError(`"at" references unknown point "${trimmed}" (define it in "points" or give a number).`);
			}
		} else {
			at = num(raw, "at", { min: 0, max: length });
		}
		if (qRaw === "V") {
			const side = raw.side !== undefined && raw.side !== null ? oneOf(raw, "side", ["left", "right"] as const) : undefined;
			quantity = { kind: "V", at, ...(atName ? { atName } : {}), ...(side ? { side } : {}) };
		} else {
			quantity = { kind: "M", at, ...(atName ? { atName } : {}) };
		}
	} else {
		throw new SpecError(`"quantity" must be "R_<support>", "M_<fixed>", "V", or "M", got ${JSON.stringify(qRaw)}.`);
	}

	// Optional moving loads: train or udl
	const hasTrain = raw.train !== undefined && raw.train !== null;
	const hasUdl = raw.udl !== undefined && raw.udl !== null;
	if (hasTrain && hasUdl) {
		throw new SpecError(`give either "train" or "udl", not both.`);
	}
	let train: TrainLoad[] | undefined;
	if (hasTrain) {
		const rows = list(raw, "train", MAX_TRAIN_LOADS);
		if (rows.length === 0) throw new SpecError(`"train" must contain at least one load like {"P":100}.`);
		let offset = 0;
		train = rows.map((r, i) => {
			const P = num(r, "P", { min: 0, open: true });
			const gap = i === 0 ? (optNum(r, "gap", { min: 0 }) ?? 0) : num(r, "gap", { min: 0 });
			if (i > 0) offset += gap;
			return { P, gap: i === 0 ? 0 : gap, offset };
		});
	}
	let udl: MovingUdl | undefined;
	if (hasUdl) {
		if (!isObj(raw.udl)) throw new SpecError(`"udl" must be an object like {"w":20,"length":3}.`);
		const w = num(raw.udl, "w", { min: 0, open: true });
		const uLen = optNum(raw.udl, "length", { min: 0, open: true });
		udl = uLen !== undefined ? { w, length: uLen } : { w };
	}

	checkBeamStability(length, supports, hinges, spans);

	const maxSlide = train ? length + train[train.length - 1]!.offset : udl?.length !== undefined ? length + udl.length : length;
	const loadX = optNum(raw, "load_x", { min: 0, max: maxSlide });

	return {
		kind: "influence",
		length,
		unit,
		forceUnit,
		supports,
		hinges,
		...(spans ? { spans } : {}),
		quantity,
		points,
		...(train ? { train } : {}),
		...(udl ? { udl } : {}),
		...(loadX !== undefined ? { loadX } : {}),
	};
}

// ─── Structural Solver (Closed-Form Determinate & stiffness.ts Sweep) ───

function isClosedFormDeterminate(supports: InfluenceSupport[], hinges: number[], spans?: InfluenceSpanProp[]): boolean {
	if (hinges.length > 0) return false;
	if (spans && spans.some((sp) => Math.abs(sp.EI - 1) > ZERO_TOL)) return false;
	if (supports.length === 1 && supports[0]!.type === "fixed") return true;
	if (supports.length === 2 && supports.every((s) => s.type !== "fixed")) return true;
	return false;
}

/** Closed-form Müller-Breslau ordinate for determinate simple/overhanging beams and cantilevers. */
function evalClosedForm(s: InfluenceSpec, rawX: number, jumpSide: "left" | "right" = "right"): number {
	const x = Math.min(s.length, Math.max(0, rawX));
	const q = s.quantity;
	const eps = POS_TOL * Math.max(1, s.length);

	// Case 1: Single fixed support (cantilever, wall at xF)
	if (s.supports.length === 1) {
		const sup = s.supports[0]!;
		const xF = sup.x;
		if (q.kind === "R") return 1;
		if (q.kind === "MR") return x - xF; // CCW reaction moment positive
		const a = q.at;
		const loadLeftOfCut = Math.abs(x - a) <= eps ? jumpSide === "left" : x < a;
		const cutSide = q.kind === "V" && q.side ? q.side : a >= s.length - eps ? "left" : "right";
		const wallLeftOfCut = Math.abs(xF - a) <= eps ? cutSide === "right" : xF < a;
		if (q.kind === "V") {
			return (wallLeftOfCut ? 1 : 0) - (loadLeftOfCut ? 1 : 0);
		}
		// M sagging positive
		return (wallLeftOfCut ? (a - xF) - (x - xF) : 0) - (loadLeftOfCut ? a - x : 0);
	}

	// Case 2: Two pin/roller supports at xA < xB (simple or overhanging)
	const sA = s.supports[0]!;
	const sB = s.supports[1]!;
	const xA = sA.x;
	const xB = sB.x;
	const span = xB - xA;
	const rA = (xB - x) / span;
	const rB = (x - xA) / span;

	if (q.kind === "R") return q.support === sA.name ? rA : rB;
	if (q.kind === "MR") return 0;

	const a = q.at;
	const loadLeftOfCut = Math.abs(x - a) <= eps ? jumpSide === "left" : x < a;
	if (q.kind === "V") {
		const side = q.side ?? (a >= s.length - eps ? "left" : "right");
		const aLeftOfCut = Math.abs(xA - a) <= eps ? side === "right" : xA < a;
		const bLeftOfCut = Math.abs(xB - a) <= eps ? side === "right" : xB < a;
		return (aLeftOfCut ? rA : 0) + (bLeftOfCut ? rB : 0) - (loadLeftOfCut ? 1 : 0);
	}
	// M at section a: sagging positive
	return rA * Math.max(0, a - xA) + rB * Math.max(0, a - xB) - Math.max(0, a - x);
}

interface StiffnessTopology {
	length: number;
	nodeXs: number[];
	nodeIds: string[];
	nodes: Record<string, [number, number]>;
	members: (MemberInput & { x0: number; x1: number })[];
	supports: Record<string, SupportType>;
	supportNodeByName: Map<string, string>;
}

function buildStiffnessTopology(
	length: number,
	supports: InfluenceSupport[],
	hinges: number[],
	spans?: InfluenceSpanProp[],
): StiffnessTopology {
	const tol = COINCIDE_FRAC * Math.max(1, length);
	const rawXs: number[] = [0, length];
	for (const sup of supports) rawXs.push(sup.x);
	for (const h of hinges) rawXs.push(h);
	if (spans) {
		for (const sp of spans) {
			rawXs.push(sp.from, sp.to);
		}
	}
	rawXs.sort((a, b) => a - b);
	const nodeXs: number[] = [];
	for (const x of rawXs) {
		if (nodeXs.length === 0 || x - nodeXs[nodeXs.length - 1]! > tol) {
			nodeXs.push(x);
		}
	}

	const nodeIds: string[] = [];
	const nodes: Record<string, [number, number]> = {};
	const supportMap: Record<string, SupportType> = {};
	const supportNodeByName = new Map<string, string>();
	const usedIds = new Set<string>();

	for (let i = 0; i < nodeXs.length; i++) {
		const x = nodeXs[i]!;
		const sup = supports.find((su) => Math.abs(su.x - x) <= tol);
		let id = sup ? sup.name : `N${i}`;
		while (usedIds.has(id)) id = `${id}_`;
		usedIds.add(id);
		nodeIds.push(id);
		nodes[id] = [x, 0];
		if (sup) {
			supportMap[id] = sup.type;
			supportNodeByName.set(sup.name, id);
		}
	}

	const members: (MemberInput & { x0: number; x1: number })[] = [];
	for (let i = 0; i < nodeXs.length - 1; i++) {
		const x0 = nodeXs[i]!;
		const x1 = nodeXs[i + 1]!;
		const mid = (x0 + x1) / 2;
		const spanProp = spans?.find((sp) => mid >= sp.from - tol && mid <= sp.to + tol);
		const hingeEnd = hinges.some((h) => Math.abs(h - x1) <= tol);
		members.push({
			id: `M${i}`,
			from: nodeIds[i]!,
			to: nodeIds[i + 1]!,
			E: 1,
			I: spanProp?.EI ?? 1,
			...(hingeEnd ? { hingeEnd: true } : {}),
			x0,
			x1,
		});
	}

	return { length, nodeXs, nodeIds, nodes, members, supports: supportMap, supportNodeByName };
}

function solveStiffnessAt(topo: StiffnessTopology, rawX: number) {
	const x = Math.min(topo.length, Math.max(0, rawX));
	const snapTol = NODE_SNAP_FRAC * Math.max(1, topo.length);
	const nodeLoads: NodeLoadInput[] = [];
	const memberLoads: MemberLoadInput[] = [];

	let snapped = false;
	for (let i = 0; i < topo.nodeXs.length; i++) {
		if (Math.abs(topo.nodeXs[i]! - x) <= snapTol) {
			nodeLoads.push({ node: topo.nodeIds[i]!, Fy: -1 });
			snapped = true;
			break;
		}
	}
	if (!snapped) {
		const m = topo.members.find((mem) => x >= mem.x0 - snapTol && x <= mem.x1 + snapTol) ?? topo.members[topo.members.length - 1]!;
		const at = Math.min(m.x1 - m.x0, Math.max(0, x - m.x0));
		memberLoads.push({ member: m.id, type: "point", at, P: 1 });
	}
	return solveStructure({
		nodes: topo.nodes,
		members: topo.members,
		supports: topo.supports,
		nodeLoads,
		memberLoads,
	});
}

function evalStiffnessQuantity(
	s: InfluenceSpec,
	topo: StiffnessTopology,
	rawX: number,
	jumpSide: "left" | "right" = "right",
): number {
	const q = s.quantity;
	const shift = JUMP_SHIFT_FRAC * Math.max(1, s.length);
	let x = Math.min(s.length, Math.max(0, rawX));

	if (q.kind === "V" && Math.abs(x - q.at) <= shift * 2) {
		if (jumpSide === "left") x = Math.max(0, q.at - shift);
		else x = Math.min(s.length, q.at + shift);
	}

	const res = solveStiffnessAt(topo, x);
	if (q.kind === "R") {
		const nid = topo.supportNodeByName.get(q.support)!;
		return res.reactions[nid]!.Fy;
	}
	if (q.kind === "MR") {
		const nid = topo.supportNodeByName.get(q.support)!;
		return res.reactions[nid]!.M;
	}

	const a = q.at;
	const tol = COINCIDE_FRAC * Math.max(1, s.length);
	if (q.kind === "M") {
		const m = topo.members.find((mem) => a >= mem.x0 - tol && a <= mem.x1 + tol) ?? topo.members[topo.members.length - 1]!;
		return res.at(m.id, Math.min(m.x1 - m.x0, Math.max(0, a - m.x0))).M;
	}
	// V at section a
	const side = q.side ?? (a >= s.length - tol ? "left" : "right");
	let m = topo.members.find((mem) => a > mem.x0 + tol && a < mem.x1 - tol);
	if (!m) {
		if (side === "left") {
			m = topo.members.find((mem) => Math.abs(a - mem.x1) <= tol) ?? topo.members[0]!;
		} else {
			m = topo.members.find((mem) => Math.abs(a - mem.x0) <= tol) ?? topo.members[topo.members.length - 1]!;
		}
	}
	return res.at(m.id, Math.min(m.x1 - m.x0, Math.max(0, a - m.x0))).V;
}

// ─── Influence Line Curve Representation & Cache ───

interface ILPiece {
	xs: number[];
	ys: number[];
}

interface ILData {
	determinate: boolean;
	indeterminacy: number;
	/** Smooth continuous pieces (1 piece normally, 2 pieces for shear V split at `at`). */
	pieces: ILPiece[];
	/** Key structural x-positions (0, supports, hinges, at, L). */
	breaks: number[];
	/** Evaluate ordinate at any x (uses exact closed-form or exact stiffness). */
	evalExact(x: number, side?: "left" | "right"): number;
	/** Fast evaluation from tabulated piecewise-linear / closed-form representation (for dense moving-load scans). */
	evalFast(x: number, side?: "left" | "right"): number;
	/** Cumulative integral F(x) = ∫_0^x η(t) dt, exact piecewise quadratic on determinate or piecewise cubic/Simpson on indeterminate. */
	integral(a: number, b: number): number;
	maxVal: number;
	maxAt: number;
	minVal: number;
	minAt: number;
	areaPos: number;
	areaNeg: number;
	/** Zero-crossings inside (0, L), useful for UDL critical positions. */
	zeroCrossings: number[];
	/** All local extrema x-positions on the beam (including ends, breaks, interior peaks/troughs). */
	criticalXs: number[];
}

const IL_CACHE = new Map<string, ILData>();

function ilCacheKey(s: InfluenceSpec): string {
	return JSON.stringify({
		l: s.length,
		su: s.supports,
		h: s.hinges,
		sp: s.spans ?? null,
		q: s.quantity,
	});
}

function goldenOptimize(
	f: (x: number) => number,
	lo0: number,
	hi0: number,
	findMax: boolean,
): { x: number; y: number } {
	let lo = lo0;
	let hi = hi0;
	let c = hi - PHI * (hi - lo);
	let d = lo + PHI * (hi - lo);
	let fc = f(c);
	let fd = f(d);
	for (let i = 0; i < GOLDEN_ITERS; i++) {
		if (findMax ? fc >= fd : fc <= fd) {
			hi = d;
			d = c;
			fd = fc;
			c = hi - PHI * (hi - lo);
			fc = f(c);
		} else {
			lo = c;
			c = d;
			fc = fd;
			d = lo + PHI * (hi - lo);
			fd = f(d);
		}
	}
	const mid = (lo + hi) / 2;
	const fm = f(mid);
	const fl = f(lo0);
	const fr = f(hi0);
	let bx = mid;
	let by = fm;
	if (findMax ? fl > by : fl < by) { bx = lo0; by = fl; }
	if (findMax ? fr > by : fr < by) { bx = hi0; by = fr; }
	return { x: bx, y: by };
}

function cleanZero(v: number): number {
	return Math.abs(v) < ZERO_TOL ? 0 : v;
}

function computeIL(s: InfluenceSpec): ILData {
	const key = ilCacheKey(s);
	const cached = IL_CACHE.get(key);
	if (cached) return cached;

	const L = s.length;
	const tol = COINCIDE_FRAC * Math.max(1, L);
	const closedForm = isClosedFormDeterminate(s.supports, s.hinges, s.spans);
	const topo = closedForm ? null : buildStiffnessTopology(L, s.supports, s.hinges, s.spans);

	const evalExact = (x: number, side: "left" | "right" = "right"): number => {
		const v = closedForm ? evalClosedForm(s, x, side) : evalStiffnessQuantity(s, topo!, x, side);
		return cleanZero(v);
	};

	const rv = s.supports.reduce((sum, su) => sum + (su.type === "fixed" ? 2 : 1), 0);
	const indeterminacy = Math.max(0, rv - 2 - s.hinges.length);
	const determinate = indeterminacy === 0;

	// Structural breakpoints on [0, L]
	const rawBreaks = [0, L, ...s.supports.map((su) => su.x), ...s.hinges];
	if (s.quantity.kind === "V" || s.quantity.kind === "M") rawBreaks.push(s.quantity.at);
	if (s.spans) {
		for (const sp of s.spans) rawBreaks.push(sp.from, sp.to);
	}
	rawBreaks.sort((a, b) => a - b);
	const breaks: number[] = [];
	for (const b of rawBreaks) {
		if (breaks.length === 0 || b - breaks[breaks.length - 1]! > tol) breaks.push(b);
	}

	// Build smooth pieces (split at `at` when quantity is V and `at` is strictly inside (0, L))
	const jumpX = s.quantity.kind === "V" && s.quantity.at > tol && s.quantity.at < L - tol ? s.quantity.at : undefined;

	const pieces: ILPiece[] = [];
	const buildPiece = (xStart: number, xEnd: number, startSide: "left" | "right", endSide: "left" | "right"): ILPiece => {
		const subBreaks = breaks.filter((b) => b > xStart + tol && b < xEnd - tol);
		const segEnds = [xStart, ...subBreaks, xEnd];
		const xs: number[] = [];
		const ys: number[] = [];
		for (let i = 0; i < segEnds.length - 1; i++) {
			const a = segEnds[i]!;
			const b = segEnds[i + 1]!;
			const nSeg = closedForm ? 1 : Math.max(4, Math.round((SWEEP_SAMPLES * (b - a)) / L));
			const startJ = i === 0 ? 0 : 1;
			for (let j = startJ; j <= nSeg; j++) {
				const x = j === 0 ? a : j === nSeg ? b : a + ((b - a) * j) / nSeg;
				const side: "left" | "right" =
					i === 0 && j === 0 ? startSide : i === segEnds.length - 2 && j === nSeg ? endSide : "right";
				xs.push(x);
				ys.push(evalExact(x, side));
			}
		}
		return { xs, ys };
	};

	if (jumpX !== undefined) {
		pieces.push(buildPiece(0, jumpX, "right", "left"));
		pieces.push(buildPiece(jumpX, L, "right", "left"));
	} else {
		const startSide: "left" | "right" = "right";
		const endSide: "left" | "right" = "left";
		pieces.push(buildPiece(0, L, startSide, endSide));
	}

	// Fast lookup on the piecewise samples (exact for closed-form!)
	const evalPiece = (p: ILPiece, x: number): number => {
		const xs = p.xs;
		const ys = p.ys;
		if (x <= xs[0]!) return ys[0]!;
		if (x >= xs[xs.length - 1]!) return ys[ys.length - 1]!;
		let lo = 0;
		let hi = xs.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (xs[mid]! <= x) lo = mid;
			else hi = mid;
		}
		const dx = xs[hi]! - xs[lo]!;
		if (dx <= 0) return ys[lo]!;
		return ys[lo]! + ((x - xs[lo]!) / dx) * (ys[hi]! - ys[lo]!);
	};

	const evalFast = (rawX: number, side: "left" | "right" = "right"): number => {
		if (closedForm) return evalExact(rawX, side);
		const x = Math.min(L, Math.max(0, rawX));
		if (jumpX !== undefined) {
			if (Math.abs(x - jumpX) <= tol) {
				return side === "left" ? pieces[0]!.ys[pieces[0]!.ys.length - 1]! : pieces[1]!.ys[0]!;
			}
			return x < jumpX ? evalPiece(pieces[0]!, x) : evalPiece(pieces[1]!, x);
		}
		return evalPiece(pieces[0]!, x);
	};

	// Precompute cumulative integrals on each piece using trapezoidal segments (exact for piecewise linear, O(h^2) <= 1e-5 for 200-pt curves)
	const pieceCum: number[][] = pieces.map((p) => {
		const cum = [0];
		for (let i = 0; i < p.xs.length - 1; i++) {
			const dx = p.xs[i + 1]! - p.xs[i]!;
			cum.push(cum[i]! + 0.5 * (p.ys[i]! + p.ys[i + 1]!) * dx);
		}
		return cum;
	});

	const cumPieceAt = (pi: number, x: number): number => {
		const p = pieces[pi]!;
		const cum = pieceCum[pi]!;
		const xs = p.xs;
		const ys = p.ys;
		if (x <= xs[0]!) return 0;
		if (x >= xs[xs.length - 1]!) return cum[cum.length - 1]!;
		let lo = 0;
		let hi = xs.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (xs[mid]! <= x) lo = mid;
			else hi = mid;
		}
		const dx = xs[hi]! - xs[lo]!;
		const yx = dx > 0 ? ys[lo]! + ((x - xs[lo]!) / dx) * (ys[hi]! - ys[lo]!) : ys[lo]!;
		return cum[lo]! + 0.5 * (ys[lo]! + yx) * (x - xs[lo]!);
	};

	const cumAt = (rawX: number): number => {
		const x = Math.min(L, Math.max(0, rawX));
		if (pieces.length === 1) return cumPieceAt(0, x);
		const p0End = pieces[0]!.xs[pieces[0]!.xs.length - 1]!;
		if (x <= p0End) return cumPieceAt(0, x);
		return pieceCum[0]![pieceCum[0]!.length - 1]! + cumPieceAt(1, x);
	};

	const integral = (a: number, b: number): number => {
		const lo = Math.min(L, Math.max(0, Math.min(a, b)));
		const hi = Math.min(L, Math.max(0, Math.max(a, b)));
		if (hi <= lo + ZERO_TOL) return 0;
		return cleanZero(cumAt(hi) - cumAt(lo));
	};

	// Positive & negative areas + zero crossings + extrema
	let areaPos = 0;
	let areaNeg = 0;
	const zeroCrossings: number[] = [];
	let maxVal = -Infinity;
	let maxAt = 0;
	let minVal = Infinity;
	let minAt = 0;
	const criticalXs = new Set<number>(breaks);

	for (const p of pieces) {
		for (let i = 0; i < p.xs.length; i++) {
			const x = p.xs[i]!;
			const y = p.ys[i]!;
			if (y > maxVal + ZERO_TOL) { maxVal = y; maxAt = x; }
			if (y < minVal - ZERO_TOL) { minVal = y; minAt = x; }
		}
		for (let i = 0; i < p.xs.length - 1; i++) {
			const x0 = p.xs[i]!;
			const x1 = p.xs[i + 1]!;
			const y0 = p.ys[i]!;
			const y1 = p.ys[i + 1]!;
			const dx = x1 - x0;
			if (y0 >= 0 && y1 >= 0) {
				areaPos += 0.5 * (y0 + y1) * dx;
			} else if (y0 <= 0 && y1 <= 0) {
				areaNeg += 0.5 * (y0 + y1) * dx;
			} else {
				const xz = x0 + (dx * Math.abs(y0)) / (Math.abs(y0) + Math.abs(y1));
				zeroCrossings.push(xz);
				criticalXs.add(xz);
				const a1 = 0.5 * y0 * (xz - x0);
				const a2 = 0.5 * y1 * (x1 - xz);
				if (a1 >= 0) areaPos += a1; else areaNeg += a1;
				if (a2 >= 0) areaPos += a2; else areaNeg += a2;
			}
		}

		// Refine interior local extrema for smooth (non-closed-form) pieces
		if (!closedForm) {
			for (let i = 1; i < p.xs.length - 1; i++) {
				const ym = p.ys[i - 1]!;
				const yc = p.ys[i]!;
				const yp = p.ys[i + 1]!;
				const isLocalMax = yc > ym + 1e-12 && yc >= yp;
				const isLocalMin = yc < ym - 1e-12 && yc <= yp;
				if (isLocalMax || isLocalMin) {
					const opt = goldenOptimize(
						(xx) => evalExact(xx, "right"),
						p.xs[i - 1]!,
						p.xs[i + 1]!,
						isLocalMax,
					);
					criticalXs.add(opt.x);
					if (opt.y > maxVal + ZERO_TOL) { maxVal = opt.y; maxAt = opt.x; }
					if (opt.y < minVal - ZERO_TOL) { minVal = opt.y; minAt = opt.x; }
				}
			}
		}
	}

	maxVal = cleanZero(maxVal);
	minVal = cleanZero(minVal);
	criticalXs.add(maxAt);
	criticalXs.add(minAt);

	const data: ILData = {
		determinate,
		indeterminacy,
		pieces,
		breaks,
		evalExact,
		evalFast,
		integral,
		maxVal,
		maxAt,
		minVal,
		minAt,
		areaPos: cleanZero(areaPos),
		areaNeg: cleanZero(areaNeg),
		zeroCrossings,
		criticalXs: [...criticalXs].sort((a, b) => a - b),
	};

	if (IL_CACHE.size >= CACHE_LIMIT) {
		const oldest = IL_CACHE.keys().next().value;
		if (oldest !== undefined) IL_CACHE.delete(oldest);
	}
	IL_CACHE.set(key, data);
	return data;
}

// ─── Moving Load Solvers ───

interface MovingResult {
	maxVal: number;
	maxAt: number;
	minVal: number;
	minAt: number;
	worstAt: number;
	worstSide: "left" | "right";
}

function evalTrainAt(
	train: TrainLoad[],
	L: number,
	leadX: number,
	evalFn: (x: number, side?: "left" | "right") => number,
	side: "left" | "right" = "right",
): number {
	const eps = POS_TOL * Math.max(1, L);
	let total = 0;
	for (const load of train) {
		const xi = leadX - load.offset;
		if (xi < -eps || xi > L + eps) continue;
		total += load.P * evalFn(Math.min(L, Math.max(0, xi)), side);
	}
	return cleanZero(total);
}

function solveTrain(s: InfluenceSpec, il: ILData): MovingResult {
	const train = s.train!;
	const L = s.length;
	const G = train[train.length - 1]!.offset;
	const xMax = L + G;
	const shift = JUMP_SHIFT_FRAC * Math.max(1, L);

	// 1. Coarse sweep on MOVING_GRID_STEPS + 1 positions
	const gridXs: number[] = [];
	const gridYs: number[] = [];
	for (let k = 0; k <= MOVING_GRID_STEPS; k++) {
		const x = (xMax * k) / MOVING_GRID_STEPS;
		gridXs.push(x);
		gridYs.push(evalTrainAt(train, L, x, il.evalFast, "right"));
	}

	// 2. Collect candidate positions: critical load-over-peak / entry / exit positions + grid local extrema
	const candidates: { x: number; side: "left" | "right" }[] = [];
	const pushCand = (x: number, side: "left" | "right" = "right") => {
		if (x < -POS_TOL || x > xMax + POS_TOL) return;
		candidates.push({ x: Math.min(xMax, Math.max(0, x)), side });
	};

	for (const load of train) {
		for (const c of il.criticalXs) {
			const xl = c + load.offset;
			pushCand(xl, "left");
			pushCand(xl, "right");
			if (xl - shift >= 0) pushCand(xl - shift, "left");
			if (xl + shift <= xMax) pushCand(xl + shift, "right");
		}
	}

	// Grid maxima/minima + golden refinement for smooth continuous beams
	for (let k = 0; k <= MOVING_GRID_STEPS; k++) {
		const y = gridYs[k]!;
		const isMax = (k === 0 || y >= gridYs[k - 1]!) && (k === MOVING_GRID_STEPS || y >= gridYs[k + 1]!);
		const isMin = (k === 0 || y <= gridYs[k - 1]!) && (k === MOVING_GRID_STEPS || y <= gridYs[k + 1]!);
		if (isMax || isMin) {
			pushCand(gridXs[k]!, "right");
			if (!il.determinate && k > 0 && k < MOVING_GRID_STEPS) {
				const lo = gridXs[k - 1]!;
				const hi = gridXs[k + 1]!;
				if (isMax) {
					const opt = goldenOptimize((xx) => evalTrainAt(train, L, xx, il.evalFast, "right"), lo, hi, true);
					pushCand(opt.x, "right");
				}
				if (isMin) {
					const opt = goldenOptimize((xx) => evalTrainAt(train, L, xx, il.evalFast, "right"), lo, hi, false);
					pushCand(opt.x, "right");
				}
			}
		}
	}

	// 3. Evaluate all candidates cleanly (exact for determinate, fast-then-exact for top indeterminate)
	let maxVal = -Infinity;
	let maxAt = 0;
	let maxSide: "left" | "right" = "right";
	let minVal = Infinity;
	let minAt = 0;
	let minSide: "left" | "right" = "left";

	// Deduplicate close candidates
	candidates.sort((a, b) => a.x - b.x || (a.side === b.side ? 0 : a.side === "left" ? -1 : 1));
	const uniqueCands: { x: number; side: "left" | "right"; fast: number }[] = [];
	for (const c of candidates) {
		const prev = uniqueCands[uniqueCands.length - 1];
		if (prev && Math.abs(prev.x - c.x) <= shift * 0.25 && prev.side === c.side) continue;
		uniqueCands.push({ ...c, fast: evalTrainAt(train, L, c.x, il.evalFast, c.side) });
	}

	// Rank by fast estimate and evaluate top peaks & troughs exactly (all of them if determinate)
	const toExact = il.determinate
		? uniqueCands
		: [
				...[...uniqueCands].sort((a, b) => b.fast - a.fast).slice(0, 12),
				...[...uniqueCands].sort((a, b) => a.fast - b.fast).slice(0, 12),
			];

	for (const c of toExact) {
		const v = evalTrainAt(train, L, c.x, il.evalExact, c.side);
		if (v > maxVal + ZERO_TOL || (Math.abs(v - maxVal) <= ZERO_TOL && c.x < maxAt)) {
			maxVal = v;
			maxAt = c.x;
			maxSide = c.side;
		}
		if (v < minVal - ZERO_TOL || (Math.abs(v - minVal) <= ZERO_TOL && c.x < minAt)) {
			minVal = v;
			minAt = c.x;
			minSide = c.side;
		}
	}

	// Snap near-break positions cleanly (remove tiny shift used to probe jump sides)
	const snapLead = (x: number): number => {
		for (const load of train) {
			for (const c of il.breaks) {
				if (Math.abs(x - (c + load.offset)) <= shift * 2) return c + load.offset;
			}
		}
		return x;
	};
	maxAt = snapLead(maxAt);
	minAt = snapLead(minAt);
	maxVal = cleanZero(maxVal);
	minVal = cleanZero(minVal);
	const useMax = Math.abs(maxVal) >= Math.abs(minVal);
	return { maxVal, maxAt, minVal, minAt, worstAt: useMax ? maxAt : minAt, worstSide: useMax ? maxSide : minSide };
}

function evalUdlPatchAt(w: number, d: number, L: number, leadX: number, il: ILData): number {
	const lo = Math.max(0, leadX - d);
	const hi = Math.min(L, leadX);
	if (hi <= lo + ZERO_TOL) return 0;
	return cleanZero(w * il.integral(lo, hi));
}

function solveUdlPatch(s: InfluenceSpec, il: ILData): MovingResult {
	const udl = s.udl!;
	const d = udl.length!;
	const L = s.length;
	const xMax = L + d;
	const f = (leadX: number) => evalUdlPatchAt(udl.w, d, L, leadX, il);

	let maxVal = -Infinity;
	let maxAt = 0;
	let minVal = Infinity;
	let minAt = 0;

	const consider = (leadX: number) => {
		const x = Math.min(xMax, Math.max(0, leadX));
		const v = f(x);
		if (v > maxVal + ZERO_TOL || (Math.abs(v - maxVal) <= ZERO_TOL && x < maxAt)) {
			maxVal = v;
			maxAt = x;
		}
		if (v < minVal - ZERO_TOL || (Math.abs(v - minVal) <= ZERO_TOL && x < minAt)) {
			minVal = v;
			minAt = x;
		}
	};

	const gridXs: number[] = [];
	const gridYs: number[] = [];
	for (let k = 0; k <= MOVING_GRID_STEPS; k++) {
		const x = (xMax * k) / MOVING_GRID_STEPS;
		gridXs.push(x);
		gridYs.push(f(x));
		consider(x);
	}

	// Exact boundary candidates (edges aligned with breaks or zero crossings)
	for (const c of il.criticalXs) {
		consider(c);
		consider(c + d);
	}

	// Refine local extrema by golden section
	for (let k = 1; k < MOVING_GRID_STEPS; k++) {
		const y = gridYs[k]!;
		if (y >= gridYs[k - 1]! && y >= gridYs[k + 1]!) {
			const opt = goldenOptimize(f, gridXs[k - 1]!, gridXs[k + 1]!, true);
			consider(opt.x);
		}
		if (y <= gridYs[k - 1]! && y <= gridYs[k + 1]!) {
			const opt = goldenOptimize(f, gridXs[k - 1]!, gridXs[k + 1]!, false);
			consider(opt.x);
		}
	}

	const worstAt = Math.abs(maxVal) >= Math.abs(minVal) ? maxAt : minAt;
	return { maxVal: cleanZero(maxVal), maxAt, minVal: cleanZero(minVal), minAt, worstAt, worstSide: "right" };
}

// ─── Formatting Helpers ───

function quantityTitle(s: InfluenceSpec): string {
	const q = s.quantity;
	if (q.kind === "R") return `R_${q.support}`;
	if (q.kind === "MR") return `M_${q.support}`;
	const where = q.atName ? q.atName : `x = ${sig(q.at)} ${s.unit}`;
	return `${q.kind} at ${where}`;
}

function quantitySymbol(s: InfluenceSpec): string {
	const q = s.quantity;
	if (q.kind === "R") return `R_${q.support}`;
	if (q.kind === "MR") return `M_${q.support}`;
	return q.atName ? `${q.kind}_${q.atName}` : q.kind;
}

function isMomentQty(q: InfluenceQuantity): boolean {
	return q.kind === "M" || q.kind === "MR";
}

function ilUnit(s: InfluenceSpec): string {
	return isMomentQty(s.quantity) ? s.unit : "";
}

function effectUnit(s: InfluenceSpec): string {
	return isMomentQty(s.quantity) ? `${s.forceUnit}·${s.unit}` : s.forceUnit;
}

function fmtVal(v: number, unit: string): string {
	return unit ? `${minus(sig(v))} ${unit}` : minus(sig(v));
}

function signConventionText(q: InfluenceQuantity): string {
	if (q.kind === "R") return "Unit load 1 down; reaction upward positive.";
	if (q.kind === "MR") return "Unit load 1 down; CCW reaction moment positive.";
	if (q.kind === "V") return "Unit load 1 down; shear left-up positive.";
	return "Unit load 1 down; sagging bending moment positive.";
}

function defaultLoadX(s: InfluenceSpec, il: ILData, trainRes?: MovingResult, udlRes?: MovingResult): number {
	if (s.loadX !== undefined) return s.loadX;
	if (trainRes) return trainRes.worstAt;
	if (udlRes) return udlRes.worstAt;
	return Math.abs(il.maxVal) >= Math.abs(il.minVal) ? il.maxAt : il.minAt;
}

function defaultLoadSide(s: InfluenceSpec, il: ILData, trainRes?: MovingResult): "left" | "right" {
	if (s.loadX !== undefined) return "right";
	if (trainRes) return trainRes.worstSide;
	return Math.abs(il.maxVal) >= Math.abs(il.minVal) ? "right" : "left";
}

// ─── Solve ───

export function solveInfluence(s: InfluenceSpec): Solution {
	const il = computeIL(s);
	const u = s.unit;
	const iu = ilUnit(s);
	const eu = effectUnit(s);
	const qTitle = quantityTitle(s);

	const values: Record<string, number> = {
		max_value: il.maxVal,
		max_at: il.maxAt,
		min_value: il.minVal,
		min_at: il.minAt,
		area: cleanZero(il.areaPos + il.areaNeg),
		area_pos: il.areaPos,
		area_neg: il.areaNeg,
	};

	const jumpTol = COINCIDE_FRAC * Math.max(1, s.length);
	const recordNamedPoint = (name: string, x: number) => {
		if (s.quantity.kind === "V" && Math.abs(x - s.quantity.at) <= jumpTol) {
			const vL = il.evalExact(x, "left");
			const vR = il.evalExact(x, "right");
			values[`il_${name}_left`] = vL;
			values[`il_${name}_right`] = vR;
			values[`il_${name}`] = Math.abs(vR) >= Math.abs(vL) ? vR : vL;
		} else {
			values[`il_${name}`] = il.evalExact(x, "right");
		}
	};

	// Ordinates at all lettered supports and user-named points
	for (const sup of s.supports) recordNamedPoint(sup.name, sup.x);
	for (const pt of s.points) recordNamedPoint(pt.name, pt.x);

	const lines: string[] = [];
	const methodTag = il.determinate ? "determinate" : `continuous, DI = ${il.indeterminacy}`;
	const minPart = il.minVal < -ZERO_TOL ? `, min = ${fmtVal(il.minVal, iu)} at x = ${sig(il.minAt)} ${u}` : "";
	lines.push(`IL for ${qTitle} (${methodTag}): max = ${fmtVal(il.maxVal, iu)} at x = ${sig(il.maxAt)} ${u}${minPart}`);

	if (s.points.length > 0) {
		const ptsStr = s.points.map((p) => `${p.name} = ${fmtVal(values[`il_${p.name}`]!, iu)}`).join(", ");
		lines.push(`Ordinates: ${ptsStr}`);
	}

	if (s.train) {
		const tr = solveTrain(s, il);
		const curX = defaultLoadX(s, il, tr);
		const curSide = defaultLoadSide(s, il, tr);
		const curVal = evalTrainAt(s.train, s.length, curX, il.evalExact, curSide);
		values.train_max = tr.maxVal;
		values.train_max_at = tr.maxAt;
		values.train_min = tr.minVal;
		values.train_min_at = tr.minAt;
		values.train_at = curVal;
		const minStr = tr.minVal < -ZERO_TOL ? `; min = ${fmtVal(tr.minVal, eu)} at x = ${sig(tr.minAt)} ${u}` : "";
		lines.push(`Train max = ${fmtVal(tr.maxVal, eu)} (lead at x = ${sig(tr.maxAt)} ${u})${minStr}`);
		if (s.loadX !== undefined) {
			lines.push(`Train at lead x = ${sig(curX)} ${u}: ${quantitySymbol(s)} = ${fmtVal(curVal, eu)}`);
		}
	} else if (s.udl) {
		if (s.udl.length !== undefined) {
			const ur = solveUdlPatch(s, il);
			const curX = defaultLoadX(s, il, undefined, ur);
			const curVal = evalUdlPatchAt(s.udl.w, s.udl.length, s.length, curX, il);
			const maxFrom = Math.max(0, ur.maxAt - s.udl.length);
			const maxTo = Math.min(s.length, ur.maxAt);
			const minFrom = Math.max(0, ur.minAt - s.udl.length);
			values.udl_max = ur.maxVal;
			values.udl_max_at = maxFrom;
			values.udl_min = ur.minVal;
			values.udl_min_at = minFrom;
			values.udl_at = curVal;
			const minStr = ur.minVal < -ZERO_TOL ? `; min = ${fmtVal(ur.minVal, eu)}` : "";
			lines.push(`UDL (${sig(s.udl.w)} ${s.forceUnit}/${u}, ${sig(s.udl.length)} ${u}): max = ${fmtVal(ur.maxVal, eu)} on [${sig(maxFrom)}, ${sig(maxTo)}] ${u}${minStr}`);
			if (s.loadX !== undefined) {
				const cFrom = Math.max(0, curX - s.udl.length);
				const cTo = Math.min(s.length, curX);
				lines.push(`UDL on [${sig(cFrom)}, ${sig(cTo)}] ${u}: ${quantitySymbol(s)} = ${fmtVal(curVal, eu)}`);
			}
		} else {
			const uMax = cleanZero(s.udl.w * il.areaPos);
			const uMin = cleanZero(s.udl.w * il.areaNeg);
			values.udl_max = uMax;
			values.udl_min = uMin;
			const curX = defaultLoadX(s, il);
			values.il_at = il.evalExact(curX, "right");
			const minStr = uMin < -ZERO_TOL ? `, min = ${fmtVal(uMin, eu)}` : "";
			lines.push(`Full live UDL (${sig(s.udl.w)} ${s.forceUnit}/${u}): max = ${fmtVal(uMax, eu)}${minStr}`);
		}
	} else {
		const curX = defaultLoadX(s, il);
		const curSide = defaultLoadSide(s, il);
		const curVal = il.evalExact(curX, curSide);
		values.il_at = curVal;
		if (s.loadX !== undefined) {
			lines.push(`Unit load at x = ${sig(curX)} ${u}: ordinate = ${fmtVal(curVal, iu)}`);
		}
	}

	const areaUnit = isMomentQty(s.quantity) ? `${u}²` : u;
	if (il.areaNeg < -ZERO_TOL && il.areaPos > ZERO_TOL) {
		lines.push(`IL area: +${sig(il.areaPos)}, ${minus(sig(il.areaNeg))} ${areaUnit}`);
	} else {
		lines.push(`IL area: ${fmtVal(values.area!, areaUnit)}`);
	}
	lines.push(signConventionText(s.quantity));

	return { values, lines: lines.slice(0, 6), warnings: [] };
}

// ─── Collision-Free Text Layout Helper ───

interface TextBox {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

class LabelPlacer {
	private boxes: TextBox[] = [];
	private readonly pad = 3.5;

	private estimate(x: number, y: number, text: string, anchor: "start" | "middle" | "end", small: boolean): TextBox {
		const size = small ? 13 : 15;
		const w = text.length * size * 0.64;
		const h = size * 1.3;
		const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
		return {
			x0: left - this.pad,
			y0: y - h / 2 - this.pad,
			x1: left + w + this.pad,
			y1: y + h / 2 + this.pad,
		};
	}

	private overlapsAny(b: TextBox): boolean {
		for (const o of this.boxes) {
			if (b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) return true;
		}
		return false;
	}

	put(
		sc: Scene,
		x: number,
		y: number,
		text: string,
		opts: { anchor?: "start" | "middle" | "end"; small?: boolean; accent?: boolean } = {},
	) {
		const anchor = opts.anchor ?? "middle";
		const small = opts.small ?? false;
		sc.text(x, y, text, opts);
		this.boxes.push(this.estimate(x, y, text, anchor, small));
	}

	/** Pick the first candidate position that does not overlap any previously placed label. */
	putBest(
		sc: Scene,
		candidates: { x: number; y: number; anchor?: "start" | "middle" | "end" }[],
		text: string,
		opts: { small?: boolean; accent?: boolean } = {},
	) {
		const small = opts.small ?? true;
		for (const c of candidates) {
			const anchor = c.anchor ?? "middle";
			const b = this.estimate(c.x, c.y, text, anchor, small);
			if (!this.overlapsAny(b)) {
				sc.text(c.x, c.y, text, { ...opts, anchor, small });
				this.boxes.push(b);
				return;
			}
		}
		// Fallback: shift vertically until clear
		const base = candidates[0]!;
		const anchor = base.anchor ?? "middle";
		for (let step = 1; step <= 8; step++) {
			for (const sign of [-1, 1]) {
				const ny = base.y + sign * step * 17;
				const b = this.estimate(base.x, ny, text, anchor, small);
				if (!this.overlapsAny(b)) {
					sc.text(base.x, ny, text, { ...opts, anchor, small });
					this.boxes.push(b);
					return;
				}
			}
		}
		sc.text(base.x, base.y, text, { ...opts, anchor, small });
		this.boxes.push(this.estimate(base.x, base.y, text, anchor, small));
	}
}

// ─── Drawing Helpers ───

const S = 360; // beam length in SVG units (matches beam.ts)

function drawSupportSymbol(sc: Scene, sx: number, top: number, bot: number, type: SupportType) {
	if (type === "pin") {
		sc.poly([[sx, bot], [sx - 8, bot + 13], [sx + 8, bot + 13]], "body", true);
		sc.line(sx - 12, bot + 13, sx + 12, bot + 13, "thin");
	} else if (type === "roller") {
		sc.poly([[sx, bot], [sx - 8, bot + 10], [sx + 8, bot + 10]], "body", true);
		sc.circle(sx - 4, bot + 13, 2.5, "thin");
		sc.circle(sx + 4, bot + 13, 2.5, "thin");
		sc.line(sx - 12, bot + 16, sx + 12, bot + 16, "thin");
	} else {
		sc.line(sx, top - 13, sx, bot + 13, "body");
		const dir = sx <= S / 2 ? -1 : 1;
		for (let i = -10; i <= 10; i += 6.5) {
			sc.line(sx, i, sx + dir * 6, i + 4, "thin");
		}
	}
}

function edgeAnchor(px: number, margin = 44): "start" | "middle" | "end" {
	if (px < margin) return "start";
	if (px > S - margin) return "end";
	return "middle";
}

function drawUdlArrows(sc: Scene, x1: number, x2: number, top: number, h: number) {
	if (x2 - x1 < 4) {
		const xm = (x1 + x2) / 2;
		sc.arrow(xm, top - h, xm, top - 1, "force");
		return;
	}
	sc.line(x1, top - h, x2, top - h, "body");
	const n = Math.max(2, Math.round((x2 - x1) / 34));
	for (let i = 0; i <= n; i++) {
		const xi = x1 + ((x2 - x1) * i) / n;
		sc.arrow(xi, top - h, xi, top - 1, "force");
	}
}

export function drawInfluence(s: InfluenceSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const placer = new LabelPlacer();
	const il = computeIL(s);
	const trainRes = s.train ? solveTrain(s, il) : undefined;
	const udlRes = s.udl?.length !== undefined ? solveUdlPatch(s, il) : undefined;
	const curX = defaultLoadX(s, il, trainRes, udlRes);
	const curSide = defaultLoadSide(s, il, trainRes);

	const L = s.length;
	const X = (x: number) => (S * x) / L;
	const u = s.unit;
	const fu = s.forceUnit;
	const iu = ilUnit(s);
	const eu = effectUnit(s);

	const th = 10;
	const yb = 0;
	const top = yb - th / 2;
	const bot = yb + th / 2;

	// 1. Beam body (split at internal hinges so hinge circles sit cleanly)
	const segEdges = [0, ...s.hinges, L];
	for (let i = 0; i < segEdges.length - 1; i++) {
		const a = X(segEdges[i]!);
		const b = X(segEdges[i + 1]!);
		const padL = i > 0 ? 4.5 : 0;
		const padR = i < segEdges.length - 2 ? 4.5 : 0;
		if (b - padR > a + padL) sc.rect(a + padL, top, b - padR - (a + padL), th, "body");
	}
	for (const h of s.hinges) {
		sc.circle(X(h), yb, 4.5, "body");
	}

	// 2. Supports
	for (const sup of s.supports) {
		drawSupportSymbol(sc, X(sup.x), top, bot, sup.type);
	}

	// 3. Section cut mark (for V or M)
	if (s.quantity.kind === "V" || s.quantity.kind === "M") {
		const ax = X(s.quantity.at);
		sc.line(ax, top - 11, ax, bot + 11, "ghost");
	}

	// 4. Moving load(s) above the beam
	const activePoints: { x: number; label?: string }[] = [];
	if (s.train) {
		const onBeam = s.train
			.map((l) => ({ P: l.P, x: curX - l.offset }))
			.filter((l) => l.x >= -POS_TOL * L && l.x <= L + POS_TOL * L)
			.sort((a, b) => a.x - b.x);
		for (const item of onBeam) {
			const xClamped = Math.min(L, Math.max(0, item.x));
			activePoints.push({ x: xClamped });
		}
		if (onBeam.length > 0) {
			const h = 42;
			if (onBeam.length > 1) {
				sc.line(X(Math.max(0, onBeam[0]!.x)), top - h, X(Math.min(L, onBeam[onBeam.length - 1]!.x)), top - h, "thin");
			}
			onBeam.forEach((l) => {
				const px = X(Math.min(L, Math.max(0, l.x)));
				sc.arrow(px, top - h, px, top - 1, "force");
				const anc = edgeAnchor(px, 46);
				const txt = `${sig(l.P)} ${fu}`;
				placer.putBest(
					sc,
					[
						{ x: px, y: top - h - 13, anchor: anc },
						{ x: px, y: top - h - 29, anchor: anc },
						{ x: px, y: top - h - 45, anchor: anc },
					],
					txt,
					{ small: true },
				);
			});
		}
	} else if (s.udl) {
		const h = 32;
		if (s.udl.length !== undefined) {
			const u0 = Math.max(0, curX - s.udl.length);
			const u1 = Math.min(L, curX);
			if (u1 > u0 + ZERO_TOL) {
				drawUdlArrows(sc, X(u0), X(u1), top, h);
				const midPx = (X(u0) + X(u1)) / 2;
				placer.putBest(
					sc,
					[{ x: midPx, y: top - h - 13, anchor: edgeAnchor(midPx, 58) }],
					`w = ${sig(s.udl.w)} ${fu}/${u}`,
					{ small: true },
				);
			}
		} else {
			// Full live UDL: draw over favorable lobes (positive if |areaPos| >= |areaNeg|, else negative)
			const positive = Math.abs(il.areaPos) >= Math.abs(il.areaNeg);
			const lobes = collectSignIntervals(il, positive);
			let widestIdx = 0;
			let widestLen = -1;
			lobes.forEach(([a, b], i) => {
				drawUdlArrows(sc, X(a), X(b), top, h);
				if (b - a > widestLen) { widestLen = b - a; widestIdx = i; }
			});
			if (lobes.length > 0) {
				const [a, b] = lobes[widestIdx]!;
				const midPx = (X(a) + X(b)) / 2;
				placer.putBest(
					sc,
					[{ x: midPx, y: top - h - 13, anchor: edgeAnchor(midPx, 58) }],
					`w = ${sig(s.udl.w)} ${fu}/${u}`,
					{ small: true },
				);
			}
			activePoints.push({ x: curX });
		}
	} else {
		const px = X(curX);
		const h = 44;
		sc.arrow(px, top - h, px, top - 1, "force");
		placer.putBest(
			sc,
			[{ x: px, y: top - h - 13, anchor: edgeAnchor(px, 34) }],
			"P = 1",
			{ small: true },
		);
		activePoints.push({ x: curX });
	}

	// 5. Beam letters (supports + named points)
	const yLetter = bot + 29;
	const letters: { name: string; x: number; accent: boolean }[] = s.supports.map((su) => ({
		name: su.name,
		x: su.x,
		accent: (s.quantity.kind === "R" || s.quantity.kind === "MR") && s.quantity.support === su.name,
	}));
	for (const pt of s.points) {
		if (!letters.some((l) => l.name === pt.name || Math.abs(l.x - pt.x) <= COINCIDE_FRAC * L)) {
			letters.push({ name: pt.name, x: pt.x, accent: (s.quantity.kind === "V" || s.quantity.kind === "M") && s.quantity.atName === pt.name });
			sc.line(X(pt.x), bot, X(pt.x), bot + 7, "thin");
		}
	}
	letters.sort((a, b) => a.x - b.x);
	for (const l of letters) {
		const px = X(l.x);
		const anc = edgeAnchor(px, 14);
		placer.putBest(
			sc,
			[
				{ x: px, y: yLetter, anchor: anc },
				{ x: px, y: yLetter + 16, anchor: anc },
			],
			l.name,
			{ small: true, accent: l.accent },
		);
	}

	// 6. Chained dimensions along the beam
	const yd = yLetter + 30;
	const ms = il.breaks;
	for (const m of ms) sc.line(X(m), yd - 5, X(m), yd + 5, "thin");
	for (let i = 0; i < ms.length - 1; i++) {
		const a = X(ms[i]!);
		const b = X(ms[i + 1]!);
		if (b - a < 6) continue;
		sc.dim(a, yd, b, yd);
		if (b - a >= 32) {
			const txt = `${sig(ms[i + 1]! - ms[i]!)} ${u}`;
			const mx = (a + b) / 2;
			placer.putBest(
				sc,
				[
					{ x: mx, y: yd - 12, anchor: "middle" },
					{ x: mx, y: yd + 14, anchor: "middle" },
				],
				txt,
				{ small: true },
			);
		}
	}

	// 7. Influence Line Panel below the beam
	const yHeader = yd + 30;
	const headerLeft = `IL for ${quantityTitle(s)}`;
	const headerRight = iu ? `(${iu})` : "(unitless)";
	placer.put(sc, 0, yHeader, headerLeft, { anchor: "start", small: true, accent: true });
	placer.put(sc, S, yHeader, headerRight, { anchor: "end", small: true });

	const ilHi = Math.max(0, il.maxVal);
	const ilLo = Math.min(0, il.minVal);
	const bothSigns = ilHi > ZERO_TOL && ilLo < -ZERO_TOL;
	const plotH = bothSigns ? 92 : 74;
	const spanY = ilHi - ilLo;
	const yPlotTop = yHeader + 30;
	const yPlotBot = yPlotTop + plotH;
	const yZero = spanY > ZERO_TOL ? yPlotTop + (ilHi / spanY) * plotH : yPlotTop + plotH / 2;
	const Y = (v: number) => (spanY > ZERO_TOL ? yZero - (v / spanY) * plotH : yZero);

	// Vertical guide lines at supports, hinges, and section `at`
	for (const m of ms) {
		if (m > ZERO_TOL && m < L - ZERO_TOL) {
			sc.line(X(m), yPlotTop - 4, X(m), yPlotBot + 4, "ghost");
		}
	}

	// Shaded & outlined IL pieces
	for (const piece of il.pieces) {
		const pts: [number, number][] = piece.xs.map((x, i) => [X(x), Y(piece.ys[i]!)] as [number, number]);
		if (pts.length < 2) continue;
		const polyPts: [number, number][] = [[pts[0]![0], yZero], ...pts, [pts[pts.length - 1]![0], yZero]];
		sc.poly(polyPts, "fill", true);
	}

	// Shear jump vertical connector
	if (il.pieces.length === 2) {
		const p0 = il.pieces[0]!;
		const p1 = il.pieces[1]!;
		const jx = X(p0.xs[p0.xs.length - 1]!);
		sc.line(jx, Y(p0.ys[p0.ys.length - 1]!), jx, Y(p1.ys[0]!), "ghost");
	}

	// UDL covered-span markers on the IL
	if (s.udl?.length !== undefined) {
		const u0 = Math.max(0, curX - s.udl.length);
		const u1 = Math.min(L, curX);
		if (u1 > u0 + ZERO_TOL) {
			sc.line(X(u0), yPlotTop - 2, X(u0), yPlotBot + 2, "reaction");
			sc.line(X(u1), yPlotTop - 2, X(u1), yPlotBot + 2, "reaction");
		}
	}

	// Zero baseline
	sc.line(0, yZero, S, yZero, "thin");
	placer.put(sc, -8, yZero, "0", { anchor: "end", small: true });

	// Active load ordinate markers (dots & stems)
	for (const ap of activePoints) {
		const px = X(ap.x);
		const py = Y(il.evalExact(ap.x, curSide));
		sc.line(px, yZero, px, py, "ghost");
		sc.dot(px, py, 3.8);
	}

	// Key ordinate dots & labels: peak, trough, and named points
	const placeOrdinate = (x: number, v: number, label: string, accent: boolean) => {
		const px = X(x);
		const py = Y(v);
		sc.dot(px, py, 3.5);
		const anc = edgeAnchor(px, 38);
		const prefDy = v >= 0 ? -14 : 15;
		const altDy = v >= 0 ? 15 : -14;
		placer.putBest(
			sc,
			[
				{ x: px, y: py + prefDy, anchor: anc },
				{ x: px, y: py + prefDy * 2, anchor: anc },
				{ x: Math.min(S, px + 14), y: py + prefDy, anchor: "start" },
				{ x: Math.max(0, px - 14), y: py + prefDy, anchor: "end" },
				{ x: px, y: py + altDy, anchor: anc },
				{ x: px, y: py + prefDy * 3, anchor: anc },
			],
			label,
			{ small: true, accent },
		);
	};

	const labelledSpots: { x: number; v: number }[] = [];
	const alreadyLabelled = (x: number, v: number) =>
		labelledSpots.some((sp) => Math.abs(sp.x - x) <= 0.015 * L && Math.abs(sp.v - v) <= 0.02 * Math.max(1, spanY));

	if (il.maxVal > ZERO_TOL) {
		placeOrdinate(il.maxAt, il.maxVal, minus(sig(il.maxVal)), true);
		labelledSpots.push({ x: il.maxAt, v: il.maxVal });
	}
	if (il.minVal < -ZERO_TOL && !alreadyLabelled(il.minAt, il.minVal)) {
		placeOrdinate(il.minAt, il.minVal, minus(sig(il.minVal)), true);
		labelledSpots.push({ x: il.minAt, v: il.minVal });
	}
	for (const pt of s.points) {
		const v = il.evalExact(pt.x, "right");
		if (Math.abs(v) <= ZERO_TOL || alreadyLabelled(pt.x, v)) continue;
		placeOrdinate(pt.x, v, `${pt.name}: ${minus(sig(v))}`, false);
		labelledSpots.push({ x: pt.x, v });
	}

	// 8. Clean footer lines below the IL plot (always clear of ordinate labels)
	const yFoot1 = yPlotBot + 36;
	const yFoot2 = yFoot1 + 19;
	const sym = quantitySymbol(s);

	if (s.train && trainRes) {
		const curVal = evalTrainAt(s.train, L, curX, il.evalExact, curSide);
		placer.put(sc, S / 2, yFoot1, `Lead x = ${sig(curX)} ${u}: ${sym} = ${fmtVal(curVal, eu)} (max ${fmtVal(trainRes.maxVal, eu)})`, {
			small: true,
			accent: true,
		});
		placer.put(sc, S / 2, yFoot2, signConventionText(s.quantity), { small: true });
	} else if (s.udl && udlRes && s.udl.length !== undefined) {
		const u0 = Math.max(0, curX - s.udl.length);
		const u1 = Math.min(L, curX);
		const curVal = evalUdlPatchAt(s.udl.w, s.udl.length, L, curX, il);
		placer.put(sc, S / 2, yFoot1, `UDL [${sig(u0)}, ${sig(u1)}] ${u}: ${sym} = ${fmtVal(curVal, eu)} (max ${fmtVal(udlRes.maxVal, eu)})`, {
			small: true,
			accent: true,
		});
		placer.put(sc, S / 2, yFoot2, signConventionText(s.quantity), { small: true });
	} else if (s.udl) {
		const uMax = cleanZero(s.udl.w * il.areaPos);
		const curVal = il.evalExact(curX, curSide);
		placer.put(sc, S / 2, yFoot1, `x = ${sig(curX)} ${u}: η = ${fmtVal(curVal, iu)}; UDL max = ${fmtVal(uMax, eu)}`, {
			small: true,
			accent: true,
		});
		placer.put(sc, S / 2, yFoot2, signConventionText(s.quantity), { small: true });
	} else {
		const curVal = il.evalExact(curX, curSide);
		placer.put(sc, S / 2, yFoot1, `Unit load at x = ${sig(curX)} ${u}: ${sym} = ${fmtVal(curVal, iu)}`, {
			small: true,
			accent: true,
		});
		placer.put(sc, S / 2, yFoot2, signConventionText(s.quantity), { small: true });
	}

	return sc.finish(theme, id);
}

/** Collect intervals [a, b] where the IL has the requested sign (for full live UDL display). */
function collectSignIntervals(il: ILData, positive: boolean): [number, number][] {
	const out: [number, number][] = [];
	for (const p of il.pieces) {
		let start: number | null = null;
		for (let i = 0; i < p.xs.length - 1; i++) {
			const x0 = p.xs[i]!;
			const x1 = p.xs[i + 1]!;
			const y0 = p.ys[i]!;
			const y1 = p.ys[i + 1]!;
			const ok0 = positive ? y0 > ZERO_TOL : y0 < -ZERO_TOL;
			const ok1 = positive ? y1 > ZERO_TOL : y1 < -ZERO_TOL;
			if (ok0 && ok1) {
				if (start === null) start = x0;
			} else if (ok0 && !ok1) {
				const xz = y0 === y1 ? x1 : x0 + ((x1 - x0) * Math.abs(y0)) / (Math.abs(y0) + Math.abs(y1));
				out.push([start ?? x0, xz]);
				start = null;
			} else if (!ok0 && ok1) {
				const xz = y0 === y1 ? x0 : x0 + ((x1 - x0) * Math.abs(y0)) / (Math.abs(y0) + Math.abs(y1));
				start = xz;
			} else if (start !== null) {
				out.push([start, x0]);
				start = null;
			}
		}
		if (start !== null) out.push([start, p.xs[p.xs.length - 1]!]);
	}
	return out.filter(([a, b]) => b - a > ZERO_TOL);
}

// ─── Interactive Controls ───

export function influenceControls(s: InfluenceSpec): Control[] {
	const il = computeIL(s);
	const trainRes = s.train ? solveTrain(s, il) : undefined;
	const udlRes = s.udl?.length !== undefined ? solveUdlPatch(s, il) : undefined;
	const maxPos = s.train
		? s.length + s.train[s.train.length - 1]!.offset
		: s.udl?.length !== undefined
			? s.length + s.udl.length
			: s.length;
	const step = niceStep(maxPos, 80);
	const initVal = defaultLoadX(s, il, trainRes, udlRes);
	const label = s.train ? "Front load at" : s.udl?.length !== undefined ? "Front of the load at" : "Unit load at";
	return [
		{
			key: "x",
			label,
			min: 0,
			max: maxPos,
			step,
			value: Number(initVal.toFixed(4)),
			unit: s.unit,
			play: true,
		},
	];
}

export function applyInfluence(s: InfluenceSpec, key: string, v: number): InfluenceSpec {
	if (key !== "x" || !Number.isFinite(v)) return s;
	const maxPos = s.train
		? s.length + s.train[s.train.length - 1]!.offset
		: s.udl?.length !== undefined
			? s.length + s.udl.length
			: s.length;
	return { ...s, loadX: Math.min(maxPos, Math.max(0, v)) };
}

export const influenceDef: KindDef<InfluenceSpec> = {
	kind: "influence",
	parse: parseInfluence,
	solve: solveInfluence,
	draw: drawInfluence,
	controls: influenceControls,
	apply: applyInfluence,
	summary: "influence: influence lines (R, V, M) for simple or continuous beams and moving loads",
	valueNames: [
		"il_*",
		"max_value",
		"max_at",
		"min_value",
		"min_at",
		"area",
		"area_pos",
		"area_neg",
		"train_max",
		"train_max_at",
		"train_min",
		"train_min_at",
		"train_at",
		"udl_max",
		"udl_max_at",
		"udl_min",
		"udl_min_at",
		"udl_at",
	],
	topics: ["influence lines", "moving loads", "Müller-Breslau", "continuous beams", "structural analysis"],
};
