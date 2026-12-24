"use client";

/**
 * The Hub-backed extras, the same ones as Crux web: the trial's last days, a real past-paper question to try, the
 * question an always-open room is on, "how was the paper?", and the strengths page. Each one asks Crux web through the
 * desktop bridge and shows nothing without an answer.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCruxAccount } from "@/components/crux-account";
import { CruxPage } from "@/components/crux-page";
import { SkillChart } from "@/components/skill-chart";
import { Button } from "@/components/ui/button";
import { PLANS_URL, TRIAL_KEEPS, trialDay, trialLine, trialView } from "@/lib/crux-trial";
import { cruxWeb, paperPrompt, tryQuestion, type ExamToAsk, type PaperQuestion, type RoomQuestionReply } from "@/lib/crux-web";
import type { Progress } from "@/lib/skills/chart";
import { cn } from "@/lib/utils";

const CARD = "crux-card mt-3.5 p-4";

const SEEN = "crux:trial-note";
export function TrialNote({ tier, trialEnds }: { tier: string; trialEnds: string | null }) {
	const [seen, setSeen] = useState<string | null>(null);
	useEffect(() => { try { setSeen(localStorage.getItem(SEEN)); } catch { /* storage blocked: the note just shows */ } }, []);
	const v = trialView({ tier, trialEnds });
	if (!v?.soon || (seen === trialDay() && v.days > 0)) return null; // the last day's note stays
	const later = () => { try { localStorage.setItem(SEEN, trialDay()); } catch { /* storage blocked */ } setSeen(trialDay()); };
	return (
		<section className={CARD} aria-label="Your free trial" data-testid="trial-note">
			<p className="font-semibold">{trialLine(v)}</p>
			<p className="mt-1 text-sm text-muted-foreground">{TRIAL_KEEPS}</p>
			<div className="mt-3 flex gap-2">
				<Button type="button" size="sm" variant="outline" className="cursor-pointer" onClick={() => window.open(PLANS_URL, "_blank", "noopener")}>See the plans</Button>
				{v.days > 0 && <Button type="button" size="sm" variant="ghost" className="cursor-pointer" onClick={later}>Not now</Button>}
			</div>
		</section>
	);
}
export function HomeTrialNote() {
	const { account } = useCruxAccount();
	return account ? <TrialNote tier={account.tier} trialEnds={account.trialEnds} /> : null;
}

function Question({ q, tall = false }: { q: PaperQuestion; tall?: boolean }) {
	return (
		<>
			<p className="text-sm text-muted-foreground">{q.unit}, {q.source}, question {q.number}{q.marks ? `, ${q.marks} marks` : ""}</p>
			<p className={cn("mt-1.5 overflow-y-auto whitespace-pre-line", tall ? "max-h-52" : "max-h-40")} tabIndex={0}>{q.text}</p>
			{q.figure && <p className="mt-1.5 text-sm text-muted-foreground">It uses a figure or table. Open the paper in Hub files to see it.</p>}
		</>
	);
}

/** Hands the question to the new-session box, for the student to send. The key is crux-rail's draft key. */
function usePractise() {
	const router = useRouter();
	return (q: PaperQuestion) => {
		try { sessionStorage.setItem("crux:draft", paperPrompt(q)); } catch { /* storage blocked: the box starts empty */ }
		window.dispatchEvent(new Event("crux:draft"));
		router.push("/chat/new?mode=practice");
	};
}

/** Home: one real question from the student's own papers. */
export function TryCard() {
	const practise = usePractise();
	const [turn, setTurn] = useState(0);
	const [q, setQ] = useState<PaperQuestion | null>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		let on = true;
		setBusy(true);
		void tryQuestion(turn).then((next) => { if (on) { if (next) setQ(next); setBusy(false); } });
		return () => { on = false; };
	}, [turn]);
	if (!q) return null;
	return (
		<section className={CARD} aria-labelledby="try-title" aria-busy={busy} data-testid="try-card">
			<h2 id="try-title" className="font-semibold">Can you do this one?</h2>
			<Question q={q} />
			<div className="mt-3 flex gap-2">
				<Button type="button" size="sm" variant="outline" className="cursor-pointer" onClick={() => practise(q)}>Try it</Button>
				<Button type="button" size="sm" variant="ghost" className="cursor-pointer" disabled={busy} onClick={() => setTurn(turn + 1)}>Another one</Button>
			</div>
		</section>
	);
}

/** An always-open room's question: everyone taking the unit has the same one, and the room's clock changes it. */
export function RoomQuestion({ room, onBreak }: { room: string; onBreak: boolean }) {
	const practise = usePractise();
	const [unit, setUnit] = useState("");
	const [r, setR] = useState<RoomQuestionReply | null>(null);
	useEffect(() => { // onBreak flips at each end of a block: ask again then
		let on = true;
		void cruxWeb<RoomQuestionReply>("GET", `/api/try?room=${room}${unit ? `&unit=${encodeURIComponent(unit)}` : ""}`).then((next) => { if (on && next) setR(next); });
		return () => { on = false; };
	}, [room, unit, onBreak]);
	if (!r) return null;
	const q = r.question;
	return (
		<section className="crux-room-settings" aria-label="The room's question" data-testid="room-question">
			<div className="crux-room-row">
				<h3 className="crux-room-h flex-1">{onBreak ? "Check your answer" : "This block's question"}</h3>
				{r.units.length > 1 && (
					<select className="crux-room-input" style={{ width: "auto" }} aria-label="Unit" value={r.unit ?? ""} onChange={(e) => setUnit(e.target.value)}>
						{r.units.map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}
					</select>
				)}
			</div>
			{q ? (
				<>
					<Question q={q} tall />
					<div className="crux-room-actions mt-3"><Button type="button" size="sm" variant="outline" className="cursor-pointer" onClick={() => practise(q)}>{onBreak ? "Check my answer" : "Answer it"}</Button></div>
				</>
			) : <p className="crux-room-sub">No past-paper question to show for {r.unit ?? "your units"} yet. Pick another unit, or work on your own notes.</p>}
		</section>
	);
}

const HOW = [["good", "Good"], ["okay", "Okay"], ["hard", "Hard"]] as const;
/** Home: once, the first time the student is back after a CAT or exam. */
export function AfterExam() {
	const router = useRouter();
	const box = useRef<HTMLDialogElement>(null);
	const [exam, setExam] = useState<ExamToAsk | null>(null);
	const [how, setHow] = useState("");
	const [note, setNote] = useState("");
	useEffect(() => { void cruxWeb<{ examsToAsk: ExamToAsk[] }>("GET", "/api/exams").then((r) => setExam(r?.examsToAsk[0] ?? null)); }, []);
	useEffect(() => { const d = box.current; if (exam && d && !d.open) d.showModal(); }, [exam]);
	if (!exam) return null;
	const done = (share: boolean) => {
		void cruxWeb("POST", "/api/exams", { unit: exam.unit, date: exam.date, how: how || "skipped", note });
		setExam(null);
		if (share) router.push("/files");
	};
	const day = new Date(`${exam.date}T12:00:00+03:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Africa/Nairobi" });
	return (
		<dialog ref={box} onCancel={(e) => { e.preventDefault(); done(false); }} aria-labelledby="exam-title" data-testid="after-exam"
			className="crux-glass crux-solid lh-no-drag m-auto w-[min(440px,92vw)] rounded-xl p-5 text-foreground backdrop:bg-black/50">
			<h2 id="exam-title" className="text-xl font-semibold">How was {exam.unit}?</h2>
			<p className="mt-1 text-sm text-muted-foreground">{exam.title ? `${exam.title}, ` : ""}{day}</p>
			<div className="mt-4 grid grid-cols-3 gap-2" role="group" aria-label="How it went">
				{HOW.map(([id, label]) => (
					<button key={id} type="button" aria-pressed={how === id} onClick={() => setHow(id)}
						className={cn("crux-focus h-10 cursor-pointer rounded-lg border font-semibold transition-colors", how === id ? "border-wall bg-wall/20" : "hover:bg-accent")}>{label}</button>
				))}
			</div>
			<label className="mt-4 block text-sm font-semibold">What came up? <span className="font-normal text-muted-foreground">(optional, only you see this)</span>
				<textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="crux-focus mt-1.5 w-full resize-y rounded-lg border bg-card p-2.5 text-base font-normal outline-none" />
			</label>
			<p className="mt-3 text-sm">Got the question paper? A photo or PDF of it helps the next class revise.</p>
			<div className="mt-4 flex justify-end gap-2">
				<Button type="button" variant="ghost" className="cursor-pointer" onClick={() => done(false)}>{how ? "Save" : "Not now"}</Button>
				<Button type="button" className="cursor-pointer" disabled={!how} onClick={() => done(true)}>Share the paper</Button>
			</div>
		</dialog>
	);
}

export function StrengthsPage() {
	const [p, setP] = useState<Progress | null | undefined>(undefined);
	useEffect(() => { void cruxWeb<Progress>("GET", "/api/progress").then(setP); }, []);
	return (
		<CruxPage title="Your strengths" lead="How often each skill holds up in the answers you check, out of 100." back={{ href: "/map", label: "Your map" }} testid="strengths-page">
			<div className="crux-card p-5">
				{p === undefined ? <p className="text-muted-foreground" role="status">Loading your answers…</p>
					: p === null ? <p role="status">Crux could not load your answers. Check your connection and open this page again.</p>
					: <SkillChart data={p} />}
			</div>
		</CruxPage>
	);
}
