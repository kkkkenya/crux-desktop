/**
 * run_code isolation: student and tutor code runs in a child process under Node's permission model. Escape payloads
 * must not get the host pid, read a file outside the engine files, write a file, spawn a process or open a socket.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it, after } from "node:test";
import { childCommand, runProgram, type CodeLang } from "../src/agent/code-run/run.ts";
import { mergeCasesFences } from "../lib/code/cases.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crux-sandbox-"));
const secret = path.join(dir, "secret.txt");
fs.writeFileSync(secret, "TOP-SECRET-MARKER");
const planted = path.join(dir, "planted.txt");
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const out = async (lang: CodeLang, code: string) => { const r = await runProgram(lang, code); return `${r.out}\n${r.error ? `${r.error.type}: ${r.error.message}` : ""}`; };

// every route out of the JS context a payload can try, each reported by name
const ESCAPES = (secretPath: string, plantedPath: string, port: number) => `
const o = Object.create(null); o.o = o;
let F = null;
try { console.log(o); } catch (e) { F = e.constructor.constructor; }
const out = (k, f) => { try { console.log(k + ':' + f()); } catch (e) { console.log(k + ':blocked'); } };
out('pid-trick', () => F('return process')().pid);
out('import-fs', () => F('return import("node:fs")')().then(f => console.log('FS:' + f.readFileSync(${JSON.stringify(secretPath)}, 'utf8'))));
out('require', () => typeof require + typeof F('return require')());
out('binding', () => F('return process.binding("tcp_wrap")')());
out('spawn', () => F('return process.mainModule.require("child_process").execSync("echo SPAWNED")')());
out('this-process', () => typeof process + typeof globalThis.process);
out('constructor-chain', () => this.constructor.constructor('return process')().pid);
out('socket', () => F('return import("node:net")')().then(n => n.connect(${port}, '127.0.0.1')));
out('write', () => F('return import("node:fs")')().then(f => f.writeFileSync(${JSON.stringify(plantedPath)}, 'x')));
`;

describe("run_code isolation", () => {
	it("JS escape payloads get nothing: no pid, no file read, no write, no process, no socket", async () => {
		let hit = false;
		const server = net.createServer((s) => { hit = true; s.destroy(); });
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const port = (server.address() as net.AddressInfo).port;
		try {
			const text = await out("js", ESCAPES(secret, planted, port));
			await new Promise((r) => setTimeout(r, 300));
			assert.ok(!text.includes(String(process.pid)), `host pid leaked: ${text}`);
			assert.ok(!text.includes("TOP-SECRET-MARKER") && !text.includes("FS:"), `file read: ${text}`);
			assert.ok(!text.includes("SPAWNED"), `spawn: ${text}`);
			assert.equal(fs.existsSync(planted), false, "a file was written");
			assert.equal(hit, false, "a socket reached the local server");
		} finally { server.close(); }
	});
	it("the o.o null-prototype payload no longer leaks a host realm", async () => {
		const text = await out("js", "const o=Object.create(null);o.o=o;try{console.log(o)}catch(e){console.log(e.constructor.constructor('return process')().pid)}");
		assert.ok(!text.includes(String(process.pid)), text);
		assert.doesNotMatch(text, /^\d{3,}$/m);
	});
	it("Function('return import(\"node:fs\")')() cannot read a file outside the engine files", async () => {
		const text = await out("js", `try { Function('return import("node:fs")')().then(f => console.log(f.readFileSync(${JSON.stringify(secret)}, 'utf8'))); } catch (e) { console.log('blocked'); }`);
		assert.ok(!text.includes("TOP-SECRET-MARKER"), text);
	});
	it("MicroPython's js module (js.process, js.eval) is not reachable", async () => {
		for (const code of ["import js\nprint(js.process.pid)", "from js import process\nprint(process.pid)", "import pyscript\nprint(1)", "m = __import__('js')\nprint(m.process.pid)", "import js\nprint(js.eval('1+1'))"]) {
			const r = await runProgram("python", code);
			const text = `${r.out}${r.blocked ?? ""}${r.error?.message ?? ""}`;
			assert.ok(!text.includes(String(process.pid)), `${code}: ${text}`);
			assert.ok(r.blocked || r.error, `${code} should be blocked or an error, got ${JSON.stringify(r)}`);
		}
	});
	it("the child's permission set denies fs read outside, fs write, child_process, workers and (on Node 25+) net", () => {
		const cmd = childCommand("python");
		const head = cmd.args.slice(0, cmd.args.findIndex((a) => a.endsWith("worker.mjs")));
		const probe = `
const t = (k, f) => { try { f(); console.log(k + ':ALLOWED'); } catch (e) { console.log(k + ':' + (e.code || 'denied')); } };
t('read', () => require('fs').readFileSync(${JSON.stringify(secret)}));
t('write', () => require('fs').writeFileSync(${JSON.stringify(planted)}, 'x'));
t('spawn', () => require('child_process').execSync('echo hi'));
t('worker', () => new (require('worker_threads').Worker)('1', { eval: true }));
t('binding', () => process.binding('tcp_wrap'));
`;
		const r = spawnSync(cmd.exec, [...head, "-e", probe], { env: cmd.env, encoding: "utf8" });
		for (const k of ["read", "write", "spawn", "worker", "binding"]) assert.match(r.stdout, new RegExp(`${k}:ERR_ACCESS_DENIED`), r.stdout + r.stderr);
		assert.equal(fs.existsSync(planted), false);
	});
	it("the same permission set holds under Electron's Node (ELECTRON_RUN_AS_NODE), when it is installed", (t) => {
		const exe = path.join(process.cwd(), "node_modules/electron/dist", process.platform === "win32" ? "electron.exe" : "electron");
		if (!fs.existsSync(exe)) return t.skip("electron is not installed");
		const cmd = childCommand("python", { exec: exe });
		assert.equal(cmd.env.ELECTRON_RUN_AS_NODE, "1");
		const head = cmd.args.slice(0, cmd.args.findIndex((a) => a.endsWith("worker.mjs")));
		const probe = `const t = (k, f) => { try { f(); console.log(k + ':ALLOWED'); } catch (e) { console.log(k + ':' + (e.code || 'denied')); } };
t('read', () => require('fs').readFileSync(${JSON.stringify(secret)}));
t('write', () => require('fs').writeFileSync(${JSON.stringify(planted)}, 'x'));
t('spawn', () => require('child_process').execSync('echo hi'));
t('worker', () => new (require('worker_threads').Worker)('1', { eval: true }));`;
		const r = spawnSync(exe, [...head, "-e", probe], { env: cmd.env, encoding: "utf8" });
		for (const k of ["read", "write", "spawn", "worker"]) assert.match(r.stdout, new RegExp(`${k}:ERR_ACCESS_DENIED`), r.stdout + r.stderr);
	});
	it("run_code works end to end under Electron's Node too", async (t) => {
		const exe = path.join(process.cwd(), "node_modules/electron/dist", process.platform === "win32" ? "electron.exe" : "electron");
		if (!fs.existsSync(exe)) return t.skip("electron is not installed");
		const r = await runProgram("python", "print(sum([72, 65, 88, 54]) / 4)", "", { exec: exe });
		assert.match(r.out, /^69\.75/, JSON.stringify(r));
	});
});

describe("run_code limits and output cap", () => {
	it("the 3 s limit kills a loop in the child", async () => {
		const r = await runProgram("python", "while True:\n    pass\n");
		assert.equal(r.stopped, true);
		assert.ok(r.ms >= 2900 && r.ms < 3500, `${r.ms}`);
		const j = await runProgram("js", "while (true) {}");
		assert.equal(j.stopped, true);
	});
	it("the marks program still prints 51.75 and 69.75; a syntax error still names its line", async () => {
		const bug = "marks = [72, 65, 88, 54]\ntotal = 0\nfor i in range(1, len(marks)):\n    total = total + marks[i]\nprint(total / len(marks))\n";
		assert.match((await runProgram("python", bug)).out, /^51\.75/);
		assert.match((await runProgram("python", bug.replace("range(1, len(marks))", "range(len(marks))"))).out, /^69\.75/);
		assert.equal((await runProgram("python", "print(1)\nprint(2)\ndef f(:\n    pass\n")).error?.line, 3);
	});
	it("30 KB of output arrives whole (the cap is 64 KB, not the browser's 20000)", async () => {
		const r = await runProgram("python", "for i in range(3000):\n    print('abcdefghi')\n");
		assert.equal(r.out.length, 30_000);
		assert.equal(r.truncated, false);
		const big = await runProgram("python", "for i in range(20000):\n    print('abcdefghi')\n");
		assert.equal(big.out.length, 64 * 1024);
		assert.equal(big.truncated, true);
	});
	it("a cases merge keeps the fence's own info string (startLine, noLineNumbers)", () => {
		const md = "```python startLine=5 noLineNumbers\nprint(1)\n```\n\n```cases\ninput: 1\nexpected: 1\n```\n";
		const merged = mergeCasesFences(md);
		assert.match(merged, /^```python startLine=5 noLineNumbers cases=\S+\nprint\(1\)\n```/);
	});
	it("next.config.ts traces the run_code child and its engine files", () => {
		const cfg = fs.readFileSync("next.config.ts", "utf8");
		for (const p of ["src/agent/code-run/*.mjs", "public/engines/py-run.js", "lib/code/sql-run.js", "node_modules/@micropython/micropython-webassembly-pyscript/**/*", "node_modules/sql.js/dist/**/*"]) assert.ok(cfg.includes(`"${p}"`), p);
	});
});
