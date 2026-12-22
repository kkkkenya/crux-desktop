/** Audit H1: the tutor's file tools cannot open the release signing key or the desktop app's private data. */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { isSensitivePath } from "../src/agent/tools/fs-shared.ts";

const home = path.join(os.tmpdir(), "crux-private-home");
const at = (...p: string[]) => path.join(home, ...p);
const roaming = ["AppData", "Roaming"];

it("the signing key folder and the app's private data are refused", () => {
	for (const file of [
		at(".crux-desktop", "patch-signing.pem"),
		at(...roaming, "Crux"),
		at(...roaming, "Crux", "crux-account.json"),
		at(...roaming, "Crux", "Partitions", "crux", "Network", "Cookies"),
		at(...roaming, "crux", "remote", "phones.json"),
		at(...roaming, "Crux-dev", "remote", "phones.json"),
		at("Library", "Application Support", "Crux", "remote", "phones.json"),
		at(".config", "Crux", "crux-account.json"),
		at(...roaming, "Crux", "data", "..", "remote", "phones.json"),
	]) assert.equal(isSensitivePath(file, home, at("repo", "auth.json")), true, file);
});

it("the student's own sessions and uploads stay readable", () => {
	for (const file of [
		at(...roaming, "Crux", "data", "graph", "materials", "s1.md"),
		at(...roaming, "Crux", "data", "chats", "c1.json"),
		at("Documents", "Crux", "Hub", "notes.pdf"),
		at("repo", "data", "graph", "materials", "s1.md"),
	]) assert.equal(isSensitivePath(file, home, at("repo", "auth.json")), false, file);
});

it("the desktop app's data folder is found wherever it is, from the auth file it was given", () => {
	const userData = at("elsewhere", "profile");
	const auth = path.join(userData, "auth.json");
	const before = process.env.LH_DESKTOP_SERVER;
	process.env.LH_DESKTOP_SERVER = "1";
	try {
		assert.equal(isSensitivePath(path.join(userData, "remote", "phones.json"), home, auth), true);
		assert.equal(isSensitivePath(path.join(userData, "data", "graph", "materials", "s.md"), home, auth), false);
	} finally {
		if (before === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = before;
	}
});
