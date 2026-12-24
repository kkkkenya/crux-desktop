"use client";

/**
 * One page of a PDF for Crux's file viewer, drawn as it is (PdfPage) or as its own words at a normal size (TextPage).
 * Shared with Crux Web (study/tools/sync-tutor.js). `p` is the app's class prefix ("" on the web, "crux-" here); the
 * two apps run different versions of pdf.js, so its library comes in as a prop. A file's words are drawn as text, never HTML.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { drawScale, readBlocks, type Word } from "./size.ts";

interface Viewport { width: number; height: number; transform: number[] }
interface PdfPageLike {
	getViewport(o: { scale: number }): Viewport;
	getTextContent(): Promise<{ items: unknown[] }>;
	streamTextContent(): unknown;
	render(o: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<unknown>; cancel(): void };
}
export interface PdfDocLike { numPages: number; getPage(n: number): Promise<unknown> }
interface TextLayerLike { cancel(): void; render(): Promise<unknown> }
/** pdf.js's TextLayer class, whichever version the app runs. */
export type MakeTextLayer = (o: { textContentSource: unknown; container: HTMLElement; viewport: unknown }) => TextLayerLike;
const pageOf = (doc: PdfDocLike, n: number) => doc.getPage(n) as Promise<PdfPageLike>;

// Each page's own shape (height / width), once read: pages of one file differ (a landscape cover, photos of a paper joined
// into one PDF), and a box shaped like page 1 squashed them (Track H2). Until a page is read its box takes page 1's shape;
// your place is put back when the boxes above you change size.
const shapes = new WeakMap<PdfDocLike, Map<number, number>>();

interface PageProps { p: string; doc: PdfDocLike; n: number; width: number; onSeen: (n: number) => void; onShape: () => void; hit: string }

/** A page is as wide as --page-w says (set on the scroller, so a drag stretches it without React), and is drawn sharply at `width`, the size it settled on. */
export function PdfPage({ p, doc, n, width, ratio, onSeen, onShape, hit, layer: makeLayer, children }: PageProps & { ratio: number; layer: MakeTextLayer; children?: ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const text = useRef<HTMLDivElement>(null);
	const [own, setOwn] = useState(() => shapes.get(doc)?.get(n) ?? ratio);
	const [near, setNear] = useState(false);
	const [failed, setFailed] = useState(false);
	useLayoutEffect(() => { onShape(); }, [own, onShape]);
	useEffect(() => {
		const el = box.current!;
		const root = el.closest(`.${p}pdf-scroll`);
		// pages far from view give their canvas back: a long book would otherwise run a phone out of memory
		const io = new IntersectionObserver(([e]) => setNear(Boolean(e?.isIntersecting)), { root, rootMargin: "1200px 0px" });
		// the page you're on is the one across the middle of the viewer: a page taller than the window is never half in view
		const seen = new IntersectionObserver(([e]) => { if (e?.isIntersecting) onSeen(n); }, { root, rootMargin: "-50% 0px -50% 0px", threshold: 0 });
		io.observe(el); seen.observe(el);
		return () => { io.disconnect(); seen.disconnect(); };
	}, [p, n, onSeen]);
	useEffect(() => {
		if (!near) {
			if (canvas.current?.width) { canvas.current.width = 0; canvas.current.height = 0; text.current?.replaceChildren(); }
			return;
		}
		if (!width) return;
		let gone = false;
		let task: { cancel(): void } | undefined;
		let layer: TextLayerLike | undefined;
		pageOf(doc, n).then((page) => {
			const t = text.current;
			if (gone || !t) return;
			const one = page.getViewport({ scale: 1 });
			const shape = one.height / one.width;
			if (!shapes.has(doc)) shapes.set(doc, new Map());
			shapes.get(doc)!.set(n, shape);
			setOwn(shape);
			const scale = width / one.width;
			const viewport = page.getViewport({ scale: scale * drawScale({ width, ratio: shape, dpr: window.devicePixelRatio }) });
			// drawn aside and swapped in: the old picture stays, stretched, until the sharp one is ready
			const fresh = document.createElement("canvas");
			fresh.width = viewport.width; fresh.height = viewport.height;
			const drawing = page.render({ canvas: fresh, canvasContext: fresh.getContext("2d")!, viewport });
			task = drawing;
			drawing.promise.then(() => {
				const c = canvas.current;
				if (gone || !c) return;
				c.width = fresh.width; c.height = fresh.height;
				c.getContext("2d")!.drawImage(fresh, 0, 0);
				fresh.width = 0;
				setFailed(false);
			}).catch((e: { name?: string }) => { if (!gone && e?.name !== "RenderingCancelledException") setFailed(true); });
			// the text, invisible over the picture, so it can be selected
			t.replaceChildren();
			t.style.setProperty("--scale-factor", String(scale));
			t.style.setProperty("--total-scale-factor", String(scale));
			layer = makeLayer({ textContentSource: page.streamTextContent(), container: t, viewport: page.getViewport({ scale }) });
			layer.render().then(() => t.dispatchEvent(new Event("drawn"))).catch(() => {});
		}).catch(() => { if (!gone) setFailed(true); });
		return () => { gone = true; task?.cancel(); layer?.cancel(); };
	}, [near, width, doc, n, makeLayer]);
	// what Find found on this page, lit in the text layer
	useEffect(() => {
		const t = text.current!;
		const light = () => t.querySelectorAll("span").forEach((x) => x.classList.toggle(`${p}pdf-hit`, Boolean(hit) && (x.textContent ?? "").toLowerCase().includes(hit)));
		light();
		t.addEventListener("drawn", light);
		return () => t.removeEventListener("drawn", light);
	}, [p, hit]);
	return (
		<div ref={box} className={`${p}pdf-page`} data-page={n} style={{ height: `calc(var(--page-w) * ${own})` }}>
			<canvas ref={canvas} aria-label={`Page ${n}`} />
			<div ref={text} className="textLayer" />
			{failed && <p role="alert" className={`${p}pdf-lost`}>This page could not be drawn.</p>}
			{children}
		</div>
	);
}

// ---------------------------------------------------------------- Read as text

/** A page's words, their places counted from the bottom left as you see it (a turned page is turned first). */
const kept = new WeakMap<PdfDocLike, Map<number, { items: Word[]; width: number; height: number }>>();
export async function wordsOf(doc: PdfDocLike, n: number) {
	if (!kept.has(doc)) kept.set(doc, new Map());
	const m = kept.get(doc)!;
	const had = m.get(n);
	if (had) return had;
	const page = await pageOf(doc, n);
	const { width, height, transform } = page.getViewport({ scale: 1 });
	const [a = 1, b = 0, c = 0, d = -1, e = 0, f = 0] = transform;
	const items = (await page.getTextContent()).items.filter((i): i is Word => typeof (i as Word).str === "string").map((i) => {
		const x = i.transform[4] ?? 0, y = i.transform[5] ?? 0;
		return { str: i.str, width: i.width, height: i.height, transform: [0, 0, 0, i.height, a * x + c * y + e, height - (b * x + d * y + f)] };
	});
	const words = { items, width, height };
	m.set(n, words);
	return words;
}
const blank = (c: HTMLCanvasElement) => {
	const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
	for (let i = 0; i < data.length; i += 4 * 7) if (data[i]! < 235 || data[i + 1]! < 235 || data[i + 2]! < 235) return false;
	return true;
};
/** Slices of a page as canvases; null for one with nothing on it. */
async function slices(doc: PdfDocLike, n: number, width: number, cuts: [number, number][]) {
	const page = await pageOf(doc, n);
	const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * Math.min(window.devicePixelRatio || 1, 2) });
	const whole = document.createElement("canvas");
	whole.width = viewport.width; whole.height = viewport.height;
	await page.render({ canvas: whole, canvasContext: whole.getContext("2d")!, viewport }).promise;
	const made = cuts.map(([from, to]) => {
		const c = document.createElement("canvas");
		c.width = whole.width; c.height = Math.max(1, Math.round((to - from) * whole.height));
		c.getContext("2d")!.drawImage(whole, 0, -Math.round(from * whole.height));
		return blank(c) ? null : c;
	});
	whole.width = 0;
	return made;
}
function Picture({ p, canvas, page }: { p: string; canvas: HTMLCanvasElement; page: number }) {
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => { box.current?.replaceChildren(canvas); }, [canvas]);
	return <div ref={box} className={`${p}pdf-slice`} role="img" aria-label={`Picture from page ${page}`} />;
}
function Lit({ text, hit }: { text: string; hit: string }): ReactNode {
	const at = hit ? text.toLowerCase().indexOf(hit) : -1;
	return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + hit.length)}</mark><Lit text={text.slice(at + hit.length)} hit={hit} /></>;
}
interface Shown { text?: string; canvas?: HTMLCanvasElement; scan?: boolean }

/** A page's own words at a normal size, for a small screen, with the figures between them cut out of the page as pictures. */
export function TextPage({ p, doc, n, width, onSeen, onShape, hit, onPage, button }: PageProps & { onPage: (n: number) => void; button: string }) {
	const box = useRef<HTMLElement>(null);
	const [near, setNear] = useState(false);
	const [blocks, setBlocks] = useState<Shown[] | "lost" | null>(null);
	useEffect(() => {
		const el = box.current!;
		const root = el.closest(`.${p}pdf-scroll`);
		const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) setNear(true); }, { root, rootMargin: "800px 0px" });
		// words can be short, with several pages in view: the one you're on is the one near the top
		const seen = new IntersectionObserver(([e]) => { if (e?.isIntersecting) onSeen(n); }, { root, rootMargin: "-15% 0px -85% 0px", threshold: 0 });
		io.observe(el); seen.observe(el);
		return () => { io.disconnect(); seen.disconnect(); };
	}, [p, n, onSeen]);
	useEffect(() => {
		if (!near || !width || blocks) return;
		let gone = false;
		(async () => {
			const w = await wordsOf(doc, n);
			const list = readBlocks(w.items, w.height);
			const cuts = list.length ? list.flatMap((b) => (b.picture ? [b.picture] : [])) : [[0, 1] as [number, number]];
			const made = cuts.length ? await slices(doc, n, width, cuts) : [];
			const pictures = (c: HTMLCanvasElement | null | undefined): Shown[] => (c ? [{ canvas: c }] : []);
			const out: Shown[] = list.length ? list.flatMap((b) => (b.picture ? pictures(made.shift()) : [{ text: b.text ?? "" }])) : [{ scan: true }, ...made.flatMap(pictures)];
			if (!gone) setBlocks(out);
		})().catch(() => { if (!gone) setBlocks("lost"); });
		return () => { gone = true; };
	}, [near, width, doc, n, blocks]);
	useLayoutEffect(() => { onShape(); }, [blocks, onShape]);
	return (
		<section ref={box} className={`${p}pdf-page is-text`} data-page={n} aria-label={`Page ${n}`} aria-busy={!blocks}>
			<h3>Page {n}</h3>
			{blocks === "lost" && <p>Couldn&apos;t read this page. See it as it is instead.</p>}
			{Array.isArray(blocks) && blocks.map((b, i) => {
				if (b.scan) return <p key={i}>This page is a scan, so there are no words to show.</p>;
				return b.canvas ? <Picture key={i} p={p} canvas={b.canvas} page={n} /> : <p key={i}><Lit text={b.text ?? ""} hit={hit} /></p>;
			})}
			{blocks && <button type="button" className={button} onClick={() => onPage(n)}>See page {n}</button>}
		</section>
	);
}
