/**
 * How a slider's value moves: steps, marks, log tracks and angles that cannot be solved. Pure, no React, so the
 * figure sliders and the tests share it. The slider inside AI-built demos (kit.ts) follows the same rules.
 */
import type { Control } from "../mechanics/types.ts";

type Track = Pick<Control, "min" | "max" | "step" | "log" | "marks" | "blocked">;

const tidy = (v: number) => Number(v.toPrecision(10));
const clamp = (c: Track, v: number) => Math.min(c.max, Math.max(c.min, v));

/** Where a value sits on the track, 0 at the left end and 1 at the right. */
export function toTrack(c: Track, v: number): number {
	const f = c.log ? Math.log10 : (x: number) => x;
	return (f(v) - f(c.min)) / (f(c.max) - f(c.min) || 1);
}

export function fromTrack(c: Track, t: number): number {
	if (c.log) return 10 ** (Math.log10(c.min) + t * (Math.log10(c.max) - Math.log10(c.min)));
	return c.min + t * (c.max - c.min);
}

/** A mark pulls the thumb when it is this close (part of the track). */
const PULL = 0.016;

const isBlocked = (c: Track, v: number) => c.blocked?.some((b) => Math.abs(b - v) < 1e-9) ?? false;

function unblock(c: Track, v: number, dir: 1 | -1): number {
	if (!isBlocked(c, v)) return v;
	const next = tidy(v + dir * c.step);
	return next > c.max || next < c.min ? tidy(v - dir * c.step) : next;
}

/** The value for a dragged position: a mark nearby, else the nearest step. `from` is where the thumb was. */
export function settle(c: Track, raw: number, from: number): number {
	const v = clamp(c, raw);
	const mark = c.marks?.find((m) => Math.abs(toTrack(c, m.at) - toTrack(c, v)) < PULL);
	if (mark) return mark.at;
	const snapped = c.log ? Number(v.toPrecision(2)) : tidy(Math.round(v / c.step) * c.step);
	return unblock(c, clamp(c, snapped), from > snapped ? 1 : -1);
}

/** n steps up or down (the − and + buttons and the arrow keys). A value between steps goes to the next whole step. */
export function nudge(c: Track, from: number, n: number): number {
	const dir = n > 0 ? 1 : -1;
	let v = from;
	for (let i = 0; i < Math.abs(n); i++) {
		// on a log track a step is one in the second significant figure
		const step = c.log ? 10 ** (Math.floor(Math.log10(v * (dir > 0 ? 1 + 1e-9 : 1 - 1e-9))) - 1) : c.step;
		const whole = dir > 0 ? Math.floor(v / step + 1e-6) : Math.ceil(v / step - 1e-6);
		v = unblock(c, clamp(c, tidy((whole + dir) * step)), dir);
	}
	return v;
}

/** The "Try this" is done: the goal was met or passed. With no goal, any move counts. */
export function reached(c: Pick<Control, "value" | "goal">, v: number): boolean {
	if (c.goal === undefined) return v !== c.value;
	return c.goal >= c.value ? v >= c.goal - 1e-9 : v <= c.goal + 1e-9;
}

/** The value as the student reads it, without its unit. */
export function shownValue(c: Pick<Control, "min" | "step" | "log" | "choices" | "multiplier">, v: number): string {
	if (c.choices) return c.choices[Math.round(v - c.min)] ?? String(v);
	const minus = (s: string) => s.replace("-", "−");
	if (c.log) return minus(String(Number(v.toPrecision(3))));
	let d = 0;
	const whole = (x: number) => Math.abs(x - Math.round(x)) < 1e-6;
	while (d < 5 && !whole(c.step * 10 ** d)) d++;
	if (!whole(v * 10 ** d)) d++; // a mark or a given value between two steps
	return `${c.multiplier ? "×" : ""}${minus(v.toFixed(d))}`;
}

export const spokenValue = (c: Control, v: number) => `${shownValue(c, v)}${c.unit && !c.multiplier ? ` ${c.unit}` : ""}`;
