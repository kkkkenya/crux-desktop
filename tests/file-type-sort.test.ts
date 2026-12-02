import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILE_SORT_LABELS, FILE_TYPE_ORDER, fileTypeOf, groupFilesByType, parseSortMode, sortFiles } from "../lib/file-list";

describe("file type sort", () => {
	it("fileTypeOf maps extensions in any case", () => {
		assert.equal(fileTypeOf("a.PDF"), "PDF");
		assert.equal(fileTypeOf("a.doc"), "Word");
		assert.equal(fileTypeOf("a.DOCX"), "Word");
		for (const e of ["ppt", "pptx", "key"]) assert.equal(fileTypeOf(`a.${e}`), "Slides");
		for (const e of ["png", "jpg", "JPEG", "gif", "webp", "heic", "heif"]) assert.equal(fileTypeOf(`a.${e}`), "Images");
		assert.equal(fileTypeOf("a.md"), "Other");
		assert.equal(fileTypeOf("noext"), "Other");
	});

	it("groups in the fixed order and leaves empty groups out", () => {
		assert.deepEqual([...FILE_TYPE_ORDER], ["PDF", "Word", "Slides", "Images", "Other"]);
		const groups = groupFilesByType([{ name: "z.png" }, { name: "b.txt" }, { name: "a.pdf" }, { name: "c.docx" }]);
		assert.deepEqual(groups.map((g) => g.type), ["PDF", "Word", "Images", "Other"]);
	});

	it("sorts naturally inside a group", () => {
		const groups = groupFilesByType([{ name: "CAT 10.pdf" }, { name: "CAT 2.pdf" }, { name: "x.pptx" }]);
		assert.deepEqual(groups[0]!.files.map((f) => f.name), ["CAT 2.pdf", "CAT 10.pdf"]);
	});

	it("sortFiles by type returns the flattened grouped order", () => {
		const out = sortFiles([{ name: "b.png" }, { name: "a.docx" }, { name: "c.pdf" }, { name: "a.pdf" }], "type").map((f) => f.name);
		assert.deepEqual(out, ["a.pdf", "c.pdf", "a.docx", "b.png"]);
	});

	it("parseSortMode accepts type", () => {
		assert.equal(parseSortMode("type"), "type");
		assert.equal(FILE_SORT_LABELS.type, "File type");
	});
});
