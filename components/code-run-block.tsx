"use client";

/**
 * Run buttons under chat code blocks, and the LeetCode-style case results the Code panel shares (BUILD.md unit `code`).
 * A python / js / sql code block gets Run (once, with the first case's input, or none) and Open in Code. When a
 * ```cases block followed it, it also gets Run tests: every case runs and the verdicts show inline, one tab per case,
 * each with Input, Your output and Expected. Same engines as the Code panel, in this window.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { runCode, warmEngine, type Lang, type RunResult } from "@/lib/code/client-run";
import { judgeCase, outputOf, type CaseSpec, type Judged } from "@/lib/code/judge";
import { openInCode } from "@/lib/code/code-bus";

const LANG_OF: Record<string, Lang> = { python: "python", py: "python", javascript: "js", js: "js", sql: "sql" };
/** The engine language of a fence's language tag, or null when it is not runnable here. */
export const runnableLang = (language: string): Lang | null => LANG_OF[language.toLowerCase()] ?? null;

export type CaseRow = { spec: CaseSpec; run: RunResult; judged: Judged };

/** Run every case in turn (each in a fresh interpreter) and judge it. */
export async function runCases(code: string, lang: Lang, cases: CaseSpec[], onEach?: (done: number) => void): Promise<CaseRow[]> {
	const rows: CaseRow[] = [];
	for (const spec of cases) {
		const run = await runCode(code, spec.input, lang);
		rows.push({ spec, run, judged: judgeCase(run, spec, lang) });
		onEach?.(rows.length);
	}
	return rows;
}

export function RunOutput({ run, lang }: { run: RunResult; lang: Lang }) {
	const text = outputOf(run, lang);
	return (
		<div className="grid gap-1.5" aria-live="polite">
			{run.stopped && <p className="crux-room-error">Time Limit Exceeded: it ran for more than 3 seconds. Check for a loop that never ends.</p>}
			{run.blocked && <p className="crux-room-notice">This runs plain Python, without {run.blocked}.</p>}
			{!run.stopped && !run.blocked && (text || !run.error) && <pre className="crux-board-code"><code>{text || "(no output)"}</code></pre>}
			{run.error && <p className="crux-room-error">Runtime Error{run.error.line ? ` on line ${run.error.line}` : ""}: {run.error.type}: {run.error.message}</p>}
		</div>
	);
}

/** Case tabs with a verdict each; the open case shows Input, Your output and Expected. */
export function CaseResults({ rows, lang }: { rows: CaseRow[]; lang: Lang }) {
	const [open, setOpen] = useState(() => { const f = rows.findIndex((r) => r.judged.verdict !== "accepted"); return f < 0 ? 0 : f; });
	const row = rows[Math.min(open, rows.length - 1)];
	if (!row) return null;
	const accepted = rows.filter((r) => r.judged.verdict === "accepted").length;
	const j = row.judged;
	return (
		<div className="crux-cases" data-testid="case-results">
			<p className="crux-case-head" data-v={j.verdict}>
				<b>{j.label}</b>{j.detail ? ` · ${j.detail}` : ""}
				<span className="crux-room-sub">{rows.some((r) => r.spec.expected !== null) ? ` · ${accepted}/${rows.length} cases passed` : ""}</span>
			</p>
			<div className="crux-case-tabs" role="tablist" aria-label="Cases">
				{rows.map((r, i) => (
					<button key={i} type="button" role="tab" aria-selected={i === open} data-v={r.judged.verdict} className="crux-case-tab" onClick={() => setOpen(i)}>Case {i + 1}</button>
				))}
			</div>
			<span className="crux-case-label">Input</span>
			<pre className="crux-board-code"><code>{row.spec.input || "(none)"}</code></pre>
			<span className="crux-case-label">Your output</span>
			<RunOutput run={row.run} lang={lang} />
			{row.spec.expected !== null && (<>
				<span className="crux-case-label">Expected</span>
				<pre className="crux-board-code"><code>{row.spec.expected || "(nothing)"}</code></pre>
			</>)}
		</div>
	);
}

export function CodeRunBlock({ code, language, cases = [], children }: { code: string; language: string; cases?: CaseSpec[]; children: ReactNode }) {
	const lang = runnableLang(language);
	const box = useRef<HTMLDivElement>(null);
	const [busy, setBusy] = useState<"" | "run" | "tests">("");
	const [run, setRun] = useState<RunResult | null>(null);
	const [rows, setRows] = useState<CaseRow[] | null>(null);
	// the engine starts loading when the buttons first scroll into view, so the first Run does not wait for it
	useEffect(() => {
		if (!lang || !box.current || typeof IntersectionObserver === "undefined") return;
		const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { warmEngine(lang); io.disconnect(); } });
		io.observe(box.current);
		return () => io.disconnect();
	}, [lang]);
	if (!lang) return <>{children}</>;
	const doRun = async () => { setBusy("run"); setRows(null); setRun(await runCode(code, cases[0]?.input ?? "", lang)); setBusy(""); };
	const doTests = async () => { setBusy("tests"); setRun(null); setRows(await runCases(code, lang, cases)); setBusy(""); };
	return (
		<div data-testid="code-run-block">
			{children}
			<div ref={box} className="crux-run-bar flex flex-wrap items-center gap-2">
				<Button size="xs" variant="outline" className="cursor-pointer" disabled={busy !== ""} onClick={() => void doRun()}>{busy === "run" ? "Running…" : "Run"}</Button>
				{cases.length > 0 && <Button size="xs" className="cursor-pointer" disabled={busy !== ""} onClick={() => void doTests()}>{busy === "tests" ? "Running tests…" : "Run tests"}</Button>}
				<Button size="xs" variant="ghost" className="cursor-pointer" onClick={() => openInCode({ lang, code, cases })}>Open in Code</Button>
				{cases.length > 0 && <span className="crux-room-sub">{cases.length} example case{cases.length === 1 ? "" : "s"}</span>}
			</div>
			{run && <RunOutput run={run} lang={lang} />}
			{rows && <CaseResults rows={rows} lang={lang} />}
		</div>
	);
}
