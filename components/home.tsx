"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClockIcon } from "lucide-react";
import { ChainTableOverlay } from "@/components/chain-table";
import { AfterExam, HomeTrialNote, TryCard } from "@/components/crux-extras";
import { HomeCards } from "@/components/home-cards";
import { onDraft, takeDraft } from "@/components/crux-rail";
import { Segmented } from "@/components/settings/controls";
import { keepHomeDraft, takeHomeDraft, type HomePick } from "@/components/home-draft";
import { SetupDialog } from "@/components/setup-dialog";
import { ComposerActions, NodePickerControl } from "@/components/composer-actions";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { StatsBar } from "@/components/stats-bar";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { SourceDocumentsPicker } from "@/components/session-documents";
import { ImageOcrHelper } from "@/components/image-ocr-helper";
import { isImageReadError } from "@/src/core/image-ocr-fallback";
import { SessionStarter, sessionRequest } from "@/components/start-session";
import type { DueReview, GraphSnapshot, TurnUsage } from "@/src/core";

/**
 * Home: ask first. One box in the middle of the page starts a lesson or a
 * practice session; under it, the last session and the map. Sessions live in
 * the toggleable panel, the map on its own page (/map).
 */

/** The review affordance's opening message (issue #33): the learner-voiced
 * instruction the created practice session opens with — the due material
 * itself rides the graph-context marker, not this text. */
const REVIEW_OPENING_PROMPT = "Review my due material";

export function Home({
	initialConfigured,
	startMode,
}: {
	initialConfigured: boolean;
	/** What the link that opened the page asked for (/chat/new?mode=…); without one, the mode last used here. */
	startMode?: "teach" | "practice";
}) {
	const router = useRouter();
	const [topic, setTopic] = useState("");
	/* The topic MIRROR ("nothing gets lost" round, 2026-10-01 — same
	 * mechanics as the chat composer, owner's consistency ruling): a
	 * dictation flush lands via setState, invisible to a closure that
	 * waited through `await finish()`. Kept current at every write. */
	const topicRef = useRef("");
	// First-run gate (model-slots wave, owner 2026-09-20): chats cannot
	// start until the user has picked all three slots — no defaults for
	// 33 providers. The dock shows the CTA while unconfigured; submitting
	// a topic opens the setup dialog WITH THE DRAFT PRESERVED (Save
	// stores slots only; the learner sends the message themselves).
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of the
	// topic draft; the strip lives in the stats bar's middle slot.
	const dictation = useDictation({
		// Ref-first: the join reads the mirror so the send resuming after
		// `await finish()` sees the dictated tail.
		append: (t) => {
			const v = joinDictation(topicRef.current, t);
			topicRef.current = v;
			setTopic(v);
		},
	});
	const [busy, setBusy] = useState(false);
	const startingRef = useRef(false);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState<string | false>(false);
	/* Source documents (issue #175, teach mode): the chosen files ride the
	 * CREATE request as multipart — the server converts and stages them as
	 * the session's curriculum. Ref mirror like the topic: the send may run
	 * after a dictation-flush await. Switching to practice drops them
	 * (documents define a teaching session, not a practice one). */
	const [documents, setDocuments] = useState<File[]>([]);
	const documentsRef = useRef<File[]>([]);
	const applyDocuments = (next: File[]) => {
		documentsRef.current = next;
		setDocuments(next);
	};
	/* Run end focuses the topic input (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop. Falling edge only; this surface's only
	 * dictation target IS this textarea, so no case-split is needed. */
	const topicInputRef = useRef<HTMLDivElement>(null);
	// Tab navigates INTO the topic composer (owner, keyboard round
	// 2026-10-06): the only text field on this surface — and home's
	// composer is its OWN textarea, not the shared Composer component,
	// so the chain is the ref itself (the smoke caught a selector that
	// matched nothing here).
	const cycleTopicField = useCallback(
		(): readonly HTMLElement[] => (topicInputRef.current ? [topicInputRef.current] : []),
		[],
	);
	useFieldCycle(cycleTopicField);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			topicInputRef.current?.focus();
		}
	}, [dictation.active]);

	/* PRACTICE MODE (owner, 2026-10-04): the graph composer's teach |
	 *  practice switch — practice creates a kind:"practice" session and
	 *  may carry proposition picks from the chain table (the chip above
	 *  the composer opens the picker; the picks seed the opening prompt).
	 *  Not enforcing any input format — the picks are a convenience. */
	const [mode, setMode] = useState<"teach" | "practice">(startMode ?? "teach");
	const [practiceProps, setPracticeProps] = useState<HomePick[]>([]);
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	// The chain table is CONTROLLED off this id set (the lifted pick).
	const pickedIds = useMemo(() => new Set(practiceProps.map((p) => p.id)), [practiceProps]);

	/* Leaving for another page (Files, the map, Settings) keeps what was typed; coming back, or picks sent from
	 * the map, fill it in again. A started session clears it. */
	const draftRef = useRef({ mode, picks: practiceProps });
	draftRef.current = { mode, picks: practiceProps };
	const startedRef = useRef(false);
	useEffect(() => {
		const kept = takeHomeDraft();
		if (kept.topic) { topicRef.current = kept.topic; setTopic(kept.topic); }
		if (kept.mode && !startMode) setMode(kept.mode);
		if (kept.picks) setPracticeProps(kept.picks);
		if (kept.documents && startMode !== "practice") applyDocuments(kept.documents);
		return () => {
			if (!startedRef.current) keepHomeDraft({ ...draftRef.current, topic: topicRef.current, documents: documentsRef.current });
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// A link followed while already here only changes the mode.
	const changeMode = (next: "teach" | "practice") => {
		setMode(next);
		// Files make up a lesson; practice does not use them.
		if (next !== "teach" && documentsRef.current.length > 0) applyDocuments([]);
	};
	useEffect(() => {
		if (startMode) changeMode(startMode);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [startMode]);
	// A request picked in the Crux search or "Surprise me" arrives typed in, ready to send.
	useEffect(() => {
		const read = () => {
			const text = takeDraft();
			if (!text) return;
			topicRef.current = text;
			setTopic(text);
			topicInputRef.current?.focus();
		};
		read();
		return onDraft(read);
	}, []);

	/* The map's data: its size for the card, and the topics to pick from. */
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	useEffect(() => {
		let alive = true;
		const read = () => {
			fetch("/api/graph")
				.then((r) => (r.ok ? r.json() as Promise<GraphSnapshot> : Promise.reject(new Error(String(r.status)))))
				.then((next) => { if (alive) setSnapshot(next); })
				.catch(() => { /* the card says nothing about its size */ });
		};
		read();
		window.addEventListener("lh:graph-revision", read);
		return () => { alive = false; window.removeEventListener("lh:graph-revision", read); };
	}, []);
	const { chats } = useSidebar();
	const last = useMemo(() => (chats ?? []).reduce<(NonNullable<typeof chats>)[number] | null>((a, b) => (a && a.updatedAt >= b.updatedAt ? a : b), null), [chats]);

	/* DUE REVIEWS (issue #33, retention): fetched once per mount — the
	 * count behind the review affordance. The ref mirror (the codebase's
	 * dictation discipline) keeps the chip's send from reading a stale
	 * closure; an unreachable route leaves home usable (no chip). */
	const [dueReviews, setDueReviews] = useState<DueReview[] | null>(null);
	const dueRef = useRef<DueReview[]>([]);
	useEffect(() => {
		let alive = true;
		fetch("/api/graph/reviews")
			.then((r) => r.json() as Promise<{ due?: DueReview[] }>)
			.then((body) => {
				if (!alive || !Array.isArray(body.due)) return;
				dueRef.current = body.due;
				setDueReviews(body.due);
			})
			.catch(() => {
				/* unreachable — no review affordance */
			});
		return () => {
			alive = false;
		};
	}, []);

	/* The pre-send guards (owner interlude, no-orphan-chats): the models
	 * case guards BEFORE creation; the key cases must too — a refused
	 * first send would otherwise leave an orphan error-shell chat in the
	 * sidebar (the 503 lands only after POST /api/chats already created
	 * the record). Shared by the topic send and the review affordance;
	 * the server's admission gate remains the belt. */
	const guardsPass = () => {
		if (!configured || zeroKeys) {
			setSetupOpen(true);
			return false;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			openModelPicker();
			return false; // Preserve the draft and never create an orphan session.
		}
		return true;
	};

	/* FINISH DICTATION FIRST (owner, 2026-10-01): Enter may arrive while a
	 * run is live with the topic still deferred in the run's buffer — stop
	 * the run, let the last finals land, THEN read the REF mirror (not the
	 * state closure) and run. Applies before the setup/key guards too, so
	 * an intercepted draft is the complete one. */
	const start = () => {
		if (!dictation.active) {
			void begin();
			return;
		}
		void dictation.finish().then((ok) => { if (ok) void begin(); });
	};
	const begin = async () => {
		const t = topicRef.current.trim();
		if (!t || startingRef.current) return;
		// Unconfigured: the send INTERCEPTS into the setup flow (the draft
		// stays in the textarea; the learner sends it after Save).
		if (!guardsPass()) return;
		startingRef.current = true;
		setBusy(true);
		setStartError(false);
		try {
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			// Source documents (issue #175) ride the same create, teach only.
			const target = await starterRef.current.start(sessionRequest(t, mode, practiceProps, documentsRef.current), fetch, JSON.stringify(catalog?.slots.strong));
			startedRef.current = true;
			router.push(target);
		} catch (err) {
			startingRef.current = false;
			setBusy(false);
			setStartError(err instanceof Error ? err.message : OPENING_PROMPT_FAILURE);
		}
	};

	/* REVIEW DUE MATERIAL (issue #33): one tap starts a practice session
	 * whose explicit graph selection IS the due set — the SAME creation
	 * path as a picked practice send (graphContext picks, kind practice),
	 * never a new session kind. Its concludes then reschedule the due
	 * propositions through the ordinary capture; the opening message is
	 * the learner's voice, the marker carries the material. */
	const startReview = async () => {
		if (startingRef.current || dueRef.current.length === 0) return;
		if (!guardsPass()) return;
		startingRef.current = true;
		setBusy(true);
		setStartError(false);
		try {
			const propositions = dueRef.current.map((d) => ({ id: d.id, name: d.name, statement: d.statement }));
			const target = await starterRef.current.start({
				title: REVIEW_OPENING_PROMPT,
				kind: "practice",
				graphContext: { propositions },
			}, fetch, JSON.stringify(catalog?.slots.strong));
			startedRef.current = true;
			router.push(target);
		} catch {
			startingRef.current = false;
			setBusy(false);
			setStartError(OPENING_PROMPT_FAILURE);
		}
	};

	return (
		<div className="relative h-dvh">
			{/* Window-drag strip (merged chrome, owner 2026-09-17): a dedicated
			    mask element, deliberately FIRST in the DOM. Electron's app-region
			    mask resolves by DOM order — a no-drag element subtracts only drag
			    regions that came EARLIER in the tree — not by z-index, so the
			    header's old inline drag region (after <main>) re-added itself over
			    the graph chrome row's carve-out and the buttons dragged the window.
			    Placed first, every carved control (chrome row, node detail card,
			    the toggle) comes later and subtracts correctly. Pure mask: it
			    never needs to receive events — the mask routes the pixels. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />

			<div className="h-full overflow-y-auto">
				<div className="graph-chrome-fade-in mx-auto flex min-h-full w-full max-w-[49.5rem] flex-col justify-center px-4 py-14">
				<div className="mb-5 text-center">
					<h1 className="font-title text-4xl tracking-tight">{mode === "practice" ? "What do you want to practise?" : "What do you want to learn?"}</h1>
					<p className="mt-2 text-base text-foreground/80">{mode === "practice" ? "Name a topic, pick some from your map, or bring your own problem." : "Name a topic, or add your notes and past papers."}</p>
				</div>
				<div className="crux-card lh-no-drag p-3">
					{/* The pick bar (owner vision, 2026-10-04): the chain
					    table's selection is PERSISTENT — picked
					    propositions show here as a count + Clear in EITHER
					    mode (it survives mode switches; only a practice
					    send consumes it). Practice mode with nothing picked
					    shows the pick HINT so the affordance is discoverable;
					    teaching mode with nothing picked renders nothing.
					    The REVIEW chip (issue #33) joins the row when the
					    retention ledger has due propositions — one tap
					    starts the due review practice session. */}
					<ComposerActions
						picker={
							<>
								{(dueReviews?.length ?? 0) > 0 && (
									<button
										type="button"
										data-testid="review-due-button"
										onClick={() => void startReview()}
										className="flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:bg-accent"
									>
										<CalendarClockIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
										Review due material ({dueReviews!.length})
									</button>
								)}
								{(practiceProps.length > 0 || mode === "practice") && (
									<NodePickerControl
										count={practiceProps.length}
										onOpen={() => setChainSelectOpen(true)}
										onClear={() => setPracticeProps([])}
									/>
								)}
								{/* Source documents (issue #175): teach mode's
								    curriculum picker — chosen files list as chips
								    and ride the create. Practice drops the set. */}
								{mode === "teach" && (
									<SourceDocumentsPicker documents={documents} onFiles={applyDocuments} />
								)}
							</>
						}
						setup={zeroKeys ? (
							<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
						) : (
							!configured && (
								<button
									type="button"
									data-testid="setup-cta"
									onClick={() => setSetupOpen(true)}
									className="rounded-full border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
								>
									Choose your models
								</button>
							)
						)}
					/>
					{startError && <p role="alert" className="mb-2 text-sm text-destructive">{startError}</p>}
					{startError && isImageReadError(startError) && <ImageOcrHelper />}
					<form
						data-attachment-composer=""
						className="flex items-end gap-1.5 rounded-xl border bg-card p-1.5 transition-colors focus-within:border-wall"
					onSubmit={(e) => {
						e.preventDefault();
						void start();
					}}
				>
					<PathInput
						ref={topicInputRef}
						value={topic}
						onValueChange={(value) => {
							topicRef.current = value;
							setTopic(value);
						}}
						defaultDropTarget
						onKeyDown={(e) => {
							// Esc ends dictation (the dictate decisions: click-again or
							// Esc) — stopPropagation claims it (keyboard wave A) so
							// the window chain doesn't also abort a turn.
							if (e.key === "Escape" && dictation.active) {
								e.preventDefault();
								e.stopPropagation();
								dictation.cancel();
								return;
							}
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								void start();
							}
						}}
						placeholder={mode === "practice" ? "e.g. shear force past paper questions" : "e.g. bending moments for my CAT on Friday"}
						autoFocus
						className="field-sizing-content lh-input max-h-48 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
					/>
					<AttachFilesButton editorRef={topicInputRef} />
					<button
						type="submit"
						aria-label="Start session"
						disabled={(!topic.trim() && !dictation.active) || busy}
						className="crux-focus flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-[10px] bg-primary px-4 font-semibold text-primary-foreground transition-colors hover:opacity-90 disabled:cursor-default disabled:opacity-40"
					>
						Start
					</button>
					</form>
					{/* Same as the chat view's under-composer stats bar (owner) — no
					    session yet, so the LEFT side renders nothing (wave 7 sweep)
					    while the RIGHT keeps the strong-slot control (fix wave: the
					    pills write /api/settings/models). */}
					<StatsBar
						dictationSlot={<DictationBar dictation={dictation} />}
						turns={[] as TurnUsage[]}
						leadingSlot={
							<div data-testid="home-mode-switch">
								<Segmented label="Learn or practise" value={mode} onChange={changeMode} options={[["teach", "Learn"], ["practice", "Practise"]]} />
							</div>
						}
					/>
				</div>
				<HomeTrialNote />
				<HomeCards last={last} topics={snapshot ? snapshot.propositions.length : null} />
				<TryCard />
				<AfterExam />
				</div>
			</div>

			<header className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
			</header>

			{/* The topic picker, over the page. Last but one in the DOM: a full surface over the drag strip must come after it. */}
			<ChainTableOverlay
				open={chainSelectOpen}
				nodes={snapshot?.propositions ?? []}
				chains={snapshot?.chains ?? []}
				sessions={snapshot?.sessions ?? {}}
				fileSources={snapshot?.fileSources ?? {}}
				onClose={() => setChainSelectOpen(false)}
				selectMode
				controlledSelection={pickedIds}
				onSelectionChange={(ids) => {
					const props = snapshot?.propositions ?? [];
					setPracticeProps([...ids].flatMap((id) => { const n = props.find((p) => p.id === id); return n ? [{ id: n.id, name: n.name, statement: n.statement }] : []; }));
				}}
			/>

			{/* First-run setup (unconfigured): the CTA's target and the send
			    interception's landing surface — stage 1 is the self-contained
			    first-key screen (zero-keys wave); Save never sends — the
			    draft stays for the learner to send (owner 2026-10-09). */}
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves: the draft waits in the composer.
				}}
				/>
		</div>
	);
}
