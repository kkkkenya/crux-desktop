/**
 * The document-sourced session's prompt segment (issue #175): when a
 * ChatRecord carries sourceDocuments, the prober and the teacher get this
 * segment APPENDED to their composed instructions — the same trailing
 * position and `---` join the narration rule uses (teacher-agent.ts
 * baseAgentOptions), keeping the static doctrine prefix byte-stable for
 * provider caching. It is per-session state, so it cannot be a static
 * prompts/ fragment (those compose identically for every session; the
 * override machinery does not apply to it).
 *
 * The segment states the contract the issue asks for: the documents — not
 * the goal text — define the curriculum. The agent reads the staged
 * material itself (the read tool; the path is agent-readable by design),
 * probes what the learner already understands OF THE DOCUMENT'S topics,
 * and plans/teaches through the document's content.
 */
import type { SourceDocumentRef } from "../core/contracts.ts";

/** The segment text for one session's documents; null when there are none
 * (the ordinary goal-described session — nothing is appended). */
export function sourceDocumentsSegment(documents: readonly SourceDocumentRef[] | undefined): string | null {
	if (!documents || documents.length === 0) return null;
	const lines = documents.map((doc, i) => `${i + 1}. ${doc.name} — read it at \`${doc.path}\``);
	return [
		"## Session source documents",
		"",
		"This session was created from documents the learner chose. They are the curriculum:",
		"",
		...lines,
		"",
		"- **Read the material before anything else.** Use the `read` tool on each path above (continue with `offset` until you have the whole document) BEFORE probing or planning. The document's content — its topics, its structure, its depth — defines what this lesson covers.",
		"- The learner's goal text is a lens, not the syllabus: use it to judge emphasis and depth, never to import outside material they did not attach.",
		"- **Probe their understanding of the document's topics**, exactly as the probe doctrine demands: strands come from the document, and the map locates their edge within them.",
		"- **Plan and teach through the document's content** in the document's own order when it has one, adapting pace and depth to what probing revealed.",
		"- **Reference the document directly.** Whenever a step, formula, definition or worked example comes from it, say where: the document's name and its page, section or heading (for example \"EMM 302 notes, p. 14, Shear force\"). Quote a short line when the exact wording matters, so the learner can find the place in their own copy.",
		"- **Link every reference to the document.** The learner sees their files beside the lesson, and a link opens the file at that place. Write it as a markdown link whose target is `#source=<number>&page=<page>&find=<words>`, with the document's number from the list above, the page (the `[p. N]` marker; leave `page` out when the text has none) and a few exact words from that spot, such as a figure caption or heading. For example: `[Figure Q2 in your CAT 2](#source=3&page=1&find=Figure%20Q2)`. Use links in your messages, in question text and in your thinking alike; never invent a page.",
		"- **Send them to read, sometimes.** When the next question rests on a short passage of their document (a definition, a worked example, a figure and its paragraph, at most a page), have them read it first: link the exact spot, say in one line what to look for, then ask the question in the same message, so it can be answered from what they just read. Do this when reading teaches more than telling would, not every turn: learning to find and infer from their own material is part of the lesson. Never send them to a long chapter.",
		"- Stay honest to the text: teach what the document says, and say so plainly when their questions reach beyond it.",
	].join("\n");
}
