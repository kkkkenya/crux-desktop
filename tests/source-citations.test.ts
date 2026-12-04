/** fixplan-j §16 (owner, 2026-12-05): documents are referenced directly, and the learner is not "he". */
import assert from "node:assert/strict";
import { it } from "node:test";
import { sourceDocumentsSegment } from "../src/agent/source-documents.ts";

it("the source-documents segment asks for direct references and uses neutral wording", () => {
	const s = sourceDocumentsSegment([{ id: "a", name: "EMM 302 notes.pdf", path: "/tmp/a.md" }] as never) ?? "";
	assert.match(s, /Reference the document directly/);
	assert.match(s, /page, section or heading/);
	assert.doesNotMatch(s, /\b(he|his|him)\b/);
});
