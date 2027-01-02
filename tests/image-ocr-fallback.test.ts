import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { deflateSync } from "node:zlib";

const tmp = mkdtempSync(join(tmpdir(), "lh-image-ocr-fallback-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function makeTinyPng(): Buffer {
	const crc32 = (buf: Buffer): number => {
		let c = 0xffffffff;
		for (let i = 0; i < buf.length; i++) {
			c ^= buf[i]!;
			for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
		}
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer): Buffer => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length, 0);
		const t = Buffer.from(type, "ascii");
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
		return Buffer.concat([len, t, data, crc]);
	};
	const raw = Buffer.from([0, 255, 0, 0]); // 1x1 red pixel
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(1, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const PNG_BYTES = makeTinyPng();
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const { readNotesFile } = await import("../src/server/notes-file.ts");
const { createReadTool } = await import("../src/agent/tools/read.ts");
const { IMAGE_TO_TEXT_PROMPT, isImageReadError } = await import("../src/core/image-ocr-fallback.ts");

describe("image-ocr-fallback", () => {
	it("refuses raw image uploads in readNotesFile instead of decoding binary bytes as text", async () => {
		const pngRes = await readNotesFile(new File([PNG_BYTES as BlobPart], "diagram.png", { type: "image/png" }));
		assert.equal(pngRes.kind, "refused");
		if (pngRes.kind === "refused") {
			assert.match(pngRes.error, /Gemini|ChatGPT|own AI/i);
			assert.match(pngRes.error, /\.md|\.txt/i);
			assert.equal(isImageReadError(pngRes.error), true);
		}

		const jpgRes = await readNotesFile(new File([JPEG_BYTES as BlobPart], "notes.jpg", { type: "image/jpeg" }));
		assert.equal(jpgRes.kind, "refused");
		if (jpgRes.kind === "refused") {
			assert.equal(isImageReadError(jpgRes.error), true);
		}
	});

	it("gives a text-only model actionable alternatives and the transcription prompt when reading an image", async () => {
		const imgPath = join(tmp, "circuit.png");
		writeFileSync(imgPath, PNG_BYTES);
		const textOnlyModel: Pick<Model<Api>, "input" | "inputLimits"> = { input: ["text"] };
		const result = await createReadTool(textOnlyModel).execute!("r1", { path: imgPath });
		const text = result.content
			.filter((b): b is { type: "text"; text: string } => b.type === "text")
			.map((b) => b.text)
			.join("\n");
		const images = result.content.filter((b) => b.type === "image");

		assert.equal(images.length, 0, "text-only model must not receive raw image attachment");
		assert.match(text, /\[Current model does not support images\. The image will be omitted from this request\.\]/);
		assert.match(text, /Gemini|ChatGPT/i);
		assert.match(text, /\.md|\.txt/i);
		assert.ok(text.includes(IMAGE_TO_TEXT_PROMPT.slice(0, 40)), "includes the ready-to-paste transcription prompt");
	});

	it("identifies image/scan error messages for UI fallback rendering", () => {
		assert.equal(isImageReadError("scan.pdf: This PDF is a scan (image-only) with no text layer."), true);
		assert.equal(isImageReadError("photo.png: Images can't be added directly as a lesson document."), true);
		assert.equal(isImageReadError("Network error: failed to fetch"), false);
	});
});
