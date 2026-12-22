/** Audit L8: upstream's release workflow never runs on the Crux fork (a v* tag would leave a draft release). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { it } from "node:test";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(source: string): { jobs: Record<string, { if?: string; needs?: string | string[] }> } };

it("every job of release.yml is held back outside upstream", () => {
	const { jobs } = yaml.load(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
	assert.equal(jobs.quality!.if, "github.repository == 'amosblomqvist/learnharness'");
	for (const [name, job] of Object.entries(jobs)) {
		if (name === "quality") continue;
		assert.ok(job.needs, `${name} needs a guarded job`);
		assert.doesNotMatch(job.if ?? "", /always\(\)|failure\(\)|cancelled\(\)/, name);
	}
});
