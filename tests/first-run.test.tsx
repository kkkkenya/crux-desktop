/** What a new student meets first: no dashes for missing models, and readable names for the tutor's instructions. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { pickerLabels } from "../components/model-picker.tsx";
import { instructionName } from "../components/settings/instruction-names.ts";

describe("the model buttons before anything is set up", () => {
	it("are hidden with no AI account: the Connect button already says what is missing", () => {
		assert.equal(pickerLabels({ hasAccount: false, model: undefined, level: undefined }), null);
	});
	it("ask for a model, with no thinking button, when an account is there but no model is chosen", () => {
		assert.deepEqual(pickerLabels({ hasAccount: true, model: undefined, level: undefined }), { model: "Choose a model", level: null });
	});
	it("show the chosen model and level", () => {
		assert.deepEqual(pickerLabels({ hasAccount: true, model: "Sol", level: "High" }), { model: "Sol", level: "High" });
	});
	it("keep a chosen model visible even if its account is gone, so it can be changed", () => {
		assert.deepEqual(pickerLabels({ hasAccount: false, model: "Sol", level: undefined }), { model: "Sol", level: null });
	});
	it("show nothing while the list is still loading, never a dash", () => {
		assert.equal(pickerLabels({ hasAccount: undefined, model: undefined, level: undefined }), null);
	});
});

describe("tutor instruction names", () => {
	const root = new URL("../src/agent/prompts/", import.meta.url);
	it("every part that ships has its own plain name, not a file name", () => {
		const names = new Map<string, string>();
		for (const dir of ["teacher", "prober", "practice", "shared"]) for (const file of readdirSync(new URL(`${dir}/`, root))) {
			if (!/^\d.*\.md$/.test(file)) continue;
			const name = instructionName(`${dir}/${file}`);
			assert.doesNotMatch(name, /\.md|\/|^\d/, file);
			assert.equal(names.get(name), undefined, `${file} and ${names.get(name)} share a name`);
			names.set(name, file);
		}
		assert.ok(names.size >= 20);
	});
	it("a part added later still reads as words", () => {
		assert.equal(instructionName("shared/42-new-idea.md"), "New idea");
	});
});
