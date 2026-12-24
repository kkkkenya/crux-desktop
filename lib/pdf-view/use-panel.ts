"use client";

/**
 * How much of the screen a file gets, for Crux's file viewer. Shared with Crux Web. A panel beside the page on laptops, a
 * sheet over its lower half on upright phones, the whole window on sideways ones. A handle follows the finger and glides to
 * small, half or full; past the smallest, the file shrinks away into its tab (`home`) and later grows out of it again.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { layoutOf, sizeOf, snap, step, toggle, type Stop } from "./size.ts";

const SIZE = "crux-pdf-size";
type Sizes = { side: Stop; sheet: Stop };
const FIRST: Sizes = { side: "half", sheet: "full" };
const readSizes = (): Sizes => {
	try {
		const had = JSON.parse(localStorage.getItem(SIZE) || "{}") as Partial<Sizes>;
		const ok = (s: unknown): s is Stop => s === "small" || s === "half" || s === "full";
		return { side: ok(had.side) ? had.side : FIRST.side, sheet: ok(had.sheet) ? had.sheet : FIRST.sheet };
	} catch { return FIRST; }
};
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
const typesIn = (el: EventTarget | null) => el instanceof Element && el.matches('textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"])');
interface Rect { left: number; top: number; width: number; height: number }
/** The panel drawn over its home: the start of growing out of it, the end of shrinking into it. */
function aim(view: HTMLElement, home: Rect) {
	const v = view.getBoundingClientRect();
	view.style.setProperty("--to-x", `${Math.round(home.left - v.left)}px`);
	view.style.setProperty("--to-y", `${Math.round(home.top - v.top)}px`);
	view.style.setProperty("--to-sx", (home.width / v.width).toFixed(3));
	view.style.setProperty("--to-sy", (home.height / v.height).toFixed(3));
}

export function usePanel({ view, expanded, jump, rail, home, onCollapse }: {
	view: RefObject<HTMLDivElement | null>; expanded: boolean; jump: number;
	/** px on the left that a side panel never covers. */ rail: number;
	/** Where the put-away file is on screen now. */ home: () => Rect | null; onCollapse: () => void;
}) {
	const [win, setWin] = useState(() => (typeof window === "undefined" ? { w: 1280, h: 800 } : { w: window.innerWidth, h: window.innerHeight }));
	useEffect(() => {
		const size = () => setWin({ w: window.innerWidth, h: window.innerHeight });
		size();
		window.addEventListener("resize", size);
		return () => window.removeEventListener("resize", size);
	}, []);
	const layout = layoutOf(win.w, win.h);
	const room = layout === "side" ? win.w - rail : win.h;
	const [sizes, setSizes] = useState<Sizes>(() => (typeof window === "undefined" ? FIRST : readSizes()));
	const [strip, setStrip] = useState(false); // the sheet pulled down to its strip: not remembered, a file always opens readable
	const [tucked, setTucked] = useState(false); // ...or put there while you type
	const [leaving, setLeaving] = useState(false);
	const stop: Stop = layout === "flat" ? "full" : layout === "sheet" ? (strip || tucked ? "small" : sizes.sheet) : sizes.side;
	const modal = expanded && !leaving && stop === "full";
	const split = expanded && !leaving && stop !== "full";

	// the page beside or above the file makes room for it (each app's body.pdf-split rules)
	useLayoutEffect(() => {
		const b = document.body;
		const px = sizeOf(layout, stop, room);
		view.current?.style.setProperty("--pdf-size", `${px}px`);
		b.classList.toggle("pdf-open", modal);
		b.classList.toggle("pdf-split", split);
		b.style.setProperty("--pdf-w", split && layout === "side" ? `${px}px` : "0px");
		b.style.setProperty("--pdf-h", split && layout === "sheet" ? `${px}px` : "0px");
		window.dispatchEvent(new Event("crux-panel"));
	}, [view, modal, split, layout, stop, room]);
	useEffect(() => () => {
		document.body.classList.remove("pdf-open", "pdf-split", "pdf-dragging");
		document.body.style.removeProperty("--pdf-w"); document.body.style.removeProperty("--pdf-h");
	}, []);
	useEffect(() => { setStrip(false); setTucked(false); }, [jump, expanded]);

	const gliding = useRef<ReturnType<typeof setTimeout>>(undefined);
	const focus = useRef<HTMLElement | null>(null); // resizing leaves focus where it was, though full is a dialog and half is not
	useEffect(() => { focus.current?.focus({ preventScroll: true }); focus.current = null; }, [modal]);
	const moveTo = (to: Stop) => {
		const v = view.current;
		if (!v || layout === "flat") return;
		if (to !== stop && v.contains(document.activeElement)) focus.current = document.activeElement as HTMLElement;
		v.dataset.glide = "";
		clearTimeout(gliding.current);
		gliding.current = setTimeout(() => { delete v.dataset.glide; }, 320);
		v.style.setProperty("--pdf-size", `${sizeOf(layout, to, room)}px`); // back to the same stop: React has nothing to change
		setTucked(false);
		setStrip(layout === "sheet" && to === "small");
		if (layout === "sheet" && to === "small") return;
		const next = { ...sizes, [layout]: to };
		setSizes(next);
		try { localStorage.setItem(SIZE, JSON.stringify(next)); } catch { /* private window */ }
	};

	// typing in the page above a half sheet: the keyboard needs the room, so the file waits in its strip
	useEffect(() => {
		if (!split || layout !== "sheet" || !window.matchMedia("(pointer: coarse)").matches) return;
		const on = (e: FocusEvent) => { if (stop === "half" && typesIn(e.target) && !view.current?.contains(e.target as Node)) setTucked(true); };
		const off = () => setTimeout(() => { if (!typesIn(document.activeElement)) setTucked(false); }, 80);
		document.addEventListener("focusin", on);
		document.addEventListener("focusout", off);
		return () => { document.removeEventListener("focusin", on); document.removeEventListener("focusout", off); };
	}, [view, split, layout, stop]);

	// ---- put away and brought back
	const from = useRef<Rect | null>(null);
	const latest = useRef({ home, onCollapse });
	latest.current = { home, onCollapse };
	const minimise = () => {
		if (leaving) return;
		if (still()) onCollapse(); else setLeaving(true);
	};
	useLayoutEffect(() => {
		if (!leaving) return;
		const v = view.current;
		let over = false;
		const done = () => { if (over) return; over = true; setLeaving(false); latest.current.onCollapse(); };
		from.current = latest.current.home();
		if (!v || !from.current) { done(); return; }
		aim(v, from.current);
		v.classList.add("is-leaving");
		const t = setTimeout(done, 400); // never stuck half way
		const end = (e: AnimationEvent) => { if (e.target === v) done(); };
		v.addEventListener("animationend", end);
		return () => { over = true; clearTimeout(t); v.removeEventListener("animationend", end); };
	}, [view, leaving]);
	useLayoutEffect(() => {
		const v = view.current;
		if (!expanded || !v || still()) return;
		const name = from.current ? "is-entering" : "is-arriving";
		if (from.current) aim(v, from.current);
		from.current = null;
		v.classList.add(name);
		const end = (e?: AnimationEvent) => { if (!e || e.target === v) v.classList.remove(name); };
		const t = setTimeout(end, 450);
		v.addEventListener("animationend", end);
		return () => { clearTimeout(t); v.removeEventListener("animationend", end); };
	}, [view, expanded]);

	// ---- the handle
	const grab = useRef<{ off: number; px: number; from: number; moved: boolean; trail: [number, number][]; frame: number } | null>(null);
	const far = (e: PointerEvent) => (layout === "side" ? window.innerWidth - e.clientX : window.innerHeight - e.clientY);
	const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
		if (e.button || layout === "flat" || !view.current) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		const b = view.current.getBoundingClientRect();
		const px = layout === "side" ? window.innerWidth - b.left : window.innerHeight - b.top;
		grab.current = { off: px - far(e), px, from: far(e), moved: false, trail: [[e.timeStamp, px]], frame: 0 };
		document.body.classList.add("pdf-dragging"); // from the first press: a web page in a frame would take the next move
	};
	const onPointerMove = (e: PointerEvent) => {
		const g = grab.current;
		if (!g || (!g.moved && Math.abs(far(e) - g.from) < 4)) return;
		g.moved = true;
		g.px = Math.min(room, Math.max(0, far(e) + g.off));
		g.trail = [...g.trail.filter(([t]) => e.timeStamp - t < 120), [e.timeStamp, g.px]];
		if (g.frame) return;
		g.frame = requestAnimationFrame(() => {
			g.frame = 0;
			if (grab.current !== g || !view.current) return;
			view.current.style.setProperty("--pdf-size", `${g.px}px`);
			view.current.dataset.drag = "";
		});
	};
	const letGo = (e: PointerEvent) => {
		const g = grab.current;
		grab.current = null;
		if (!g) return;
		cancelAnimationFrame(g.frame);
		document.body.classList.remove("pdf-dragging");
		if (!g.moved) return;
		const trail = g.trail.filter(([t]) => e.timeStamp - t < 120);
		const [t0, p0] = trail[0] ?? [0, g.px];
		const velocity = trail.length > 1 ? (g.px - p0) / Math.max(1, e.timeStamp - t0) : 0;
		const to = e.type === "pointercancel" ? stop : snap({ layout, px: g.px, room, velocity, from: stop });
		if (to === "min") { minimise(); return; }
		flushSync(() => moveTo(to));
		delete view.current?.dataset.drag;
	};
	const onKeyDown = (e: KeyboardEvent) => {
		const to = ({ ArrowLeft: step(stop, 1), ArrowUp: step(stop, 1), ArrowRight: step(stop, -1), ArrowDown: step(stop, -1), Home: "small", End: "full", Enter: toggle(stop) } as Record<string, Stop>)[e.key];
		if (!to) return;
		e.preventDefault();
		if (to !== stop) moveTo(to);
	};

	return {
		layout, stop, modal, leaving, minimise, moveTo,
		/** Call before opening again from the tab, so it grows out of it. */
		fromHome: () => { from.current = home(); },
		/** Everything the handle element needs but its class; null when there is nothing to resize. */
		handle: layout === "flat" ? null : {
			role: "separator", tabIndex: 0, "aria-orientation": layout === "side" ? "vertical" as const : "horizontal" as const,
			"aria-label": "Resize the file", title: "Drag to resize. Double-click for full screen",
			"aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round((sizeOf(layout, stop, room) / room) * 100),
			"aria-valuetext": `${stop[0]!.toUpperCase()}${stop.slice(1)}`,
			onPointerDown, onPointerMove, onPointerUp: letGo, onPointerCancel: letGo, onDoubleClick: () => moveTo(toggle(stop)), onKeyDown,
		},
	};
}
