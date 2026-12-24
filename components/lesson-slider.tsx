"use client";

/**
 * The slider in lessons: a name and value you can read, − and + for exact steps, a dot where it started, and named
 * marks to stop at. Crux Web runs this same file (study/tools/sync-tutor.js copies it), so its imports are relative.
 * A native range input sits underneath, so the keyboard and screen readers work. CSS-only motion.
 */
import type { ReactNode } from "react";
import type { Control } from "../lib/mechanics/index.ts";
import { SLIDER_CSS } from "../lib/slider/css.ts";
import { fromTrack, nudge, settle, shownValue, spokenValue, toTrack } from "../lib/slider/value.ts";

const KEYS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
/** Two mark names closer than this (part of the track, %) go on two lines. */
const NAME_GAP = 28;

export function LessonSlider({ control: c, value, onChange, children }: { control: Control; value: number; onChange: (v: number) => void; children?: ReactNode }) {
	const style = <style href="crux-slider" precedence="default">{SLIDER_CSS}</style>;
	const top = (
		<div className="cs-top">
			<span className="cs-name">{c.label}</span>
			{children}
			<output className="cs-val">
				{shownValue(c, value)} {c.unit && !c.multiplier ? <small>{c.unit}</small> : null}
			</output>
		</div>
	);
	if (c.choices?.length === 2)
		return (
			<div className="cs" role="group" aria-label={c.label}>
				{style}
				<span className="cs-name">{c.label}</span>
				<div className="cs-switch">
					{c.choices.map((name, i) => (
						<button key={name} type="button" aria-pressed={value === c.min + i} onClick={() => onChange(c.min + i)}>
							{name}
						</button>
					))}
				</div>
			</div>
		);

	const pct = (v: number) => Math.min(100, Math.max(0, toTrack(c, v) * 100));
	const a = pct(c.value);
	const b = pct(value);
	let last = -NAME_GAP;
	const names = [...(c.marks ?? [])]
		.filter((m) => m.label)
		.sort((p, q) => p.at - q.at)
		.map((m) => {
			const x = Math.max(6, Math.min(94, pct(m.at)));
			const low = x - last < NAME_GAP;
			last = low ? -NAME_GAP : x;
			return { ...m, x, low };
		});
	return (
		<div className="cs">
			{style}
			{top}
			<div className="cs-row">
				<button type="button" className="cs-step" aria-label={`Less ${c.label}`} onClick={() => onChange(nudge(c, value, -1))}>
					−
				</button>
				<div className="cs-track">
					<span className="cs-rail" />
					<span className="cs-fill" style={{ left: `${Math.min(a, b)}%`, width: `${Math.abs(a - b)}%` }} />
					<span className="cs-start" style={{ left: `${a}%` }} />
					{c.marks?.map((m) => <span key={`${m.at}`} className="cs-tick" style={{ left: `${pct(m.at)}%` }} />)}
					<input
						type="range"
						aria-label={c.label}
						aria-valuetext={spokenValue(c, value)}
						min={0}
						max={100}
						step="any"
						value={b}
						onChange={(e) => onChange(settle(c, fromTrack(c, Number(e.target.value) / 100), value))}
						onKeyDown={(e) => {
							const n = KEYS[e.key];
							if (n === undefined && e.key !== "Home" && e.key !== "End") return;
							e.preventDefault();
							onChange(n !== undefined ? nudge(c, value, n) : settle(c, e.key === "Home" ? c.min : c.max, value));
						}}
					/>
				</div>
				<button type="button" className="cs-step" aria-label={`More ${c.label}`} onClick={() => onChange(nudge(c, value, 1))}>
					+
				</button>
			</div>
			{names.length > 0 && (
				<div className={names.some((m) => m.low) ? "cs-marks two" : "cs-marks"}>
					{names.map((m) => (
						<button key={`${m.at}`} type="button" className={`cs-mark${m.low ? " low" : ""}${Math.abs(pct(m.at) - b) < 0.05 ? " on" : ""}`} style={{ left: `${m.x}%` }} onClick={() => onChange(m.at)}>
							{m.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
