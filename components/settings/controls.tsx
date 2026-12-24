"use client";
/**
 * Thin settings primitives (settings-app wave): the control kit the
 * settings pages need: cards of rows, and the controls in them; everything SSRs clean
 * (render tests pin the sections' markup).
 *
 * The dependency graying (owner, 2026-09-20) follows the graph viewer's
 * render-panel convention: the WHOLE row dims (opacity-40, label and
 * control together) and the control itself locks — the row owns the dim.
 */

import { useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One card of settings: a title and its rows. */
export function SettingsGroup({
	label,
	hint,
	children,
	testid,
}: {
	label: string;
	hint?: ReactNode;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<section data-testid={testid} className="crux-card p-5">
			<h2 className="text-lg font-bold">{label}</h2>
			{hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
			<div className="mt-3 flex flex-col gap-2.5">{children}</div>
		</section>
	);
}

/** Pick exactly one. Tab reaches the chosen option; the arrow keys move the choice. */
export function RadioGroup<T extends string>({ label, value, options, onChange, testid, className, optionClass, optionTestid, render }: {
	label: string;
	value: T;
	options: readonly (readonly [T, string])[];
	onChange: (next: T) => void;
	testid?: string;
	className?: string;
	optionClass: (on: boolean) => string;
	optionTestid?: (id: T) => string;
	render?: (id: T, label: string) => ReactNode;
}) {
	const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		const next = (options.findIndex(([id]) => id === value) + step + options.length) % options.length;
		onChange(options[next]![0]);
		event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
	};
	return (
		<div role="radiogroup" aria-label={label} data-testid={testid} className={className} onKeyDown={onKeyDown}>
			{options.map(([id, text]) => (
				<button key={id} type="button" role="radio" aria-checked={id === value} tabIndex={id === value ? 0 : -1} data-testid={optionTestid?.(id)}
					onClick={() => onChange(id)} className={optionClass(id === value)}>
					{render ? render(id, text) : text}
				</button>
			))}
		</div>
	);
}

/** RadioGroup as one joined bar. */
export function Segmented<T extends string>(props: Omit<Parameters<typeof RadioGroup<T>>[0], "className" | "optionClass" | "render">) {
	return <RadioGroup {...props} className="flex shrink-0 rounded-xl bg-muted p-1"
		optionClass={(on) => cn("crux-focus h-8 cursor-pointer rounded-lg px-3 text-sm font-semibold transition-colors", on ? "bg-card text-foreground shadow-sm dark:bg-white/12" : "text-muted-foreground hover:text-foreground")} />;
}

/** One label + one control. Label left (with optional muted hint), control
 *  right — the settings row shape. */
export function SettingsRow({
	label,
	hint,
	children,
	testid,
	dimmed,
}: {
	label: string;
	hint?: ReactNode;
	children: React.ReactNode;
	testid?: string;
	/** Dependency graying, graph-view style: the whole row dims when the
	 *  control is inert (parent off, no file yet, …). */
	dimmed?: boolean;
}) {
	return (
		<div data-testid={testid} className={cn("flex items-center justify-between gap-4 py-1", dimmed && "opacity-40")}>
			<span className="min-w-0">
				<span className="block font-prose text-(length:--lh-prose-size)">{label}</span>
				{hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
			</span>
			{children}
		</div>
	);
}

/** The existing Agent/Appearance collapsed-menu look, shared with dictation.
 * `unavailable` preserves callers that gate clicks without native disabling;
 * `disabled` retains native button semantics where the caller requires them. */
export function SettingsMenuTrigger({
	value, unavailable, disabled, className, ...props
}: Omit<ComponentPropsWithRef<"button">, "value" | "children"> & {
	value: string;
	unavailable?: boolean;
}) {
	return <button
		type="button"
		{...props}
		disabled={disabled}
		className={cn(
			"crux-focus flex h-10 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-foreground transition-colors",
			disabled || unavailable ? "cursor-not-allowed" : "cursor-pointer hover:bg-accent",
			className,
		)}
	>
		<span className="min-w-0 flex-1 truncate">{value}</span>
		<span aria-hidden className="text-muted-foreground">▾</span>
	</button>;
}

/** The on/off switch — a plain button in the switch role. */
export function Toggle({
	checked,
	disabled,
	onChange,
	label,
	discIcon,
	title,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (next: boolean) => void;
	/** Accessible name for the switch role. */
	label: string;
	/** Optional icon disc (owner round, 2026-10-07): the figure cards' invert
	 *  toggle renders the half-filled contrast circle AS the disc — the icon
	 *  carries the meaning; plain toggles keep the plain disc. */
	discIcon?: ReactNode;
	/** Optional native tooltip on the switch. */
	title?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			{...(title ? { title } : {})}
			disabled={disabled}
			data-testid={`toggle-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
			onClick={() => onChange(!checked)}
			className={cn(
				"crux-focus relative shrink-0 rounded-full transition-colors",
				discIcon ? "h-4.5 w-8 border border-border" : "h-7 w-12",
				// On is the wallpaper's own colour, off is grey; the figure cards' small icon switch stays neutral.
				checked ? (discIcon ? "bg-muted-foreground" : "bg-wall") : (discIcon ? "bg-muted" : "bg-muted-foreground/60"),
				disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
			)}
		>
			{discIcon ? (
				// The icon IS the disc: same size, same slide, same state colors —
				// only the knob's face changes (the invert affordance).
				<span
					className={cn(
						"absolute left-0 top-0.5 flex size-3 items-center justify-center rounded-full transition-transform",
						checked ? "translate-x-4 text-foreground" : "translate-x-0.5 text-muted-foreground",
					)}
				>
					{discIcon}
				</span>
			) : (
				<span
					className={cn(
						"absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-sm transition-transform",
						// 2px inset from each inner edge, both states (owner round: the on
						// disc used to touch the pill's right edge).
						checked ? "translate-x-5" : "translate-x-0",
					)}
				/>
			)}
		</button>
	);
}

/** A thin select — native element, options as given. */
export function ThinSelect({
	value,
	onChange,
	children,
	ariaLabel,
	testid,
	disabled,
}: {
	value: string;
	onChange: (next: string) => void;
	children: React.ReactNode;
	ariaLabel: string;
	testid?: string;
	disabled?: boolean;
}) {
	return (
		<select
			value={value}
			aria-label={ariaLabel}
			data-testid={testid}
			disabled={disabled}
			onChange={(e) => onChange(e.target.value)}
			className={cn(
				"crux-focus h-10 cursor-pointer rounded-xl border border-border bg-card px-3 text-sm font-semibold text-foreground",
				disabled && "cursor-not-allowed",
			)}
		>
			{children}
		</select>
	);
}

/** A thin hex/text input committing on blur + Enter (settings pace, not
 *  typing pace — every commit is a section PUT). */
export function CommitInput({
	value,
	placeholder,
	onCommit,
	ariaLabel,
	testid,
	type = "text",
}: {
	/** "" = unset (the factory default). Mirrors the STORED record —
	 *  after a clamped/normalized commit this flows back and the field
	 *  snaps to the stored truth (owner repro: a negative size kept
	 *  displaying "-5" while 12 was stored). */
	value: string;
	placeholder?: string;
	onCommit: (next: string) => void;
	ariaLabel: string;
	testid?: string;
	type?: "text" | "number";
}) {
	// The draft exists only while editing; a blur shows the record's value
	// again — commit-on-blur/Enter (owner ruling), the field honest about
	// what landed.
	const [draft, setDraft] = useState(value);
	const [editing, setEditing] = useState(false);
	return (
		<input
			type={type}
			value={editing ? draft : value}
			placeholder={placeholder}
			aria-label={ariaLabel}
			data-testid={testid}
			onChange={(e) => {
				setEditing(true);
				setDraft(e.target.value);
			}}
			onBlur={() => {
				if (!editing) return;
				setEditing(false);
				const next = draft.trim();
				if (next !== value) onCommit(next);
			}}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape") {
					setEditing(false);
					e.currentTarget.blur();
				}
			}}
			className="crux-focus h-10 w-36 rounded-xl border border-border bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground"
		/>
	);
}