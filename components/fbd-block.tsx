"use client";

/**
 * The ```fbd fence, drawn (unit `fbd`): the model writes a small JSON spec,
 * lib/mechanics draws and solves it, and this block shows the figure, a
 * "Crux check" line with the solved values, and sliders for the inputs that
 * matter. A slider re-solves and redraws in the browser: no model call.
 *
 * Routed from MarkdownCode in md-blocks.tsx the way mermaid is, so it works in
 * every phase. A bad spec is a short plain error plus the spec text, never a
 * crash. CSS-only: no animation library.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useIsCodeFenceIncomplete } from "streamdown";
import { CopyCorner } from "@/components/md-blocks";
import { analyze, applyControls, compareClaimed, controlsFor, parseFbd } from "@/lib/mechanics";
import type { Analysis, Control, Theme } from "@/lib/mechanics";
import { hash } from "@/lib/mechanics/util";

/** The app's own tokens, resolved by the browser: the figure follows the theme. */
const THEME: Theme = {
	fg: "var(--foreground)",
	bg: "var(--background)",
	accent: "var(--primary)",
	muted: "var(--muted-foreground)",
};

const fmt = (n: number, step: number) => {
	const decimals = Math.max(0, Math.min(4, Math.ceil(-Math.log10(step || 1))));
	return n.toFixed(decimals);
};

type Shown = { ok: true; a: Analysis; controls: Control[]; w: number; h: number } | { ok: false; error: string };

/** Everything the block needs for one spec text and one set of slider values. */
export function show(spec: string, values: Record<string, number>, prefix = `fbd${hash(spec)}`): Shown {
	const r = parseFbd(spec);
	if (!r.ok) return r;
	try {
		const controls = controlsFor(r.parsed.spec);
		const moved = Object.keys(values).length > 0;
		const a = analyze({ spec: applyControls(r.parsed.spec, values), claimed: r.parsed.claimed }, THEME, prefix, !moved);
		// The holder keeps one shape while a slider moves: the biggest figure the sliders can make.
		let w = a.figure.viewBox.w;
		let h = a.figure.viewBox.h;
		for (const c of controls) {
			for (const v of [c.min, c.max]) {
				try {
					const f = analyze({ spec: applyControls(r.parsed.spec, { ...values, [c.key]: v }), claimed: {} }, THEME, "x", false).figure.viewBox;
					w = Math.max(w, f.w);
					h = Math.max(h, f.h);
				} catch {
					/* a slider end the solver refuses (a joint's members lined up): ignore it for sizing */
				}
			}
		}
		return { ok: true, a, controls, w, h };
	} catch (e) {
		return { ok: false, error: `${r.parsed.spec.kind}: ${e instanceof Error ? e.message : String(e)}` };
	}
}

export function FbdError({ spec, error }: { spec: string; error: string }) {
	return (
		<div data-testid="md-fbd-error" className="my-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4" role="alert">
			<p className="text-sm font-medium text-destructive">Figure spec problem</p>
			<p className="mt-1 font-mono text-xs break-words text-muted-foreground">{error}</p>
			<details className="mt-3">
				<summary className="cursor-pointer text-xs text-muted-foreground">Show figure spec</summary>
				<pre className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground">{spec}</pre>
			</details>
		</div>
	);
}

/** Keyed on the spec: a regenerated message starts with fresh slider positions. */
/** One full sweep of a playable slider (a crank turn) takes this long; frames are capped near 24 per second. */
const SWEEP_MS = 4000;

/** Play / Pause for a playable control: steps its value along its range and wraps, until paused or unmounted. */
function PlayButton({ label, onStep }: { label: string; onStep: (dt: number) => void }) {
	const [playing, setPlaying] = useState(false);
	const stepRef = useRef(onStep);
	stepRef.current = onStep;
	useEffect(() => {
		if (!playing) return;
		let raf = 0;
		let last = performance.now();
		const tick = (now: number) => {
			if (now - last >= 40) {
				stepRef.current(now - last);
				last = now;
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [playing]);
	return (
		<button
			type="button"
			data-testid="md-fbd-play"
			aria-pressed={playing}
			aria-label={`${playing ? "Pause" : "Play"} ${label}`}
			className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted"
			onClick={() => setPlaying((p) => !p)}
		>
			{playing ? "Pause" : "Play"}
		</button>
	);
}

export function FbdBlock({ spec, initialValues }: { spec: string; initialValues?: Record<string, number> }) {
	return <FbdFigure key={spec} spec={spec} initialValues={initialValues} />;
}

function FbdFigure({ spec, initialValues }: { spec: string; initialValues?: Record<string, number> }) {
	const incomplete = useIsCodeFenceIncomplete();
	const uid = useId().replace(/\W/g, "");
	const prefix = `fbd${hash(spec)}${uid}`;
	const [values, setValues] = useState<Record<string, number>>(initialValues ?? {});
	const lastGood = useRef<Extract<Shown, { ok: true }> | null>(null);
	const raw = useMemo<Shown | null>(() => (incomplete ? null : show(spec, values, prefix)), [spec, values, incomplete, prefix]);
	let shown = raw;
	let warning: string | null = null;
	if (raw?.ok) lastGood.current = raw;
	else if (raw && Object.keys(values).length > 0) {
		// A slider took the spec somewhere the solver refuses: keep the sliders and the last good figure.
		const back = lastGood.current ?? show(spec, {}, prefix);
		if (back.ok) {
			shown = back;
			warning = `This setting can't be solved (${raw.error.replace(/^\w+: /, "")}). Showing the last figure that could.`;
		}
	}

	if (shown === null) {
		return (
			<div data-testid="md-fbd" className="my-4 flex justify-center p-4" aria-busy="true">
				<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-muted-foreground" />
			</div>
		);
	}
	if (!shown.ok) return <FbdError spec={spec} error={shown.error} />;
	const { a, controls, w, h } = shown;
	const moved = Object.keys(values).length > 0;
	return (
		<div data-testid="md-fbd" data-streamdown="fbd" className="group/md relative my-4">
			<CopyCorner className="absolute top-0 right-0 z-10" getText={() => spec} label="Copy figure spec" />
			<div
				className="mx-auto w-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
				style={{ maxWidth: `${Math.round(w)}px`, maxHeight: "24rem", aspectRatio: `${Math.round(w)} / ${Math.round(h)}` }}
				data-testid="md-fbd-figure"
				dangerouslySetInnerHTML={{ __html: a.figure.svg }}
			/>
			{controls.length > 0 && (
				<div className="mx-auto mt-3 grid max-w-xl gap-x-6 gap-y-1.5 sm:grid-cols-2" data-testid="md-fbd-controls">
					{controls.map((c) => {
						const v = values[c.key] ?? c.value;
						return (
							<div key={c.key} className="flex items-center gap-2">
							<label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground">
								<span className="w-24 shrink-0 break-words leading-tight">{c.label}</span>
								<input
									type="range"
									className="min-w-0 flex-1 accent-[var(--primary)]"
									min={c.min}
									max={c.max}
									step={c.step}
									value={v}
									aria-label={c.label}
									onChange={(e) => {
										const next = Number(e.target.value);
										setValues((p) => ({ ...p, [c.key]: next }));
									}}
								/>
								<span className="w-20 shrink-0 text-right text-foreground tabular-nums">
									{c.multiplier ? "×" : ""}
									{fmt(v, c.step)}
									{c.multiplier ? "" : ` ${c.unit}`.trimEnd()}
								</span>
							</label>
							{c.play && (
								<PlayButton
									label={c.label}
									onStep={(dt) =>
										setValues((p) => {
											const cur = p[c.key] ?? c.value;
											const raw = cur + ((c.max - c.min) * dt) / SWEEP_MS;
											const next = raw > c.max ? c.min + (raw - c.max) : raw;
											return { ...p, [c.key]: Math.round(next / c.step) * c.step };
										})
									}
								/>
							)}
							</div>
						);
					})}
				</div>
			)}
			{warning && (
				<p data-testid="md-fbd-warning" role="alert" className="mx-auto mt-2 max-w-xl text-sm text-destructive">
					{warning}
				</p>
			)}
			<p data-testid="md-fbd-check" aria-live="polite" className="mx-auto mt-3 max-w-xl text-sm text-muted-foreground">
				<span className="font-medium text-foreground">Crux check:</span> {a.solution.lines.join(" · ")}
				{a.solution.breaking ? ` · ${a.solution.breaking}` : ""}
				{moved && (
					<button type="button" className="ml-2 text-xs underline underline-offset-2 hover:text-foreground" onClick={() => setValues({})}>
						Reset
					</button>
				)}
			</p>
			{a.solution.warnings.map((w2) => (
				<p key={w2} className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">
					{w2}
				</p>
			))}
			{a.mismatches.length > 0 && (
				<p data-testid="md-fbd-mismatch" role="alert" className="mx-auto mt-2 max-w-xl rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
					{a.mismatches.every((m) => compareClaimed({ [m.key]: -m.claimed }, a.solution).length === 0) ? "Check the direction" : "The text and the solver disagree"}: {a.mismatches.map((m) => `${m.key} is stated as ${m.claimed}, Crux gets ${Number(m.solved.toPrecision(4))}`).join("; ")}.
				</p>
			)}
		</div>
	);
}
