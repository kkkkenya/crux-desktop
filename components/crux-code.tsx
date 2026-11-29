"use client";

/**
 * Code cells in Crux Harness (fixplan-g G6, the same engines as Crux web's CodeCell): Python, SQL or JavaScript,
 * run in this window, nothing to install. The Code chip in a session's top bar opens a panel beside the lesson; Ask
 * the tutor puts the code, its output and any error into the message box. Engines live in /engines (plain files,
 * loaded when the panel opens). On a paired phone the same files come through Study from your phone.
 *
 * LeetCode-style (BUILD.md unit `code`): a Testcase area with case tabs (the old Input box is Case 1; add your own,
 * each with an optional Expected output) and a Test result area with Input / Your output / Expected and a verdict per
 * case. A practice problem with hidden cases adds Submit: it shows only how many passed, and the first failing case
 * once the student gives up.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CodeIcon, PlusIcon, XIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { INSERT_TEXT_EVENT } from "@/components/path-input";
import { CaseResults, RunOutput, runCases, type CaseRow } from "@/components/code-run-block";
import { languageOf } from "@/lib/code/code-check.js";
import { resultText } from "@/lib/code/sql-run.js";
import { warmEngine, type Lang, type RunResult } from "@/lib/code/client-run";
import { outputOf, summarize, type CaseSpec } from "@/lib/code/judge";
import { CODE_STORE_KEY, HIDDEN_CASES_EVENT, OPEN_CODE_EVENT, getHiddenCases, type OpenCodePayload } from "@/lib/code/code-bus";

const LANGS: Record<Lang, string> = { python: "Python", sql: "SQL", js: "JavaScript" };
const PLACEHOLDER: Record<Lang, string> = { python: "n = int(input())\nprint(n * 2)", sql: "CREATE TABLE t (name TEXT, marks INT);\nINSERT INTO t VALUES ('Amina', 72);\nSELECT * FROM t;", js: "const n = Number(input());\nconsole.log(n * 2);" };
type Saved = { lang?: Lang; code?: string; input?: string; cases?: CaseSpec[] };
type Submitted = { passed: number; total: number; accepted: boolean; first: CaseRow | null; gaveUp: boolean };

const saved = (): Saved => { try { return JSON.parse(localStorage.getItem(CODE_STORE_KEY) || "{}") as Saved; } catch { return {}; } };
const initialCases = (s: Saved): CaseSpec[] => s.cases?.length ? s.cases : [{ input: s.input ?? "", expected: null }];

const useHidden = () => useSyncExternalStore(
	(cb) => { window.addEventListener(HIDDEN_CASES_EVENT, cb); return () => window.removeEventListener(HIDDEN_CASES_EVENT, cb); },
	getHiddenCases,
	() => [] as CaseSpec[],
);

export function CodePanel({ onClose, load }: { onClose: () => void; load?: OpenCodePayload | null }) {
	const first = useRef<Saved>(load ? { lang: load.lang, code: load.code, cases: load.cases } : saved());
	const [lang, setLang] = useState<Lang>(first.current.lang ?? "python");
	const [code, setCode] = useState(first.current.code ?? "");
	const [cases, setCases] = useState<CaseSpec[]>(initialCases(first.current));
	const [active, setActive] = useState(0);
	const [rows, setRows] = useState<CaseRow[] | null>(null);
	const [sub, setSub] = useState<Submitted | null>(null);
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState("");
	const hidden = useHidden();
	useEffect(() => { warmEngine(lang); }, [lang]);
	useEffect(() => { try { localStorage.setItem(CODE_STORE_KEY, JSON.stringify({ lang, code, input: cases[0]?.input ?? "", cases })); } catch { /* storage blocked */ } }, [lang, code, cases]);
	const at = Math.min(active, cases.length - 1);
	const cur = cases[at]!;
	const setCur = (patch: Partial<CaseSpec>) => setCases((cs) => cs.map((c, i) => i === at ? { ...c, ...patch } : c));
	const run = async () => { setBusy(true); setSaid(""); setSub(null); setRows(await runCases(code, lang, cases)); setBusy(false); };
	const submit = async () => {
		setBusy(true); setSaid(""); setRows(null);
		const done = await runCases(code, lang, hidden);
		const s = summarize(done.map((r) => r.judged));
		setSub({ passed: s.passed, total: s.total, accepted: s.accepted, first: s.firstFail === null ? null : done[s.firstFail]!, gaveUp: false });
		setBusy(false);
	};
	const firstRun: RunResult | null = rows?.[0]?.run ?? null;
	const outputText = firstRun ? (firstRun.stopped ? "Stopped: it ran for more than 3 seconds." : lang === "sql" ? (firstRun.error ? "" : (firstRun.results ?? []).map((x) => resultText(x)).join("\n\n") || `${firstRun.changes ?? 0} rows changed.`) : outputOf(firstRun, lang)) : "";
	const ask = () => {
		const editor = document.querySelector<HTMLElement>("[data-file-path-default]");
		if (!editor) { setSaid("Open a session first, then ask about your code."); return; }
		const err = firstRun?.error ? `\nError: ${firstRun.error.type}${firstRun.error.line ? ` on line ${firstRun.error.line}` : ""}: ${firstRun.error.message}` : "";
		const text = `My ${LANGS[lang]} code:\n\`\`\`${lang === "js" ? "javascript" : lang}\n${code}\n\`\`\`\n${outputText ? `Output:\n\`\`\`\n${outputText.slice(0, 2000)}\n\`\`\`\n` : ""}${err}\n\n`;
		editor.dispatchEvent(new CustomEvent(INSERT_TEXT_EVENT, { detail: text }));
		setSaid("Added to your message. Type your question and send.");
	};
	// one case with nothing expected: the plain output, as before (SQL keeps its tables)
	const plain = rows && rows.length === 1 && rows[0]!.spec.expected === null ? rows[0]! : null;
	const sqlTables = plain && lang === "sql" && !plain.run.error && !plain.run.stopped;
	return (
		<aside className="crux-code-panel crux-glass lh-no-drag" aria-label="Code" data-testid="code-panel">
			<header className="flex items-center gap-2">
				<CodeIcon className="size-4 text-primary" aria-hidden />
				<b className="flex-1 text-sm">Code</b>
				<select className="crux-room-input py-1 text-xs" aria-label="Language" value={lang} onChange={(e) => { setLang(e.target.value as Lang); setRows(null); setSub(null); }}>
					{(Object.keys(LANGS) as Lang[]).map((l) => <option key={l} value={l}>{LANGS[l]}</option>)}
				</select>
				<Button size="icon-sm" variant="ghost" className="cursor-pointer" aria-label="Close" onClick={onClose}><XIcon className="size-4" /></Button>
			</header>
			<textarea className="crux-code-input" aria-label={`${LANGS[lang]} code`} spellCheck={false} rows={8} value={code} placeholder={PLACEHOLDER[lang]}
				onChange={(e) => setCode(e.target.value)}
				onKeyDown={(e) => { if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); const t = e.currentTarget, s = t.selectionStart; t.setRangeText(lang === "sql" ? "  " : "    ", s, t.selectionEnd, "end"); setCode(t.value); } if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void run(); } }} />
			<div className="grid gap-1.5" data-testid="testcase-area">
				<span className="crux-case-label">Testcase</span>
				<div className="crux-case-tabs" role="tablist" aria-label="Testcases">
					{cases.map((_, i) => (
						<button key={i} type="button" role="tab" aria-selected={i === at} className="crux-case-tab" onClick={() => setActive(i)}>Case {i + 1}</button>
					))}
					<button type="button" className="crux-case-tab" aria-label="Add a case" onClick={() => { setCases((cs) => [...cs, { input: "", expected: null }]); setActive(cases.length); }}><PlusIcon className="inline size-3" aria-hidden /></button>
					{cases.length > 1 && <button type="button" className="crux-case-tab" aria-label={`Remove case ${at + 1}`} onClick={() => { setCases((cs) => cs.filter((_, i) => i !== at)); setActive(0); }}>Remove</button>}
				</div>
				{lang !== "sql" && <label className="crux-room-field">Input <span className="crux-room-sub">(one line for each input())</span><textarea className="crux-code-input" rows={2} spellCheck={false} value={cur.input} onChange={(e) => setCur({ input: e.target.value })} /></label>}
				<label className="crux-room-field">Expected <span className="crux-room-sub">(optional: add it to get a verdict)</span><textarea className="crux-code-input" rows={2} spellCheck={false} value={cur.expected ?? ""} onChange={(e) => setCur({ expected: e.target.value === "" ? null : e.target.value })} /></label>
			</div>
			<div className="flex flex-wrap gap-2">
				<Button size="sm" className="cursor-pointer" disabled={busy || !code.trim()} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
				{hidden.length > 0 && <Button size="sm" variant="secondary" className="cursor-pointer" disabled={busy || !code.trim()} onClick={() => void submit()}>Submit</Button>}
				<Button size="sm" variant="outline" className="cursor-pointer" disabled={!code.trim()} onClick={ask}>Ask the tutor</Button>
				<span className="crux-room-sub self-center">Ctrl+Enter runs</span>
			</div>
			{(rows || sub) && (
				<div className="grid gap-2" aria-live="polite" data-testid="test-result-area">
					<span className="crux-case-label">Test result</span>
					{plain && sqlTables && (plain.run.results?.length ? plain.run.results.map((r, i) => (
						<div key={i} className="crux-sql-wrap"><table className="crux-sql"><thead><tr>{r.columns.map((c, j) => <th key={j}>{c}</th>)}</tr></thead><tbody>{r.rows.map((row, j) => <tr key={j}>{row.map((v, k) => <td key={k}>{v === null ? "NULL" : String(v)}</td>)}</tr>)}</tbody></table></div>
					)) : <p className="crux-room-sub">Done. {plain.run.changes ? `${plain.run.changes} rows changed.` : "No rows returned."}</p>)}
					{plain && !sqlTables && <RunOutput run={plain.run} lang={lang} />}
					{plain && plain.run.truncated && <p className="crux-room-sub">Output was cut.</p>}
					{rows && !plain && <CaseResults rows={rows} lang={lang} />}
					{sub && (
						<div className="crux-cases" data-testid="submit-result">
							<p className="crux-case-head" data-v={sub.accepted ? "accepted" : "wrong_answer"}><b>{sub.accepted ? "Accepted" : "Not yet"}</b> · {sub.passed}/{sub.total} hidden cases passed</p>
							{!sub.accepted && !sub.gaveUp && sub.first && <Button size="xs" variant="outline" className="cursor-pointer justify-self-start" onClick={() => setSub({ ...sub, gaveUp: true })}>Give up: show the first failing case</Button>}
							{sub.gaveUp && sub.first && <CaseResults rows={[sub.first]} lang={lang} />}
						</div>
					)}
				</div>
			)}
			{said && <p className="crux-room-sub" role="status">{said}</p>}
		</aside>
	);
}

/** The Code chip in a session's top bar, beside Files. Also opens when a chat code block's Open in Code asks. */
export function CodeChip() {
	const [open, setOpen] = useState(false);
	const [load, setLoad] = useState<{ n: number; p: OpenCodePayload } | null>(null);
	useEffect(() => {
		const on = (e: Event) => { setLoad((l) => ({ n: (l?.n ?? 0) + 1, p: (e as CustomEvent<OpenCodePayload>).detail })); setOpen(true); };
		window.addEventListener(OPEN_CODE_EVENT, on);
		return () => window.removeEventListener(OPEN_CODE_EVENT, on);
	}, []);
	return (
		<>
			<Hint label="Run Python, SQL or JavaScript here" side="bottom">
				<button type="button" data-testid="code-chip" aria-expanded={open} onClick={() => setOpen((o) => !o)} onPointerEnter={() => warmEngine("python")}
					className="lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground">
					<CodeIcon className="size-3.5 text-primary" aria-hidden />
					<span className="sr-only xl:not-sr-only">Code</span>
				</button>
			</Hint>
			{open && <CodePanel key={load?.n ?? 0} load={load?.p} onClose={() => setOpen(false)} />}
		</>
	);
}

export { languageOf };
