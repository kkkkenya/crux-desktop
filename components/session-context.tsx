"use client";

/**
 * The context sidebar (2026-12-06): the session's own documents beside the
 * lesson. The tutor asks "In your CAT 2, crank DC is 30 mm long..." and the
 * student could not see the CAT 2; now the sidebar lists the files the session
 * was given, shows any of them, and when the tutor's latest message names one
 * (lib/document-refs.ts), opens it at the passage, page or heading it means.
 *
 * It sits on the right like the notes column and closes the same way. Closed
 * by the student, it stays closed for that session: a new reference only marks
 * the Sources chip. Documents are the staged text (data/graph/materials, via
 * GET /api/chats/:id/documents); a kept original PDF opens in Crux's viewer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileTextIcon, LibraryIcon, LocateFixedIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { docLabel, findReference, locate, parseSourceLink, splitBlocks, tutorText, type Block, type DocRef, type Place } from "@/lib/document-refs";
import { openInCrux, SourceView } from "@/components/crux-reader";

export interface ContextDoc { index: number; name: string; title: string; available: boolean; original?: "pdf" | "image" }

const openKey = (chatId: string) => `crux:context:${chatId}`;
function readChoice(chatId: string): "open" | "closed" | null {
	try { const v = localStorage.getItem(openKey(chatId)); return v === "open" || v === "closed" ? v : null; } catch { return null; }
}
function writeChoice(chatId: string, v: "open" | "closed"): void {
	try { localStorage.setItem(openKey(chatId), v); } catch { /* storage blocked: this visit only */ }
}

/** The tutor's latest reference in the current turn: newest message first, back to the student's last message. */
export function latestReference(messages: readonly unknown[], docs: readonly ContextDoc[]): { ref: DocRef; key: string; said: string } | null {
	const usable = docs.map((d) => ({ name: d.name, title: d.title }));
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as { role?: string; id?: string };
		if (m?.role === "user") break;
		const text = tutorText(m);
		if (!text) continue;
		const ref = findReference(text, usable);
		if (ref) return { ref, key: `${m.id ?? i}:${ref.doc}:${JSON.stringify(ref.locator)}`, said: text };
	}
	return null;
}

/** The sidebar's state for one session: open or closed, the document shown, and a new reference waiting. */
export function useSessionContext(chatId: string, hasDocuments: boolean, messages: readonly unknown[]) {
	const [docs, setDocs] = useState<ContextDoc[] | null>(null);
	const [open, setOpenState] = useState(false);
	const [fresh, setFresh] = useState(false);
	const [target, setTarget] = useState<{ doc: number; ref: DocRef | null; tick: number } | null>(null);
	const handled = useRef("");
	const choice = useRef<"open" | "closed" | null>(null);

	useEffect(() => {
		if (!hasDocuments) return;
		choice.current = readChoice(chatId);
		if (choice.current === "open") setOpenState(true);
		let gone = false;
		fetch(`/api/chats/${chatId}/documents`).then((r) => r.json()).then((j: { documents?: ContextDoc[] }) => {
			if (!gone && Array.isArray(j.documents)) setDocs(j.documents);
		}).catch(() => { if (!gone) setDocs([]); });
		return () => { gone = true; };
	}, [chatId, hasDocuments]);

	const setOpen = useCallback((next: boolean) => {
		setOpenState(next);
		choice.current = next ? "open" : "closed";
		writeChoice(chatId, choice.current);
		if (next) setFresh(false);
	}, [chatId]);

	// The tutor's words change while a turn streams: settle for a moment before following them.
	useEffect(() => {
		if (!docs?.length) return;
		const t = window.setTimeout(() => {
			const found = latestReference(messages, docs);
			if (!found || found.key === handled.current) return;
			handled.current = found.key;
			setTarget((t0) => ({ doc: found.ref.doc, ref: found.ref, tick: (t0?.tick ?? 0) + 1 }));
			if (choice.current === "closed") setFresh(true);
			else setOpenState(true);
		}, 500);
		return () => window.clearTimeout(t);
	}, [messages, docs]);

	// The tutor's own links ("Figure Q2 in your CAT 2" → #source=3&page=1&find=Figure Q2): a click opens that file there.
	useEffect(() => {
		if (!docs?.length) return;
		const follow = (href: string) => {
			const ref = parseSourceLink(href, docs.length);
			if (!ref) return false;
			handled.current = `link:${Date.now()}`;
			setTarget((t0) => ({ doc: ref.doc, ref, tick: (t0?.tick ?? 0) + 1 }));
			setOpenState(true);
			choice.current = "open";
			writeChoice(chatId, "open");
			setFresh(false);
			return true;
		};
		const fromChat = (e: Event) => { follow(String((e as CustomEvent<string>).detail ?? "")); };
		// a plain link elsewhere (question cards drawn without the chat's markdown)
		const click = (e: MouseEvent) => {
			const a = (e.target as Element | null)?.closest?.("a[href^='#source=']");
			if (a && follow(a.getAttribute("href") ?? "")) { e.preventDefault(); e.stopPropagation(); }
		};
		window.addEventListener("crux:source-link", fromChat);
		document.addEventListener("click", click, true);
		return () => { window.removeEventListener("crux:source-link", fromChat); document.removeEventListener("click", click, true); };
	}, [docs, chatId]);

	const show = useCallback((doc: number) => setTarget((t0) => ({ doc, ref: null, tick: (t0?.tick ?? 0) + 1 })), []);
	return { docs, open, setOpen, fresh, target, show };
}

/** The top bar's Sources chip, beside Notes and Files. */
export function SourcesChip({ open, fresh, onToggle }: { open: boolean; fresh: boolean; onToggle: () => void }) {
	return (
		<button
			type="button"
			data-testid="sources-chip"
			aria-pressed={open}
			title={open ? "Close your documents" : fresh ? "The tutor mentioned one of your documents" : "Your documents for this session"}
			onClick={onToggle}
			className="lh-no-drag relative flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground aria-pressed:border-primary/60 aria-pressed:text-foreground"
		>
			<LibraryIcon className="size-3.5 text-primary" aria-hidden />
			Sources
			{fresh && <span className="crux-context-dot" aria-label="new reference" />}
		</button>
	);
}

function DocText({ blocks, place, refKey }: { blocks: Block[]; place: Place | null; refKey: string }) {
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!place) { box.current?.scrollTo({ top: 0 }); return; }
		const el = box.current?.querySelector<HTMLElement>(`[data-block="${place.block}"]`);
		el?.scrollIntoView({ block: "center" });
	}, [place, refKey]);
	return (
		<div ref={box} className="crux-context-text min-h-0 flex-1 overflow-y-auto px-4 py-3" data-crux-reader-text>
			{blocks.map((b, i) => {
				const on = place?.block === i;
				const cls = cn("crux-context-block", on && "crux-context-on");
				if (b.kind === "page") return <p key={i} data-block={i} className={cn(cls, "crux-context-page")}>{b.text}</p>;
				if (b.kind === "heading") return <h3 key={i} data-block={i} className={cn(cls, "mt-4 mb-1 text-sm font-semibold text-foreground")}>{marked(b.text, on ? place!.mark : "")}</h3>;
				return <p key={`${refKey}:${i}`} data-block={i} className={cn(cls, "my-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90")}>{marked(b.text, on ? place!.mark : "")}</p>;
			})}
		</div>
	);
}

/** The block's text with the referenced words marked (the first place they occur, any case). */
function marked(text: string, mark: string) {
	if (!mark) return text;
	const at = text.toLowerCase().indexOf(mark);
	if (at < 0) return text;
	return <>{text.slice(0, at)}<mark className="crux-context-mark">{text.slice(at, at + mark.length)}</mark>{text.slice(at + mark.length)}</>;
}

export function SessionContextPanel({ chatId, docs, target, onShow, onClose }: {
	chatId: string;
	docs: ContextDoc[] | null;
	target: { doc: number; ref: DocRef | null; tick: number } | null;
	onShow: (doc: number) => void;
	onClose: () => void;
}) {
	const [texts, setTexts] = useState<Record<number, string | { error: string }>>({});
	const current = target?.doc ?? (docs?.findIndex((d) => d.available) ?? -1);
	const doc = docs?.[current];
	useEffect(() => {
		if (!doc || texts[doc.index] !== undefined || !doc.available) return;
		let gone = false;
		fetch(`/api/chats/${chatId}/documents/${doc.index}`).then(async (r) => {
			const j = (await r.json().catch(() => ({}))) as { text?: string; error?: string };
			if (!gone) setTexts((t) => ({ ...t, [doc.index]: typeof j.text === "string" ? j.text : { error: j.error ?? "This document could not be opened." } }));
		}).catch(() => { if (!gone) setTexts((t) => ({ ...t, [doc.index]: { error: "This document could not be opened. Check that Crux is running." } })); });
		return () => { gone = true; };
	}, [chatId, doc, texts]);
	const text = doc ? texts[doc.index] : undefined;
	const blocks = useMemo(() => (typeof text === "string" ? splitBlocks(text) : []), [text]);
	const place = useMemo(() => (target?.ref && blocks.length ? locate(blocks, target.ref) : null), [target, blocks]);
	const [asText, setAsText] = useState(false);
	useEffect(() => { setAsText(false); }, [current, target?.tick]);
	const showOriginal = Boolean(doc?.original) && !asText;
	const originalUrl = doc ? `/api/chats/${chatId}/documents/${doc.index}/original` : "";
	// Where to open the original: the cited page, else the page the matched passage sits on; in a PDF, also the words to find.
	const page = target?.ref && target.doc === current ? (target.ref.locator.page ?? (place ? blocks[place.block]?.page : null) ?? null) : null;
	const lookFor = target?.ref && target.doc === current ? (target.ref.locator.find ?? target.ref.locator.quotes[0] ?? (target.ref.locator.labels[0]?.startsWith("figure") ? target.ref.locator.labels[0] : undefined)) : undefined;
	const where = place ? whereText(blocks, place) : "";
	return (
		<aside data-testid="session-context" aria-label="Your documents"
			className="lh-no-drag flex h-dvh w-[min(440px,38vw)] min-w-[280px] shrink-0 flex-col border-l border-border bg-card/80 backdrop-blur-md">
			<header className="flex h-15 shrink-0 items-center gap-2 border-b border-border px-3">
				<LibraryIcon className="size-4 text-primary" aria-hidden />
				<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your documents</span>
				<div className="flex-1" />
				<button type="button" aria-label="Close your documents" title="Close" onClick={onClose} className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
					<XIcon className="size-4" />
				</button>
			</header>
			{!docs && <p className="p-3 text-sm text-muted-foreground">Loading…</p>}
			{docs && docs.length === 0 && <p className="p-3 text-sm text-muted-foreground">This session was not given any documents.</p>}
			{docs && docs.length > 0 && (
				<ul className="shrink-0 space-y-0.5 border-b border-border p-2" data-testid="context-docs">
					{docs.map((d) => (
						<li key={d.index}>
							<button type="button" onClick={() => onShow(d.index)} aria-current={d.index === current ? "true" : undefined} disabled={!d.available}
								title={d.available ? d.name : `${d.name}: its text is no longer on this computer`}
								className={cn("flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default disabled:opacity-50",
									d.index === current ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}>
								<FileTextIcon className="size-3.5 shrink-0" aria-hidden />
								<span className="min-w-0 truncate">{docLabel(d.name) || d.name}</span>
							</button>
						</li>
					))}
				</ul>
			)}
			{doc && (
				<div className="flex shrink-0 items-center gap-2 px-4 pt-2 text-xs text-muted-foreground" role="status">
					{target?.ref && target.doc === current && showOriginal
						? <><LocateFixedIcon className="size-3.5 shrink-0 text-primary" aria-hidden /><span className="min-w-0 truncate">The tutor means {[page ? `p. ${page}` : "", lookFor ? `“${lookFor}”` : ""].filter(Boolean).join(", ") || "this file"}</span></>
						: target?.ref && target.doc === current
						? place ? <><LocateFixedIcon className="size-3.5 shrink-0 text-primary" aria-hidden /><span className="min-w-0 truncate">The tutor means {where}</span></>
							: <span>The tutor mentioned this document</span>
						: <span className="min-w-0 truncate">{doc.name}</span>}
					<div className="flex-1" />
					{doc.original && (
						<>
							<button type="button" className="shrink-0 cursor-pointer underline" onClick={() => setAsText(!asText)}>{asText ? "File" : "Text"}</button>
							<button type="button" className="shrink-0 cursor-pointer underline" onClick={() => openInCrux({ path: originalUrl, name: doc.name, page, kind: doc.original })}>Open in viewer</button>
						</>
					)}
				</div>
			)}
			{doc && !showOriginal && typeof text === "object" && <p role="alert" className="p-4 text-sm text-destructive">{text.error}</p>}
			{doc && !showOriginal && text === undefined && doc.available && <p className="p-4 text-sm text-muted-foreground">Opening…</p>}
			{doc && showOriginal && (
				<div className="crux-context-file flex min-h-0 flex-1 flex-col" data-testid="context-original">
					<SourceView key={`${originalUrl}:${target?.tick ?? 0}`} path={originalUrl} name={doc.name} page={page} lookFor={lookFor} />
				</div>
			)}
			{doc && !showOriginal && typeof text === "string" && <DocText blocks={blocks} place={place} refKey={`${current}:${target?.tick ?? 0}`} />}
		</aside>
	);
}

/** "p. 6", "Figure Q2", or the first words of the passage. */
function whereText(blocks: readonly Block[], place: Place): string {
	const b = blocks[place.block]!;
	if (b.kind === "heading") return `“${b.text.slice(0, 60)}”`;
	if (b.kind === "page") return b.text;
	const words = b.text.replace(/[#*$_`]/g, "").replace(/\s+/g, " ").trim().split(" ").slice(0, 8).join(" ");
	return `${b.page ? `p. ${b.page}, ` : ""}“${words}…”`;
}
