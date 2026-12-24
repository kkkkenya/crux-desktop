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
import { FigureCheck } from "@/components/figure-check";
import { LessonSlider } from "@/components/lesson-slider";
import { TrussCut } from "@/components/truss-cut";
import { analyze, applyControls, compareClaimed, controlsFor, liveControls, parseFbd, watched } from "@/lib/mechanics";
import type { Analysis, Control, Spec, Theme, Watched } from "@/lib/mechanics";
import { hideSolved, questionSpec } from "@/lib/mechanics/question-figure";
import { sig } from "@/lib/mechanics/scene";
import { hash } from "@/lib/mechanics/util";
import { fromTrack, reached, settle, toTrack } from "@/lib/slider/value";

/** The app's own tokens, resolved by the browser: the figure follows the theme. */
const THEME: Theme = {
	fg: "var(--foreground)",
	bg: "var(--background)",
	// the wallpaper's colour, darkened or lightened towards the text so thin lines and small labels read
	accent: "color-mix(in srgb, var(--a2, var(--primary)) 62%, var(--foreground))",
	muted: "var(--muted-foreground)",
};

type Shown = { ok: true; a: Analysis; controls: Control[]; watch: Watched[]; w: number; h: number } | { ok: false; error: string };

const rooms = new Map<string, { w: number; h: number }>();

/**
 * The holder keeps one shape while a slider moves: the biggest figure any one slider can make. Drawing both ends of
 * every slider is slow (up to 0.1 s), so it happens once for each figure, not on every step of a drag.
 */
function roomFor(text: string, spec: Spec): { w: number; h: number } {
	const known = rooms.get(text);
	if (known) return known;
	const room = { w: 0, h: 0 };
	for (const c of controlsFor(spec)) {
		for (const v of [c.min, c.max]) {
			try {
				const f = analyze({ spec: applyControls(spec, { [c.key]: v }), claimed: {} }, THEME, "x", false).figure.viewBox;
				room.w = Math.max(room.w, f.w);
				room.h = Math.max(room.h, f.h);
			} catch {
				/* a slider end the solver refuses: ignore it for sizing */
			}
		}
	}
	if (rooms.size >= 60) rooms.delete(rooms.keys().next().value!);
	rooms.set(text, room);
	return room;
}

/** Everything the block needs for one spec text and one set of slider values. */
export function show(spec: string, values: Record<string, number>, prefix = `fbd${hash(spec)}`): Shown {
	const r = parseFbd(spec);
	if (!r.ok) return r;
	try {
		const controls = liveControls(r.parsed.spec, values);
		const moved = Object.keys(values).length > 0;
		const a = analyze({ spec: applyControls(r.parsed.spec, values), claimed: r.parsed.claimed }, THEME, prefix, !moved);
		const room = roomFor(spec, r.parsed.spec);
		const w = Math.max(room.w, a.figure.viewBox.w);
		const h = Math.max(room.h, a.figure.viewBox.h);
		const watch = watched(r.parsed.spec, a);
		return { ok: true, a, controls, watch, w, h };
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

const num = (v: number) => sig(Math.abs(v) < 1e-9 ? 0 : v).replace("-", "−");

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
	const [active, setActive] = useState<string | undefined>(() => Object.keys(initialValues ?? {})[0]);
	const [cutting, setCutting] = useState(false);
	const [solved, setSolved] = useState<"no" | "yes" | "shown">("no");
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
	const { a, controls, watch, w, h } = shown;
	// A practice figure: the student is still working it out, so only what the question gives is written on it.
	const asked = JSON.parse(spec) as Record<string, unknown>;
	if (asked.practice === true && a.spec.kind !== "truss" && solved !== "shown") {
		const q = show(JSON.stringify(questionSpec(asked)), {}, prefix);
		if (!q.ok) return <FbdError spec={spec} error={q.error} />;
		return (
			<div data-testid="md-fbd" data-streamdown="fbd" className="my-4">
				<div
					className="mx-auto w-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
					style={{ maxWidth: `${Math.round(q.w)}px`, maxHeight: "24rem", aspectRatio: `${Math.round(q.w)} / ${Math.round(q.h)}` }}
					data-testid="md-fbd-figure"
					dangerouslySetInnerHTML={{ __html: hideSolved(q.a.figure.svg, asked, q.a.solution.values) }}
				/>
				<FigureCheck spec={spec} onReveal={() => setSolved("shown")} />
			</div>
		);
	}
	// Method of sections, done by the student. The solved figure would give it away, so the tool takes its place.
	const truss = a.spec.kind === "truss" && a.solution.values.DI === 0 && a.spec.members.length > 3 ? a.spec : null;
	if (truss?.practice && solved === "shown") return <FbdFigure spec={JSON.stringify({ ...JSON.parse(spec), practice: false })} />;
	if (truss && (cutting || truss.practice))
		return (
			<div data-testid="md-fbd" data-streamdown="fbd" className="my-4">
				<TrussCut
					spec={truss}
					onSolved={() => setSolved("yes")}
					closeLabel={truss.practice ? "See every force" : undefined}
					onClose={truss.practice ? (solved === "yes" ? () => setSolved("shown") : undefined) : () => setCutting(false)}
				/>
			</div>
		);
	const moved = controls.some((c) => values[c.key] !== undefined && values[c.key] !== c.value);
	const set = (key: string, v: number) => {
		setActive(key);
		setValues((p) => ({ ...p, [key]: v }));
	};
	const lesson = controls.find((c) => c.key === active) ?? controls.find((c) => !c.more);
	const done = lesson ? reached(lesson, values[lesson.key] ?? lesson.value) : false;
	const slider = (c: Control) => {
		const v = values[c.key] ?? c.value;
		return (
			<LessonSlider key={c.key} control={c} value={v} onChange={(next) => set(c.key, next)}>
				{c.play && (
					<PlayButton
						label={c.label}
						onStep={(dt) => {
							setActive(c.key);
							setValues((p) => {
								const t = toTrack(c, p[c.key] ?? c.value) + dt / SWEEP_MS;
								// marks do not hold a playing slider back
								return { ...p, [c.key]: settle({ ...c, marks: undefined }, fromTrack(c, t > 1 ? t - 1 : t), c.min) };
							});
						}}
					/>
				)}
			</LessonSlider>
		);
	};
	const extra = controls.filter((c) => c.more);
	return (
		<div data-testid="md-fbd" data-streamdown="fbd" className="group/md relative my-4">
			<CopyCorner className="absolute top-0 right-0 z-10" getText={() => spec} label="Copy figure spec" />
			<div
				className="mx-auto w-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
				style={{ maxWidth: `${Math.round(w)}px`, maxHeight: "24rem", aspectRatio: `${Math.round(w)} / ${Math.round(h)}` }}
				data-testid="md-fbd-figure"
				dangerouslySetInnerHTML={{ __html: a.figure.svg }}
			/>
			{truss && (
				<div className="mt-2 flex justify-center">
					<button type="button" data-testid="md-fbd-cut" className="min-h-9 rounded-[10px] border border-border bg-card px-3.5 text-[15px] font-medium text-foreground transition-transform hover:bg-accent active:scale-[.97]" onClick={() => setCutting(true)}>
						Cut it yourself
					</button>
				</div>
			)}
			{lesson?.try && lesson.notice && (
				<div className="mx-auto mt-3 max-w-xl border-l-[3px] border-[var(--a2)] py-0.5 pl-3" data-testid="md-fbd-hint" aria-live="polite">
					<p className="text-xs font-semibold text-muted-foreground">{done ? "What to notice" : "Try this"}</p>
					<p className="text-[15px] leading-snug text-foreground">
						{done ? lesson.notice : lesson.try}
						{!done && lesson.goal !== undefined && (
							<button type="button" className="ml-2 min-h-7 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => set(lesson.key, lesson.goal!)}>
								Show me
							</button>
						)}
					</p>
				</div>
			)}
			{controls.length > 0 && (
				<div className="mx-auto mt-2 max-w-xl" data-testid="md-fbd-controls">
					{controls.filter((c) => !c.more).map(slider)}
					{extra.length > 0 && (
						<details data-testid="md-fbd-more">
							<summary className="cursor-pointer py-1.5 text-sm text-muted-foreground hover:text-foreground">More to change</summary>
							{extra.map(slider)}
						</details>
					)}
				</div>
			)}
			{controls.length > 0 && watch.length > 0 && (
				<dl className="mx-auto mt-2 grid max-w-xl grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-x-4 gap-y-2 border-t border-border pt-3" data-testid="md-fbd-results">
					{watch.map((x) => (
						<div key={x.key}>
							<dt className="text-xs text-muted-foreground">{x.name}</dt>
							<dd className="text-base font-semibold text-foreground tabular-nums">
								{num(x.now)}
								{x.unit ? ` ${x.unit}` : ""}
							</dd>
							<dd className="min-h-4 text-xs text-muted-foreground tabular-nums">{!moved || !Number.isFinite(x.was) ? "" : num(x.now) === num(x.was) ? "no change" : `was ${num(x.was)}`}</dd>
						</div>
					))}
				</dl>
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
					<button type="button" className="ml-2 text-xs underline underline-offset-2 hover:text-foreground" onClick={() => { setValues({}); setActive(undefined); }}>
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
