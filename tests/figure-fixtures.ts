/** Loader for tests/fixtures/figures/<kind>/<name>.json (fixplan-k F0.5); shared by the fixture and layout tests. */
import fs from "node:fs";
import path from "node:path";

export interface Fixture {
	source: string;
	spec: Record<string, unknown>;
	expect?: Record<string, number>;
	tol?: number;
	error?: string;
}

export const FIXTURE_DIR = path.join(import.meta.dirname, "fixtures", "figures");

export function loadFixtures(): { kind: string; name: string; fx: Fixture }[] {
	const out: { kind: string; name: string; fx: Fixture }[] = [];
	if (!fs.existsSync(FIXTURE_DIR)) return out;
	for (const kind of fs.readdirSync(FIXTURE_DIR).sort()) {
		const dir = path.join(FIXTURE_DIR, kind);
		if (!fs.statSync(dir).isDirectory()) continue;
		for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
			out.push({ kind, name: f.replace(/\.json$/, ""), fx: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Fixture });
		}
	}
	return out;
}

