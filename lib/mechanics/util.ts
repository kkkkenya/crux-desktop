import { SpecError } from "./types.ts";
import type { Stress } from "./types.ts";

export type Raw = Record<string, unknown>;

export const G = 9.81;

export function isObj(v: unknown): v is Raw {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

interface NumOpts {
	min?: number;
	max?: number;
	/** min/max are exclusive */
	open?: boolean;
	def?: number;
}

/** A finite number from a spec field; strings like "30" are accepted, "30 deg" is not. */
export function num(raw: Raw, key: string, o: NumOpts = {}): number {
	let v = raw[key];
	if (v === undefined || v === null) {
		if (o.def !== undefined) return o.def;
		throw new SpecError(`"${key}" is missing (a number is needed).`);
	}
	if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) v = Number(v);
	if (typeof v !== "number" || !Number.isFinite(v)) throw new SpecError(`"${key}" must be a number, got ${JSON.stringify(v)}.`);
	if (o.min !== undefined && (o.open ? v <= o.min : v < o.min)) throw new SpecError(`"${key}" must be ${o.open ? "greater than" : "at least"} ${o.min}, got ${v}.`);
	if (o.max !== undefined && (o.open ? v >= o.max : v > o.max)) throw new SpecError(`"${key}" must be ${o.open ? "less than" : "at most"} ${o.max}, got ${v}.`);
	return v;
}

export function optNum(raw: Raw, key: string, o: NumOpts = {}): number | undefined {
	return raw[key] === undefined || raw[key] === null ? undefined : num(raw, key, o);
}

export function str(raw: Raw, key: string, def?: string): string {
	const v = raw[key];
	if (v === undefined || v === null) {
		if (def !== undefined) return def;
		throw new SpecError(`"${key}" is missing.`);
	}
	if (typeof v !== "string") throw new SpecError(`"${key}" must be text.`);
	return v;
}

export function list(raw: Raw, key: string, max = 12): Raw[] {
	const v = raw[key];
	if (v === undefined || v === null) return [];
	if (!Array.isArray(v)) throw new SpecError(`"${key}" must be a list.`);
	if (v.length > max) throw new SpecError(`"${key}" has ${v.length} entries; at most ${max} are drawn.`);
	return v.map((e, i) => {
		if (!isObj(e)) throw new SpecError(`"${key}"[${i}] must be an object.`);
		return e;
	});
}

export function oneOf<T extends string>(raw: Raw, key: string, options: readonly T[], def?: T): T {
	const v = raw[key];
	if (v === undefined || v === null) {
		if (def !== undefined) return def;
		throw new SpecError(`"${key}" is missing (one of ${options.join(", ")}).`);
	}
	if (typeof v !== "string" || !(options as readonly string[]).includes(v)) throw new SpecError(`"${key}" must be one of ${options.join(", ")}, got ${JSON.stringify(v)}.`);
	return v as T;
}

export interface Material {
	value: number;
	kind: "yield" | "ultimate";
}

/** Material strength in MPa: yield wins when both are given. */
export function parseMaterial(raw: unknown): Material | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (!isObj(raw)) throw new SpecError(`"material" must be an object like {"yield":250}.`);
	const y = optNum(raw, "yield", { min: 0, open: true });
	const u = optNum(raw, "ultimate", { min: 0, open: true });
	if (y !== undefined) return { value: y, kind: "yield" };
	if (u !== undefined) return { value: u, kind: "ultimate" };
	throw new SpecError(`"material" needs "yield" or "ultimate" in MPa.`);
}

export function makeStress(name: string, working: number, mat: Material, unit = "MPa"): Stress {
	const w = Math.abs(working);
	const fos = w < 1e-12 ? Infinity : mat.value / w;
	return { name, working: w, strength: mat.value, strengthKind: mat.kind, fos, breakingScale: fos, unit };
}

/** Length unit to millimetres. */
export function toMm(unit: string): number {
	const k: Record<string, number> = { mm: 1, cm: 10, m: 1000 };
	const v = k[unit];
	if (v === undefined) throw new SpecError(`"unit" must be mm, cm or m, got ${JSON.stringify(unit)}.`);
	return v;
}

/** Force unit to newtons. */
export function toN(unit: string): number {
	const k: Record<string, number> = { N: 1, kN: 1000, MN: 1e6 };
	const v = k[unit];
	if (v === undefined) throw new SpecError(`"force_unit" must be N, kN or MN, got ${JSON.stringify(unit)}.`);
	return v;
}

/** A short stable hash of a string, for unique SVG marker ids. */
export function hash(s: string): string {
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
	return (h >>> 0).toString(36);
}

/** Vector length scaled between min and max by magnitude relative to the biggest. */
export function scaleLen(mag: number, maxMag: number, min = 40, max = 120): number {
	if (!(maxMag > 0)) return min;
	return min + (max - min) * Math.min(1, Math.abs(mag) / maxMag);
}

/** Section properties in mm units. */
export interface Section {
	I: number;
	c: number;
	desc: string;
}

export function parseSection(raw: unknown): Section | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (!isObj(raw)) throw new SpecError(`"section" must be an object like {"type":"rect","b":50,"h":100} (mm).`);
	const type = oneOf(raw, "type", ["rect", "circle", "tube", "I"] as const);
	if (type === "rect") {
		const b = num(raw, "b", { min: 0, open: true });
		const h = num(raw, "h", { min: 0, open: true });
		return { I: (b * h ** 3) / 12, c: h / 2, desc: `${b} x ${h} mm rectangle` };
	}
	if (type === "circle") {
		const d = num(raw, "d", { min: 0, open: true });
		return { I: (Math.PI * d ** 4) / 64, c: d / 2, desc: `d = ${d} mm circle` };
	}
	if (type === "tube") {
		const d = num(raw, "d", { min: 0, open: true });
		const di = num(raw, "d_i", { min: 0, max: d, open: true });
		return { I: (Math.PI * (d ** 4 - di ** 4)) / 64, c: d / 2, desc: `d = ${d}, di = ${di} mm tube` };
	}
	const I = num(raw, "I", { min: 0, open: true });
	const c = num(raw, "c", { min: 0, open: true });
	return { I, c, desc: `I = ${I} mm4, c = ${c} mm` };
}
