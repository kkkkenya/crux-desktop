/**
 * Electrical figure `waveform`: up to four sinusoids, peak * sin(2*pi*f*t + phase), on one time axis in ms. Each signal
 * has its own vertical scale (drawn to the same height, scale named in the legend and on the side axes), its first peak
 * marked, and the phase shift between the first two bracketed when they share a frequency.
 */
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { list, num, str } from "./util.ts";
import type { Raw } from "./util.ts";
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";

export interface Signal {
	label: string;
	peak: number;
	freq: number;
	/** degrees */
	phase: number;
	unit: string;
}

export interface WaveformSpec {
	kind: "waveform";
	signals: Signal[];
	/** how many periods of the first signal the time axis spans */
	cycles: number;
}

export function parseWaveform(raw: Raw): WaveformSpec {
	const rows = list(raw, "signals", 4);
	if (!rows.length) throw new SpecError(`"signals" needs at least one entry like {"label":"v","peak":325,"freq":50,"phase":0,"unit":"V"}.`);
	const signals = rows.map((r, i) => ({
		label: str(r, "label", `s${i + 1}`),
		peak: num(r, "peak", { min: 0, open: true }),
		freq: num(r, "freq", { min: 0, open: true }),
		phase: num(r, "phase", { def: 0 }),
		unit: str(r, "unit", ""),
	}));
	const seen = new Set<string>();
	for (const s of signals) {
		if (seen.has(s.label)) throw new SpecError(`two signals are called "${s.label}"; labels must differ.`);
		seen.add(s.label);
	}
	return { kind: "waveform", signals, cycles: num(raw, "cycles", { min: 0.25, max: 20, def: 2 }) };
}

const withUnit = (v: number, u: string) => (u ? `${sig(v)} ${u}` : sig(v));
const wrap180 = (d: number) => {
	let x = ((d % 360) + 360) % 360;
	if (x > 180) x -= 360;
	return x;
};
const ms = (t: number) => `${sig(t * 1000)} ms`;

export function solveWaveform(s: WaveformSpec): Solution {
	const values: Record<string, number> = {};
	const lines: string[] = [];
	const warnings: string[] = [];
	for (const g of s.signals) {
		values[`${g.label}_rms`] = g.peak / Math.SQRT2;
		values[`${g.label}_T`] = 1 / g.freq;
		values[`${g.label}_f`] = g.freq;
		values[`${g.label}_peak`] = g.peak;
		lines.push(`${g.label}: peak ${withUnit(g.peak, g.unit)}, rms ${withUnit(g.peak / Math.SQRT2, g.unit)}, T = ${ms(1 / g.freq)} (f = ${sig(g.freq)} Hz)`);
	}
	if (s.signals.length > 1) {
		const [a, b] = s.signals as [Signal, Signal];
		const d = b.phase - a.phase;
		values.phase_deg = d;
		if (Math.abs(a.freq - b.freq) > 1e-9 * a.freq) warnings.push(`${a.label} and ${b.label} have different frequencies, so the phase shift is not a fixed time gap.`);
		else {
			const w = wrap180(d);
			if (Math.abs(w) < 1e-9) lines.push(`${a.label} and ${b.label} are in phase`);
			else lines.push(`${b.label} ${w > 0 ? "leads" : "lags"} ${a.label} by ${sig(Math.abs(w))}° (${ms(Math.abs(w) / 360 / a.freq)})`);
		}
	}
	return { values, lines, warnings };
}

const DASH = ["", "", "stroke-dasharray:8 4;", "stroke-dasharray:8 4;"];
const KLASS = ["body", "curve", "body", "curve"] as const;

export function drawWaveform(s: WaveformSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const x0 = 100;
	const W = 380;
	const x1 = x0 + W;
	const A = 80;
	const base = 170;
	const yAxis = base + A + 14;
	const total = s.cycles / s.signals[0]!.freq; // seconds on screen
	const X = (t: number) => x0 + (t / total) * W;
	const n = s.signals.length;

	// legend row: line sample, label, own scale
	s.signals.forEach((g, i) => {
		const lx = x0 - 30 + i * 118;
		styledLine(sc, lx, 18, lx + 22, 18, KLASS[i]!, `${DASH[i]}stroke-width:2.2`);
		sc.text(lx + 30, 18, g.label, { anchor: "start", accent: i % 2 === 1 });
		sc.text(lx + 30 + g.label.length * 9.6 + 8, 18, `±${withUnit(g.peak, g.unit)}`, { anchor: "start", small: true });
	});

	// frame, zero line, peak guides, time axis
	sc.line(x0, base - A - 8, x0, yAxis, "axis");
	sc.line(x0, base, x1, base, "thin");
	styledLine(sc, x0, base - A, x1, base - A, "ghost", "stroke-width:1;stroke-dasharray:2 5");
	styledLine(sc, x0, base + A, x1, base + A, "ghost", "stroke-width:1;stroke-dasharray:2 5");
	sc.line(x0, yAxis, x1 + 6, yAxis, "axis");
	const totalMs = total * 1000;
	const step = niceStep(totalMs, 8);
	for (let k = 0; k * step <= totalMs + 1e-9; k++) {
		const x = X((k * step) / 1000);
		sc.line(x, yAxis, x, yAxis + 5, "axis");
		sc.text(x, yAxis + 18, sig(k * step), { small: true });
	}
	sc.text((x0 + x1) / 2, yAxis + 40, "time t (ms)", { small: true });

	// own vertical scales on the sides: first signal left, second right
	const side = (g: Signal, x: number, anchor: "start" | "end") => {
		sc.line(x - 4, base - A, x + 4, base - A, "axis");
		sc.line(x - 4, base + A, x + 4, base + A, "axis");
		sc.text(x + (anchor === "end" ? -9 : 9), base - A, withUnit(g.peak, g.unit), { anchor, small: true });
		sc.text(x + (anchor === "end" ? -9 : 9), base + A, minus(withUnit(-g.peak, g.unit)), { anchor, small: true });
		sc.text(x + (anchor === "end" ? -9 : 9), base, "0", { anchor, small: true });
	};
	side(s.signals[0]!, x0, "end");
	if (n > 1) {
		sc.line(x1, base - A - 8, x1, yAxis, "axis");
		side(s.signals[1]!, x1, "start");
	}

	// curves and peak markers
	s.signals.forEach((g, i) => {
		const pts: [number, number][] = [];
		const N = 480;
		for (let k = 0; k <= N; k++) {
			const t = (k / N) * total;
			pts.push([X(t), base - A * Math.sin(2 * Math.PI * g.freq * t + (g.phase * Math.PI) / 180)]);
		}
		styledPath(sc, pts, KLASS[i]!, `${DASH[i]}stroke-width:2.2`);
		const T = 1 / g.freq;
		const tp = ((((90 - g.phase) / 360) % 1) + 1) % 1 * T;
		if (tp <= total) sc.dot(X(tp), base - A, 4);
	});

	// phase bracket between the first two signals
	if (n > 1) {
		const [a, b] = s.signals as [Signal, Signal];
		const d = wrap180(b.phase - a.phase);
		if (Math.abs(a.freq - b.freq) <= 1e-9 * a.freq && Math.abs(d) > 1e-9) {
			const T = 1 / a.freq;
			const delta = (d / 360) * T; // b crosses zero (rising) delta earlier than a
			let t1 = ((((-a.phase / 360) % 1) + 1) % 1) * T;
			for (let g = 0; g < 40 && t1 - Math.max(delta, 0) < -1e-12; g++) t1 += T;
			const t2 = t1 - delta;
			if (t1 <= total + 1e-12 && t2 <= total + 1e-12 && t2 >= -1e-12) {
				const by = 66;
				const xa = X(t1);
				const xb = X(t2);
				styledLine(sc, xa, base, xa, by, "ghost", "stroke-width:1");
				styledLine(sc, xb, base, xb, by, "ghost", "stroke-width:1");
				sc.dim(xa, by, xb, by);
				sc.text((xa + xb) / 2, by - 16, `${b.label} ${d > 0 ? "leads" : "lags"} ${a.label} by ${sig(Math.abs(d))}°`, { accent: true });
			}
		}
	}
	sc.text((x0 + x1) / 2, yAxis + 60, "each signal drawn to its own vertical scale", { small: true });
	sc.text((x0 + x1) / 2, yAxis + 78, "dots mark the first peak", { small: true });
	void sol;
	return sc.finish(theme, id);
}

export function waveformControls(s: WaveformSpec): Control[] {
	const g = s.signals[1];
	if (!g) return []; // one wave has nothing to be compared with
	return [{ key: "phase", label: `Phase of ${g.label}`, min: -180, max: 180, step: 1, value: Math.round(Math.max(-180, Math.min(180, g.phase))), unit: "°" }];
}

export function applyWaveform(s: WaveformSpec, key: string, v: number): WaveformSpec {
	if (key !== "phase") return s;
	const i = s.signals.length > 1 ? 1 : 0;
	return { ...s, signals: s.signals.map((g, k) => (k === i ? { ...g, phase: v } : g)) };
}

export const waveformDef: KindDef<WaveformSpec> = {
	kind: "waveform",
	parse: parseWaveform,
	solve: solveWaveform,
	draw: drawWaveform,
	controls: waveformControls,
	apply: applyWaveform,
	summary: "waveform: sinusoidal AC waveforms on a time axis with rms, period, and phase",
	valueNames: ["phase_deg", "*_rms", "*_T", "*_f", "*_peak", "*"],
	topics: ["waveforms", "sinusoids", "AC signals", "phase shift", "rms"],
};
