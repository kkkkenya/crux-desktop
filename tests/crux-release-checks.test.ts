/** Audit L2, L3: the release and quick-update scripts. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { releaseBlocker, switchOffPatch } from "../scripts/release-checks.mjs";

const { activePatch } = createRequire(import.meta.url)("../electron/crux-patch.cjs");
const read = (f: string) => fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");

it("a release is refused with uncommitted files or an installer older than the last commit", () => {
	assert.equal(releaseBlocker({ status: "", headMs: 1000 }), null);
	assert.equal(releaseBlocker({ status: "", headMs: 1000, builtMs: 2000 }), null);
	assert.match(releaseBlocker({ status: " M app/page.tsx\n", headMs: 1000 })!, /uncommitted[\s\S]*app\/page\.tsx/);
	assert.match(releaseBlocker({ status: "", headMs: 2000, builtMs: 1000 })!, /older than the last commit/);
});

it("both release scripts check before they upload", () => {
	for (const script of ["crux-patch-release.mjs", "crux-installer-release.mjs"]) {
		const source = read(script);
		const check = source.indexOf("checkRelease(");
		assert.ok(check > 0 && check < source.indexOf('"release", "view"'), script);
	}
});

it("a quick update switches off the in-app update that would run instead of it", () => {
	const userData = fs.mkdtempSync(path.join(os.tmpdir(), "crux-quick-"));
	assert.equal(switchOffPatch(userData), false);
	const standalone = path.join(userData, "server-patch", "0.9.1", "standalone");
	fs.mkdirSync(standalone, { recursive: true });
	fs.writeFileSync(path.join(standalone, "server.js"), "");
	fs.writeFileSync(path.join(userData, "server-patch", "active.json"), JSON.stringify({ version: "0.9.1", shell: "0.9.0" }));
	assert.ok(activePatch(userData, "0.9.0"));
	assert.equal(switchOffPatch(userData), true);
	assert.equal(activePatch(userData, "0.9.0"), null);
	assert.match(read("crux-update.mjs"), /switchOffPatch\(/);
});
