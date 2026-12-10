/**
 * Mechanics figures (unit `fbd`): the model writes a small JSON spec, this
 * code draws and solves it. Pure TypeScript, no React, so the chat block, the
 * solution page and the tests all share it.
 */

export type Kind = "incline" | "beam" | "pulley" | "shaft" | "joint" | "phasor" | "waveform" | "power" | "bode" | "circuit" | "graph" | "mechanism";

/** Thrown for a spec the solver cannot use; the message is shown to the reader. */
export class SpecError extends Error {}

export interface Theme {
	fg: string;
	bg: string;
	accent: string;
	muted: string;
}

/** Plain hex colours: resvg and the saved solution page know no CSS variables. */
export const LIGHT_THEME: Theme = { fg: "#111111", bg: "#ffffff", accent: "#1f5fbf", muted: "#8a8a8a" };

export interface Stress {
	/** What the working stress is, e.g. "σ = Mc/I" */
	name: string;
	working: number;
	strength: number;
	strengthKind: "yield" | "ultimate";
	fos: number;
	/** Every load scaled by this reaches FoS = 1 (stress is linear in the loads). */
	breakingScale: number;
	unit: string;
}

export interface Solution {
	/** Named results; claimed values in a spec are compared against these. */
	values: Record<string, number>;
	/** One short line per result group, for the "Crux check" line. */
	lines: string[];
	stress?: Stress;
	/** Line about the breaking load, e.g. "FoS = 1 at P = 25 kN". */
	breaking?: string;
	warnings: string[];
}

export interface Figure {
	svg: string;
	/** Content bounds before the margin (everything drawn, text boxes estimated). */
	bounds: { x0: number; y0: number; x1: number; y1: number };
	viewBox: { x: number; y: number; w: number; h: number };
}

export interface Control {
	key: string;
	label: string;
	min: number;
	max: number;
	step: number;
	value: number;
	/** Shown after the value, e.g. "°" or "kN". */
	unit: string;
	/** Display as a multiplier of the spec's own values (x1.25) rather than an absolute. */
	multiplier?: boolean;
	/** The slider can be played as an animation (a crank angle or time). */
	play?: boolean;
}

export interface Mismatch {
	key: string;
	claimed: number;
	solved: number;
}
