"use client";

/**
 * Crux's own file viewer (2026-11-16), the same as Crux web's (study/web/src/PdfViewer.jsx):
 * a unit's PDFs and marking schemes open inside Crux, each in a tab. Collapsed, the tabs
 * wait in a dock, and the file you were reading stays small and live at the top of the
 * notes panel (the mini reader), with page arrows and Continue reading. Open, it sits beside the page: a handle
 * takes it to small, half or full (lib/pdf-view, the same files Crux web runs).
 *
 * Each file is read once and kept in memory (docs below), shared by the full viewer and
 * the mini reader, so switching between them never loads it again. The open tabs and the
 * page each one was on are kept on this computer.
 *
 * Text selected in a PDF, or in a marking scheme (its own script posts the selection,
 * electron/solution-page.cjs), can go straight to the unit's notes: "Add to notes".
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FileCheck2Icon, FileTextIcon, MessageCircleQuestionIcon, MinusIcon, NotebookPenIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { cruxBridge } from "@/components/crux-study";
import type { CruxBridge } from "@/components/crux-hub";
import { INSERT_TEXT_EVENT } from "@/components/path-input";
import { PdfPage, TextPage, type MakeTextLayer } from "@/lib/pdf-view/page";
import { nextZoom, type Span } from "@/lib/pdf-view/size";
import { usePanel } from "@/lib/pdf-view/use-panel";
import { spanNear, useZoom, zoomName } from "@/lib/pdf-view/use-zoom";

// ---------------------------------------------------------------- open tabs (kept on this computer)

export interface ReaderTab { path: string; name: string; kind: "pdf" | "html" | "image"; page: number }
interface ReaderState { tabs: ReaderTab[]; active: string | null; expanded: boolean; jump: number }

const KEY = "crux:open-files";
const MAX_TABS = 8;
const listeners = new Set<() => void>();
let state: ReaderState = { tabs: [], active: null, expanded: false, jump: 0 };
let loaded = false;

function load(): void {
	if (loaded || typeof window === "undefined") return;
	loaded = true;
	try {
		const tabs = (JSON.parse(localStorage.getItem(KEY) || "[]") as ReaderTab[])
			.filter((t) => t && typeof t.path === "string" && (t.kind === "pdf" || t.kind === "html" || t.kind === "image")).slice(0, MAX_TABS);
		state = { ...state, tabs, active: tabs[0]?.path ?? null };
	} catch { /* storage blocked: start with no tabs */ }
}
function set(next: Partial<ReaderState>): void {
	state = { ...state, ...next };
	try { localStorage.setItem(KEY, JSON.stringify(state.tabs)); } catch { /* storage blocked */ }
	for (const l of listeners) l();
}
const subscribe = (l: () => void) => { load(); listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => { load(); return state; };
const serverSnapshot = () => state;

/** "EMM 302 notes [12].pdf" → "EMM 302 notes". */
export const shortName = (name: string) => String(name || "File").replace(/ \[\d+\](?=\.[^.]+$)/, "").replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ").trim();
/** The unit a Hub file belongs to: the folder under Crux\Hub. */
export function unitOfPath(path: string): string | null {
	const parts = path.split(/[\\/]+/);
	const i = parts.findIndex((p, k) => p === "Hub" && parts[k - 1] === "Crux");
	const unit = i >= 0 ? parts[i + 1] : undefined;
	return unit && /^[A-Z]{2,5} ?\d{3}[A-Z]?$/.test(unit) ? unit : null;
}
/** The tabs after opening a file: it goes first, nothing twice, eight at most. */
export function withOpened(tabs: readonly ReaderTab[], tab: ReaderTab): ReaderTab[] {
	return [tab, ...tabs.filter((t) => t.path !== tab.path)].slice(0, MAX_TABS);
}

/** The message "Ask the tutor" starts: the passage quoted, with its file and page, then room for the question. */
export function askText(text: string, tab: Pick<ReaderTab, "name" | "kind" | "page">): string {
	const NL = String.fromCharCode(10);
	const where = `${shortName(tab.name)}${tab.kind === "pdf" ? `, page ${tab.page}` : ""}`;
	const quoted = text.trim().slice(0, 2000).split(String.fromCharCode(13)).join("").split(NL).map((l) => `> ${l}`).join(NL);
	return `About this passage from ${where}:${NL}${quoted}${NL}${NL}`;
}

/** Open a saved Hub file in Crux's viewer, at a page for PDFs. */
export function openInCrux(file: { path: string; name?: string; page?: number | null; kind?: ReaderTab["kind"] }): void {
	load();
	const kind: ReaderTab["kind"] = file.kind ?? (/\.html?$/i.test(file.path) ? "html" : /\.(?:jpe?g|png|webp)$/i.test(file.path) ? "image" : "pdf");
	const before = state.tabs.find((t) => t.path === file.path);
	const tab: ReaderTab = { path: file.path, name: file.name || file.path.split(/[\\/]/).pop() || "File", kind, page: file.page && file.page > 0 ? file.page : before?.page ?? 1 };
	const tabs = withOpened(state.tabs, tab);
	for (const t of state.tabs) if (!tabs.some((k) => k.path === t.path)) dropDoc(t.path); // the oldest fell off: free it
	set({ tabs, active: tab.path, expanded: true, jump: state.jump + 1 });
}
const activate = (path: string, keepSmall = false) => set({ active: path, jump: state.jump + 1, ...(keepSmall ? {} : { expanded: true }) });
const collapse = () => set({ expanded: false });
/** Puts the open file back in its tab. */
export const putAwayReader = collapse;
function closeTab(path: string): void {
	dropDoc(path);
	const tabs = state.tabs.filter((t) => t.path !== path);
	set({ tabs, active: state.active === path ? tabs[0]?.path ?? null : state.active, expanded: tabs.length ? state.expanded : false });
}
const setPage = (path: string, page: number) => {
	if (state.tabs.some((t) => t.path === path && t.page !== page)) set({ tabs: state.tabs.map((t) => (t.path === path ? { ...t, page } : t)) });
};

// ---------------------------------------------------------------- the memory cache: each file read once

type Pdf = typeof import("pdfjs-dist");
type PdfDoc = Awaited<ReturnType<Pdf["getDocument"]>["promise"]>;
type Loaded = { kind: "pdf"; doc: PdfDoc; lib: Pdf; ratio: number } | { kind: "html"; html: string; safe: boolean } | { kind: "image"; url: string };

let pdfjs: Promise<Pdf> | null = null;
function pdfLib(): Promise<Pdf> {
	pdfjs ??= import("pdfjs-dist").then((lib) => {
		lib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
		return lib;
	});
	return pdfjs;
}
/** A plain sentence for a PDF the viewer cannot open (pdf.js names its errors in English). */
function openProblem(err: Error | undefined): string {
	const name = err?.name ?? "";
	const message = (err?.message ?? "").toLowerCase();
	if (name === "PasswordException" || message.includes("password")) {
		return "This PDF is password-protected, so Crux can't open it. Remove the password in your PDF app, then open it again.";
	}
	if (name === "InvalidPDFException" || message.includes("invalid pdf")) {
		return "This file is damaged or is not a PDF, so it can't be shown. Download or export it again.";
	}
	if (name === "MissingPDFException" || message.includes("missing pdf")) {
		return "This file could not be found. It may have been moved or deleted.";
	}
	return "This file could not be opened. Try again, or open it in your PDF app.";
}
const docs = new Map<string, Promise<Loaded>>();
/** A file the app's own server hands out (a session's original PDF or photo, /api/chats/:id/documents/:n/original). */
async function fetchDoc(path: string): Promise<Loaded> {
	const res = await fetch(path, { cache: "no-store" });
	if (!res.ok) throw Object.assign(new Error("missing pdf"), { name: "MissingPDFException" });
	const type = res.headers.get("content-type") ?? "";
	if (type.startsWith("image/")) return { kind: "image", url: URL.createObjectURL(await res.blob()) };
	const lib = await pdfLib();
	const doc = await lib.getDocument({ data: new Uint8Array(await res.arrayBuffer()) }).promise;
	const first = (await doc.getPage(1)).getViewport({ scale: 1 });
	return { kind: "pdf", doc, lib, ratio: first.height / first.width };
}
export function loadDoc(bridge: CruxBridge | undefined, path: string): Promise<Loaded> {
	let p = docs.get(path);
	if (!p) {
		p = (async (): Promise<Loaded> => {
			if (path.startsWith("/api/")) return fetchDoc(path);
			if (!bridge?.bytes) throw new Error("This file opens in the Crux desktop app.");
			const reply = await bridge.bytes(path);
			if (!reply.ok) throw new Error(reply.error);
			const { bytes, kind, safe } = reply.value;
			if (kind === "html") return { kind, html: new TextDecoder().decode(bytes), safe };
			const lib = await pdfLib();
			const doc = await lib.getDocument({ data: bytes }).promise;
			const first = (await doc.getPage(1)).getViewport({ scale: 1 });
			return { kind: "pdf", doc, lib, ratio: first.height / first.width };
		})().catch((err) => { docs.delete(path); throw err; });
		docs.set(path, p);
	}
	return p;
}
function dropDoc(path: string): void {
	const p = docs.get(path);
	docs.delete(path);
	void p?.then((d) => { if (d.kind === "pdf") void d.doc.loadingTask.destroy(); else if (d.kind === "image") URL.revokeObjectURL(d.url); }).catch(() => {});
}
const texts = new WeakMap<PdfDoc, Map<number, string>>();
async function pageText(doc: PdfDoc, n: number): Promise<string> {
	let m = texts.get(doc);
	if (!m) { m = new Map(); texts.set(doc, m); }
	if (!m.has(n)) {
		const content = await (await doc.getPage(n)).getTextContent();
		m.set(n, content.items.map((it) => ("str" in it ? it.str : "")).join(" ").replace(/\s+/g, " ").toLowerCase());
	}
	return m.get(n)!;
}

// ---------------------------------------------------------------- the full viewer

function PdfReader({ doc, lib, ratio, tab, lookFor }: { doc: PdfDoc; lib: Pdf; ratio: number; tab: ReaderTab; lookFor?: string }) {
	const first = Math.min(Math.max(tab.page || 1, 1), doc.numPages);
	const [at, setAt] = useState(first);
	const [asText, setAsText] = useState(false);
	const [span, setSpan] = useState<Span | null>(null);
	const [goTo, setGoTo] = useState("");
	const [find, setFind] = useState("");
	const [finding, setFinding] = useState(false); // on a narrow panel the find box takes the row
	const [found, setFound] = useState<{ q: string; page?: number; none?: boolean; looking?: number } | null>(null);
	const findBox = useRef<HTMLInputElement>(null);
	const { scroller, zoom, zoomTo, drawn, textWidth, keep, go, scrolled, narrow, roomy } = useZoom({ p: "crux-", doc, ratio, span, asText, start: first });
	const goRef = useRef(go);
	goRef.current = go;
	const layer = useCallback<MakeTextLayer>((o) => new lib.TextLayer(o as ConstructorParameters<Pdf["TextLayer"]>[0]), [lib]);
	useEffect(() => {
		let gone = false;
		void spanNear(doc, first).then((words) => { if (!gone) setSpan(words); });
		return () => { gone = true; };
	}, [doc, first]);
	useEffect(() => { setPage(tab.path, at); }, [at, tab.path]);
	// Opened for a passage (the context sidebar): the first page whose text has it, marked like a search.
	useEffect(() => {
		const q = (lookFor ?? "").trim().toLowerCase().replace(/\s+/g, " ");
		if (!span || !q) return;
		let gone = false;
		void (async () => {
			// from the cited page on (a cited page that has the words wins), wrapping round to the start
			for (let i = 0; i < doc.numPages && !gone; i++) {
				const n = ((first - 1 + i) % doc.numPages) + 1;
				try { if ((await pageText(doc, n)).includes(q)) { if (!gone) { setFound({ q, page: n }); goRef.current(n); } return; } } catch { /* skipped */ }
			}
		})();
		return () => { gone = true; };
	}, [span, lookFor, doc, first]);
	// Ctrl+F searches the side you're in: the file, or the session beside it (which has its own find)
	useEffect(() => {
		const viewer = scroller.current?.closest(".crux-pdfview");
		let inFile = true;
		const where = (e: Event) => { inFile = Boolean(viewer?.contains(e.target as Node)); };
		const key = (e: KeyboardEvent) => {
			if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
			if (!inFile && !document.body.classList.contains("pdf-open")) return;
			e.preventDefault(); e.stopImmediatePropagation(); setFinding(true);
			requestAnimationFrame(() => { findBox.current?.focus(); findBox.current?.select(); });
		};
		window.addEventListener("keydown", key, true);
		document.addEventListener("pointerdown", where, true);
		document.addEventListener("focusin", where);
		return () => { window.removeEventListener("keydown", key, true); document.removeEventListener("pointerdown", where, true); document.removeEventListener("focusin", where); };
	}, [scroller]);
	const search = async (e: React.FormEvent) => {
		e.preventDefault();
		const q = find.trim().toLowerCase().replace(/\s+/g, " ");
		if (!q) return;
		const from = found?.q === q && found.page ? found.page : at - 1;
		for (let i = 1; i <= doc.numPages; i++) {
			const n = ((from + i - 1) % doc.numPages) + 1;
			if (i % 10 === 1) setFound({ q, looking: n });
			try { if ((await pageText(doc, n)).includes(q)) { setFound({ q, page: n }); go(n); return; } } catch { /* a page that won't load is skipped */ }
		}
		setFound({ q, none: true });
	};
	const hit = found?.page ? found.q : "";
	const finder = (
		<form className="crux-pdf-find" role="search" onSubmit={(e) => void search(e)}>
			<SearchIcon aria-hidden />
			<input ref={findBox} value={find} autoFocus={narrow} onChange={(e) => { setFind(e.target.value); setFound(null); }} placeholder="Find in file" aria-label="Find in this file"
				onKeyDown={(e) => { if (narrow && e.key === "Escape") { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setFinding(false); } }} />
			{found && <span role="status">{found.looking ? `p. ${found.looking}…` : found.none ? "Not found" : `p. ${found.page} · Enter for next`}</span>}
		</form>
	);
	return (
		<>
			{narrow && finding ? (
				<div className="crux-pdf-tools">{finder}<button type="button" className="crux-iconbtn" aria-label="Close search" onClick={() => { setFinding(false); setFound(null); }}><XIcon /></button></div>
			) : (
				<div className="crux-pdf-tools">
					{!narrow && <button type="button" className="crux-iconbtn" aria-label="Previous page" disabled={at <= 1} onClick={() => go(at - 1)}><ChevronLeftIcon /></button>}
					<form className="crux-pdf-goto" onSubmit={(e) => { e.preventDefault(); const n = Math.round(Number(goTo)); if (n >= 1 && n <= doc.numPages) go(n); setGoTo(""); }}>
						<input inputMode="numeric" value={goTo} onChange={(e) => setGoTo(e.target.value.replace(/\D/g, ""))} placeholder={String(at)} aria-label={`Go to page (1 to ${doc.numPages})`} title="Type a page and press Enter" />
						<span>/ {doc.numPages}</span>
					</form>
					{!narrow && <button type="button" className="crux-iconbtn" aria-label="Next page" disabled={at >= doc.numPages} onClick={() => go(at + 1)}><ChevronRightIcon /></button>}
					<span className="crux-pdf-zoom" role="group" aria-label="Zoom">
						<button type="button" className="crux-iconbtn" aria-label="Smaller" disabled={asText || zoom === "page"} onClick={() => zoomTo(nextZoom(zoom, -1))}><MinusIcon /></button>
						<button type="button" className="crux-pdf-zoomname" aria-label={`${zoomName(zoom)}: back to text width`} title="Back to text width" disabled={asText} onClick={() => zoomTo("text")}>{zoomName(zoom)}</button>
						<button type="button" className="crux-iconbtn" aria-label="Larger" disabled={asText || (typeof zoom === "number" && zoom >= 2)} onClick={() => zoomTo(nextZoom(zoom, 1))}><PlusIcon /></button>
					</span>
					<button type="button" className="crux-pdf-astext" aria-pressed={asText} aria-label={roomy ? undefined : "Read as text"} title="Read as text" onClick={() => setAsText((x) => !x)}><b aria-hidden>Aa</b>{roomy && <span>Read as text</span>}</button>
					{narrow ? <button type="button" className="crux-iconbtn" aria-label="Find in this file" onClick={() => setFinding(true)}><SearchIcon /></button> : finder}
				</div>
			)}
			<div className={`crux-pdf-scroll${asText ? " is-text" : ""}`} ref={scroller} onScroll={scrolled} data-crux-reader-text tabIndex={0} role="region" aria-label="Pages">
				{asText && <p className="crux-pdf-textnote">Formulas and side-by-side columns can come out jumbled here. Check them on the page.</p>}
				{Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (asText
					? <TextPage key={`t${n}`} p="crux-" doc={doc} n={n} width={textWidth} onSeen={setAt} onShape={keep} hit={hit} button="crux-pdf-see" onPage={(to) => { go(to, true); setAsText(false); }} />
					: <PdfPage key={n} p="crux-" doc={doc} n={n} width={drawn} ratio={ratio} onSeen={setAt} onShape={keep} hit={hit} layer={layer} />
				))}
			</div>
		</>
	);
}

function HtmlReader({ html, tab }: { html: string; tab: ReaderTab }) {
	return (
		<div className="crux-pdf-scroll crux-html-scroll">
			<iframe title={shortName(tab.name)} sandbox="allow-scripts" srcDoc={html} className="crux-html-page" data-crux-frame={tab.path} />
		</div>
	);
}

function ImageReader({ url, tab }: { url: string; tab: Pick<ReaderTab, "name"> }) {
	const [zoom, setZoom] = useState(1);
	return (
		<>
			<div className="crux-pdf-tools">
				<button type="button" className="crux-iconbtn" aria-label="Smaller" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><MinusIcon /></button>
				<button type="button" className="crux-iconbtn" aria-label="Larger" onClick={() => setZoom((z) => Math.min(4, z + 0.25))}><PlusIcon /></button>
			</div>
			<div className="crux-pdf-scroll">
				{/* eslint-disable-next-line @next/next/no-img-element -- a local photo from a blob URL */}
				<img src={url} alt={shortName(tab.name)} className="crux-image-page" style={{ width: `${Math.round(zoom * 100)}%` }} />
			</div>
		</>
	);
}

/** One file shown inside another panel (the context sidebar): the same readers as the viewer's tabs, at a page or a passage. */
export function SourceView({ path, name, page, lookFor }: { path: string; name: string; page?: number | null; lookFor?: string }) {
	const [doc, setDoc] = useState<Loaded | null>(null);
	const [problem, setProblem] = useState("");
	useEffect(() => {
		let gone = false;
		setDoc(null); setProblem("");
		loadDoc(cruxBridge(), path).then((d) => { if (!gone) setDoc(d); }).catch((err: Error) => { if (!gone) setProblem(openProblem(err)); });
		return () => { gone = true; };
	}, [path]);
	if (problem) return <div className="crux-pdf-scroll"><p role="alert" className="crux-pdf-note">{problem}</p></div>;
	if (!doc) return <div className="crux-pdf-scroll"><div className="crux-pdf-loading"><div className="crux-skeleton" /><p>Opening…</p></div></div>;
	if (doc.kind === "image") return <ImageReader url={doc.url} tab={{ name }} />;
	if (doc.kind === "html") return <div className="crux-pdf-scroll"><p className="crux-pdf-note">Open this page in the viewer.</p></div>;
	const tab: ReaderTab = { path, name, kind: "pdf", page: page && page > 0 ? Math.min(page, doc.doc.numPages) : 1 };
	return <PdfReader key={`${path}:${tab.page}:${lookFor ?? ""}`} lib={doc.lib} doc={doc.doc} ratio={doc.ratio} tab={tab} lookFor={lookFor} />;
}

function Reader({ bridge, tab }: { bridge: CruxBridge; tab: ReaderTab }) {
	const [doc, setDoc] = useState<Loaded | null>(null);
	const [problem, setProblem] = useState("");
	useEffect(() => {
		let gone = false;
		setDoc(null); setProblem("");
		loadDoc(bridge, tab.path).then((d) => { if (!gone) setDoc(d); }).catch((err: Error) => { if (!gone) setProblem(openProblem(err)); });
		return () => { gone = true; };
	}, [bridge, tab.path]);
	if (problem) return <div className="crux-pdf-scroll"><p role="alert" className="crux-pdf-note">{problem}</p></div>;
	if (!doc) return <div className="crux-pdf-scroll"><div className="crux-pdf-loading"><div className="crux-skeleton" /><p>Opening{tab.kind === "pdf" && tab.page > 1 ? ` at page ${tab.page}` : ""}…</p></div></div>;
	if (doc.kind === "image") return <ImageReader url={doc.url} tab={tab} />;
	if (doc.kind === "html") {
		if (!doc.safe) {
			return (
				<div className="crux-pdf-scroll">
					<p className="crux-pdf-note">This page was not made by Crux, so it opens in your browser. <button type="button" className="underline" onClick={() => void bridge.openLocal?.(tab.path, null)}>Open it</button></p>
				</div>
			);
		}
		return <HtmlReader html={doc.html} tab={tab} />;
	}
	return <PdfReader lib={doc.lib} doc={doc.doc} ratio={doc.ratio} tab={tab} />;
}

// ---------------------------------------------------------------- the mini reader in the notes panel

function Mini({ bridge, tabs, tab, onOpen }: { bridge: CruxBridge; tabs: ReaderTab[]; tab: ReaderTab; onOpen: () => void }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const box = useRef<HTMLButtonElement>(null);
	const [info, setInfo] = useState<{ pages: number } | null>(null);
	const [html, setHtml] = useState<string | null>(null);
	const [image, setImage] = useState<string | null>(null);
	const [problem, setProblem] = useState("");
	const [turn, setTurn] = useState<"" | "next" | "prev">("");
	const page = tab.page || 1;
	useEffect(() => {
		let gone = false;
		let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
		setProblem("");
		loadDoc(bridge, tab.path).then(async (d) => {
			if (gone) return;
			if (d.kind === "image") { setHtml(null); setInfo(null); setImage(d.url); return; }
			setImage(null);
			if (d.kind === "html") { setHtml(d.safe ? d.html : null); setInfo(null); return; }
			setHtml(null);
			setInfo({ pages: d.doc.numPages });
			const p = await d.doc.getPage(Math.min(page, d.doc.numPages));
			const c = canvas.current;
			if (gone || !c) return;
			const width = box.current?.clientWidth || 300;
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			const vp = p.getViewport({ scale: (width / p.getViewport({ scale: 1 }).width) * dpr });
			c.width = vp.width; c.height = vp.height;
			task = p.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport: vp });
			await task.promise.catch(() => {});
		}).catch((err: Error) => { if (!gone) setProblem(openProblem(err)); });
		return () => { gone = true; task?.cancel(); };
	}, [bridge, tab.path, page]);
	const go = (n: number) => { if (!info || n < 1 || n > info.pages) return; setTurn(n > page ? "next" : "prev"); setPage(tab.path, n); };
	return (
		<section className="crux-mini" aria-label={`Reading ${shortName(tab.name)}`} data-testid="crux-mini-reader">
			<div className="crux-mini-head">
				<span className="crux-mini-live" aria-hidden />
				<span className="crux-mini-name" title={shortName(tab.name)}>{shortName(tab.name)}</span>
				<button type="button" className="crux-iconbtn" aria-label={`Close ${shortName(tab.name)}`} onClick={() => closeTab(tab.path)}><XIcon /></button>
			</div>
			<button type="button" ref={box} className={`crux-mini-page ${turn}`} key={`${tab.path}:${page}`} onClick={() => { onOpen(); activate(tab.path); }} aria-label={tab.kind === "pdf" ? `Continue reading at page ${page}` : "Continue reading"}>
				{tab.kind === "pdf" ? <canvas ref={canvas} /> : image ? <img src={image} alt="" className="crux-mini-html" /> : html ? <iframe title="" tabIndex={-1} aria-hidden sandbox="" srcDoc={html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")} className="crux-mini-html" /> : null}
				{problem && <span className="crux-mini-problem">{problem}</span>}
				<span className="crux-mini-go"><FileTextIcon aria-hidden /> Continue reading</span>
			</button>
			{tab.kind === "pdf" && (
				<div className="crux-mini-foot">
					<button type="button" className="crux-iconbtn" aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeftIcon /></button>
					<span className="crux-mini-at">p. {page}{info ? ` / ${info.pages}` : ""}</span>
					<button type="button" className="crux-iconbtn" aria-label="Next page" disabled={!info || page >= info.pages} onClick={() => go(page + 1)}><ChevronRightIcon /></button>
				</div>
			)}
			{tabs.length > 1 && (
				<div className="crux-mini-tabs">
					{tabs.filter((t) => t.path !== tab.path).map((t) => (
						<button key={t.path} type="button" onClick={() => activate(t.path, true)} title={shortName(t.name)}>{shortName(t.name)}{t.kind === "pdf" ? ` · p. ${t.page || 1}` : ""}</button>
					))}
				</div>
			)}
		</section>
	);
}

// ---------------------------------------------------------------- "Add to notes" for text selected in a file

function AddToNotes({ bridge, tab }: { bridge: CruxBridge; tab: ReaderTab | undefined }) {
	const [at, setAt] = useState<{ x: number; y: number; text: string } | null>(null);
	const [said, setSaid] = useState("");
	useEffect(() => {
		// a PDF's text layer: the selection is in this document
		const look = () => {
			const sel = window.getSelection();
			const text = sel?.toString().trim() ?? "";
			const node = sel?.anchorNode ?? null;
			const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
			if (!sel || sel.rangeCount === 0 || text.length < 2 || !el?.closest("[data-crux-reader-text]")) { setAt(null); return; }
			const r = sel.getRangeAt(0).getBoundingClientRect();
			setAt({ x: Math.min(Math.max((r.left + r.right) / 2, 150), window.innerWidth - 150), y: Math.max(r.top - 40, 8), text: text.slice(0, 2000) });
		};
		const up = () => window.setTimeout(look, 0);
		// a marking scheme in its frame: its own script posts what is selected
		const message = (e: MessageEvent) => {
			const frame = document.querySelector<HTMLIFrameElement>("iframe[data-crux-frame]");
			if (!frame || e.source !== frame.contentWindow || typeof e.data?.cruxSelection !== "string") return;
			const text = e.data.cruxSelection.trim();
			if (text.length < 2) { setAt(null); return; }
			const r = frame.getBoundingClientRect();
			setAt({ x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: r.top + 12, text: text.slice(0, 2000) });
		};
		document.addEventListener("mouseup", up);
		document.addEventListener("keyup", up);
		window.addEventListener("message", message);
		return () => { document.removeEventListener("mouseup", up); document.removeEventListener("keyup", up); window.removeEventListener("message", message); };
	}, []);
	useEffect(() => { if (!said) return; const t = window.setTimeout(() => setSaid(""), 2200); return () => window.clearTimeout(t); }, [said]);
	const add = async () => {
		if (!at || !tab) return;
		const page = tab.kind === "pdf" ? ` · p. ${tab.page}` : "";
		const reply = await bridge.addNote({ text: at.text, unit: unitOfPath(tab.path), from: `${shortName(tab.name)}${page}`.slice(0, 100) }).catch(() => null);
		setAt(null);
		window.getSelection()?.removeAllRanges();
		setSaid(reply?.ok ? "Added to notes" : reply ? reply.error : "The note was not saved. Check your connection.");
		if (reply?.ok) window.dispatchEvent(new CustomEvent("crux:note-added", { detail: reply.value }));
	};
	// "Ask the tutor" (DeepTutor's Little Tutor, fixplan-e E4): the passage goes into the message box with where it came
	// from, and the student types the question beside the file (at full screen the file folds away first). Nothing is sent until they send it.
	const ask = () => {
		if (!at || !tab) return;
		const editor = document.querySelector<HTMLElement>("[data-file-path-default]");
		setAt(null);
		window.getSelection()?.removeAllRanges();
		if (!editor) { setSaid(document.querySelector("[data-testid='question-dock'], [data-question-dock]") ? "Answer the question first, then ask about this." : "Open a session first, then ask about it."); return; }
		if (document.body.classList.contains("pdf-open")) collapse();
		editor.dispatchEvent(new CustomEvent(INSERT_TEXT_EVENT, { detail: askText(at.text, tab) }));
	};
	return (
		<>
			{at && (
				<span style={{ left: at.x, top: at.y }} className="crux-addnote-bar">
					<button type="button" data-testid="reader-add-note" onMouseDown={(e) => e.preventDefault()} onClick={() => void add()} className="crux-addnote crux-glass">
						<NotebookPenIcon aria-hidden />Add to notes
					</button>
					<button type="button" data-testid="reader-ask" onMouseDown={(e) => e.preventDefault()} onClick={ask} className="crux-addnote crux-glass">
						<MessageCircleQuestionIcon aria-hidden />Ask the tutor
					</button>
				</span>
			)}
			{said && <p role="status" className="crux-addnote-said crux-glass">{said}</p>}
		</>
	);
}

// ---------------------------------------------------------------- the viewer, mounted once in the session window

const RAIL = 72; // px the Crux rail takes on the left
/** Where a put-away file lives: the small reader in the notes panel, or its tab in the dock. */
function homeBox() {
	const notes = document.getElementById("crux-reading")?.closest("aside")?.getBoundingClientRect();
	if (notes?.width) return { left: notes.left + 8, top: notes.top + 64, width: notes.width - 16, height: 200 };
	const dock = document.querySelector(".crux-pdf-dock .crux-pdf-tab")?.getBoundingClientRect();
	return dock?.width ? dock : null;
}

export function CruxReader() {
	const s = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
	const [bridge, setBridge] = useState<CruxBridge | undefined>(undefined);
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	useEffect(() => { setBridge(cruxBridge()); }, []);
	// a marking scheme the tutor saved opens here as a tab
	useEffect(() => bridge?.onOpen?.((file) => { if (file && typeof file.path === "string") openInCrux(file); }), [bridge]);
	// "Open at page" in a study guide (crux-study.tsx OpenAtButton)
	useEffect(() => {
		const open = (e: Event) => { const f = (e as CustomEvent<{ path: string; name: string; page: number | null }>).detail; if (f?.path) openInCrux(f); };
		window.addEventListener("crux:open-file", open);
		return () => window.removeEventListener("crux:open-file", open);
	}, []);
	// the notes panel's slot for the mini reader comes and goes with the panel
	useEffect(() => {
		const find = () => setSlot(document.getElementById("crux-reading"));
		find();
		window.addEventListener("crux:notes-panel", find);
		return () => window.removeEventListener("crux:notes-panel", find);
	}, []);
	const view = useRef<HTMLDivElement>(null);
	const shown = Boolean(bridge?.bytes && s.expanded && s.tabs.length);
	const { layout, stop, modal, leaving, minimise, moveTo, fromHome, handle } = usePanel({ view, expanded: shown, jump: s.jump, rail: RAIL, home: homeBox, onCollapse: collapse });
	const put = useRef(minimise);
	put.current = minimise;
	// at full, Esc puts the file away from anywhere; beside the page, only from inside it
	useEffect(() => {
		if (!shown) return;
		const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && (modal || view.current?.contains(document.activeElement))) put.current(); };
		document.addEventListener("keydown", esc);
		return () => document.removeEventListener("keydown", esc);
	}, [shown, modal]);
	if (!bridge?.bytes) return null;
	const tab = s.tabs.find((t) => t.path === s.active) ?? s.tabs[0];
	if (!tab) return null;
	const strip = (open: boolean) => (
		<div className="crux-pdf-tabs" role="group" aria-label="Open files">
			{s.tabs.map((t) => (
				<span key={t.path} className="crux-pdf-tab">
					<button type="button" aria-pressed={open ? t.path === tab.path : undefined} onClick={() => { if (!open) fromHome(); activate(t.path); }} title={shortName(t.name)}>
						{t.kind === "html" ? <FileCheck2Icon aria-hidden /> : <FileTextIcon aria-hidden />}
						<span className="crux-pdf-tab-name">{shortName(t.name)}</span>
						{t.kind === "pdf" && <span className="crux-pdf-tab-page">p. {t.page || 1}</span>}
					</button>
					<button type="button" className="crux-pdf-tab-x" aria-label={`Close ${shortName(t.name)}`} onClick={() => closeTab(t.path)}><XIcon /></button>
				</span>
			))}
		</div>
	);
	const asStrip = layout === "sheet" && stop === "small";
	return (
		<>
			{(!s.expanded || leaving) && <nav key="dock" className="crux-pdf-dock crux-glass lh-no-drag" aria-label="Open files" data-testid="crux-reader-dock">{strip(false)}</nav>}
			{s.expanded && (
				<div key="view" ref={view} className={`crux-pdfview lh-no-drag is-${layout} at-${stop}`} role={modal ? "dialog" : "complementary"} aria-modal={modal || undefined} aria-label={shortName(tab.name)} data-testid="crux-reader" inert={leaving}>
					{handle && <div className="crux-pdf-handle" {...handle} />}
					{asStrip ? (
						<header key="strip" className="crux-pdf-bar crux-pdf-strip">
							<button type="button" className="crux-pdf-reopen" title="Open" onClick={() => moveTo("half")}><FileTextIcon aria-hidden /><span className="crux-pdf-tab-name">{shortName(tab.name)}</span></button>
							<button type="button" className="crux-iconbtn" aria-label={`Close ${shortName(tab.name)}`} onClick={() => closeTab(tab.path)}><XIcon /></button>
						</header>
					) : (
						<header key="bar" className="crux-pdf-bar crux-glass">
							<button type="button" className="crux-iconbtn" aria-label="Collapse the viewer" title="Collapse (Esc)" onClick={minimise}><ChevronDownIcon /></button>
							{strip(true)}
						</header>
					)}
					<div key="reader" className="crux-pdf-reader" inert={asStrip}>
						<Reader key={`${tab.path}:${s.jump}`} bridge={bridge} tab={tab} />
					</div>
				</div>
			)}
			{!s.expanded && slot && createPortal(<Mini bridge={bridge} tabs={s.tabs} tab={tab} onOpen={fromHome} />, slot)}
			<AddToNotes bridge={bridge} tab={tab} />
		</>
	);
}
