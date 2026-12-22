/** The session list's loader. On 2026-12-22 a copy of the owner's data showed the first /api/chats after "Update now"
 * hanging for seconds: with one request allowed at a time and no limit on it, a request that never came back
 * blocked every later refresh, and the sessions stayed away until the app was reopened. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createListLoader } from "../lib/list-loader.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits for the condition, not for a guessed time: this PC is often busy. */
async function until(ok: () => boolean) { for (let i = 0; i < 500 && !ok(); i++) await wait(10); }
const never = (signal: AbortSignal) => new Promise<string[]>((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))));

test("a request that never answers is dropped after the limit and tried again", async () => {
	let calls = 0;
	const seen: string[][] = [];
	const loader = createListLoader({ load: (signal) => (++calls === 1 ? never(signal) : Promise.resolve(["a"])), onList: (l) => seen.push(l), timeoutMs: 20, retryMs: 5 });
	void loader.refresh();
	await until(() => seen.length > 0);
	assert.deepEqual(seen, [["a"]]);
	loader.stop();
});

test("a load that ignores its abort signal cannot block the list either", async () => {
	let calls = 0;
	const seen: string[][] = [];
	const loader = createListLoader({ load: () => (++calls === 1 ? new Promise<string[]>(() => {}) : Promise.resolve(["a"])), onList: (l) => seen.push(l), timeoutMs: 20, retryMs: 5 });
	void loader.refresh();
	await until(() => seen.length > 0);
	assert.deepEqual(seen, [["a"]]);
	loader.stop();
});

test("refreshes asked for during a request share one more request after it, so the last change is never missed", async () => {
	let calls = 0;
	let server = ["old"];
	const seen: string[][] = [];
	const loader = createListLoader({ load: async () => { calls++; const now = [...server]; await wait(15); return now; }, onList: (l) => seen.push(l), timeoutMs: 500, retryMs: 5 });
	void loader.refresh();
	await wait(5);
	server = ["old", "new"];
	void loader.refresh(); void loader.refresh(); void loader.refresh();
	await until(() => seen.at(-1)?.includes("new") ?? false);
	assert.deepEqual(seen.at(-1), ["old", "new"]);
	assert.equal(calls, 2);
	loader.stop();
});

test("a failed load never reports an empty list; it retries until a real one arrives", async () => {
	let calls = 0;
	const seen: string[][] = [];
	const loader = createListLoader({ load: async () => { if (++calls < 4) throw new Error("403"); return ["a"]; }, onList: (l) => seen.push(l), timeoutMs: 100, retryMs: 5 });
	void loader.refresh();
	await until(() => seen.length > 0);
	assert.deepEqual(seen, [["a"]]);
	assert.equal(calls, 4);
	loader.stop();
});

test("after stop nothing is loaded or reported, and start allows it again", async () => {
	let calls = 0;
	const seen: string[][] = [];
	const loader = createListLoader({ load: async () => { calls++; throw new Error("down"); }, onList: (l) => seen.push(l), timeoutMs: 100, retryMs: 10 });
	void loader.refresh();
	await until(() => calls > 0);
	loader.stop();
	const before = calls;
	await wait(50);
	assert.equal(calls, before);
	loader.start();
	void loader.refresh();
	assert.equal(calls, before + 1);
	loader.stop();
});

test("a server that always takes longer than the first limit is still reached", async () => {
	const seen: string[][] = [];
	const slow = (signal: AbortSignal) => new Promise<string[]>((ok, no) => {
		const t = setTimeout(() => ok(["a"]), 150);
		signal.addEventListener("abort", () => { clearTimeout(t); no(new Error("aborted")); });
	});
	const loader = createListLoader({ load: slow, onList: (l) => seen.push(l), timeoutMs: 100, retryMs: 5 });
	void loader.refresh();
	await until(() => seen.length > 0);
	loader.stop();
	assert.deepEqual(seen, [["a"]]);
});
