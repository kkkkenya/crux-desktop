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
const LITE_KEY = "crux-lite";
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

/** Low-resource mode: off unless explicitly turned on. */
export function storedLite(): boolean {
	return read(LITE_KEY) === "on";
}

/** Pauses the wallpaper when the window is hidden, unfocused, or idle so an unused window spends no CPU. */
export function restWhenUnused(win: Window, doc: Document, idleMs = 60_000): () => void {
	const inputEvents = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
	let focused = doc.hasFocus();
	let lastInput = Date.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current: "on" | "off" | undefined;

	const setRest = (on: boolean) => {
		const value = on ? "on" : "off";
		if (current === value) return;
		current = value;
		doc.documentElement.dataset.rest = value;
	};
	const clearTimer = () => {
		if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
	};
	const onTimeout = () => {
		timer = undefined;
		if (!focused || doc.hidden) { setRest(true); return; }
		const remaining = idleMs - (Date.now() - lastInput);
		if (remaining <= 0) setRest(true);
		else timer = setTimeout(onTimeout, remaining);
	};
	const wake = () => {
		lastInput = Date.now();
		setRest(false);
		clearTimer();
		timer = setTimeout(onTimeout, idleMs);
	};
	const onBlur = () => { focused = false; clearTimer(); setRest(true); };
	const onFocus = () => { focused = true; if (doc.hidden) setRest(true); else wake(); };
	const onVisibility = () => { if (doc.hidden) { clearTimer(); setRest(true); } else if (focused) wake(); else setRest(true); };
	// One timer across all pointermove events: record the timestamp and re-arm only if the timer already fired.
	const onInput = () => {
		if (!focused || doc.hidden) return;
		lastInput = Date.now();
		setRest(false);
		if (timer === undefined) timer = setTimeout(onTimeout, idleMs);
	};

	if (!focused || doc.hidden) setRest(true);
	else wake();

	win.addEventListener("blur", onBlur);
	win.addEventListener("focus", onFocus);
	doc.addEventListener("visibilitychange", onVisibility);
	for (const type of inputEvents) win.addEventListener(type, onInput, { passive: true });

	return () => {
		clearTimer();
		win.removeEventListener("blur", onBlur);
		win.removeEventListener("focus", onFocus);
		doc.removeEventListener("visibilitychange", onVisibility);
		for (const type of inputEvents) win.removeEventListener(type, onInput);
	};
}

/** Runs in <head> before the first paint so the page never flashes the wrong theme. */
export const LOOK_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,mm=typeof matchMedia==="function"?matchMedia:null,g=function(k){try{return localStorage.getItem(k)}catch(e){return null}};var t=g("crux-theme");if(t!=="light"&&t!=="dark"&&t!=="system")t="light";var w=g("crux-wp");if(["auto","lagoon","ember","dusk","harbor","fern"].indexOf(w)<0)w="auto";var m=g("crux-motion");if(m!=="on"&&m!=="off")m=mm&&mm("(prefers-reduced-motion: reduce)").matches?"off":"on";var r=t==="system"?(mm&&mm("(prefers-color-scheme: dark)").matches?"dark":"light"):t;d.dataset.theme=r;d.dataset.wp=w;d.dataset.motion=m;if(g("crux-lite")==="on")d.dataset.lite="on";d.classList.toggle("dark",r==="dark")}catch(e){}})();`;

function apply(theme: Theme, wallpaper: Wallpaper, motion: boolean, lite: boolean) {
	const resolved = resolveTheme(theme, prefersDark());
	const isDark = resolved === "dark";
	const root = document.documentElement;
	root.dataset.theme = resolved;
	root.dataset.wp = wallpaper;
	root.dataset.motion = motion ? "on" : "off";
	if (lite) root.dataset.lite = "on";
	else delete root.dataset.lite;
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
		const sync = () => apply(storedTheme(), storedWallpaper(), storedMotion(), storedLite());
		sync();
		if (typeof matchMedia === "undefined") return;
		const mq = matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => { if (storedTheme() === "system") sync(); };
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	useEffect(() => restWhenUnused(window, document), []);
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

/** Theme, wallpaper, motion, and low-resource controls for Settings → Appearance. */
export function useCruxLook() {
	const [theme, setThemeState] = useState<Theme>("light");
	const [wallpaper, setWallpaperState] = useState<Wallpaper>("auto");
	const [motion, setMotionState] = useState(true);
	const [lite, setLiteState] = useState(false);
	useEffect(() => {
		const readAll = () => {
			setThemeState(storedTheme());
			setWallpaperState(storedWallpaper());
			setMotionState(storedMotion());
			setLiteState(storedLite());
		};
		readAll();
		window.addEventListener(LOOK_EVENT, readAll);
		return () => window.removeEventListener(LOOK_EVENT, readAll);
	}, []);
	return {
		theme,
		wallpaper,
		motion,
		lite,
		setTheme: (next: Theme) => { setThemeState(next); write(THEME_KEY, next); apply(next, wallpaper, motion, lite); },
		setWallpaper: (next: Wallpaper) => { setWallpaperState(next); write(WP_KEY, next); apply(theme, next, motion, lite); },
		setMotion: (next: boolean) => { setMotionState(next); write(MOTION_KEY, next ? "on" : "off"); apply(theme, wallpaper, next, lite); },
		setLite: (next: boolean) => { setLiteState(next); write(LITE_KEY, next ? "on" : "off"); apply(theme, wallpaper, motion, next); window.lh?.setLite?.(next); },
	};
}
