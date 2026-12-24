/** A question's `figure` is either a complete <svg> or an fbd spec (the JSON of an ```fbd block). The question cards
 * (desktop and web) call this to get the drawn SVG. Pure: no DOM, no raster. */
import { LIGHT_THEME, runFbd } from "./index.ts";
import { sig } from "./scene.ts";
import { isObj } from "./util.ts";
import type { Raw } from "./util.ts";

const NUM = "[−-]?\\d+(?:\\.\\d+)?(?:e-?\\d+)?";
const UNIT = "(?:\\s?(?:%|°|[A-Za-zΩµμ·²³⁴⁻¹/]+))?";
/** "N = 42.5 N", "2: 4 V", "peak 5.1 m": a name, then its value. */
const NAMED = new RegExp(`([^\\s=,;(|]+)(\\s?=\\s?|:\\s|(?<=peak|min|max|pf)\\s)(${NUM})((?:[+−-]j\\d+(?:\\.\\d+)?)?${UNIT})(?![\\d.])`, "g");
/** A whole label that is one value with a unit: "4.71 m/s", "7.07 kN (T)", "8.66 A ∠0°". */
const BARE = new RegExp(`^(${NUM})\\s?(?!mm$|cm$|m$|s$|ms$|km$|k$|M$)[A-Za-zΩµμ%][^=]*$`);
/** "N(85.2,−15.6)". */
const POINT = new RegExp(`^(\\S*)\\((${NUM}),\\s?(${NUM})\\)$`);
/** A point on a curve with its height: "P (3.96)". */
const HEIGHT = new RegExp(`^(\\S+)\\s\\((${NUM})\\)$`);
const PLAIN: Record<string, string> = { "ᵧ": "y", "ₓ": "x", "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", _: "", "|": "" };
/** Names that are always worked out: a normal force, friction, an acceleration, a reaction, a rope tension. */
const RESULT = /^(N|F|R|a|T\d|[A-Z][xy]|M[A-Z])$/;
const plain = (name: string) => [...name].map((c) => PLAIN[c] ?? c).join("");
const same = (n: string | number) => sig(Math.abs(Number(String(n).replace("−", "-"))));

/** The same spec, with whole diagrams that hold the answer switched off (unless the tutor set them). */
export function questionSpec(raw: Raw): Raw {
	if (raw.kind === "truss") return { ...raw, practice: raw.practice ?? true };
	if (raw.kind === "beam" || raw.kind === "frame") return { ...raw, diagrams: raw.diagrams ?? false };
	return raw;
}

/** A result the figure holds back. `value` is what the figure would show, so it is rounded to 3 figures. */
export interface Unknown {
	name: string;
	value: number;
	unit: string;
}

/** Take solved values off a drawn figure. A value stays when the question gives that number, under a name that is not a result. */
export function hideSolved(svg: string, raw: Raw, values: Record<string, number>, hidden?: Unknown[]): string {
	const given = new Set<string>();
	const names = new Set<string>();
	const walk = (v: unknown) => {
		if (typeof v === "number") given.add(same(v));
		else if (typeof v === "string") {
			names.add(plain(v));
			for (const m of v.matchAll(new RegExp(NUM, "g"))) given.add(same(m[0]));
		} else if (Array.isArray(v)) v.forEach(walk);
		else if (isObj(v))
			for (const [k, x] of Object.entries(v)) {
				names.add(plain(k));
				walk(x);
			}
	};
	walk(raw);
	// a result can equal a given number by chance ("Ay = 10 kN" under a 10 kN load), so these names are never "given"
	const results = new Set(Object.keys(values).map(plain).filter((k) => RESULT.test(k) && !names.has(k)));
	if (raw.kind === "joint" && Array.isArray(raw.members)) for (const m of raw.members) if (isObj(m) && typeof m.label === "string" && m.value === undefined) results.add(plain(m.label));
	const ok = (n: string) => Number(n.replace("−", "-")) === 0 ? given.has("0") : given.has(same(n));
	return svg.replace(/(<text[^>]*>)([^<]*)(<\/text>)/g, (_all, open: string, label: string, close: string) => {
		const point = label.match(POINT);
		if (point) return `${open}${ok(point[2]!) && ok(point[3]!) ? label : point[1]}${close}`;
		const height = label.match(HEIGHT);
		if (height) return `${open}${ok(height[2]!) ? label : height[1]}${close}`;
		const bare = label.match(BARE);
		if (bare) return `${open}${ok(bare[1]!) ? label : ""}${close}`;
		const found: Unknown[] = [];
		const text = label.replace(NAMED, (whole: string, name: string, eq: string, n: string, unit: string, at: number) => {
			if (ok(n) && !results.has(plain(name))) return whole;
			if (!eq.includes("=")) return name;
			// "W = mg = 49.1 N" is asked for as "W = mg"
			const full = label.slice(0, at + name.length).split(/[,;·|]\s|:\s|\(/).at(-1)!.trim();
			if (hidden) found.push({ name: full, value: Number(n.replace("−", "-")), unit: unit.trim() });
			return `${name} = ?`;
		});
		// "vA = 4.71, vB = 3.93 m/s": the unit at the end is for all of them
		for (const u of found) hidden?.push({ ...u, unit: u.unit || (found.at(-1)?.unit ?? "") });
		return `${open}${text}${close}`;
	});
}

/** `solved`: the question is answered, so the figure can show everything. The tutor can force that with "answers": true. */
export function questionFigureSvg(figure: string | undefined | null, solved = false): string | null {
	if (typeof figure !== "string") return null;
	const text = figure.trim();
	if (text.startsWith("<")) return /^<svg[\s>]/i.test(text) || text.includes("<svg") ? figure : null;
	if (!text.startsWith("{")) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isObj(raw)) return null;
	const open = solved || raw.answers === true;
	const spec = open ? { ...raw, practice: false } : questionSpec(raw);
	const result = runFbd(JSON.stringify(spec), LIGHT_THEME);
	if (!result.ok) return null;
	return open ? result.figure.svg : hideSolved(result.figure.svg, spec, result.solution.values);
}

/** The text of a question or problem: every fbd block in it becomes a practice figure, unless the tutor chose. */
export function askedText(text: string): string {
	if (typeof text !== "string") return text; // a tutor can send a number, or nothing: the page deals with it
	return text.replace(/(^|\n)([ \t]*```fbd[^\n]*\n)([\s\S]*?)(\n[ \t]*```)/g, (all, start: string, head: string, body: string, end: string) => {
		try {
			const raw: unknown = JSON.parse(body);
			if (!isObj(raw) || raw.practice !== undefined || raw.answers === true) return all;
			return `${start}${head}${JSON.stringify({ ...raw, practice: true })}${end}`;
		} catch {
			return all;
		}
	});
}

/** What the student has to find on a practice figure, in the order it is drawn, each once. */
export function unknownsOf(text: string): Unknown[] {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return [];
	}
	if (!isObj(raw)) return [];
	const spec = questionSpec(raw);
	const r = runFbd(JSON.stringify(spec), LIGHT_THEME);
	if (!r.ok) return [];
	const all: Unknown[] = [];
	hideSolved(r.figure.svg, spec, r.solution.values, all);
	const twice = (u: Unknown) => all.some((x) => plain(x.name) === plain(u.name) && x.value !== u.value);
	return all.filter((u, i) => u.name && !/^\d/.test(u.name) && !/j\d/.test(u.unit) && !(u.value === 0 && u.unit === "°") && !twice(u) && all.findIndex((x) => plain(x.name) === plain(u.name)) === i).slice(0, 8);
}

/** The student's number against the solver's, saying what kind of slip it is and never the answer. */
export function checkValue(u: Unknown, text: string): { ok: boolean; note: string } {
	const m = text.replace(/−/g, "-").replace(",", ".").match(/^\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/i);
	if (!m) return { ok: false, note: "Type a number." };
	const v = Number(m[1]);
	const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.012 * Math.abs(b), 1e-9);
	if (near(v, u.value)) return { ok: true, note: "" };
	if (u.value !== 0 && near(-v, u.value)) return { ok: false, note: "The size is right. Check the direction." };
	if (u.value !== 0 && v !== 0 && [1, 2, 3, 6].some((k) => near(Math.abs(v) * 10 ** k, Math.abs(u.value)) || near(Math.abs(v) / 10 ** k, Math.abs(u.value)))) return { ok: false, note: "The digits are right, but it is out by a power of ten. Check the units." };
	return { ok: false, note: "Not this one yet." };
}
