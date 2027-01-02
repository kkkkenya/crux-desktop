/**
 * Shared copy, prompt, and detection helpers for when Crux Harness cannot read
 * an image or scanned PDF directly (e.g. a text-only model like DeepSeek is
 * active, or a lesson-document upload is a raw image / image-only PDF).
 *
 * Gives the learner a concrete alternative: switch to an image-capable model,
 * or transcribe the image into Markdown/text with their own AI (Gemini,
 * ChatGPT, Claude) and share that .md / .txt file back with Crux.
 */

export const CHATGPT_URL = "https://chatgpt.com";

export const IMAGE_TO_TEXT_PROMPT = [
	"Transcribe this image into clean Markdown so I can study from it in another app.",
	"- Keep all headings, question numbers, given values, and SI units exact.",
	"- Write equations in LaTeX ($...$ inline, $$...$$ on their own line).",
	"- Describe every diagram, circuit, graph, or free-body diagram in structured bullet points (supports, loads, dimensions, arrows, axes, labels).",
	"- Do not invent missing numbers; mark anything unreadable as [unclear].",
	"- Output only the transcribed Markdown, ready to paste or save as a .md or .txt file.",
].join("\n");

export const IMAGE_REFUSAL_MESSAGE =
	"Images can't be added directly as a lesson document. Switch to an image-capable model (Gemini or Claude) and attach it in chat, or transcribe it to Markdown/text with your own AI (Gemini or ChatGPT) and add the .md or .txt file here.";

export const SCANNED_PDF_REFUSAL_MESSAGE =
	"This PDF is a scan (image-only) with no text layer. Transcribe it to Markdown/text with your own AI (Gemini or ChatGPT) and add the .md or .txt file, or open it in chat with an image-capable model.";

export const IMAGE_IMPORT_NO_VISION_MESSAGE =
	"Your active model is text-only and no image-capable fallback model is available. Switch to an image-capable model (Gemini or Claude), or transcribe the image to Markdown/text with your own AI (Gemini or ChatGPT) and import the .md or .txt file.";

export const IMAGE_MODEL_FALLBACK_GUIDANCE = [
	"Tell the learner clearly that the active model cannot view images, and offer two ways forward:",
	"1. Switch to an image-capable model (e.g. Gemini via Antigravity CLI, or Claude) in the model picker and resend.",
	"2. Upload the image to their own AI (Gemini or ChatGPT) with the prompt below, then paste the Markdown here or save it as a .md / .txt file and attach it:",
	"",
	"```text",
	IMAGE_TO_TEXT_PROMPT,
	"```",
].join("\n");

/** True when an error message is an image/scan refusal that benefits from the external-AI transcription helper. */
export function isImageReadError(message: string): boolean {
	return /scan\s*\(image-only\)|OCR not supported|Images can't be added directly|does not support images|active model is text-only/i.test(message);
}
