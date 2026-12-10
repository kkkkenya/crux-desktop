/** Shared axis maths for plotted figures: round ticks, tick labels, nice ranges, log decades, scales, and polyline clipping. */
import { minus, niceStep } from "./plot.ts";
import { SpecError } from "./types.ts";

export interface NiceRange {
	lo: number;
	hi: number;
	step: number;
}

export interface LogTicks {
	major: number[];
	minor: number[];
}

export interface ClipBox {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

export interface ClipOptions {
	/** Break the polyline between consecutive points whose |dy| exceeds this (e.g. vertical asymptotes). */
	maxJumpY?: number;
}

/** Decimal places needed to represent a positive step cleanly without float noise. */
function stepDecimals(step: number): number {
	if (!(step > 0) || !Number.isFinite(step)) return 0;
	const s = Number(step.toPrecision(12));
	const [mantissa = "1", expStr = "0"] = s.toExponential().split("e");
	const exp = Number(expStr);
	const dot = mantissa.indexOf(".");
	const frac = dot === -1 ? 0 : mantissa.length - dot - 1;
	return Math.max(0, frac - exp);
}

/** Round a tick multiple to the step's decimal places and normalize -0 to 0. */
function cleanValue(v: number, dec: number, step: number): number {
	if (Math.abs(v) < 1e-12 * step) return 0;
	const c = dec <= 100 ? Number(v.toFixed(dec)) : Number(v.toPrecision(12));
	return c === 0 ? 0 : c;
}

/** Round tick values inside [lo, hi] using niceStep, free of floating-point noise. */
export function ticks(lo: number, hi: number, maxTicks = 6): number[] {
	if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return [];
	if (hi === lo) return [lo === 0 ? 0 : lo];
	const step = niceStep(hi - lo, Math.max(1, maxTicks));
	const dec = stepDecimals(step);
	const k0 = Math.ceil(lo / step - 1e-9);
	const k1 = Math.floor(hi / step + 1e-9);
	const out: number[] = [];
	for (let k = k0; k <= k1; k++) {
		out.push(cleanValue(k * step, dec, step));
	}
	return out;
}

/** Format a tick value using the step's decimal places and a real minus sign, without trailing fractional zeros. */
export function tickLabel(v: number, step: number): string {
	if (!Number.isFinite(v)) return "?";
	const tol = step > 0 && Number.isFinite(step) ? 1e-12 * step : 1e-12;
	if (Math.abs(v) < tol) return "0";
	const dec = stepDecimals(step);
	if (dec > 100) return minus(v.toExponential(2).replace("e+", "e"));
	let raw = v.toFixed(dec);
	if (dec > 0) {
		raw = raw.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
	}
	if (raw === "-0") return "0";
	return minus(raw);
}

/** Widen [lo, hi] out to whole nice steps; a flat range (including [0, 0]) gets a non-zero span. */
export function niceRange(lo: number, hi: number, maxTicks = 5): NiceRange {
	if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
		lo = -1;
		hi = 1;
	} else if (hi < lo) {
		[lo, hi] = [hi, lo];
	}
	if (hi - lo < 1e-12) {
		const pad = Math.max(1, Math.abs(lo) * 0.2);
		lo -= pad;
		hi += pad;
	}
	const step = niceStep(hi - lo, Math.max(1, maxTicks));
	const dec = stepDecimals(step);
	const kLo = Math.floor(lo / step + 1e-9);
	let kHi = Math.ceil(hi / step - 1e-9);
	if (kHi <= kLo) kHi = kLo + 1;
	return {
		lo: cleanValue(kLo * step, dec, step),
		hi: cleanValue(kHi * step, dec, step),
		step,
	};
}

/** Major (decades) and minor (2..9 x each decade) ticks inside [lo, hi] for a log10 axis. */
export function logTicks(lo: number, hi: number): LogTicks {
	if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi <= 0) {
		throw new SpecError(`log axis limits must be positive, got [${lo}, ${hi}].`);
	}
	if (hi < lo) return { major: [], minor: [] };
	const loTol = lo * (1 - 1e-9);
	const hiTol = hi * (1 + 1e-9);
	const eMin = Math.floor(Math.log10(lo) - 1e-9);
	const eMax = Math.floor(Math.log10(hi) + 1e-9);
	const major: number[] = [];
	const minor: number[] = [];
	for (let e = eMin; e <= eMax; e++) {
		const dec = Number(`1e${e}`);
		if (dec >= loTol && dec <= hiTol) major.push(dec);
		for (let m = 2; m <= 9; m++) {
			const v = Number(`${m}e${e}`);
			if (v >= loTol && v <= hiTol) minor.push(v);
		}
	}
	return { major, minor };
}

/** Map data values in [d0, d1] to pixel positions in [p0, p1], linear or base-10 log. */
export function scale(d0: number, d1: number, p0: number, p1: number, log = false): (v: number) => number {
	const pSpan = p1 - p0;
	if (log) {
		if (!Number.isFinite(d0) || !Number.isFinite(d1) || d0 <= 0 || d1 <= 0) {
			throw new SpecError(`log scale limits must be positive, got [${d0}, ${d1}].`);
		}
		const l0 = Math.log10(d0);
		const l1 = Math.log10(d1);
		const lSpan = l1 - l0;
		if (lSpan === 0) return () => (p0 + p1) / 2;
		return (v: number) => (v > 0 ? p0 + ((Math.log10(v) - l0) / lSpan) * pSpan : NaN);
	}
	const span = d1 - d0;
	if (span === 0) return () => (p0 + p1) / 2;
	return (v: number) => p0 + ((v - d0) / span) * pSpan;
}

function clipSegment(
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): { t0: number; t1: number; ax: number; ay: number; bx: number; by: number } | null {
	const dx = x1 - x0;
	const dy = y1 - y0;
	let t0 = 0;
	let t1 = 1;
	const checks: [number, number][] = [
		[-dx, x0 - minX],
		[dx, maxX - x0],
		[-dy, y0 - minY],
		[dy, maxY - y0],
	];
	for (const [p, q] of checks) {
		if (p === 0) {
			if (q < 0) return null;
		} else {
			const r = q / p;
			if (p < 0) {
				if (r > t1) return null;
				if (r > t0) t0 = r;
			} else {
				if (r < t0) return null;
				if (r < t1) t1 = r;
			}
		}
	}
	if (t0 > t1) return null;
	return {
		t0,
		t1,
		ax: t0 === 0 ? x0 : x0 + t0 * dx,
		ay: t0 === 0 ? y0 : y0 + t0 * dy,
		bx: t1 === 1 ? x1 : x0 + t1 * dx,
		by: t1 === 1 ? y1 : y0 + t1 * dy,
	};
}

/**
 * Split a polyline into the pieces inside `box`, cutting each crossing at the box edge by
 * linear interpolation and breaking at non-finite points (and optional vertical jumps).
 */
export function clipPolyline(pts: [number, number][], box: ClipBox, opts?: ClipOptions): [number, number][][] {
	const minX = Math.min(box.x0, box.x1);
	const maxX = Math.max(box.x0, box.x1);
	const minY = Math.min(box.y0, box.y1);
	const maxY = Math.max(box.y0, box.y1);
	const maxJumpY = opts?.maxJumpY;

	const inside = (x: number, y: number) => x >= minX && x <= maxX && y >= minY && y <= maxY;
	const finite = (p: [number, number]) => Number.isFinite(p[0]) && Number.isFinite(p[1]);

	const pieces: [number, number][][] = [];
	let cur: [number, number][] = [];

	const flush = () => {
		if (cur.length > 0) {
			pieces.push(cur);
			cur = [];
		}
	};

	const pushPt = (x: number, y: number) => {
		const prev = cur[cur.length - 1];
		if (prev && prev[0] === x && prev[1] === y) return;
		cur.push([x, y]);
	};

	const flushRun = (start: number, end: number) => {
		if (end <= start) return;
		if (end - start === 1) {
			const [x, y] = pts[start]!;
			if (inside(x, y)) pieces.push([[x, y]]);
			return;
		}
		for (let i = start; i < end - 1; i++) {
			const [x0, y0] = pts[i]!;
			const [x1, y1] = pts[i + 1]!;
			const seg = clipSegment(x0, y0, x1, y1, minX, minY, maxX, maxY);
			if (!seg || (seg.t0 === seg.t1 && seg.t0 > 0 && seg.t1 < 1)) {
				flush();
				continue;
			}
			if (seg.t0 > 0) flush();
			pushPt(seg.ax, seg.ay);
			pushPt(seg.bx, seg.by);
			if (seg.t1 < 1) flush();
		}
		flush();
	};

	let runStart = -1;
	for (let i = 0; i < pts.length; i++) {
		const p = pts[i]!;
		if (!finite(p)) {
			if (runStart >= 0) {
				flushRun(runStart, i);
				runStart = -1;
			}
			continue;
		}
		if (runStart >= 0 && maxJumpY !== undefined && Math.abs(p[1] - pts[i - 1]![1]) > maxJumpY) {
			flushRun(runStart, i);
			runStart = i;
		} else if (runStart < 0) {
			runStart = i;
		}
	}
	if (runStart >= 0) flushRun(runStart, pts.length);

	return pieces;
}
