"use client";
/**
 * Settings, as full pages in the Crux look (owner, 2026-12-22): one short main page with what students use, and
 * AI accounts, Advanced, tutor instructions and shortcuts behind it. /settings?section=…&row=… opens any of them.
 *
 * One record for all of them: moving between the pages never loads it again, and an edit still saving when the
 * student leaves is finished first (waitForPendingSettingsWrites).
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
	CURRENT_SETTINGS_VERSION,
	type AgentSettings,
	type AppearanceSettings,
	type CompactionSettings,
	type GraphSettings,
	type ModelsSettings,
	type UserSettings,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { TIER_NAME, useCruxAccount } from "@/components/crux-account";
import { CruxPage } from "@/components/crux-page";
import { DictationLanguageSetting } from "@/components/dictation-language";
import { useDictationActive } from "@/components/dictation-state";
import { MENU_CLOSE_EVENT, MENU_OPEN_EVENT } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { AgentSection, type AgentPart } from "./agent-section.tsx";
import { useAppearance } from "./appearance.tsx";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { SettingsGroup, SettingsRow, ThinSelect } from "./controls.tsx";
import { KeyboardSection } from "./keyboard-section.tsx";
import { KeysSection } from "./keys-section.tsx";
import { LookSection, MapSetting } from "./look-section.tsx";
import { settingsHref, settingsView, type SettingsView } from "./settings-view.ts";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";
import { UpdateSettings } from "./update-settings.tsx";

type WritableSection = "general" | "agent" | "models" | "appearance" | "graph" | "compaction";
type PendingSectionWrite = { compose: (current: unknown) => object; optimistic: boolean };
// A page left behind can still have queued writes. A new one must wait
// for those writes before loading a record on which new edits will build.
const pendingSettingsWrites = new Map<Promise<void>, WritableSection>();

/** Wait for all pending writes, or only those for the requested section. */
export async function waitForPendingSettingsWrites(section?: WritableSection) {
	for (;;) {
		const writes = [...pendingSettingsWrites].filter(([, name]) => !section || name === section).map(([write]) => write);
		if (!writes.length) return;
		await Promise.all(writes);
	}
}

/** `open(section?, row?)`: `row` is a key's id (DEEPGRAM_API_KEY), opened ready to type. */
const SettingsContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });
/** The page Settings was opened from, for the way back. */
let cameFrom = "/";

export function SettingsProvider({ children }: { children: React.ReactNode }) {
	const router = useRouter();
	const pathname = usePathname();
	// Kept at every page, so any way into Settings (the rail, a shortcut, a link) knows the way back.
	useEffect(() => { if (pathname && !pathname.startsWith("/settings")) cameFrom = pathname; }, [pathname]);
	const open = useCallback((section?: string, row?: string) => {
		router.push(settingsHref(section, row));
	}, [router]);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	const value = useMemo(() => ({ open }), [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><SettingsContext.Provider value={value}>
			{children}
		</SettingsContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useOpenSettings() {
	return useContext(SettingsContext);
}

/** The route's page: Escape goes one step back, as it closed the old settings window. */
export function SettingsPage({ section, row }: { section?: string; row?: string }) {
	const router = useRouter();
	const view = settingsView(section, row);
	const [from, setFrom] = useState("/"); // read after mounting: the server does not know it
	useEffect(() => setFrom(cameFrom), []);
	const back = PAGES[view].back ?? { href: from, label: "Back to your session" };
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (event.target instanceof Element && event.target.closest("input, textarea, select, [role='dialog']")) return;
			event.preventDefault();
			router.push(back.href);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [router, back.href]);
	return <SettingsBody view={view} row={row} from={from.startsWith("/chat/") ? from : undefined} />;
}

const PAGES: Record<SettingsView, { title: string; lead?: string; back?: { href: string; label: string } }> = {
	main: { title: "Settings" },
	accounts: { title: "AI accounts", lead: "Use your own plan or key with Crux. Each one stays on this laptop.", back: { href: "/settings", label: "Back to Settings" } },
	advanced: { title: "Advanced", lead: "Most people never need these. The defaults work.", back: { href: "/settings", label: "Back to Settings" } },
	instructions: { title: "Tutor instructions", lead: "What each tutor is told before it teaches. Write your own version of any part.", back: { href: "/settings?section=advanced", label: "Back to Advanced" } },
	shortcuts: { title: "Keyboard shortcuts", lead: "Saved on this laptop.", back: { href: "/settings", label: "Back to Settings" } },
};

/** Loads the settings once and saves each section in turn. */
function useSettingsRecord() {
	const { onAppearanceChange } = useAppearance();
	const [record, setRecord] = useState<UserSettings | null | undefined>(
		undefined,
	);
	// Separate confirmed server values from the visible pending edits. Writes
	// replace whole sections, so edits for the same section must be rebased
	// after the preceding response, not built from an older render.
	const confirmedRecord = useRef<UserSettings | null>(null);
	const visibleRecord = useRef<UserSettings | null>(null);
	const sectionWrites = useRef<Partial<Record<WritableSection, PendingSectionWrite[]>>>({});
	const agentWriteEpoch = useRef(0);
	const [error, setError] = useState<string | null>(null);
	const [fileAccessError, setFileAccessError] = useState<string | null>(null);
	const fileAccessErrorRef = useRef<string | null>(null);
	// Fetch once per visit. 200 {settings: null} is FIRST BOOT
	// (no record = factory everything), not a failure — the error state is
	// a non-200 or a network throw only.
	useEffect(() => {
		let live = true;
		const load = async () => {
			try {
				await waitForPendingSettingsWrites();
				if (!live) return;
				const response = await fetch("/api/settings");
				if (!response.ok) throw new Error(`status ${response.status}`);
				const body = await response.json() as { settings: UserSettings | null; fileAccessError?: string };
				if (!live) return;
				const loaded = body.settings ?? { version: CURRENT_SETTINGS_VERSION };
				confirmedRecord.current = loaded;
				visibleRecord.current = loaded;
				setRecord(loaded);
				fileAccessErrorRef.current = body.fileAccessError ?? null;
				setFileAccessError(fileAccessErrorRef.current);
			} catch {
				if (live) setRecord(null);
			}
		};
		void load();
		return () => { live = false; };
	}, []);

	/** PUTs replace whole sections. Serialize each section independently
	 *  and apply functional edits to the last confirmed server value. */
	const write = useCallback(
		<S extends WritableSection,>(
			section: S,
			change: object | ((current: UserSettings[S]) => object),
		) => {
			setError(null);
			if (section === "agent") agentWriteEpoch.current++;
			const queue: PendingSectionWrite[] = sectionWrites.current[section] ?? (sectionWrites.current[section] = []);
			const idle = queue.length === 0;
			queue.push({
				compose: typeof change === "function" ? (current) => change(current as UserSettings[S]) : () => change,
				// Agent controls continue to show confirmed server state while
				// their queued functional edits rebase on earlier saves.
				optimistic: typeof change === "function" && section !== "agent",
			});

			const refreshVisibleSection = () => {
				if (!confirmedRecord.current || !visibleRecord.current) return;
				let value: unknown = confirmedRecord.current[section];
				// Functional edits stay interactive while awaiting the server.
				// Existing whole-section callers continue to show server truth.
				if (queue.some((pending) => pending.optimistic)) {
					for (const pending of queue) value = pending.compose(value);
				}
				const next = { ...visibleRecord.current, [section]: value } as UserSettings;
				visibleRecord.current = next;
				setRecord(next);
			};
			refreshVisibleSection();
			if (!idle) return;

			const drain = async () => {
				while (queue.length) {
					const body = queue[0]!.compose(confirmedRecord.current?.[section]);
					const agentEpochAtSend = agentWriteEpoch.current;
					try {
						const res = await fetch(`/api/settings/${section}`, {
							method: "PUT",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(body),
						});
						if (!res.ok) {
							const detail = (await res.json().catch(() => ({}))) as { error?: string };
							setError(`${section}: ${detail.error ?? res.status}`);
						} else {
							const reply = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string } | null;
							const stored = reply?.settings;
							// Only this section belongs to this response: other sections
							// may have newer writes or pending edits of their own.
							const saved = stored && section in stored ? stored[section] : body;
							confirmedRecord.current = { ...confirmedRecord.current, [section]: saved } as UserSettings;
							// An unrelated save can repair corrupt settings into a fail-closed
							// file policy. Mirror that policy only if no agent write has raced
							// this response; its other agent fields may be stale.
							if (stored && (section === "agent" || (agentWriteEpoch.current === agentEpochAtSend && !sectionWrites.current.agent?.length))) {
								fileAccessErrorRef.current = reply?.fileAccessError ?? null;
								setFileAccessError(fileAccessErrorRef.current);
								if (section !== "agent") {
									const syncFileAccess = (record: UserSettings | null): UserSettings | null => {
										if (!record) return record;
										const fileAccess = stored.agent?.fileAccess;
										if (!record.agent && fileAccess === undefined) return record;
										const agent = { ...record.agent };
										if (fileAccess === undefined) delete agent.fileAccess;
										else agent.fileAccess = fileAccess;
										return { ...record, agent };
									};
									confirmedRecord.current = syncFileAccess(confirmedRecord.current);
									visibleRecord.current = syncFileAccess(visibleRecord.current);
								}
							}
							notifySettingsSaved(section);
							if (section === "appearance") onAppearanceChange(body as AppearanceSettings);
						}
					} catch {
						setError(`${section}: could not save`);
					} finally {
						if (section === "agent") agentWriteEpoch.current++;
					}
					queue.shift();
					refreshVisibleSection();
				}
			};
			const activeWrite = drain();
			pendingSettingsWrites.set(activeWrite, section);
			void activeWrite.then(
				() => { pendingSettingsWrites.delete(activeWrite); },
				() => { pendingSettingsWrites.delete(activeWrite); },
			);
		},
		[onAppearanceChange],
	);

	const editAgent = useCallback((edit: (current: AgentSettings | undefined) => AgentSettings) => write("agent", (current) => edit(
		fileAccessErrorRef.current ? { ...current, fileAccess: { restricted: true, folders: current?.fileAccess?.folders ?? [] } } : current,
	)), [write]);
	return { record, error, fileAccessError, write, editAgent };
}

/** An open menu is fixed to its button, so the page must not scroll under it. */
function useMenuScrollLock() {
	const [openMenus, setOpenMenus] = useState(0);
	useEffect(() => {
		const onOpen = () => setOpenMenus((n) => n + 1);
		const onClose = () => setOpenMenus((n) => Math.max(0, n - 1));
		window.addEventListener(MENU_OPEN_EVENT, onOpen);
		window.addEventListener(MENU_CLOSE_EVENT, onClose);
		return () => {
			window.removeEventListener(MENU_OPEN_EVENT, onOpen);
			window.removeEventListener(MENU_CLOSE_EVENT, onClose);
		};
	}, []);
	useEffect(() => {
		const el = openMenus > 0 ? document.querySelector("[data-crux-scroll]") : null;
		if (!el) return;
		const block = (e: Event) => e.preventDefault();
		el.addEventListener("wheel", block, { passive: false });
		el.addEventListener("touchmove", block, { passive: false });
		return () => { el.removeEventListener("wheel", block); el.removeEventListener("touchmove", block); };
	}, [openMenus]);
}

const goClass = "crux-focus flex h-10 shrink-0 items-center rounded-xl border bg-card px-4 text-sm font-semibold transition-colors hover:bg-accent";
const Columns = ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
	<div className="grid items-start gap-4 lg:grid-cols-2">
		<div className="flex min-w-0 flex-col gap-4">{left}</div>
		<div className="flex min-w-0 flex-col gap-4">{right}</div>
	</div>
);

/** One settings page. Mounted once: moving between pages changes `view` and keeps the record and its saves. */
export function SettingsBody({ view, row, from }: { view: SettingsView; row?: string; from?: string }) {
	const { record, error, fileAccessError, write, editAgent } = useSettingsRecord();
	useMenuScrollLock();
	const page = PAGES[view];
	const agentPart = (part: AgentPart) => record && (
		<AgentSection part={part} agent={record.agent} fileAccessError={fileAccessError} models={record.models} graph={record.graph} compaction={record.compaction}
			onSectionEdit={editAgent}
			onSectionChange={(next: AgentSettings) => write("agent", next)}
			onModelsChange={(next: ModelsSettings) => write("models", next)}
			onCompactionChange={(change: (current: CompactionSettings | undefined) => CompactionSettings) => write("compaction", change)} />
	);
	return (
		<CruxPage key={view} title={page.title} lead={page.lead} testid={`settings-${view}`}
			back={page.back ?? (from ? { href: from, label: "Back to your session" } : undefined)}>
			{error && <p role="alert" className="crux-card mb-4 border-bad/50 px-4 py-3 text-sm text-bad" data-testid="settings-error">{error}</p>}
			{record === undefined ? <p className="text-muted-foreground">Loading settings…</p>
				: record === null ? <p role="alert">Settings could not be loaded. Close Crux and open it again.</p>
				: view === "main" ? (
					<Columns
						left={<>
							<LookSection appearance={record.appearance} onSectionChange={(next: AppearanceSettings) => write("appearance", next)} />
							<SettingsGroup label="Studying" testid="group-studying">
								<MapSetting graph={record.graph} onSectionChange={(next: GraphSettings) => write("graph", next)} />
								<DictationLanguageSetting label="Dictation language" />
							</SettingsGroup>
						</>}
						right={<>
							<SettingsGroup label="AI" testid="group-ai">
								{agentPart("tutor")}
								<SettingsRow label="Your own AI accounts" hint="ChatGPT, Claude Code or an API key">
									<Link href="/settings?section=accounts" className={goClass} data-testid="open-accounts">Manage</Link>
								</SettingsRow>
							</SettingsGroup>
							<SettingsGroup label="Account and app" testid="group-app">
								<PlanRow />
								<UpdateSettings autoUpdate={record.general?.autoUpdate ?? true} onAutoUpdateChange={(on) => write("general", (current) => ({ ...current, autoUpdate: on }))} />
								<SettingsRow label="Keyboard shortcuts">
									<Link href="/settings?section=shortcuts" className={goClass} data-testid="open-shortcuts">View</Link>
								</SettingsRow>
								{/* Credit and licence: Crux is a fork of LearnHarness (AGPL-3.0). */}
								<p className="text-sm text-muted-foreground" data-testid="row-credit">
									Crux is built on <a href="https://github.com/amosblomqvist/learnharness" target="_blank" rel="noopener noreferrer" className="text-link underline-offset-2 hover:underline" data-testid="credit-link">LearnHarness</a> by Amos Blomqvist and its contributors. Both are open source under the AGPL-3.0 licence.
								</p>
							</SettingsGroup>
							<SettingsGroup label="Advanced" testid="group-advanced">
								<SettingsRow label="More controls" hint="Helper models, file access, search, dictation, tutor instructions, long sessions">
									<Link href="/settings?section=advanced" className={goClass} data-testid="open-advanced">Open</Link>
								</SettingsRow>
							</SettingsGroup>
						</>}
					/>
				) : view === "advanced" ? (
					<Columns
						left={<>
							{agentPart("helpers")}
							{agentPart("tutoring")}
							{agentPart("context")}
						</>}
						right={<>
							{agentPart("files")}
							<KeysSection part="search" initialRow={row} />
							<KeysSection part="dictation" initialRow={row}>
								<DictationProvider value={record.general?.dictationProvider} onChange={(dictationProvider) => write("general", (current) => ({ ...current, dictationProvider }))} />
							</KeysSection>
						</>}
					/>
				) : (
					<div className="flex max-w-3xl flex-col gap-4">
						{view === "accounts" ? <KeysSection part="accounts" initialRow={row} /> : view === "instructions" ? agentPart("prompts") : <KeyboardSection />}
					</div>
				)}
		</CruxPage>
	);
}

function PlanRow() {
	const { account, signOut } = useCruxAccount();
	const [busy, setBusy] = useState(false);
	if (!account) return null;
	return (
		<SettingsRow label={account.name || "Your account"} hint={`${TIER_NAME[account.tier]} plan${account.offline ? ", working offline" : ""}`} testid="row-plan">
			<button type="button" className={cn(goClass, "cursor-pointer")} disabled={busy} onClick={() => { setBusy(true); void signOut().finally(() => setBusy(false)); }} data-testid="settings-sign-out">Sign out</button>
		</SettingsRow>
	);
}

function DictationProvider({ value, onChange }: { value: string | undefined; onChange: (next: string) => void }) {
	const recording = useDictationActive();
	return (
		<SettingsRow label="Speech provider" hint="OpenAI dictation uses your OpenAI API key and is billed separately from your ChatGPT plan.">
			<ThinSelect ariaLabel="Speech provider" testid="dictation-provider" disabled={recording} value={value ?? "deepgram"} onChange={onChange}>
				<option value="deepgram">Deepgram</option>
				<option value="openai">OpenAI API</option>
			</ThinSelect>
		</SettingsRow>
	);
}
