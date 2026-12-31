"use client";

/**
 * Hub files (Crux desktop): the Study Hub's notes and past papers for a unit,
 * downloaded once to Documents/Crux/Hub and attached to a session by path.
 *
 * Everything that touches the Crux account runs in the Electron main process
 * (electron/crux-hub.cjs) behind window.lh.crux. This component only shows
 * names, lists and local paths, and never sees the Crux session.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon, FileTextIcon, FolderOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { insertFiles, sendFilesToSession } from "@/components/file-handoff";
import { CruxPage } from "@/components/crux-page";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FILE_SORT_LABELS, groupFilesByType, parseSortMode, sortFiles, type FileSortMode } from "@/lib/file-list";
import { ShareWithClass, TopContributors } from "@/components/crux-study";
import { CruxJoinHelp } from "@/components/crux-join";

export type CruxReply<T> = { ok: true; value: T } | { ok: false; code: string; error: string; resetsAt?: string | null; status?: number };
export interface CruxStatus { signedIn: boolean; name?: string; tier?: string; avatar?: string; trialEnds?: string; problem?: string; offline?: boolean }
export interface CruxUnit { code: string; title: string }
export interface CruxFile { id: string; name: string; paper: boolean; pages: number | null; path: string | null }
/** A unit's marking schemes beside their papers, the papers with none yet, and pages saved on this computer. */
export interface CruxSchemes { schemes: { id: string; name: string; paper: string | null }[]; missing: { id: string; name: string }[]; saved: CruxLocalFile[]; note: string | null }
/** A file saved in Documents/Crux/Hub/<unit>; solution = a marking scheme or solutions pack. */
export interface CruxLocalFile { name: string; path: string; kind: "pdf" | "html" | "md"; solution: boolean }
/** The preload bridge (electron/preload.cjs → electron/crux-hub.cjs). Desktop only. */
export interface CruxBridge {
	status: () => Promise<CruxReply<CruxStatus>>;
	login: () => Promise<CruxReply<CruxStatus>>;
	logout: () => Promise<CruxReply<CruxStatus>>;
	units: () => Promise<CruxReply<{ mine: CruxUnit[]; all: CruxUnit[] }>>;
	files: (unit: string) => Promise<CruxReply<{ note: string | null; files: CruxFile[] }>>;
	download: (unit: string, id: string, name: string) => Promise<CruxReply<{ path: string; left: number | null; cached: boolean }>>;
	reveal: (path: string) => Promise<CruxReply<boolean>>;
	// Study setup, the notes panel and "open in book" (components/crux-study.tsx).
	study: () => Promise<CruxReply<CruxStudy>>;
	catalog: (course?: string, year?: number) => Promise<CruxReply<CruxCatalog>>;
	saveSetup: (setup: CruxSetupChoice) => Promise<CruxReply<CruxStudy>>;
	skipSetup: () => Promise<CruxReply<boolean>>;
	addNote: (note: { text: string; unit: string | null; from?: string }) => Promise<CruxReply<CruxNote>>;
	removeNote: (id: string) => Promise<CruxReply<boolean>>;
	learn: (unit: string, topicId: string) => Promise<CruxReply<CruxLearn>>;
	makeGuide: (unit: string, topicId: string, fresh?: boolean) => Promise<CruxReply<CruxGuide>>;
	openAt: (unit: string, id: string, name: string, page: number | null) => Promise<CruxReply<{ path: string; left: number | null }>>;
	// The Files chip (components/crux-files.tsx): a unit's saved files, opened beside the lesson.
	local?: (unit: string) => Promise<CruxReply<CruxLocalFile[]>>;
	openLocal?: (path: string, page: number | null) => Promise<CruxReply<{ path: string }>>;
	// Crux's own viewer (components/crux-reader.tsx): a saved file's bytes, and files the tutor saved to open.
	bytes?: (path: string) => Promise<CruxReply<{ bytes: Uint8Array; kind: "pdf" | "html"; safe: boolean }>>;
	onOpen?: (cb: (file: { path: string; name: string }) => void) => () => void;
	// Marking schemes (components/crux-schemes.tsx)
	schemes?: (unit: string) => Promise<CruxReply<CruxSchemes>>;
	askScheme?: (unit: string, paperId: string) => Promise<CruxReply<{ asked: boolean }>>;
	// Study rooms (components/crux-rooms.tsx), the same rooms as Crux web
	rooms?: () => Promise<CruxReply<import("@/lib/crux-rooms").RoomsList>>;
	roomHost?: (room: { name?: string; unit?: string | null; plan?: Partial<import("@/lib/crux-room-clock").RoomPlan> }) => Promise<CruxReply<import("@/lib/crux-rooms").RoomState>>;
	roomJoin?: (code: string) => Promise<CruxReply<import("@/lib/crux-rooms").RoomState>>;
	roomState?: (code: string) => Promise<CruxReply<import("@/lib/crux-rooms").RoomState>>;
	roomAct?: (code: string, action: string, extra?: { version?: number; plan?: Partial<import("@/lib/crux-room-clock").RoomPlan>; name?: string; person?: string; work?: import("@/lib/crux-rooms").RoomWork | null; board?: Partial<import("@/lib/crux-rooms").RoomBoard>; on?: boolean }) => Promise<CruxReply<import("@/lib/crux-rooms").RoomState | { ended: true; now: number }>>;
	roomLeave?: () => Promise<CruxReply<{ left: boolean }>>;
	roomCheckin?: (code: string, how: string) => Promise<CruxReply<import("@/lib/crux-rooms").RoomState>>;
	focus?: (until: string | null, room?: string | null) => Promise<CruxReply<{ others: number | null; room: number | null }>>;
	uploads: (unit: string) => Promise<CruxReply<CruxUploads>>;
	contributors: () => Promise<CruxReply<CruxContributors>>;
	/** Crux web's API through the allow-list (WEB_PATHS in electron/crux-hub.cjs). */
	web: <T>(method: "GET" | "POST", path: string, body?: unknown) => Promise<CruxReply<T>>;
	share: (request: { unit: string; name: string; bytes: Uint8Array; consent: boolean }) => Promise<CruxReply<CruxUploads>>;
	updateCheck: () => Promise<CruxReply<CruxUpdate>>;
	openUpdate: (url: string) => Promise<CruxReply<boolean>>;
	applyUpdate?: () => Promise<CruxReply<boolean>>;
}
export interface CruxUploads { files: { name: string; status: string; at: string }[]; credits: { count: number; goal: number; until: string | null; premium: boolean; earned: boolean } }
export interface CruxContributors { top: { name: string; files: number; you: boolean; medal: boolean; avatar: string | null }[]; you: { rank: number; files: number } | null; goal: number }
export interface CruxChange { title: string; text: string }
/** patch: the update installs from inside the app ("Update now"), no installer needed. */
export interface CruxUpdate { available: boolean; version?: string; current?: string; url?: string; notes?: string; changes?: CruxChange[]; patch?: boolean }
export interface CruxNote { id: string; text: string; unit: string | null; from: string; at: string }
export interface CruxStudy {
	units: (CruxUnit & { catDate: string | null })[];
	topics: { id: string; unit: string; name: string }[];
	notes: CruxNote[];
	cohort: { course: string; year: number; sem: number } | null;
	setupSkipped: boolean;
}
export interface CruxCatalog { courses: { code: string; name: string }[]; course: string; year: number | null; core: CruxUnit[]; shared: CruxUnit[] }
export interface CruxSetupChoice { cohort: { course: string; year: number; sem: number }; units: CruxUnit[]; dates: Record<string, string> }
export interface CruxRef { fileId: string; name: string; pages: number[] | null; snippet: string }
export interface CruxGuide {
	overview: string;
	outline: { name: string; expect: string; skip: string; formulas: string[]; read: { book: string; where: string; focus: string; page: number | null }[] }[];
	exam: string;
	plan: string[];
	checklist: string[];
}
export interface CruxLearn { guide: CruxGuide | null; read: CruxRef[]; examples: CruxRef[]; books: { id: string; name: string }[] }

const LAST_UNIT = "crux:hub-unit";
const HUB_SORT = "crux:hub-sort"; // the order the student chose for file lists, remembered
const TIER_LABEL: Record<string, string> = { owner: "Owner", vvip: "Acrux", premium: "Mimosa", basic: "Gacrux", trial: "Imai" };

/** When today's limit resets, in Nairobi time (the Hub's day). */
function resetText(iso: string | null | undefined): string {
	if (!iso) return "";
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return "";
	return ` They reset at ${at.toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" })} Nairobi time.`;
}

/** The units whose code or title contains every word typed, best eight. */
export function matchUnits(all: readonly CruxUnit[], query: string): CruxUnit[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return [];
	return all
		.filter((u) => { const hay = `${u.code} ${u.title}`.toLowerCase(); return words.every((w) => hay.includes(w)); })
		.slice(0, 8);
}

export function FileRow({ file, busy, picked, onPick, onDownload, onAdd, onReveal }: {
	file: CruxFile;
	busy: boolean;
	picked: boolean;
	onPick: () => void;
	onDownload: () => void;
	onAdd: () => void;
	onReveal: () => void;
}) {
	return (
		<li className="flex items-center gap-3 border-t border-border/60 py-2 first:border-t-0" data-testid="hub-file">
			<input type="checkbox" className="size-4 shrink-0 cursor-pointer accent-wall" checked={picked} onChange={onPick} aria-label={`Select ${file.name}`} data-testid="hub-pick" />
			<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm" title={file.name}>{file.name}</span>
				{(file.pages ?? 0) > 0 && <span className="block text-xs text-muted-foreground">{file.pages} {file.pages === 1 ? "page" : "pages"}</span>}
			</span>
			{file.path ? (
				<>
					<Button type="button" size="icon-xs" variant="ghost" className="cursor-pointer" aria-label={`Show ${file.name} in its folder`} title="Show in folder" onClick={onReveal}>
						<FolderOpenIcon />
					</Button>
					<Button type="button" size="xs" className="cursor-pointer" onClick={onAdd} data-testid="hub-add">
						<PlusIcon />Add to session
					</Button>
				</>
			) : (
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} aria-busy={busy} onClick={onDownload} data-testid="hub-download">
					{busy ? <BrailleSpinner label={`Downloading ${file.name}`} /> : <DownloadIcon />}Download
				</Button>
			)}
		</li>
	);
}

/** The Hub's files for a unit: the Files page, and the picker that opens over a session. `onAdd` gets the saved
 *  files' paths; `canAdd` says why they can't be added now, or null. */
function HubFiles({ bridge, page = false, canAdd, onAdd }: { bridge: CruxBridge | undefined; page?: boolean; canAdd?: () => string | null; onAdd: (paths: string[]) => void }) {
	const [find, setFind] = useState("");
	const [status, setStatus] = useState<CruxStatus | null>(null);
	const [units, setUnits] = useState<{ mine: CruxUnit[]; all: CruxUnit[] } | null>(null);
	const [unit, setUnit] = useState<string | null>(null);
	const [files, setFiles] = useState<CruxFile[] | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [exploring, setExploring] = useState(false); // "Explore files from other units": the search for any unit
	const [busy, setBusy] = useState<string | null>(null); // "sign-in" or "files"
	const [downloading, setDownloading] = useState<ReadonlySet<string>>(new Set()); // file ids, across unit switches
	const [message, setMessage] = useState<string>("");
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set()); // file ids ticked for "Add to session"
	const [adding, setAdding] = useState(false);
	const [sort, setSort] = useState<FileSortMode>("name");

	useEffect(() => {
		// Hub files carry no dates, so a stored "recent" falls back to name.
		try { const mode = parseSortMode(localStorage.getItem(HUB_SORT)); setSort(mode === "recent" ? "name" : mode); }
		catch { /* storage blocked: name order */ }
	}, []);
	const chooseSort = (mode: FileSortMode) => {
		setSort(mode);
		try { localStorage.setItem(HUB_SORT, mode); } catch { /* storage blocked */ }
	};

	const fail = useCallback((reply: { code: string; error: string; resetsAt?: string | null }) => {
		if (reply.code === "signed-out" || reply.code === "no-access") { setStatus({ signedIn: false, problem: reply.code === "no-access" ? reply.error : undefined }); setUnits(null); setFiles(null); }
		setMessage(`${reply.error}${reply.code === "download-limit" ? resetText(reply.resetsAt) : ""}`);
	}, []);

	const loadUnits = useCallback(async () => {
		if (!bridge) return;
		const reply = await bridge.units();
		if (!reply.ok) { fail(reply); return; }
		setUnits(reply.value);
		let last: string | null = null;
		try { last = localStorage.getItem(LAST_UNIT); } catch { /* storage blocked: start with no unit */ }
		const known = [...reply.value.mine, ...reply.value.all];
		setUnit((current) => current ?? (last && known.some((u) => u.code === last) ? last : reply.value.mine[0]?.code ?? null));
	}, [bridge, fail]);

	useEffect(() => {
		if (!bridge) return;
		let cancelled = false;
		void bridge.status().then((reply) => {
			if (cancelled) return;
			if (!reply.ok) { setStatus({ signedIn: false }); setMessage(reply.error); return; }
			setStatus(reply.value);
			if (reply.value.signedIn) void loadUnits();
		});
		return () => { cancelled = true; };
	}, [bridge, loadUnits]);

	useEffect(() => {
		if (!bridge || !unit || !status?.signedIn) return;
		let cancelled = false;
		setFiles(null); setFind(""); setNote(null); setBusy("files"); setMessage(""); setPicked(new Set());
		try { localStorage.setItem(LAST_UNIT, unit); } catch { /* storage blocked */ }
		void bridge.files(unit).then((reply) => {
			if (cancelled) return;
			setBusy(null);
			if (!reply.ok) { setFiles([]); fail(reply); return; }
			setFiles(reply.value.files); setNote(reply.value.note);
		});
		return () => { cancelled = true; };
	}, [bridge, unit, status?.signedIn, fail]);

	const signIn = async () => {
		if (!bridge) return;
		setBusy("sign-in"); setMessage("");
		const reply = await bridge.login();
		setBusy(null);
		if (!reply.ok) { setMessage(reply.error); return; }
		setStatus(reply.value);
		if (reply.value.signedIn) void loadUnits();
		else setMessage(reply.value.problem ?? "Sign-in was not finished. Try again when you're ready.");
	};

	const signOut = async () => {
		if (!bridge) return;
		await bridge.logout();
		setStatus({ signedIn: false }); setUnits(null); setUnit(null); setFiles(null); setMessage("");
	};

	// → the saved path, or null when the download failed (the reason is in the message line)
	const download = async (file: CruxFile): Promise<string | null> => {
		if (!bridge || !unit) return null;
		if (file.path) return file.path;
		if (downloading.has(file.id)) return null;
		setDownloading((current) => new Set(current).add(file.id)); setMessage("");
		const reply = await bridge.download(unit, file.id, file.name);
		setDownloading((current) => { const next = new Set(current); next.delete(file.id); return next; });
		if (!reply.ok) { fail(reply); return null; }
		setFiles((current) => current?.map((f) => (f.id === file.id ? { ...f, path: reply.value.path } : f)) ?? null);
		if (typeof reply.value.left === "number") setMessage(`Downloaded. ${reply.value.left} ${reply.value.left === 1 ? "download" : "downloads"} left today.`);
		return reply.value.path;
	};

	const addToSession = (file: CruxFile) => {
		if (!file.path) return;
		const blocked = canAdd?.();
		if (blocked) setMessage(blocked); else onAdd([file.path]);
	};
	const togglePick = (id: string) => setPicked((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
	// Several at once: download the ticked files that aren't saved yet, one by one, then add them all.
	const addPicked = async () => {
		const chosen = (files ?? []).filter((f) => picked.has(f.id));
		if (!chosen.length) return;
		const blocked = canAdd?.();
		if (blocked) { setMessage(blocked); return; }
		setAdding(true); setMessage("");
		const paths: string[] = [];
		for (const file of chosen) {
			const saved = await download(file);
			if (saved) paths.push(saved);
		}
		setAdding(false);
		if (!paths.length) return;
		if (paths.length < chosen.length) setMessage(`Added ${paths.length} of ${chosen.length}. The others did not download.`);
		onAdd(paths);
	};

	const matches = useMemo(() => matchUnits(units?.all ?? [], query), [units, query]);
	const unitTitle = useMemo(() => [...(units?.mine ?? []), ...(units?.all ?? [])].find((u) => u.code === unit)?.title ?? "", [units, unit]);
	// Papers and notes stay in their own groups; the sort orders each group.
	const wanted = find.toLowerCase().split(/\s+/).filter(Boolean);
	const found = (files ?? []).filter((f) => { const name = f.name.toLowerCase().replace(/_/g, " "); return wanted.every((w) => name.includes(w)); });
	const papers = sortFiles(found.filter((f) => f.paper), sort);
	const notes = sortFiles(found.filter((f) => !f.paper), sort);
	const sections: { label: string; files: CruxFile[] }[] = sort === "type"
		? groupFilesByType(found).map((g) => ({ label: g.type, files: g.files }))
		: [{ label: "Past papers", files: papers }, { label: "Notes and slides", files: notes }];
	const shownIds = sections.flatMap((g) => g.files).map((f) => f.id);
	const allPicked = shownIds.length > 0 && shownIds.every((id) => picked.has(id));
	const toggleAll = () => setPicked(allPicked ? new Set() : new Set(shownIds));

	return (
		<>
				<div className={cn("flex items-start gap-3", page ? "mb-4" : "px-6 pt-3")}>
					<p className="min-w-0 flex-1 text-xs text-muted-foreground">
						{status?.signedIn && <>Signed in as {status.name || "you"}{status.tier && TIER_LABEL[status.tier] ? ` · ${TIER_LABEL[status.tier]}` : ""}. <button type="button" className="cursor-pointer underline underline-offset-2 hover:text-foreground" onClick={() => void signOut()} data-testid="hub-sign-out">Sign out</button></>}
					</p>
				</div>
				<div className={page ? "" : "min-h-0 flex-1 overflow-y-auto px-6 py-5"}>
					{!bridge ? (
						<p className="text-sm text-muted-foreground" data-testid="hub-browser-note">Hub files open in the Crux desktop app. This page is running in a browser, which can't download them for a session.</p>
					) : status === null ? (
						<p className="text-sm text-muted-foreground"><BrailleSpinner label="Checking your Crux account" /> Checking your Crux account…</p>
					) : !status.signedIn ? (
						<div className="flex flex-col items-start gap-3">
							<p className="text-sm text-muted-foreground">Sign in with the Discord account you use in the Study Hub. Crux then lists the notes and past papers for your units, and you can add any of them to a session.</p>
							<Button type="button" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy === "sign-in"} aria-busy={busy === "sign-in"} onClick={() => void signIn()} data-testid="hub-sign-in">
								{busy === "sign-in" && <BrailleSpinner label="Waiting for sign-in" />}
								Sign in with Discord
							</Button>
							<CruxJoinHelp open={Boolean(status.problem)} />
						</div>
					) : (
						<div className="flex flex-col gap-5">
							<TopContributors bridge={bridge} />
							<section aria-label="Unit">
								{(units?.mine.length ?? 0) > 0 && (
									<div className="mb-3 flex flex-wrap gap-1.5" data-testid="hub-my-units">
										{units!.mine.map((u) => (
											<button
												key={u.code}
												type="button"
												title={u.title}
												aria-pressed={unit === u.code}
												onClick={() => setUnit(u.code)}
												className={cn("cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors",
													unit === u.code ? "border-wall bg-wall/20 text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground")}
											>
												{u.code}
											</button>
										))}
									</div>
								)}
								{(units?.mine.length ?? 0) > 0 && !exploring ? (
									<Button type="button" variant="outline" size="sm" className="cursor-pointer" onClick={() => setExploring(true)} data-testid="hub-explore">
										Explore files from other units
									</Button>
								) : (
								<Input
									autoFocus={exploring}
									value={query}
									onChange={(event) => setQuery(event.target.value)}
									placeholder={units === null ? "Loading units…" : "Any unit, by code or name, e.g. ECU 105 or Thermodynamics"}
									aria-label="Find a unit"
									disabled={units === null}
									data-testid="hub-unit-search"
								/>
								)}
								{matches.length > 0 && (
									<ul className="mt-2 flex flex-col">
										{matches.map((u) => (
											<li key={u.code}>
												<button
													type="button"
													onClick={() => { setUnit(u.code); setQuery(""); }}
													className="flex w-full cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent"
												>
													<span className="shrink-0 font-medium">{u.code}</span>
													<span className="truncate text-muted-foreground">{u.title}</span>
												</button>
											</li>
										))}
									</ul>
								)}
							</section>

							{unit && (
								<section aria-label={`Files for ${unit}`}>
									<h3 className="text-sm font-medium">{unit}{unitTitle ? <span className="font-normal text-muted-foreground"> · {unitTitle}</span> : null}</h3>
									{note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
									{files === null ? (
										<p className="mt-3 text-sm text-muted-foreground"><BrailleSpinner label="Loading files" /> Loading files…</p>
									) : files.length === 0 ? (
										<p className="mt-3 text-sm text-muted-foreground" data-testid="hub-empty">The Hub has no files for this unit yet.</p>
									) : (
										<>
											<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
												<label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
													<input type="checkbox" className="size-4 cursor-pointer accent-wall" checked={allPicked} onChange={toggleAll} aria-label="Select all files" data-testid="hub-select-all" />
													Select all
												</label>
												<Input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Find a file" aria-label="Find a file" className="h-8 min-w-40 flex-1 text-sm" data-testid="hub-find" />
												<label className="flex items-center gap-2 text-xs text-muted-foreground">
													Sort
													<select value={sort} onChange={(event) => chooseSort(parseSortMode(event.target.value))} aria-label="Sort files"
														data-testid="hub-sort" className="cursor-pointer rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground">
														{(["name", "kind", "type", "saved"] as const).map((mode) => <option key={mode} value={mode}>{FILE_SORT_LABELS[mode]}</option>)}
													</select>
												</label>
											</div>
											{found.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No file here is called that.</p>}
											<div className={page ? "grid items-start gap-x-8 lg:grid-cols-2" : undefined}>
											{sections.map(({ label, files: group }) => group.length > 0 && (
												<div key={label} className="mt-4">
													{sort === "type"
														? <h3 className="mb-1 text-xs first-letter:uppercase text-muted-foreground" data-testid="hub-type-heading">{label} ({group.length})</h3>
														: <p className="mb-1 text-xs first-letter:uppercase text-muted-foreground">{label}</p>}
													<ul>
														{group.map((file) => (
															<FileRow
																key={file.id}
																file={file}
																busy={downloading.has(file.id)}
																picked={picked.has(file.id)}
																onPick={() => togglePick(file.id)}
																onDownload={() => void download(file)}
																onAdd={() => addToSession(file)}
																onReveal={() => { if (file.path) void bridge.reveal(file.path).then((reply) => { if (!reply.ok) setMessage(reply.error); }); }}
															/>
														))}
													</ul>
												</div>
											))}
											</div>
										</>
									)}
								</section>
							)}
							{unit && files !== null && (
								<ShareWithClass bridge={bridge} unit={unit} ownUnit={units?.mine.some((u) => u.code === unit) ?? false}
									onShared={() => setMessage("Shared. The hub PC posts it to the unit, usually within a few minutes.")} />
							)}
						</div>
					)}
				</div>

				{picked.size > 0 && (
					<div className={cn("flex items-center gap-3", page ? "crux-card crux-solid sticky bottom-4 mt-4 px-4 py-3" : "border-t border-border/60 px-6 py-3")} data-testid="hub-picked-bar">
						<span className="text-sm">{picked.size} selected</span>
						<span className="flex-1" />
						<Button type="button" size="xs" variant="ghost" className="cursor-pointer" disabled={adding} onClick={() => setPicked(new Set())}>Clear</Button>
						<Button type="button" size="xs" className="cursor-pointer disabled:cursor-not-allowed" disabled={adding} aria-busy={adding} onClick={() => void addPicked()} data-testid="hub-add-picked">
							{adding ? <BrailleSpinner label="Adding files" /> : <PlusIcon />}{page ? "Use in a session" : `Add ${picked.size} to session`}
						</Button>
					</div>
				)}
				{message && <p role="status" className={page ? "mt-3 text-sm" : "border-t border-border/60 px-6 py-3 text-xs text-muted-foreground"} data-testid="hub-message">{message}</p>}
		</>
	);
}

const useBridge = () => {
	// The bridge exists only in the desktop app, so it is read after mounting: the server's page and the first render agree.
	const [bridge, setBridge] = useState<CruxBridge | undefined | null>(null);
	useEffect(() => setBridge(window.lh?.crux), []);
	return bridge;
};

/** The Files page. Picked files go to the session the student came from. */
export function HubPage() {
	const bridge = useBridge();
	const router = useRouter();
	return (
		<CruxPage title="Hub files" lead="Notes and past papers for your units. Pick the ones you want in a session." testid="files-page">
			{bridge !== null && <div className="crux-card p-5"><HubFiles page bridge={bridge} onAdd={(paths) => router.push(sendFilesToSession(paths))} /></div>}
		</CruxPage>
	);
}

/** The same files over a session or the home box, to add some without leaving it. */
export function HubDialog({ bridge, onClose }: { bridge: CruxBridge | undefined; onClose: () => void }) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	useEffect(() => { const d = dialogRef.current; if (d && !d.open) d.showModal(); }, []);
	return (
		<dialog
			ref={dialogRef}
			onClose={onClose}
			onMouseDown={(event) => {
				const box = dialogRef.current?.getBoundingClientRect();
				if (box && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) dialogRef.current?.close();
			}}
			aria-labelledby="hub-title"
			data-testid="hub-dialog"
			className="lh-no-drag m-auto max-h-[82vh] w-[min(680px,92vw)] overflow-hidden rounded-2xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/40"
		>
			<div className="flex max-h-[82vh] flex-col">
				<header className="flex items-start gap-3 border-b border-border/60 px-6 pb-4 pt-5">
					<div className="min-w-0 flex-1">
						<h2 id="hub-title" className="font-title text-2xl tracking-tight">Hub files</h2>
						<p className="mt-1 text-xs text-muted-foreground">Notes and past papers from the Study Hub, for your units.</p>
					</div>
					<Button type="button" size="icon-sm" variant="ghost" className="cursor-pointer" aria-label="Close" onClick={() => dialogRef.current?.close()}>
						<XIcon className="size-4" />
					</Button>
				</header>
				<HubFiles bridge={bridge}
					canAdd={() => (document.querySelector("[data-file-path-default]") ? null : "Open a session or the home screen first, then add the files.")}
					onAdd={(paths) => { onClose(); insertFiles(paths); }} />
			</div>
		</dialog>
	);
}
