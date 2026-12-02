/** Shared helpers for the electrical figures: styled raw paths and lines, nice axis steps, number words. */
import type { Scene } from "./scene.ts";

export const r1 = (n: number) => {
	const r = Math.round(n * 10) / 10;
	return Object.is(r, -0) ? 0 : r;
};

const partsOf = (s: Scene) => (s as unknown as { parts: string[] }).parts;

/** A polyline with a class from Scene's stylesheet plus an inline style (dash, width). */
export function styledPath(s: Scene, pts: [number, number][], cls: "body" | "curve" | "ghost" | "thin", style: string) {
	if (pts.length < 2) return;
	for (const [x, y] of pts) s.extend(x, y, 1.5);
	const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${r1(x)},${r1(y)}`).join(" ");
	partsOf(s).push(`<path class="${cls}" style="${style}" d="${d}"/>`);
}

export function styledLine(s: Scene, x1: number, y1: number, x2: number, y2: number, cls: "ghost" | "thin" | "body" | "curve", style: string) {
	styledPath(s, [[x1, y1], [x2, y2]], cls, style);
}

/** A dashed shaft ending in an accent arrowhead (a derived quantity such as a phasor sum). */
export function dashedArrow(s: Scene, x1: number, y1: number, x2: number, y2: number) {
	s.extend(x1, y1, 1.5);
	s.extend(x2, y2, 6);
	partsOf(s).push(`<line class="ghost" x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" marker-end="url(#@ar)"/>`);
}

/** Round step (1, 2, 2.5, 5 x 10^k) so that range / step is at most maxTicks. */
export function niceStep(range: number, maxTicks: number): number {
	if (!(range > 0)) return 1;
	const raw = range / maxTicks;
	const p = 10 ** Math.floor(Math.log10(raw));
	for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw - 1e-12) return m * p;
	return 10 * p;
}

/** 1000 -> "1k", 1e6 -> "1M", 0.1 -> "0.1". */
export function freqWord(v: number): string {
	const a = Math.abs(v);
	const t = (n: number) => String(Number(n.toPrecision(3)));
	if (a >= 1e9) return `${t(v / 1e9)}G`;
	if (a >= 1e6) return `${t(v / 1e6)}M`;
	if (a >= 1e3) return `${t(v / 1e3)}k`;
	return t(v);
}

/** Minus sign as a real minus for display. */
export const minus = (s: string) => s.replace(/-/g, "−");
