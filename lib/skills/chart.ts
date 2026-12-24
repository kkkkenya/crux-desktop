/**
 * The strengths and weaknesses chart's shape: a spider chart with one arm for each skill. Pure, so tests can check it.
 * The numbers come from Crux's /api/progress (study/server/progress.js).
 */
export interface SkillScore { id: string; name: string; mistake: string; now: number | null; before: number | null; change: number | null; answers: number; slips: number; history: { id: string; label: string; score: number | null }[] }
export interface UnitScore { code: string; title: string; now: number; before: number | null; tried: number; topics: number }
export interface Progress {
	skills: SkillScore[];
	strongest: { id: string; name: string; now: number } | null;
	weakest: { id: string; name: string; mistake: string; now: number } | null;
	units: UnitScore[];
	needed: number;
	since: string | null;
}

export const SIZE = { w: 400, h: 300, r: 108 };
const CX = SIZE.w / 2, CY = SIZE.h / 2;

/** Where a score sits on arm `i` of `n`; the first arm points up, the rest go clockwise. */
export function armPoint(i: number, n: number, score: number): { x: number; y: number } {
	const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
	const r = (SIZE.r * Math.min(100, Math.max(0, score))) / 100;
	return { x: Math.round((CX + r * Math.cos(a)) * 10) / 10, y: Math.round((CY + r * Math.sin(a)) * 10) / 10 };
}
/** A closed outline through every score there is, or null with fewer than three. A missing score is skipped, not drawn as 0. */
export function outline(scores: (number | null)[]): string | null {
	const pts = scores.flatMap((s, i) => (s === null ? [] : [armPoint(i, scores.length, s)]));
	return pts.length < 3 ? null : `M${pts.map((p) => `${p.x} ${p.y}`).join("L")}Z`;
}
/** The label's place outside arm `i`, and which way it reads. */
export function armLabel(i: number, n: number): { x: number; y: number; anchor: "start" | "middle" | "end" } {
	const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
	const c = Math.cos(a);
	return { x: Math.round(CX + (SIZE.r + 14) * c), y: Math.round(CY + (SIZE.r + 16) * Math.sin(a)) + 4, anchor: Math.abs(c) < 0.2 ? "middle" : c > 0 ? "start" : "end" };
}

/** One plain sentence on top: what holds up, what to work on. */
export function headline(p: Progress): string {
	if (!p.strongest) return `Check at least ${p.needed} answers, and mark where the wrong ones broke. Your chart starts then.`;
	if (!p.weakest) return `So far every skill holds up equally well, at ${p.strongest.now} out of 100.`;
	return `${p.strongest.name} is your strongest. ${p.weakest.name} costs you the most, so work on that first.`;
}
export const changeText = (change: number | null) => (change === null ? "" : change > 0 ? `up ${change}` : change < 0 ? `down ${-change}` : "no change");
