import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const { createAgyLauncher } = await import("../src/agent/antigravity-cli/launch.ts");

const dir = mkdtempSync(join(tmpdir(), "crux-agy-version-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function setup(name: string) {
	const binary = join(dir, name);
	writeFileSync(binary, "one");
	let answer = async () => "9.9.9";
	let checks = 0, starts = 0;
	const launch = createAgyLauncher({
		findBinary: () => binary,
		readVersion: () => { checks++; return answer(); },
		spawnProcess: (() => { starts++; return {}; }) as never,
	});
	return {
		binary,
		run: async () => launch([], { cwd: dir, env: {} as NodeJS.ProcessEnv }),
		answer: (next: () => Promise<string>) => { answer = next; },
		counts: () => ({ checks, starts }),
	};
}

test("a version that passed is not asked for again, so a busy laptop cannot fail the next reply", async () => {
	const agy = setup("same.exe");
	await agy.run();
	agy.answer(async () => { throw new Error("timed out"); });
	await agy.run();
	assert.deepEqual(agy.counts(), { checks: 1, starts: 2 });
});

test("an updated or replaced AGY is checked again", async () => {
	const agy = setup("updated.exe");
	await agy.run();
	writeFileSync(agy.binary, "a different build");
	agy.answer(async () => "0.0.1");
	await assert.rejects(agy.run(), /requires an update/);
	assert.deepEqual(agy.counts(), { checks: 2, starts: 1 });
});

test("a failed check is never remembered", async () => {
	const agy = setup("failed.exe");
	agy.answer(async () => { throw new Error("timed out"); });
	await assert.rejects(agy.run(), /could not be checked/);
	agy.answer(async () => "9.9.9");
	await agy.run();
	assert.deepEqual(agy.counts(), { checks: 2, starts: 1 });
});
