// The run_code child (Node side of Crux). It is started by run.ts as its own process under Node's permission model
// (--permission: no fs-write, child_process, worker or addons; fs-read only for the engine files; Node 26 also denies
// the network, and the lockdown below covers Electron's Node 24, which cannot) with a minimal environment, and
// --disallow-code-generation-from-strings. Python is the Code panel's MicroPython WebAssembly and py-run.js; SQL is
// sql.js; JavaScript runs in a vm context that holds only console and input, built so no host-realm object is
// reachable. Messages are JSON lines: stdin {code, input}, stdout {type: "ready" | "result"}.
// Plain .mjs on purpose: loaded by path, never bundled (same idiom as image-processing/resize-worker.mjs).
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const CAP = 64 * 1024;
const require = createRequire(import.meta.url);
const [lang, microPath, pyRunPath, sqlRunPath, sqlJsPath, sqlDist] = process.argv.slice(2);
const stdout = process.stdout;
const send = (m) => stdout.write(JSON.stringify(m) + "\n");
let engine;

// Networking cannot be denied by --permission on Electron's Node 24: take the entry points away before any student
// code runs. (Student code cannot reach them anyway; this is the third layer.)
function lockdown() {
	const deny = () => { throw new Error("Not available here"); };
	const patch = (mod, names) => { for (const [obj, key] of names) { try { Object.defineProperty(obj, key, { value: deny, configurable: false, writable: false }); } catch { /* already locked */ } } };
	const net = require("node:net"), dgram = require("node:dgram"), dns = require("node:dns"), tls = require("node:tls"), http = require("node:http"), https = require("node:https");
	patch(net, [[net.Socket.prototype, "connect"], [net.Server.prototype, "listen"], [net, "connect"], [net, "createConnection"], [net, "createServer"]]);
	patch(dgram, [[dgram, "createSocket"]]);
	patch(dns, [[dns, "lookup"], [dns, "resolve"]]);
	patch(tls, [[tls, "connect"], [tls, "createServer"]]);
	patch(http, [[http, "request"], [http, "get"], [http, "createServer"]]);
	patch(https, [[https, "request"], [https, "get"], [https, "createServer"]]);
	try { process.binding = deny; } catch { /* permission model already denies it */ }
}

async function load() {
	if (lang === "sql") {
		const initSqlJs = require(sqlJsPath);
		const SQL = await initSqlJs({ locateFile: (f) => sqlDist + "/" + f });
		const { runSql } = await import(pathToFileURL(sqlRunPath).href);
		engine = (code) => runSql(SQL, code, "");
	} else if (lang === "js") {
		engine = (code, input) => runJs(code, input);
	} else {
		const { loadMicroPython } = await import(pathToFileURL(microPath).href);
		const { runPython } = await import(pathToFileURL(pyRunPath).href);
		await runPython(loadMicroPython, "pass", "", CAP); // warm: the 3 s limit starts after this
		engine = (code, input) => runPython(loadMicroPython, code, input, CAP);
	}
}

function runJs(code, input) {
	let out = "", truncated = false;
	// only strings cross into the context, and the host functions never throw: no host-realm object or error is
	// ever visible to the student's code
	const write = (s) => {
		if (out.length >= CAP) { truncated = true; return; }
		out += `${s}\n`;
		if (out.length > CAP) { out = out.slice(0, CAP); truncated = true; }
	};
	const lines = String(input || "").replace(/\r/g, "").split("\n");
	if (lines.at(-1) === "") lines.pop();
	const read = () => (lines.length ? lines.shift() : null);
	const ctx = vm.createContext({ __w: (s) => { write(String(s)); }, __r: read }, { codeGeneration: { strings: false, wasm: false } });
	vm.runInContext(`(() => { const w = __w, r = __r; delete globalThis.__w; delete globalThis.__r;
		const show = (v) => { if (typeof v === 'string') return v; try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { try { return String(v); } catch (e2) { return '[object]'; } } };
		const log = (...a) => w(a.map(show).join(' '));
		globalThis.console = { log, info: log, warn: log, error: log, table: log };
		globalThis.input = globalThis.prompt = (p = '') => { const v = r(); if (v === null) { const e = new Error('No more input.'); e.name = 'EOFError'; throw e; } w(String(p) + v); return v; };
	})()`, ctx);
	try {
		new vm.Script(String(code || ""), { filename: "student.js" }).runInContext(ctx);
		return { out, error: null, truncated };
	} catch (e) {
		let stack = "", name = "Error", message = "";
		try { stack = String(e?.stack || ""); name = String(e?.name || "Error"); message = String(e?.message || e); } catch { message = "Error"; }
		const at = /student\.js:(\d+)/.exec(stack);
		return { out, error: { line: at ? Number(at[1]) : null, type: name, message }, truncated };
	}
}

let buffer = "";
let started = false;
stdout.on("error", () => process.exit(0));
process.stdin.on("data", async (chunk) => {
	buffer += chunk;
	const nl = buffer.indexOf("\n");
	if (nl < 0 || started) return;
	started = true;
	const m = JSON.parse(buffer.slice(0, nl));
	try {
		send({ type: "result", result: await engine(m.code, m.input) });
	} catch (e) {
		send({ type: "result", result: { out: "", error: { line: null, type: "Error", message: String(e?.message || e) } } });
	}
	process.exit(0);
});
try {
	await load();
	lockdown();
	send({ type: "ready" });
} catch (e) {
	send({ type: "result", result: { out: "", error: { line: null, type: "Error", message: `The engine could not start: ${e?.message || e} ${e?.resource || ""}` } } });
	process.exit(0);
}
