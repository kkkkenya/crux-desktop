"use client";

/**
 * The Crux look on <html>: light/dark/system, wallpaper, and motion.
 * Same storage keys as Crux on the web (crux-theme, crux-wp, crux-motion).
 */
import { useEffect, useState, useSyncExternalStore } from "react";

export const THEMES = [
	["system", "System"],
	["light", "Light"],
	["dark", "Dark"],
] as const;
export type Theme = (typeof THEMES)[number][0];
export type ResolvedTheme = "light" | "dark";

export const WALLPAPERS = [
	["auto", "Auto: Crux green"],
	["lagoon", "Lagoon"],
	["ember", "Ember"],
	["dusk", "Dusk"],
	["harbor", "Harbor"],
	["fern", "Fern"],
] as const;
export type Wallpaper = (typeof WALLPAPERS)[number][0];

const THEME_KEY = "crux-theme";
const WP_KEY = "crux-wp";
const MOTION_KEY = "crux-motion";
const LOOK_EVENT = "crux:look";

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private storage */ } };
const prefersDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;

export function storedTheme(): Theme {
	const value = read(THEME_KEY);
	return THEMES.some(([id]) => id === value) ? (value as Theme) : "light";
}

export function resolveTheme(choice: Theme, dark: boolean): ResolvedTheme {
	return choice === "system" ? (dark ? "dark" : "light") : choice;
}

export function storedWallpaper(): Wallpaper {
	const value = read(WP_KEY);
	return WALLPAPERS.some(([id]) => id === value) ? (value as Wallpaper) : "auto";
}

/** Moving by default; still when the student said so or the device asks for less motion. */
export function storedMotion(): boolean {
	const value = read(MOTION_KEY);
	if (value === "on" || value === "off") return value === "on";
	return typeof matchMedia === "undefined" || !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Runs in <head> before the first paint so the page never flashes the wrong theme. */
export const LOOK_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,mm=typeof matchMedia==="function"?matchMedia:null,g=function(k){try{return localStorage.getItem(k)}catch(e){return null}};var t=g("crux-theme");if(t!=="light"&&t!=="dark"&&t!=="system")t="light";var w=g("crux-wp");if(["auto","lagoon","ember","dusk","harbor","fern"].indexOf(w)<0)w="auto";var m=g("crux-motion");if(m!=="on"&&m!=="off")m=mm&&mm("(prefers-reduced-motion: reduce)").matches?"off":"on";var r=t==="system"?(mm&&mm("(prefers-color-scheme: dark)").matches?"dark":"light"):t;d.dataset.theme=r;d.dataset.wp=w;d.dataset.motion=m;d.classList.toggle("dark",r==="dark")}catch(e){}})();`;

function apply(theme: Theme, wallpaper: Wallpaper, motion: boolean) {
	const resolved = resolveTheme(theme, prefersDark());
	const isDark = resolved === "dark";
	const root = document.documentElement;
	root.dataset.theme = resolved;
	root.dataset.wp = wallpaper;
	root.dataset.motion = motion ? "on" : "off";
	root.classList.toggle("dark", isDark);
	window.lh?.setLook?.(isDark);
	window.dispatchEvent(new Event(LOOK_EVENT));
}

const subscribe = (cb: () => void) => { window.addEventListener(LOOK_EVENT, cb); return () => window.removeEventListener(LOOK_EVENT, cb); };
const currentResolvedTheme = (): ResolvedTheme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
const currentLook = () => `${currentResolvedTheme()}|${document.documentElement.dataset.wp ?? "auto"}`;

/** Applies the stored look and tracks system dark-mode changes when Theme is "system". */
export function CruxLook() {
	useEffect(() => {
		const sync = () => apply(storedTheme(), storedWallpaper(), storedMotion());
		sync();
		if (typeof matchMedia === "undefined") return;
		const mq = matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => { if (storedTheme() === "system") sync(); };
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	return null;
}

/** Re-renders when the applied light/dark theme changes. */
export function useResolvedTheme(): ResolvedTheme {
	return useSyncExternalStore(subscribe, currentResolvedTheme, () => "light" as const);
}

/** Changes whenever the theme or the wallpaper does: for a canvas that has to read its colours again. */
export function useLookKey(): string {
	return useSyncExternalStore(subscribe, currentLook, () => "light|auto");
}

/** Theme, wallpaper, and motion controls for Settings → Appearance. */
export function useCruxLook() {
	const [theme, setThemeState] = useState<Theme>("light");
	const [wallpaper, setWallpaperState] = useState<Wallpaper>("auto");
	const [motion, setMotionState] = useState(true);
	useEffect(() => {
		const readAll = () => {
			setThemeState(storedTheme());
			setWallpaperState(storedWallpaper());
			setMotionState(storedMotion());
		};
		readAll();
		window.addEventListener(LOOK_EVENT, readAll);
		return () => window.removeEventListener(LOOK_EVENT, readAll);
	}, []);
	return {
		theme,
		wallpaper,
		motion,
		setTheme: (next: Theme) => { setThemeState(next); write(THEME_KEY, next); apply(next, wallpaper, motion); },
		setWallpaper: (next: Wallpaper) => { setWallpaperState(next); write(WP_KEY, next); apply(theme, next, motion); },
		setMotion: (next: boolean) => { setMotionState(next); write(MOTION_KEY, next ? "on" : "off"); apply(theme, wallpaper, next); },
	};
}
