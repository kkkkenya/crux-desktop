"use client";

/** How Crux looks: light or dark, the wallpaper, whether it moves, and the reading size. Changes apply at once. */
import { useEffect, useState } from "react";
import type { AppearanceSettings, GraphSettings } from "@/src/core";
import { THEMES, useCruxLook, useResolvedTheme, WALLPAPERS, type Wallpaper } from "@/components/crux-look";
import { cn } from "@/lib/utils";
import { useAppearance } from "./appearance.tsx";
import { RadioGroup, Segmented, SettingsGroup, SettingsRow, ThinSelect, Toggle } from "./controls.tsx";

const SIZES = [[15, "Small"], [17, "Normal"], [19, "Large"], [21, "Extra large"]] as const;

/** Each wallpaper's own background, read from the stylesheet in the current light or dark mode. */
function useTiles(): Partial<Record<Wallpaper, string>> {
	const theme = useResolvedTheme();
	const [tiles, setTiles] = useState<Partial<Record<Wallpaper, string>>>({});
	useEffect(() => {
		if (typeof getComputedStyle === "undefined") return;
		const root = document.documentElement;
		const kept = root.dataset.wp;
		const next: Partial<Record<Wallpaper, string>> = {};
		// Set and put back within one task, so nothing is painted in between.
		for (const [id] of WALLPAPERS) { root.dataset.wp = id; next[id] = getComputedStyle(root).getPropertyValue("--wp-bg"); }
		if (kept === undefined) delete root.dataset.wp; else root.dataset.wp = kept;
		setTiles(next);
	}, [theme]);
	return tiles;
}

export function LookSection({ appearance, onSectionChange }: {
	appearance: AppearanceSettings | undefined;
	/** Writes the whole appearance section, so values this page does not show are carried along. */
	onSectionChange: (next: AppearanceSettings) => void;
}) {
	const look = useCruxLook();
	const tiles = useTiles();
	const { appearance: factory } = useAppearance();
	const size = appearance?.proseFontSize ?? factory.proseFontSize;
	return (
		<SettingsGroup label="Look" testid="group-look">
			<SettingsRow label="Light or dark">
				<Segmented label="Light or dark" testid="look-theme" value={look.theme} options={THEMES} onChange={look.setTheme} />
			</SettingsRow>
			<div>
				<p className="mb-2 font-prose text-(length:--lh-prose-size)">Wallpaper</p>
				<RadioGroup label="Wallpaper" testid="look-wallpaper" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3" value={look.wallpaper}
					options={WALLPAPERS.map(([id, label]) => [id, label.split(":")[0]!] as const)} onChange={look.setWallpaper}
					optionClass={(on) => cn("crux-focus cursor-pointer rounded-xl border-2 bg-muted p-1.5 text-center text-sm font-semibold transition-transform hover:-translate-y-0.5", on ? "border-wall" : "border-transparent")}
					render={(id, label) => <><span aria-hidden className="mb-1 block h-16 overflow-hidden rounded-lg" style={{ background: tiles[id] }} />{label}</>} />
			</div>
			<SettingsRow label="Moving wallpaper" testid="row-wallpaper-motion">
				<Toggle checked={look.motion} label="moving wallpaper" onChange={look.setMotion} />
			</SettingsRow>
			<SettingsRow label="Low-resource mode" testid="row-lite" hint="No moving wallpaper, blur or animation. Restart Crux to save the most memory">
				<Toggle checked={look.lite} label="low-resource mode" onChange={look.setLite} />
			</SettingsRow>
			<SettingsRow label="Reading size" hint="Lessons, notes and what you type" testid="row-prose-size">
				<ThinSelect value={String(size)} ariaLabel="Reading size" testid="select-prose-size"
					onChange={(value) => onSectionChange({ ...appearance, proseFontSize: Number(value) })}>
					{SIZES.map(([px, label]) => <option key={px} value={px}>{label}</option>)}
					{!SIZES.some(([px]) => px === size) && <option value={size}>{size} px</option>}
				</ThinSelect>
			</SettingsRow>
		</SettingsGroup>
	);
}

/** Off stops lessons adding to the map. What is already on it stays. */
export function MapSetting({ graph, onSectionChange }: { graph: GraphSettings | undefined; onSectionChange: (next: GraphSettings) => void }) {
	return (
		<SettingsRow label="Build my map from lessons" hint="Off keeps what is already on it" testid="graph-row-enabled">
			<Toggle checked={graph?.enabled ?? true} label="build my map from lessons" onChange={(on) => onSectionChange({ ...graph, enabled: on })} />
		</SettingsRow>
	);
}
