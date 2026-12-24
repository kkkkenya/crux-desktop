import type { KindDef } from "./registry.ts";
import { Scene, rad, sig, tipLabel } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { list, num, optNum, scaleLen, str } from "./util.ts";
import type { Raw } from "./util.ts";

export interface JointSpec {
	kind: "joint";
	unit: string;
	/** forces applied to the joint, angle in degrees from +x counter-clockwise */
	loads: { label: string; value: number; angle: number }[];
	/** members leaving the joint; `force` (tension positive) marks one already known */
	members: { label: string; angle: number; force?: number }[];
}

export function parseJoint(raw: Raw): JointSpec {
	const loads = list(raw, "loads", 6).map((l, i) => ({ label: str(l, "label", `P${i + 1}`), value: num(l, "value", { min: 0 }), angle: num(l, "angle") }));
	const members = list(raw, "members", 5).map((m, i) => ({ label: str(m, "label", `M${i + 1}`), angle: num(m, "angle"), force: optNum(m, "force") }));
	if (members.length < 2) throw new SpecError(`a joint needs at least 2 members.`);
	const names = new Set<string>();
	for (const m of [...members, ...loads]) {
		if (names.has(m.label)) throw new SpecError(`two things are labelled "${m.label}".`);
		names.add(m.label);
	}
	const unknown = members.filter((m) => m.force === undefined).length;
	if (unknown !== 2) throw new SpecError(`method of joints needs exactly 2 unknown members; this joint has ${unknown}. Give a known member "force", or remove a member.`);
	return { kind: "joint", unit: str(raw, "force_unit", "kN"), loads, members };
}

export function solveJoint(s: JointSpec): Solution {
	// Sum of forces on the joint = 0. A member in tension pulls the joint toward the member's far end.
	let sx = 0;
	let sy = 0;
	for (const l of s.loads) {
		sx += l.value * Math.cos(rad(l.angle));
		sy += l.value * Math.sin(rad(l.angle));
	}
	const unknown = s.members.filter((m) => m.force === undefined);
	for (const m of s.members) {
		if (m.force === undefined) continue;
		sx += m.force * Math.cos(rad(m.angle));
		sy += m.force * Math.sin(rad(m.angle));
	}
	const [m1, m2] = unknown as [JointSpec["members"][number], JointSpec["members"][number]];
	const a1 = rad(m1.angle);
	const a2 = rad(m2.angle);
	const det = Math.cos(a1) * Math.sin(a2) - Math.cos(a2) * Math.sin(a1);
	if (Math.abs(det) < 1e-9) throw new SpecError(`the two unknown members (${m1.label}, ${m2.label}) lie along one line, so the joint cannot be solved from its two equations.`);
	const F1 = (-sx * Math.sin(a2) + sy * Math.cos(a2)) / det;
	const F2 = (-Math.cos(a1) * sy + Math.sin(a1) * sx) / det;
	const values: Record<string, number> = { [m1.label]: F1, [m2.label]: F2 };
	for (const m of s.members) if (m.force !== undefined) values[m.label] = m.force;
	const scale = Math.max(1e-12, ...Object.values(values).map(Math.abs), ...s.loads.map((l) => l.value));
	const nature = (f: number) => (Math.abs(f) < 1e-9 * scale ? "zero-force member" : f > 0 ? "tension" : "compression");
	const lines = s.members.map((m) => `${m.label} = ${sig(Math.abs(values[m.label] as number))} ${s.unit} (${nature(values[m.label] as number)})`);
	return { values, lines: [lines.join(", ")], warnings: [] };
}

export function drawJoint(s: JointSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const all = [...s.members.map((m) => Math.abs(sol.values[m.label] as number)), ...s.loads.map((l) => l.value)];
	const maxMag = Math.max(...all, 1e-12);
	for (const m of s.members) {
		const d: [number, number] = [Math.cos(rad(m.angle)), -Math.sin(rad(m.angle))];
		sc.line(0, 0, d[0] * 150, d[1] * 150, "ghost");
		const f = sol.values[m.label] as number;
		const len = scaleLen(f, maxMag, 50, 110);
		const ex = d[0] * len;
		const ey = d[1] * len;
		sc.arrow(0, 0, ex, ey, "reaction");
		const nature = Math.abs(f) < 1e-9 * maxMag ? "zero" : f > 0 ? "T" : "C";
		tipLabel(sc, ex, ey, d[0], d[1], `${m.label} = ${sig(f)} ${s.unit} (${nature})`, { accent: true });
	}
	for (const l of s.loads) {
		const d: [number, number] = [Math.cos(rad(l.angle)), -Math.sin(rad(l.angle))];
		const len = scaleLen(l.value, maxMag, 50, 110);
		sc.arrow(0, 0, d[0] * len, d[1] * len, "force");
		tipLabel(sc, d[0] * len, d[1] * len, d[0], d[1], `${l.label} = ${sig(l.value)} ${s.unit}`);
	}
	sc.circle(0, 0, 6, "body");
	sc.dot(0, 0, 2.5);
	// axes
	sc.arrow(-150, 120, -100, 120, "axis");
	sc.text(-92, 120, "x", { anchor: "start" });
	sc.arrow(-150, 120, -150, 70, "axis");
	sc.text(-150, 60, "y");
	return sc.finish(theme, id);
}

export function jointControls(s: JointSpec): Control[] {
	const out: Control[] = [];
	const m = s.members[0];
	// With the first member known, the two unknown ones cannot be lined up by turning it.
	const other = m && m.force === undefined ? s.members.find((x) => x !== m && x.force === undefined) : undefined;
	const blocked: number[] = [];
	if (other) for (let a = -720; a <= 720; a += 180) if (Math.abs(other.angle + a) <= 180) blocked.push(other.angle + a);
	const ends = blocked.includes(180) ? 179 : 180;
	if (m) out.push({ key: "angle0", label: `Angle of ${m.label}`, min: -ends, max: ends, step: 1, value: Math.round(m.angle), unit: "°", blocked });
	return out;
}

export function applyJoint(s: JointSpec, key: string, v: number): JointSpec {
	if (key === "scale") return { ...s, loads: s.loads.map((l) => ({ ...l, value: l.value * v })) };
	if (key === "angle0") return { ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, angle: v } : m)) };
	return s;
}

export const jointDef: KindDef<JointSpec> = {
	kind: "joint",
	parse: parseJoint,
	solve: solveJoint,
	draw: drawJoint,
	controls: jointControls,
	apply: applyJoint,
	summary: "joint: truss pin joint solved by method of joints for member forces",
	valueNames: ["*"],
	topics: ["trusses", "method of joints", "pin joint", "tension and compression"],
};
