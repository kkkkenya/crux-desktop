import type { KindDef } from "./registry.ts";
import { niceStep } from "./plot.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { list, makeStress, num, oneOf, optNum, parseMaterial, str, toMm } from "./util.ts";
import type { Material, Raw } from "./util.ts";

export interface ShaftSpec {
	kind: "shaft";
	length: number;
	unit: string;
	/** outer diameter, mm */
	d: number;
	/** inner diameter, mm (hollow) */
	di: number;
	/** applied torques; sign by the right-hand rule along +x */
	torques: { x: number; T: number; label: string }[];
	torqueUnit: "N·m" | "kN·m";
	/** shear modulus, GPa */
	Gpa?: number;
	material?: Material;
	/** The diameter in the question, kept when the slider changes d, so the drawing gets thicker with it. */
	dDrawn?: number;
}

export function parseShaft(raw: Raw): ShaftSpec {
	const length = num(raw, "length", { min: 0, open: true });
	const unit = str(raw, "unit", "m");
	toMm(unit);
	const d = num(raw, "d", { min: 0, open: true });
	const di = num(raw, "d_i", { min: 0, def: 0 });
	if (di >= d) throw new SpecError(`"d_i" must be less than "d".`);
	const torqueUnit = oneOf(raw, "torque_unit", ["N·m", "kN·m"] as const, "N·m");
	const torques = list(raw, "torques", 6).map((t, i) => {
		const x = num(t, "x", { min: 0, max: length });
		if (x <= 0) throw new SpecError(`a torque at x = 0 is at the fixed end; put it at x > 0 (reaction is solved for you).`);
		return { x, T: num(t, "T"), label: str(t, "label", `T${i + 1}`) };
	});
	if (raw.T !== undefined) torques.push({ x: length, T: num(raw, "T"), label: "T" });
	if (!torques.length) throw new SpecError(`give "torques":[{"x":1.5,"T":1200}] or a single "T" at the free end.`);
	return { kind: "shaft", length, unit, d, di, torques: torques.sort((p, q) => p.x - q.x), torqueUnit, Gpa: optNum(raw, "G", { min: 0, open: true }), material: parseMaterial(raw.material) };
}

const toNmm = (s: ShaftSpec) => (s.torqueUnit === "kN·m" ? 1e6 : 1e3);

/** Internal torque in each segment between the torques (fixed end at x = 0), same unit as the torques. */
export function segments(s: ShaftSpec): { x0: number; x1: number; T: number }[] {
	const xs = [0, ...s.torques.map((t) => t.x)];
	const out: { x0: number; x1: number; T: number }[] = [];
	for (let i = 0; i < xs.length - 1; i++) {
		const x0 = xs[i] as number;
		const x1 = xs[i + 1] as number;
		if (x1 - x0 < 1e-12) continue;
		out.push({ x0, x1, T: s.torques.filter((t) => t.x > x0 + 1e-12).reduce((a, t) => a + t.T, 0) });
	}
	return out;
}

export function solveShaft(s: ShaftSpec): Solution {
	const J = (Math.PI * (s.d ** 4 - s.di ** 4)) / 32; // mm4
	const segs = segments(s);
	const Tmax = segs.reduce((m, g) => Math.max(m, Math.abs(g.T)), 0); // in torque_unit
	const TR = -s.torques.reduce((a, t) => a + t.T, 0);
	const tau = (Tmax * toNmm(s) * (s.d / 2)) / J;
	const values: Record<string, number> = { J, tau, Tmax, T_R: TR };
	const lines = [`J = ${sig(J)} mm⁴, τmax = Tr/J = ${sig(tau)} MPa (max torque ${sig(Tmax)} ${s.torqueUnit})`];
	const sol: Solution = { values, lines, warnings: [] };
	if (s.Gpa !== undefined) {
		const mm = toMm(s.unit);
		const phi = segs.reduce((a, g) => a + (g.T * toNmm(s) * (g.x1 - g.x0) * mm) / (s.Gpa! * 1000 * J), 0);
		values.phi = phi;
		values.phi_deg = (phi * 180) / Math.PI;
		lines.push(`angle of twist θ = ΣTL/(GJ) = ${sig(phi)} rad = ${sig(values.phi_deg)}° at the free end`);
	}
	if (s.material) {
		const st = makeStress("τ = Tr/J", tau, s.material);
		sol.stress = st;
		values.fos = st.fos;
		values.breakingScale = st.fos;
		lines.push(`τmax = ${sig(tau)} MPa against ${s.material.kind} ${sig(s.material.value)} MPa: FoS = ${sig(st.fos)}`);
		sol.breaking = `FoS = 1 when every torque is x${sig(st.fos)}: ${s.torques.map((t) => `${t.label} = ${sig(Math.abs(t.T) * st.fos)} ${s.torqueUnit}`).join(", ")}`;
	}
	return sol;
}

const S = 340;

export function drawShaft(s: ShaftSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const X = (x: number) => (S * x) / s.length;
	const h = 22 * Math.min(2, Math.max(0.5, s.d / (s.dDrawn ?? s.d)));
	sc.rect(0, -h, S, 2 * h, "body");
	if (s.di > 0) {
		sc.line(0, -h * (s.di / s.d), S, -h * (s.di / s.d), "ghost");
		sc.line(0, h * (s.di / s.d), S, h * (s.di / s.d), "ghost");
	}
	sc.line(0, -h - 14, 0, h + 14, "ghost");
	sc.line(-6, 0, S + 6, 0, "ghost");
	const u = s.torqueUnit;
	s.torques.forEach((t, i) => {
		const x = X(t.x);
		const dir = t.T >= 0 ? 1 : -1;
		sc.doubleArrow(x - dir * 34, 0, x + dir * 34, 0);
		sc.text(x, -h - 18 - (i % 2) * 20, `${t.label} = ${sig(Math.abs(t.T))} ${u}`, { accent: true });
	});
	const TR = sol.values.T_R as number;
	const hasReaction = Math.abs(TR) > 1e-12;
	if (hasReaction) {
		const dir = TR >= 0 ? 1 : -1;
		sc.doubleArrow(0, 0, dir * 64, 0);
		sc.text(0, h + 26, `reaction T_A = ${sig(Math.abs(TR))} ${u}`, { anchor: "start", accent: true, small: true });
	}
	const dY = hasReaction ? h + 48 : h + 26;
	sc.text(S / 2, dY, s.di > 0 ? `do = ${sig(s.d)} mm, di = ${sig(s.di)} mm` : `d = ${sig(s.d)} mm`, { small: true });
	const dimY = dY + 24;
	sc.dim(0, dimY, S, dimY);
	sc.text(S / 2, dimY + 16, `${sig(s.length)} ${s.unit}`, { small: true });
	// internal torque diagram under the shaft, same x axis
	const segs = segments(s);
	const tmax = Math.max(sol.values.Tmax as number, 1e-12);
	const A = 34;
	const y0 = dimY + 16 + 26 + A + 14;
	const pts: [number, number][] = [[0, y0]];
	for (const g of segs) pts.push([X(g.x0), y0 - (g.T / tmax) * A], [X(g.x1), y0 - (g.T / tmax) * A]);
	pts.push([S, y0]);
	sc.poly(pts, "fill", true);
	sc.line(0, y0, S, y0, "thin");
	sc.text(-10, y0, "T", { anchor: "end", accent: true });
	for (const g of segs) {
		if (Math.abs(g.T) < 1e-12) continue;
		const mx = (X(g.x0) + X(g.x1)) / 2;
		sc.text(mx, y0 - (g.T / tmax) * A + (g.T >= 0 ? -14 : 16), `${sig(g.T)} ${u}`, { small: true });
	}
	return sc.finish(theme, id);
}

export function shaftControls(s: ShaftSpec): Control[] {
	const step = niceStep(s.d, 50);
	const out: Control[] = [{ key: "d", label: s.di > 0 ? "Outer diameter" : "Diameter", min: Math.max(s.d * 0.5, s.di * 1.1), max: s.d * 2, step, value: s.d, unit: "mm" }];
	if (s.material) out.push({ key: "scale", label: "All torques", min: 0.1, max: 2.5, step: 0.05, value: 1, unit: "x", multiplier: true });
	return out;
}

export function applyShaft(s: ShaftSpec, key: string, v: number): ShaftSpec {
	if (key === "d" && v > s.di) return { ...s, d: v, dDrawn: s.dDrawn ?? s.d };
	if (key === "scale") return { ...s, torques: s.torques.map((t) => ({ ...t, T: t.T * v })) };
	return s;
}

export const shaftDef: KindDef<ShaftSpec> = {
	kind: "shaft",
	parse: parseShaft,
	solve: solveShaft,
	draw: drawShaft,
	controls: shaftControls,
	apply: applyShaft,
	summary: "shaft: circular shaft in torsion with internal torque diagram and twist",
	valueNames: ["J", "tau", "Tmax", "T_R", "phi", "phi_deg", "fos", "breakingScale"],
	topics: ["torsion", "shafts", "shear stress", "angle of twist", "polar moment"],
};
