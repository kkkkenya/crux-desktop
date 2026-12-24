/**
 * Method of sections done by the student (components/truss-cut.tsx): what each step accepts, and what it says when
 * a step is wrong. No drawing and no React here. Unknown member forces are assumed to pull (tension), so a negative
 * answer means compression; moments are positive anticlockwise.
 */
import { sig } from "./scene.ts";
import type { TrussSpec } from "./truss.ts";
import type { Solution } from "./types.ts";

type Pt = [number, number];
export interface Check {
	ok: boolean;
	note: string;
}
export interface Side {
	name: string;
	nodes: string[];
	/** Loads and reactions on it: the part with fewer is less work. */
	outside: number;
}
/** A force on the kept part. `size` is missing while it is an unknown. */
export interface Force {
	id: string;
	name: string;
	kind: "load" | "reaction" | "cut";
	at: Pt;
	node: string;
	dir: Pt;
	size?: number;
}
export interface Equation {
	id: string;
	name: string;
	kind: "M" | "F";
	/** Moment point (M), or the direction the forces are added along (F). */
	point?: Pt;
	pointName?: string;
	along?: Pt;
}
export interface Term {
	force: Force;
	sign: -1 | 0 | 1;
	/** Distance at right angles (M), or the part of the force along the direction (F). */
	factor: number;
}

const EPS = 1e-6;
const and = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const num = (v: number) => sig(v).replace("-", "−");
const spanOf = (s: TrussSpec) => {
	const p = Object.values(s.nodes);
	return Math.hypot(Math.max(...p.map((q) => q[0])) - Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1])) - Math.min(...p.map((q) => q[1])));
};
const member = (s: TrussSpec, id: string) => s.members.find((m) => m.id === id)!;

/** The pieces left when the cut members are taken out. */
function pieces(s: TrussSpec, cut: string[]): string[][] {
	const left = new Set(Object.keys(s.nodes));
	const bars = s.members.filter((m) => !cut.includes(m.id));
	const out: string[][] = [];
	while (left.size > 0) {
		const piece = [left.values().next().value!];
		left.delete(piece[0]!);
		for (let i = 0; i < piece.length; i++)
			for (const m of bars) {
				const next = m.from === piece[i] ? m.to : m.to === piece[i] ? m.from : "";
				if (left.delete(next)) piece.push(next);
			}
		out.push(piece);
	}
	return out;
}

/** Members a straight line from p to q goes through (not ones it only touches at a joint). */
export function crossed(s: TrussSpec, p: Pt, q: Pt): string[] {
	const side = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	return s.members
		.filter((m) => {
			const a = s.nodes[m.from]!;
			const b = s.nodes[m.to]!;
			return side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0;
		})
		.map((m) => m.id);
}

export function sidesOf(s: TrussSpec, cut: string[]): Side[] {
	const mid = (nodes: string[], k: 0 | 1) => nodes.reduce((a, id) => a + s.nodes[id]![k], 0) / nodes.length;
	const parts = pieces(s, cut);
	if (parts.length !== 2) return [];
	const [a, b] = parts as [string[], string[]];
	const across = Math.abs(mid(a, 0) - mid(b, 0)) >= Math.abs(mid(a, 1) - mid(b, 1));
	const k = across ? 0 : 1;
	const [low, high] = mid(a, k) <= mid(b, k) ? [a, b] : [b, a];
	const side = (name: string, nodes: string[]): Side => ({
		name,
		nodes,
		outside: s.loads.filter((l) => nodes.includes(l.node)).length + Object.entries(s.supports).reduce((n, [id, t]) => n + (nodes.includes(id) ? (t === "pin" ? 2 : 1) : 0), 0),
	});
	return across ? [side("Left part", low), side("Right part", high)] : [side("Top part", high), side("Bottom part", low)];
}

export function checkCut(s: TrussSpec, cut: string[], target: string): Check {
	const no = (note: string) => ({ ok: false, note });
	if (cut.length === 0) return no("Cut some members first: draw a line across the truss, or tap the members.");
	if (!cut.includes(target)) return no(`Your cut misses ${target}. A member's force only shows up when you cut through that member.`);
	const parts = pieces(s, cut);
	if (parts.length === 1) return no("The two parts are still joined. Carry the cut on until it goes right across the truss.");
	const loose = cut.filter((id) => parts.some((p) => p.includes(member(s, id).from) && p.includes(member(s, id).to)));
	if (loose.length) return no(`${and(loose)} ${loose.length > 1 ? "have" : "has"} both ends on the same part, so leave ${loose.length > 1 ? "them" : "it"} out of the cut.`);
	if (parts.length > 2) return no(`This cut makes ${parts.length} pieces. Cut the truss into two.`);
	const forces = cutForces(s, cut, parts[0]!);
	if (!equationsFor(s, cut).some((e) => judge(forces, e, target).ok))
		return no(`This cuts ${cut.length} members, and no single equation gives ${target} from it. A part has three equations, so look for a cut through three members or fewer that includes ${target}.`);
	return { ok: true, note: `The cut goes through ${and(cut)}. Three equations are enough.`.replace("Three equations are", cut.length === 3 ? "Three unknowns, three equations: that is" : "That is") };
}

function cutForces(s: TrussSpec, cut: string[], nodes: string[], sol?: Solution, found: string[] = []): Force[] {
	return cut.map((id) => {
		const m = member(s, id);
		const [near, far] = nodes.includes(m.from) ? [m.from, m.to] : [m.to, m.from];
		const p = s.nodes[near]!;
		const q = s.nodes[far]!;
		const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
		return { id, name: `F_${id}`, kind: "cut", at: p, node: near, dir: [(q[0] - p[0]) / L, (q[1] - p[1]) / L], ...(sol && found.includes(id) ? { size: sol.values[`F_${id}`]! } : {}) };
	});
}

function outsideForces(s: TrussSpec, sol: Solution): Force[] {
	const out: Force[] = [];
	const add = (id: string, name: string, kind: Force["kind"], node: string, v: number, k: 0 | 1) => {
		if (Math.abs(v) < 1e-9) return;
		out.push({ id, name, kind, node, at: s.nodes[node]!, dir: k === 0 ? [Math.sign(v), 0] : [0, Math.sign(v)], size: Math.abs(v) });
	};
	for (const [node, t] of Object.entries(s.supports)) {
		if (t === "pin") add(`${node}x`, `${node}x`, "reaction", node, sol.values[`${node}x`] ?? 0, 0);
		add(`${node}y`, `${node}y`, "reaction", node, sol.values[`${node}y`] ?? 0, 1);
	}
	s.loads.forEach((l, i) => {
		const name = l.label ?? `Load at ${l.node}`;
		const both = l.Fx !== 0 && l.Fy !== 0;
		add(`load${i}x`, both ? `${name}, sideways` : name, "load", l.node, l.Fx, 0);
		add(`load${i}y`, both ? `${name}, up or down` : name, "load", l.node, l.Fy, 1);
	});
	return out;
}

/** Everything on the kept part. `found`: cut members whose force the student already has. */
export function bodyForces(s: TrussSpec, sol: Solution, cut: string[], side: Side, found: string[] = []): Force[] {
	return [...outsideForces(s, sol).filter((f) => side.nodes.includes(f.node)), ...cutForces(s, cut, side.nodes, sol, found)];
}

export type Choice = Force & { on: boolean; why: string };

/** The forces to choose from: the right ones, those on the other part, and a member that was not cut. */
export function forceChoices(s: TrussSpec, sol: Solution, cut: string[], side: Side): Choice[] {
	const other = outsideForces(s, sol).filter((f) => !side.nodes.includes(f.node));
	const whole = s.members.find((m) => !cut.includes(m.id) && side.nodes.includes(m.from) && side.nodes.includes(m.to));
	const inside: Choice[] = whole
		? [{ id: whole.id, name: `F_${whole.id}`, kind: "cut", node: whole.from, at: s.nodes[whole.from]!, dir: [0, 0], on: false, why: `${whole.id} was not cut. Its force is inside this part and cancels out.` }]
		: [];
	const all = [
		...bodyForces(s, sol, cut, side).map((f) => ({ ...f, on: true, why: f.kind === "cut" ? `${f.id} was cut, so its force now acts on this part.` : `${f.name} acts at ${f.node}, which is on this part.` })),
		...other.map((f) => ({ ...f, on: false, why: `${f.name} acts at ${f.node}, which is on the part you took away.` })),
		...inside,
	];
	// fixed order that does not give the split away: supports, loads, members, each by name
	const rank = { reaction: 0, load: 1, cut: 2 };
	return all.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.name < b.name ? -1 : 1));
}

export function checkForces(all: Choice[], chosen: string[]): Check {
	const extra = all.find((f) => !f.on && chosen.includes(f.id));
	if (extra) return { ok: false, note: extra.why };
	const missing = all.filter((f) => f.on && !chosen.includes(f.id));
	if (missing.length) {
		const kind = missing[0]!.kind;
		const what = kind === "reaction" ? "a support force" : kind === "load" ? "a load" : "the force in a member you cut";
		return { ok: false, note: `Something is missing: ${what}. Go round this part and look at every joint.` };
	}
	return { ok: true, note: "That is every force on this part." };
}

/** Moments about each joint and each point where two cut members meet, then the force sums. */
export function equationsFor(s: TrussSpec, cut: string[]): Equation[] {
	const span = spanOf(s);
	const out: Equation[] = Object.entries(s.nodes).map(([id, p]) => ({ id: `M:${id}`, name: `Moments about ${id}`, kind: "M", point: p, pointName: id }));
	const free = ["O", "P", "Q", "O1", "P1", "Q1"].filter((n) => !s.nodes[n]);
	const lines = cut.map((id) => {
		const m = member(s, id);
		const p = s.nodes[m.from]!;
		const q = s.nodes[m.to]!;
		const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
		return { p, d: [(q[0] - p[0]) / L, (q[1] - p[1]) / L] as Pt };
	});
	const slanted: Pt[] = [];
	for (let i = 0; i < lines.length; i++)
		for (let j = i + 1; j < lines.length; j++) {
			const a = lines[i]!;
			const b = lines[j]!;
			const det = a.d[0] * b.d[1] - a.d[1] * b.d[0];
			if (Math.abs(det) < EPS) {
				if (Math.abs(a.d[0]) > EPS && Math.abs(a.d[1]) > EPS && !slanted.length) slanted.push([-a.d[1], a.d[0]]);
				continue;
			}
			const t = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / det;
			const pt: Pt = [a.p[0] + t * a.d[0], a.p[1] + t * a.d[1]];
			const known = out.some((e) => e.point && Math.hypot(e.point[0] - pt[0], e.point[1] - pt[1]) < 1e-5 * span);
			const near = Object.values(s.nodes).some((n) => Math.hypot(n[0] - pt[0], n[1] - pt[1]) < 2 * span);
			if (known || !near || !free.length) continue;
			const name = free.shift()!;
			out.push({ id: `M:${name}`, name: `Moments about ${name}`, kind: "M", point: pt, pointName: name });
		}
	out.push({ id: "Fx", name: "Forces sideways", kind: "F", along: [1, 0] }, { id: "Fy", name: "Forces up and down", kind: "F", along: [0, 1] });
	if (slanted[0]) out.push({ id: "Fn", name: "Forces across the parallel members", kind: "F", along: slanted[0] });
	return out;
}

const signed = (f: Force, e: Equation) =>
	e.kind === "M" ? (f.at[0] - e.point![0]) * f.dir[1] - (f.at[1] - e.point![1]) * f.dir[0] : f.dir[0] * e.along![0] + f.dir[1] * e.along![1];

export function termsOf(forces: Force[], e: Equation): Term[] {
	const reach = Math.max(1, ...forces.map((f) => (e.point ? Math.hypot(f.at[0] - e.point[0], f.at[1] - e.point[1]) : 1)));
	return forces.map((force) => {
		const v = signed(force, e);
		const zero = Math.abs(v) < EPS * reach;
		return { force, sign: zero ? 0 : v > 0 ? 1 : -1, factor: zero ? 0 : Math.abs(v) };
	});
}

/** Does this equation leave the wanted member as its only unknown? */
export function judge(forces: Force[], e: Equation, target: string): Check {
	const live = termsOf(forces, e).filter((t) => t.sign !== 0 && t.force.size === undefined).map((t) => t.force.id);
	const others = live.filter((id) => id !== target);
	const what = e.kind === "M" ? `a moment about ${e.pointName}` : "a part in that direction";
	if (!live.includes(target)) return { ok: false, note: e.kind === "M" ? `${target} passes through ${e.pointName}, so it has no moment there and drops out. You want to keep it.` : `${target} has no part in that direction, so it drops out.` };
	if (others.length) return { ok: false, note: `${and(others)} ${others.length > 1 ? "each have" : "also has"} ${what}, so you would have ${others.length + 1} unknowns. ${e.kind === "M" ? `Pick a point that ${and(others)} ${others.length > 1 ? "pass" : "passes"} through.` : "Try moments about a point instead."}` };
	return { ok: true, note: `Only ${target} is left unknown.` };
}

const read = (text: string) => {
	const m = text.replace(/−/g, "-").replace(/,/g, ".").match(/^\s*([+-]?\d*\.?\d+)(?:\s*\/\s*(\d*\.?\d+))?\s*[A-Za-z%/².]*\s*$/);
	return m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : Number.NaN;
};

export function checkTerm(t: Term, e: Equation, sign: -1 | 0 | 1 | null, factor: string): Check {
	const no = (note: string) => ({ ok: false, note });
	const f = t.force.kind === "cut" ? t.force.id : t.force.name;
	if (sign === null) return no(e.kind === "M" ? `Which way does ${f} turn the part?` : `Which way does ${f} act?`);
	if (t.sign === 0) return sign === 0 ? { ok: true, note: "" } : no(e.kind === "M" ? `${f} passes straight through ${e.pointName}, so it cannot turn the part about it.` : `${f} is at right angles to this direction, so none of it counts.`);
	if (sign === 0) return no(e.kind === "M" ? `${f} does not pass through ${e.pointName}, so it has a moment.` : `Some of ${f} acts in this direction.`);
	if (sign !== t.sign) return no(e.kind === "M" ? `${f} turns the part the other way. Put a finger on ${e.pointName} and push along the arrow.` : `${f} acts the other way.`);
	if (e.kind === "F" && Math.abs(t.factor - 1) < EPS) return { ok: true, note: "" };
	const v = read(factor);
	if (!Number.isFinite(v)) return no(e.kind === "M" ? `Give the distance from ${e.pointName} to the line of ${f}.` : `Give the part of ${f} in this direction, like 0.6 or 3/5.`);
	if (Math.abs(Math.abs(v) - t.factor) > 0.015 * t.factor) return no(e.kind === "M" ? `Check the distance for ${f}. Measure from ${e.pointName} at right angles to the line of the force.` : `Check the part of ${f}: use the side of the triangle in this direction over the member's length.`);
	return { ok: true, note: "" };
}

export function checkAnswer(solved: number, size: string, state: "T" | "C" | "0" | null): Check {
	const no = (note: string) => ({ ok: false, note });
	const v = read(size);
	const zero = Math.abs(solved) < 1e-9;
	if (!Number.isFinite(v)) return no("Work out the force and type its size.");
	const right = zero ? Math.abs(v) < 1e-6 : Math.abs(Math.abs(v) - Math.abs(solved)) <= Math.max(0.015 * Math.abs(solved), 0.0051);
	if (!right) return no("That size does not balance the equation. Put your number back in: the two sides should cancel.");
	const want = zero ? "0" : solved > 0 ? "T" : "C";
	if (state === null) return no("The size is right. Is it tension, compression or no force?");
	if (state !== want) return no(zero ? "The size is right, and a force of 0 is neither tension nor compression." : `The size is right. You drew the force pulling, and it came out ${solved > 0 ? "positive, so it does pull" : "negative, so it really pushes"}.`);
	return { ok: true, note: "" };
}

/** The whole equation for one member, as text lines. */
export function workingLines(forces: Force[], e: Equation, target: string, s: TrussSpec): string[] {
	const terms = termsOf(forces, e).filter((t) => t.sign !== 0);
	const t = terms.find((x) => x.force.id === target)!;
	const one = (x: Term) => (Math.abs(x.factor - 1) < EPS && e.kind === "F" ? "" : ` × ${num(x.factor)}`);
	const known = terms.filter((x) => x !== t);
	const sumOf = known.reduce((a, x) => a + x.sign * x.factor * x.force.size!, 0);
	const answer = -sumOf / (t.sign * t.factor);
	const eq = terms.map((x, i) => `${x.sign < 0 ? (i ? "− " : "−") : i ? "+ " : ""}${x.force.size === undefined ? `F_${x.force.id}` : x.force.size < 0 ? `(${num(x.force.size)})` : num(x.force.size)}${one(x)}`).join(" ");
	const zero = Math.abs(answer) < 1e-9;
	return [
		`${e.name}${e.kind === "M" ? ", anticlockwise positive" : e.id === "Fx" ? ", right positive" : e.id === "Fy" ? ", up positive" : ""}:`,
		`${eq} = 0`,
		`F_${target} = ${zero ? "0" : `${num(answer)} ${s.forceUnit}, ${answer > 0 ? "tension" : "compression"}`}`,
	];
}
