/** Checks shared by the release and quick-update scripts. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Why this must not be released, or null. builtMs: when a ready-made installer was built.
 * @param {{ status: string, headMs: number, builtMs?: number }} state */
export function releaseBlocker({ status, headMs, builtMs }) {
	if (status.trim()) return `there are uncommitted files; commit them first, so the release is what git says it is:\n${status.trimEnd()}`;
	if (builtMs !== undefined && builtMs < headMs) return "the installer is older than the last commit; build it again";
	return null;
}

/** releaseBlocker for the repo at root (and the installer file, when there is one). */
export function checkRelease(root, built) {
	const git = (args) => {
		const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
		if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
		return r.stdout;
	};
	return releaseBlocker({
		status: git(["status", "--porcelain"]),
		headMs: Number(git(["log", "-1", "--format=%ct"])) * 1000,
		builtMs: built ? fs.statSync(built).mtimeMs : undefined,
	});
}

/** Stop the app loading an in-app update (electron/crux-patch.cjs) instead of the server just copied into it. */
export function switchOffPatch(userData) {
	const active = path.join(userData, "server-patch", "active.json");
	if (!fs.existsSync(active)) return false;
	fs.renameSync(active, `${active}.off`);
	return true;
}
