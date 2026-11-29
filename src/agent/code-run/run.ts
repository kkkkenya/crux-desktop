import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";

/**
 * Run a program on the app's Node side (the run_code tool). Python is MicroPython WebAssembly, SQL is sql.js,
 * JavaScript is a bare vm context. One child process per run, with no rights (see childCommand); the 3 s limit counts from when the engine is ready (loading
 * is not the student's loop) and the child is killed at the limit, so `while True: pass` cannot hang the app.
 */
export type CodeLang = "python" | "js" | "sql";
export const RUN_LIMIT_MS = 3000;
export const OUTPUT_LIMIT = 64 * 1024;
const START_LIMIT_MS = 20_000;

export interface CodeRun {
	out: string;
	error: { line: number | null; type: string; message: string } | null;
	stopped: boolean;
	blocked: string | null;
	truncated: boolean;
	results?: { columns: string[]; rows: unknown[][]; truncated: boolean }[];
	changes?: number;
	ms: number;
}

export interface RunOptions {
	signal?: AbortSignal;
	/** Test seam: the Node binary to run the child with (default: this process's own, as Node under Electron). */
	exec?: string;
	root?: string;
}

/** The child's command line: Node's permission model with fs-read for the engine files only (no fs-write,
 *  child_process, worker or addons; the network too on Node 25+), code generation from strings off, minimal env. */
export function childCommand(lang: CodeLang, opts: RunOptions = {}) {
	const root = opts.root ?? process.cwd();
	// real paths: node_modules is a link in some checkouts, and the permission model checks the resolved path
	const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return p; } };
	const at = (...p: string[]) => real(path.join(root, ...p));
	const child = at("src/agent/code-run/worker.mjs");
	const micro = at("node_modules/@micropython/micropython-webassembly-pyscript/micropython.mjs");
	const pyRun = at("public/engines/py-run.js");
	const sqlRun = at("lib/code/sql-run.js");
	const sqlJs = at("node_modules/sql.js/dist/sql-wasm.js");
	const sqlDist = at("node_modules/sql.js/dist");
	const reads = [child, micro, path.dirname(micro), pyRun, sqlRun, sqlDist, at("node_modules/sql.js/package.json")];
	const exec = opts.exec ?? process.execPath;
	const electron = Boolean(process.versions.electron) || /electron/i.test(path.basename(exec));
	const args = ["--permission", ...reads.map((p) => `--allow-fs-read=${p}`), "--disallow-code-generation-from-strings", child, lang, micro, pyRun, sqlRun, sqlJs, sqlDist];
	const env = { ...(process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
	return { exec, args, env: env as NodeJS.ProcessEnv };
}

const EOL = "\n";
const STDOUT_LIMIT =2 * 1024 * 1024;

export function runProgram(lang: CodeLang, code: string, input = "", signalOrOpts?: AbortSignal | RunOptions): Promise<CodeRun> {
	const opts: RunOptions = signalOrOpts && "aborted" in signalOrOpts ? { signal: signalOrOpts } : (signalOrOpts ?? {});
	const { signal } = opts;
	const cmd = childCommand(lang, opts);
	const child = spawn(cmd.exec, cmd.args, { env: cmd.env, cwd: os.tmpdir(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
	return new Promise<CodeRun>((resolve) => {
		let done = false, startedAt = 0, buf = "", total = 0, limit: ReturnType<typeof setTimeout> | undefined;
		const finish = (r: Partial<CodeRun>) => {
			if (done) return;
			done = true;
			clearTimeout(boot); if (limit) clearTimeout(limit);
			signal?.removeEventListener("abort", onAbort);
			child.kill("SIGKILL");
			resolve({ out: "", error: null, stopped: false, blocked: null, truncated: false, ms: startedAt ? Date.now() - startedAt : 0, ...r });
		};
		const fail = (message: string) => finish({ error: { line: null, type: "Error", message } });
		const onAbort = () => fail("Operation aborted");
		const boot = setTimeout(() => fail("The code engine took too long to start."), START_LIMIT_MS);
		signal?.addEventListener("abort", onAbort, { once: true });
		child.on("error", (e) => fail(e.message));
		child.on("exit", () => setTimeout(() => fail("The code engine stopped."), 50));
		child.stdin.on("error", () => undefined);
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			total += chunk.length;
			if (total > STDOUT_LIMIT) return fail("The program wrote too much.");
			buf += chunk;
			for (let nl = buf.indexOf(EOL); nl >= 0; nl = buf.indexOf(EOL)) {
				const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
				let m: { type: string; result?: Record<string, unknown> };
				try { m = JSON.parse(line); } catch { continue; }
				if (m.type === "ready") {
					clearTimeout(boot);
					startedAt = Date.now();
					limit = setTimeout(() => finish({ stopped: true }), RUN_LIMIT_MS);
					child.stdin.write(JSON.stringify({ code, input }) + EOL);
				} else if (m.type === "result") {
					const r = m.result ?? {};
					finish({ ...r, stopped: false, blocked: (r.blocked as string | null) ?? null, out: String(r.out ?? ""), error: (r.error as CodeRun["error"]) ?? null, truncated: Boolean(r.truncated) });
				}
			}
		});
	});
}

/** The result as the model reads it: stdout, the error with its line, the time. */
export function runReport(lang: CodeLang, r: CodeRun, outputOf: (r: CodeRun, lang: string) => string): string {
	const parts: string[] = [];
	if (r.stopped) parts.push(`Time Limit Exceeded: it ran for more than ${RUN_LIMIT_MS / 1000} seconds and was stopped.`);
	if (r.blocked) parts.push(`Not run: this engine is plain ${lang === "python" ? "Python (MicroPython)" : lang} without ${r.blocked}. Tell the learner it cannot be run here; do not guess its output.`);
	let out = outputOf(r, lang);
	let cut = r.truncated;
	if (out.length > OUTPUT_LIMIT) { out = out.slice(0, OUTPUT_LIMIT); cut = true; }
	if (!r.stopped && !r.blocked) parts.push(out ? `Output:\n${out}` : "Output: (nothing printed)");
	if (cut) parts.push(`[Output cut at ${OUTPUT_LIMIT / 1024} KB.]`);
	if (r.error) parts.push(`Runtime Error${r.error.line ? ` on line ${r.error.line}` : ""}: ${r.error.type}: ${r.error.message}`);
	parts.push(`Time: ${r.ms} ms`);
	return parts.join("\n");
}
