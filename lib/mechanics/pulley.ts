import type { KindDef } from "./registry.ts";
import { Scene, rad, sig, tipLabel } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { G, isObj, makeStress, num, oneOf, optNum, parseMaterial, scaleLen } from "./util.ts";
import type { Material, Raw } from "./util.ts";

export interface PulleySpec {
	kind: "pulley";
	case: "atwood" | "table" | "two-cable";
	/** kg; atwood: left mass, table: the block on the table */
	m1: number;
	/** kg; atwood: right mass, table: the hanging mass */
	m2: number;
	/** two-cable: the hung mass */
	mass: number;
	mu_s?: number;
	mu_k?: number;
	/** two-cable angles of the cables from the horizontal, degrees */
	alpha: number;
	beta: number;
	/** cable cross-section in mm2 */
	area?: number;
	material?: Material;
	g: number;
}

export function parsePulley(raw: Raw): PulleySpec {
	const kase = oneOf(raw, "case", ["atwood", "table", "two-cable"] as const);
	const g = num(raw, "g", { min: 0, open: true, def: G });
	let area: number | undefined;
	if (raw.cable !== undefined && raw.cable !== null) {
		if (!isObj(raw.cable)) throw new SpecError(`"cable" must be an object like {"d":4} (mm) or {"area":12.6} (mm2).`);
		const d = optNum(raw.cable, "d", { min: 0, open: true });
		const a = optNum(raw.cable, "area", { min: 0, open: true });
		if (a !== undefined) area = a;
		else if (d !== undefined) area = (Math.PI * d * d) / 4;
		else throw new SpecError(`"cable" needs "d" (mm) or "area" (mm2).`);
	}
	const material = parseMaterial(raw.material);
	const mu = optNum(raw, "mu", { min: 0 });
	const base = { kind: "pulley" as const, case: kase, area, material, g, m1: 0, m2: 0, mass: 0, alpha: 45, beta: 45, mu_s: optNum(raw, "mu_s", { min: 0 }) ?? mu, mu_k: optNum(raw, "mu_k", { min: 0 }) };
	if (kase === "two-cable") {
		const mass = num(raw, "mass", { min: 0, open: true });
		const alpha = num(raw, "alpha", { min: 0, max: 90, open: true });
		const beta = num(raw, "beta", { min: 0, max: 90, open: true });
		return { ...base, mass, alpha, beta };
	}
	return { ...base, m1: num(raw, "m1", { min: 0, open: true }), m2: num(raw, "m2", { min: 0, open: true }) };
}

export function solvePulley(s: PulleySpec): Solution {
	const g = s.g;
	const values: Record<string, number> = {};
	const lines: string[] = [];
	let Tmax = 0;
	if (s.case === "atwood") {
		const a = ((s.m2 - s.m1) * g) / (s.m1 + s.m2);
		const T = (2 * s.m1 * s.m2 * g) / (s.m1 + s.m2);
		Object.assign(values, { T, a: Math.abs(a), a_signed: a });
		lines.push(`T = 2m₁m₂g/(m₁+m₂) = ${sig(T)} N, a = ${sig(Math.abs(a))} m/s2 (${a >= 0 ? "m₂" : "m₁"} goes down)`);
		Tmax = T;
	} else if (s.case === "table") {
		const mus = s.mu_s ?? s.mu_k;
		const muk = s.mu_k ?? s.mu_s;
		const drive = s.m2 * g;
		let a: number;
		let f = 0;
		if (mus === undefined || muk === undefined) a = drive / (s.m1 + s.m2);
		else if (drive <= mus * s.m1 * g + 1e-9) {
			a = 0;
			f = drive;
		} else {
			f = muk * s.m1 * g;
			a = (drive - f) / (s.m1 + s.m2);
		}
		const T = s.m2 * (g - a);
		Object.assign(values, { T, a, f, N: s.m1 * g });
		lines.push(a === 0 ? `at rest: T = m₂g = ${sig(T)} N, friction = ${sig(f)} N` : `a = ${sig(a)} m/s2, T = m₂(g − a) = ${sig(T)} N${f ? `, friction = ${sig(f)} N` : ""}`);
		Tmax = T;
	} else {
		const W = s.mass * g;
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const T1 = (W * Math.cos(b)) / Math.sin(a + b);
		const T2 = (W * Math.cos(a)) / Math.sin(a + b);
		Object.assign(values, { W, T1, T2 });
		lines.push(`W = ${sig(W)} N, T₁ = ${sig(T1)} N, T₂ = ${sig(T2)} N`);
		Tmax = Math.max(T1, T2);
	}
	const sol: Solution = { values, lines, warnings: [] };
	if (s.area !== undefined && s.material) {
		const st = makeStress("σ = T/A", Tmax / s.area, s.material);
		sol.stress = st;
		values.sigma = st.working;
		values.fos = st.fos;
		lines.push(`cable stress = T/A = ${sig(st.working)} MPa against ${s.material.kind} ${sig(s.material.value)} MPa: FoS = ${sig(st.fos)}`);
		const k = st.fos;
		const ms = s.case === "two-cable" ? `m = ${sig(s.mass * k)} kg` : `m₁ = ${sig(s.m1 * k)} kg, m₂ = ${sig(s.m2 * k)} kg`;
		sol.breaking = `FoS = 1 when every mass is x${sig(k)}: ${ms} (cable tension ${sig(Tmax * k)} N)`;
		values.breakingScale = k;
	} else if (s.area !== undefined || s.material) {
		sol.warnings.push(`give both "cable" and "material" to get the factor of safety.`);
	}
	return sol;
}

function block(sc: Scene, cx: number, top: number, w: number, h: number) {
	sc.rect(cx - w / 2, top, w, h, "body");
	return [cx, top + h / 2] as const;
}

export function drawPulley(s: PulleySpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const v = sol.values;
	const kg = (n: number) => `${sig(n)} kg`;
	if (s.case === "atwood") {
		const T = v.T as number;
		const aS = v.a_signed as number;
		const r = 46;
		sc.circle(0, 0, r, "body");
		sc.dot(0, 0, 3);
		sc.arc(0, 0, 24, aS >= 0 ? 150 : 30, aS >= 0 ? 30 : 150, "curve", true);
		sc.text(0, -r - 18, `a = ${sig(Math.abs(aS))} m/s²`, { accent: true });
		const shift = 34 * (aS / s.g);
		const items = [
			{ cx: -r, m: s.m1, top: 130 - shift, side: -1, name: "m₁" },
			{ cx: r, m: s.m2, top: 130 + shift, side: 1, name: "m₂" },
		];
		const maxMag = Math.max(T, s.m1 * s.g, s.m2 * s.g);
		for (const it of items) {
			sc.line(it.cx, 0, it.cx, it.top, "body");
			const [gx, gy] = block(sc, it.cx, it.top, 84, 50);
			const lt = scaleLen(T, maxMag, 52, 96);
			const lw = scaleLen(it.m * s.g, maxMag, 52, 96);
			sc.arrow(gx, gy, gx, gy - lt, "reaction");
			sc.arrow(gx, gy, gx, gy + lw, "force");
			const anchor = it.side < 0 ? "end" : "start";
			sc.text(gx + it.side * 10, gy - lt, `T = ${sig(T)} N`, { anchor, accent: true });
			sc.text(gx + it.side * 10, gy + lw, `W = ${sig(it.m * s.g)} N`, { anchor });
			sc.text(gx + it.side * 52, gy, `${it.name} = ${kg(it.m)}`, { anchor, small: true });
			sc.dot(gx, gy, 3);
		}
	} else if (s.case === "table") {
		const T = v.T as number;
		const a = v.a as number;
		const f = v.f as number;
		const N = v.N as number;
		const W2 = s.m2 * s.g;
		const maxMag = Math.max(T, f, N, W2);
		sc.line(-300, 0, 0, 0, "ghost");
		sc.circle(24, 2, 24, "body");
		sc.dot(24, 2, 2.5);
		sc.line(-70, -22, 24, -22, "body");
		sc.line(48, 2, 48, 80, "body");
		const [x1, y1] = block(sc, -120, -44, 100, 44);
		const forces: { dx: number; dy: number; mag: number; text: string; cls: "force" | "reaction" }[] = [
			{ dx: 0, dy: -1, mag: N, text: `N = ${sig(N)} N`, cls: "reaction" },
			{ dx: 0, dy: 1, mag: s.m1 * s.g, text: `W = ${sig(s.m1 * s.g)} N`, cls: "force" },
			{ dx: 1, dy: 0, mag: T, text: `T = ${sig(T)} N`, cls: "reaction" },
		];
		if (f > 1e-9) forces.push({ dx: -1, dy: 0, mag: f, text: `f = ${sig(f)} N`, cls: "reaction" });
		for (const fc of forces) {
			const len = scaleLen(fc.mag, maxMag, 46, 90);
			const ex = x1 + fc.dx * len;
			const ey = y1 + fc.dy * len;
			sc.arrow(x1, y1, ex, ey, fc.cls);
			if (fc.dx === 1) sc.text(-25, -62, fc.text, { accent: true });
			else tipLabel(sc, ex, ey, fc.dx, fc.dy, fc.text, { accent: fc.cls === "reaction" });
		}
		sc.dot(x1, y1, 3);
		sc.text(-176, -56, `m₁ = ${kg(s.m1)}`, { anchor: "end", small: true });
		const [x2, y2] = block(sc, 48, 80, 70, 50);
		const lt = scaleLen(T, maxMag, 52, 90);
		const lw = scaleLen(W2, maxMag, 52, 90);
		sc.arrow(x2, y2, x2, y2 - lt, "reaction");
		sc.arrow(x2, y2, x2, y2 + lw, "force");
		sc.text(x2 + 10, y2 - lt - 2, `T = ${sig(T)} N`, { anchor: "start", accent: true });
		sc.text(x2 + 10, y2 + lw, `W = ${sig(W2)} N`, { anchor: "start" });
		sc.text(x2 + 46, y2, `m₂ = ${kg(s.m2)}`, { anchor: "start", small: true });
		sc.dot(x2, y2, 3);
		if (a > 1e-9) sc.text(-60, 40, `a = ${sig(a)} m/s²`, { accent: true });
	} else {
		const W = v.W as number;
		const T1 = v.T1 as number;
		const T2 = v.T2 as number;
		const a = rad(s.alpha);
		const b = rad(s.beta);
		const Lc = 150;
		const A: [number, number] = [-Lc * Math.cos(a), -Lc * Math.sin(a)];
		const B: [number, number] = [Lc * Math.cos(b), -Lc * Math.sin(b)];
		sc.line(0, 0, A[0], A[1], "ghost");
		sc.line(0, 0, B[0], B[1], "ghost");
		sc.line(-100, 0, 100, 0, "ghost");
		const maxMag = Math.max(W, T1, T2);
		const l1 = scaleLen(T1, maxMag, 60, 120);
		const l2 = scaleLen(T2, maxMag, 60, 120);
		const lw = scaleLen(W, maxMag, 60, 120);
		sc.arrow(0, 0, -l1 * Math.cos(a), -l1 * Math.sin(a), "reaction");
		sc.arrow(0, 0, l2 * Math.cos(b), -l2 * Math.sin(b), "reaction");
		sc.arrow(0, 0, 0, lw, "force");
		tipLabel(sc, -l1 * Math.cos(a), -l1 * Math.sin(a), -Math.cos(a), -Math.sin(a), `T₁ = ${sig(T1)} N`, { accent: true });
		tipLabel(sc, l2 * Math.cos(b), -l2 * Math.sin(b), Math.cos(b), -Math.sin(b), `T₂ = ${sig(T2)} N`, { accent: true });
		tipLabel(sc, 0, lw, 0, 1, `W = mg = ${sig(W)} N`);
		sc.dot(0, 0, 4);
		const ra = 44;
		sc.arc(0, 0, ra, 180 - s.alpha, 180, "curve");
		sc.arc(0, 0, ra + 8, 0, s.beta, "curve");
		const am = rad(180 - s.alpha / 2);
		const bm = rad(s.beta / 2);
		sc.text((ra + 26) * Math.cos(am), -(ra + 26) * Math.sin(am) + 4, `${sig(s.alpha)}°`, { small: true });
		sc.text((ra + 34) * Math.cos(bm), -(ra + 34) * Math.sin(bm) + 4, `${sig(s.beta)}°`, { small: true });
		sc.dot(A[0], A[1], 4);
		sc.dot(B[0], B[1], 4);
	}
	return sc.finish(theme, id);
}

const around = (v: number) => ({ min: Number((v * 0.2).toPrecision(2)), max: Number((v * 3).toPrecision(2)), step: Number((v / 50).toPrecision(1)) });

export function pulleyControls(s: PulleySpec): Control[] {
	if (s.case === "two-cable") {
		return [
			{ key: "alpha", label: "Left angle α", min: 5, max: 85, step: 1, value: Math.round(s.alpha), unit: "°" },
			{ key: "beta", label: "Right angle β", min: 5, max: 85, step: 1, value: Math.round(s.beta), unit: "°" },
			{ key: "mass", label: "Mass", ...around(s.mass), value: s.mass, unit: "kg" },
		];
	}
	const out: Control[] = [
		{ key: "m1", label: "m₁", ...around(s.m1), value: s.m1, unit: "kg" },
		{ key: "m2", label: "m₂", ...around(s.m2), value: s.m2, unit: "kg" },
	];
	if (s.case === "table" && (s.mu_s ?? s.mu_k) !== undefined) out.push({ key: "mu", label: "μ", min: 0, max: 1.2, step: 0.01, value: (s.mu_s ?? s.mu_k) as number, unit: "" });
	return out;
}

export function applyPulley(s: PulleySpec, key: string, v: number): PulleySpec {
	if (key === "m1" || key === "m2" || key === "mass") return { ...s, [key]: Math.max(1e-6, v) };
	if (key === "alpha" || key === "beta") return { ...s, [key]: Math.min(89, Math.max(1, v)) };
	if (key === "mu") return { ...s, mu_s: v, mu_k: s.mu_k !== undefined ? Math.min(s.mu_k, v) : undefined };
	return s;
}

export const pulleyDef: KindDef<PulleySpec> = {
	kind: "pulley",
	parse: parsePulley,
	solve: solvePulley,
	draw: drawPulley,
	controls: pulleyControls,
	apply: applyPulley,
	summary: "pulley: Atwood machine, table block-and-pulley, and two-cable tension",
	valueNames: ["T", "a", "a_signed", "f", "N", "W", "T1", "T2", "sigma", "fos", "breakingScale"],
	topics: ["pulley", "Atwood machine", "tension", "connected masses", "cables"],
};
