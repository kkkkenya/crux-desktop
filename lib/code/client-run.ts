/**
 * Running code in this window (browser only): one worker per language, kept between runs and loaded early (warmEngine:
 * when the Code panel opens or a Run button first scrolls into view). The 3 s limit counts from when the engine is
 * ready and the run is sent, not from when it started loading. At the limit the worker is ended and the next run
 * starts a fresh one.
 */
export type Lang = "python" | "sql" | "js";
export const RUN_LIMIT_MS = 3000;
export type RunResult = {
	stopped?: boolean; out?: string; truncated?: boolean; blocked?: string | null;
	error?: { line: number | null; type: string; message: string } | null;
	results?: { columns: string[]; rows: unknown[][]; truncated: boolean }[]; changes?: number;
};

type Engine = { worker: Worker; ready: Promise<void>; queue: Promise<unknown> };
const engines = new Map<Lang, Engine>();

function engineFor(lang: Lang): Engine {
	const have = engines.get(lang);
	if (have) return have;
	const worker = new Worker("/engines/code-worker.js");
	const ready = new Promise<void>((resolve) => {
		worker.onmessage = () => resolve(); // loaded (or failed to load: the run then reports the error itself)
		worker.onerror = () => resolve();
		worker.postMessage({ warm: true, lang });
	});
	const e: Engine = { worker, ready, queue: ready };
	engines.set(lang, e);
	return e;
}

/** Start loading a language's engine now. */
export function warmEngine(lang: Lang): void {
	try { engineFor(lang); } catch { /* no Worker here (tests, old browser): a run reports it */ }
}

export function runCode(code: string, input: string, lang: Lang): Promise<RunResult> {
	let e: Engine;
	try { e = engineFor(lang); } catch (err) { return Promise.resolve({ out: "", error: { line: null, type: "Error", message: String((err as Error)?.message || "The code cell could not start.") } }); }
	const mine = e;
	const job = mine.queue.then(() => engines.get(lang) !== mine ? runCode(code, input, lang) : new Promise<RunResult>((resolve) => {
		const done = (r: RunResult, drop: boolean) => {
			clearTimeout(stop);
			if (drop) { mine.worker.terminate(); if (engines.get(lang) === mine) engines.delete(lang); }
			resolve(r);
		};
		const stop = setTimeout(() => done({ stopped: true }, true), RUN_LIMIT_MS);
		mine.worker.onmessage = ({ data }) => done(data.ok ? data.result : { out: "", error: { line: null, type: "Error", message: data.error } }, false);
		mine.worker.onerror = (ev) => done({ out: "", error: { line: null, type: "Error", message: ev.message || "The code cell could not start." } }, true);
		mine.worker.postMessage({ code, input, lang });
	}));
	mine.queue = job;
	return job;
}
