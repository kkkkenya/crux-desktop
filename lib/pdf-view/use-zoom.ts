"use client";

/**
 * How big a page is and where you are in the file, for Crux's file viewer. Shared with Crux Web. The page width lives in
 * --page-w on the scroller; your place (a page and how far down it) is put back after every change of size, so turning the
 * phone, dragging the panel or zooming never loses it.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { pageWidth, placeOf, scrollFor, settleZoom, textSpan, type Place, type Span, type Zoom } from "./size.ts";
import { wordsOf, type PdfDocLike } from "./page.tsx";

const NARROW = 560; // px of panel: below this the tools are one short row
const ROOMY = 720; // from here "Read as text" is spelled out
const EDGE = 8; // px of air beside a page (the scroller's padding)
interface Hold { page: number; across: number; down: number; x: number; y: number }
const WHOLE: Span = { left: 0, right: 1 };

/** Where the words sit across the pages near one: one answer for the whole file, so its pages line up. */
export async function spanNear(doc: PdfDocLike, page: number): Promise<Span> {
	const near = await Promise.all([page, page + 1, page - 1].filter((n) => n >= 1 && n <= doc.numPages)
		.map((n) => wordsOf(doc, n).then((w) => textSpan(w.items, w.width)).catch(() => WHOLE)));
	return { left: Math.min(...near.map((s) => s.left)), right: Math.max(...near.map((s) => s.right)) };
}
export const zoomName = (z: Zoom) => (z === "page" ? "Page" : z === "text" ? "Text" : `${Math.round(z * 100)}%`);

export function useZoom({ p, doc, ratio, span, asText, start }: { p: string; doc: PdfDocLike | null; ratio: number; span: Span | null; asText: boolean; start: number }) {
	const scroller = useRef<HTMLDivElement>(null);
	const [zoom, setZoom] = useState<Zoom>("text");
	const [drawn, setDrawn] = useState(0); // the width the pictures are drawn for, once a change settles
	const [wide, setWide] = useState<"narrow" | "" | "roomy">("");
	const place = useRef<Place>({ page: start, part: 0 });
	const live = useRef(0); // the width now, mid-drag included
	const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
	const holding = useRef<Hold | null>(null);
	const how = useRef({ zoom, ratio, span: span ?? WHOLE, asText });
	how.current = { zoom, ratio, span: span ?? WHOLE, asText };
	const ready = Boolean(doc && span);

	const pages = () => [...scroller.current!.querySelectorAll<HTMLElement>("[data-page]")].map((el) => ({ n: Number(el.dataset.page), top: el.offsetTop, height: el.offsetHeight }));
	const pane = () => ({ paneW: scroller.current!.clientWidth, paneH: scroller.current!.clientHeight, ratio: how.current.ratio, span: how.current.span });
	const keep = useCallback(() => {
		const s = scroller.current;
		if (!s || !live.current) return;
		const top = scrollFor(pages(), place.current);
		if (Math.abs(s.scrollTop - top) > 1) s.scrollTop = top;
	}, []);
	// the page px wide, holding a point of it still (under the fingers) or else your place
	const resize = useCallback((px: number, hold?: Hold | null) => {
		const s = scroller.current!;
		const was = live.current;
		const middle = was ? (s.scrollLeft + s.clientWidth / 2 - EDGE) / was : 0.5;
		live.current = px;
		s.style.setProperty("--page-w", `${px}px`);
		const el = hold && s.querySelector<HTMLElement>(`[data-page="${hold.page}"]`);
		if (hold && el) {
			const b = s.getBoundingClientRect();
			s.scrollTop = el.offsetTop + hold.down * el.offsetHeight - (hold.y - b.top);
			s.scrollLeft = el.offsetLeft + hold.across * px - (hold.x - b.left);
			place.current = placeOf(pages(), s.scrollTop);
		} else {
			keep();
			s.scrollLeft = how.current.zoom === "text" ? how.current.span.left * px : middle * px + EDGE - s.clientWidth / 2;
		}
		clearTimeout(settle.current);
		settle.current = setTimeout(() => setDrawn(px), was ? 150 : 0);
	}, [keep]);
	useLayoutEffect(() => {
		if (!ready) return;
		if (scroller.current!.clientWidth) resize(pageWidth(zoom, pane()), holding.current);
		holding.current = null;
	}, [ready, zoom, ratio, resize]);
	useLayoutEffect(() => { // same place in the words as on the page, and back
		if (!ready) return;
		keep();
		if (!asText && how.current.zoom === "text") scroller.current!.scrollLeft = how.current.span.left * live.current;
	}, [asText, ready, keep]);
	useEffect(() => {
		let w = 0, h = 0;
		const ro = new ResizeObserver(() => {
			const s = scroller.current;
			if (!s?.clientWidth || (s.clientWidth === w && (s.clientHeight === h || how.current.zoom !== "page"))) return;
			w = s.clientWidth; h = s.clientHeight;
			setWide(w < NARROW ? "narrow" : w >= ROOMY ? "roomy" : "");
			if (live.current && h > 60) resize(pageWidth(how.current.zoom, pane()));
		});
		ro.observe(scroller.current!);
		return () => { ro.disconnect(); clearTimeout(settle.current); };
	}, [resize]);

	const zoomTo = (z: Zoom, hold?: Hold | null) => {
		if (z !== zoom) { holding.current = hold ?? null; setZoom(z); } else if (hold) resize(pageWidth(z, pane()), hold);
	};
	const zoomed = useRef(zoomTo);
	zoomed.current = zoomTo;
	// two fingers, Ctrl + wheel and a double tap, all around the point they are at
	useEffect(() => {
		const s = scroller.current!;
		const point = (x: number, y: number): Hold | null => {
			const el = document.elementFromPoint(x, y)?.closest<HTMLElement>(`.${p}pdf-page`);
			if (!el || how.current.asText) return null;
			const b = el.getBoundingClientRect();
			return { page: Number(el.dataset.page), across: (x - b.left) / b.width, down: (y - b.top) / b.height, x, y };
		};
		let pinch: { from: number; width: number; hold: Hold } | null = null;
		let tap: { at: number; x: number; y: number } | null = null;
		let wheel: ReturnType<typeof setTimeout> | undefined;
		const apart = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY) || 1;
		const middle = (t: TouchList) => [(t[0]!.clientX + t[1]!.clientX) / 2, (t[0]!.clientY + t[1]!.clientY) / 2] as const;
		const limit = (px: number) => { const one = pageWidth(1, pane()); return Math.round(Math.min(one * 4, Math.max(one / 2, px))); };
		const start = (e: TouchEvent) => {
			if (e.touches.length !== 2) return;
			tap = null;
			const hold = point(...middle(e.touches));
			if (hold && live.current) pinch = { from: apart(e.touches), width: live.current, hold };
		};
		const move = (e: TouchEvent) => {
			if (!pinch || e.touches.length !== 2) return;
			if (e.cancelable) e.preventDefault();
			const [x, y] = middle(e.touches);
			pinch.hold = { ...pinch.hold, x, y };
			resize(limit(pinch.width * (apart(e.touches) / pinch.from)), pinch.hold);
		};
		const end = (e: TouchEvent) => {
			if (pinch) { const { hold } = pinch; pinch = null; zoomed.current(settleZoom(live.current, pane()), hold); return; }
			const t = e.changedTouches[0];
			if (!t || e.type === "touchcancel" || e.touches.length || (e.target as Element).closest?.("button")) { tap = null; return; }
			if (tap && e.timeStamp - tap.at < 300 && Math.hypot(t.clientX - tap.x, t.clientY - tap.y) < 30) {
				tap = null;
				const hold = point(t.clientX, t.clientY);
				if (hold) { e.preventDefault(); zoomed.current(how.current.zoom === "text" ? 2 : "text", hold); }
			} else tap = { at: e.timeStamp, x: t.clientX, y: t.clientY };
		};
		const spin = (e: WheelEvent) => {
			if (!e.ctrlKey) return;
			e.preventDefault();
			const hold = point(e.clientX, e.clientY);
			if (!hold || !live.current) return;
			resize(limit(live.current * Math.exp(-e.deltaY * 0.002)), hold);
			clearTimeout(wheel);
			wheel = setTimeout(() => zoomed.current(settleZoom(live.current, pane()), hold), 220);
		};
		s.addEventListener("touchstart", start, { passive: true });
		s.addEventListener("touchmove", move, { passive: false });
		s.addEventListener("touchend", end, { passive: false });
		s.addEventListener("touchcancel", end, { passive: false });
		s.addEventListener("wheel", spin, { passive: false });
		return () => {
			clearTimeout(wheel);
			s.removeEventListener("touchstart", start); s.removeEventListener("touchmove", move); s.removeEventListener("touchend", end);
			s.removeEventListener("touchcancel", end); s.removeEventListener("wheel", spin);
		};
	}, [p, resize]);

	return {
		scroller, zoom, zoomTo, drawn, keep, narrow: wide === "narrow", roomy: wide === "roomy",
		/** The width the words' pictures are drawn at in Read as text. */
		textWidth: drawn ? Math.min(scroller.current?.clientWidth || 600, 680) - 32 : 0,
		scrolled: () => { const s = scroller.current; if (s && live.current && s.clientHeight > 60) place.current = placeOf(pages(), s.scrollTop); },
		/** Goes to a page; `later` when the pages themselves are about to change (leaving Read as text). */
		go: (n: number, later = false) => { place.current = { page: n, part: 0 }; if (!later) keep(); },
	};
}
