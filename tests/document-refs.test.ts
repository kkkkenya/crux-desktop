/**
 * The context sidebar's reference matching (lib/document-refs.ts): which of the
 * session's documents a tutor message names, and where in it. The messages and
 * file names are the EMM 301 session's (2026-12-05); the document texts are
 * short excerpts in the same shape.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { docLabel, docTitle, findReference, locate, locatorOf, pickDoc, plain, signatureOf, splitBlocks, tutorText, type RefDoc } from "../lib/document-refs.ts";

const CAT2 = [
	"# EMM 301 Mechanics of Machines I: CAT 2, Question two",
	"",
	"Typed from a photo posted in the class group on 5 Dec 2026.",
	"",
	"## a) Figure Q2",
	"",
	"In the mechanism shown in figure Q2, the crank DC is turning clockwise at 50 rev/min. Given AB = 60 mm, BC = 180 mm and CD = 30 mm, determine for the given position of the mechanism:",
	"",
	"i. The velocity of point B (8 marks)",
	"",
	"Figure Q2, as drawn:",
	"- A is a fixed pivot at the bottom left. Link AB rises from A to B.",
	"- D is a fixed pivot; crank DC is 30 mm, at 45° to the horizontal through D.",
	"",
	"## b) (handwritten)",
	"",
	"Draw the acceleration diagram and find the Coriolis component.",
].join("\n");
const DUNN = "Velocity and Acceleration Diagrams Theory of Machines © D.J.DUNN 1 SOLID MECHANICS TUTORIAL – MECHANISMS KINEMATICS - VELOCITY AND ACCELERATION DIAGRAMS This work covers elements of the syllabus. Tangential velocity. A point on a link rotating about a centre moves at right angles to the link.";
const PAPER = "KENYATTA UNIVERSITY Supplementary Examinations 2017/2018 EAR 307: MECHANICS OF MACHINES QUESTION ONE (Compulsory) 1. (a) Differentiate the following terms";

const DOCS: RefDoc[] = [
	{ name: "EAR_307_R_S_KHURMI_A_Textbook_of_Theory_of_Mach.txt", title: "( v ) 1. Introduction ...17 1. Definition. 2. Sub-divisions of Theory of Machines." },
	{ name: "EAR_307_velocity-and-acceleration-diagrams.txt", title: docTitle(DUNN) },
	{ name: "EMM 301 CAT 2 (photo from the class group, typed).md", title: docTitle(CAT2) },
	{ name: "Mechanics of machines practice paper (read from the scan).md", title: docTitle(PAPER) },
];

describe("the tutor's visible words", () => {
	it("reads text parts and the shown fields of question cards, never the answer or explanation", () => {
		const stored = {
			role: "assistant",
			content: [
				{ type: "toolCall", name: "probe", arguments: {
					question: "In your CAT 2, crank $DC$ is $30\\ \\text{mm}$ long and turns at $50\\ \\text{rev/min}$. What is the speed of point $C$?",
					options: [{ label: "$0.157\\ \\text{m/s}$", value: "a" }],
					correctAnswer: "a",
					explanation: "See the practice paper, p. 3.",
				} },
			],
		};
		const text = tutorText(stored);
		assert.match(text, /your CAT 2/);
		assert.match(text, /0\.157/);
		assert.doesNotMatch(text, /practice paper/);
		const view = { role: "assistant", parts: [{ type: "text", text: "Open your notes." }, { type: "tool-send_to_user", input: { message: "Look at Figure Q2." } }] };
		assert.equal(tutorText(view), "Open your notes.\nLook at Figure Q2.");
		assert.equal(tutorText({ role: "user", content: "your CAT 2" }), "");
	});

	it("LaTeX and markdown come out plain", () => {
		assert.equal(plain("crank $DC$ is $30\\ \\text{mm}$ at $\\frac{2\\pi N}{60}$"), "crank dc is 30 mm at 2 n / 60");
	});
});

describe("which document", () => {
	it("file names lose their extension, brackets and underscores", () => {
		assert.equal(docLabel("EMM 301 CAT 2 (photo from the class group, typed).md"), "EMM 301 CAT 2");
		assert.equal(docLabel("EAR_307_velocity-and-acceleration-diagrams.txt"), "EAR 307 velocity and acceleration diagrams");
	});

	it("'your CAT 2' names the CAT 2, the real EMM 301 question", () => {
		const msg = "In your CAT 2, crank $DC$ is $30\\ \\text{mm}$ long and turns at $50\\ \\text{rev/min}$. What is the speed of point $C$?";
		assert.equal(pickDoc(msg, DOCS), 2);
	});

	it("a citation by title names the tutorial; the practice paper and the textbook by their words", () => {
		assert.equal(pickDoc("This is the rule (Dunn, Velocity and Acceleration Diagrams, p. 6, \"Tangential velocity\").", DOCS), 1);
		assert.equal(pickDoc("Question 2 of the practice paper asks for the same thing.", DOCS), 3);
		assert.equal(pickDoc("Khurmi's textbook works this example on p. 120.", DOCS), 0);
	});

	it("a different paper of the same kind is not this one, and plain teaching names nothing", () => {
		assert.equal(pickDoc("Your CAT 1 had a slider crank.", DOCS), -1);
		assert.equal(pickDoc("A rigid link AB is moving in a mechanism. In what direction does v_BA point?", DOCS), -1);
		assert.equal(pickDoc("Mechanics of machines is about mechanisms.", DOCS), -1, "words shared by every paper of the unit name none");
		assert.equal(pickDoc("EMM 301 has three CATs.", DOCS), -1, "a course code alone names none");
	});

	it("with one document, a page or a quote is enough", () => {
		const one = [DOCS[2]!];
		assert.equal(findReference("Look at p. 2 again.", one)?.doc, 0);
		assert.equal(findReference("Good. Next step.", one), null);
		assert.equal(findReference("Look at p. 2 again.", DOCS), null, "with several, the page alone is not enough");
	});
});

describe("where in it", () => {
	it("reads pages, quotes and question or figure labels from the message", () => {
		assert.deepEqual(locatorOf("(Dunn, Velocity and Acceleration Diagrams, p. 6, \"Tangential velocity\")"), { page: 6, quotes: ["tangential velocity"], labels: [] });
		assert.deepEqual(locatorOf("In Question two, Figure Q2 shows it.").labels, ["question 2", "figure q2"]);
		assert.equal(locatorOf("See [p. 14]").page, 14);
		assert.equal(locatorOf("on page 9").page, 9);
	});

	it("signature: numbers with units and point labels", () => {
		const sig = signatureOf("In your CAT 2, crank $DC$ is $30\\ \\text{mm}$ long and turns at $50\\ \\text{rev/min}$.");
		for (const s of ["30 mm", "50 rev/min", "dc"]) assert.ok(sig.includes(s), `${s} in ${sig.join(", ")}`);
		assert.ok(!sig.includes("cat"));
	});

	it("documents split into headings, page markers and paragraphs, each knowing its page", () => {
		const blocks = splitBlocks("Intro words.\n[p. 1]\n# Shear force\nV = dM/dx\n\nmore\n[p. 2]\nBending moment " + "x. ".repeat(400));
		assert.deepEqual(blocks.slice(0, 5).map((b) => [b.kind, b.page]), [["text", null], ["page", 1], ["heading", 1], ["text", 1], ["text", 1]]);
		assert.ok(blocks.filter((b) => b.page === 2 && b.kind === "text").length >= 2, "a long paragraph is cut");
		assert.ok(blocks.every((b) => b.text.length <= 700));
	});

	it("the real question lands on the CAT 2 passage with the crank and its speed", () => {
		const msg = "In your CAT 2, crank $DC$ is $30\\ \\text{mm}$ long and turns at $50\\ \\text{rev/min}$. What is the speed of point $C$?";
		const ref = findReference(msg, DOCS)!;
		const blocks = splitBlocks(CAT2);
		const place = locate(blocks, ref)!;
		assert.match(blocks[place.block]!.text, /crank DC is turning clockwise at 50 rev\/min/);
	});

	it("a quoted heading wins, on the cited page when the text has pages", () => {
		const blocks = splitBlocks("[p. 5]\nTangential velocity is mentioned early.\n[p. 6]\n# Tangential velocity\nA point moves at right angles to the link.");
		const place = locate(blocks, { locator: locatorOf("(Dunn, p. 6, \"Tangential velocity\")"), signature: [] })!;
		assert.equal(blocks[place.block]!.kind, "heading");
		assert.equal(place.mark, "tangential velocity");
		const noPages = splitBlocks(DUNN);
		const there = locate(noPages, { locator: locatorOf("(Dunn, p. 6, \"Tangential velocity\")"), signature: [] })!;
		assert.ok(plain(noPages[there.block]!.text).includes("tangential velocity"), "a text without page markers still finds the quote");
	});

	it("'Question two' and 'Figure Q2' go to their heading; a bare page goes to its marker", () => {
		const blocks = splitBlocks(CAT2);
		assert.match(blocks[locate(blocks, { locator: locatorOf("Look at Figure Q2."), signature: [] })!.block]!.text, /Figure Q2/);
		assert.match(blocks[locate(blocks, { locator: locatorOf("Question two asks for B."), signature: [] })!.block]!.text, /Question two/);
		const paged = splitBlocks("[p. 1]\nOne.\n[p. 2]\nTwo.");
		assert.deepEqual(locate(paged, { locator: locatorOf("see p. 2"), signature: [] }), { block: 2, mark: "" });
		assert.equal(locate(paged, { locator: locatorOf("see p. 9"), signature: [] }), null);
	});
});

describe("the tutor's own links", async () => {
	const { parseSourceLink } = await import("../lib/document-refs.ts");
	it("#source=3&page=1&find=Figure%20Q2 opens document 3 at page 1, finding the caption", () => {
		const ref = parseSourceLink("#source=3&page=1&find=Figure%20Q2", 4)!;
		assert.equal(ref.doc, 2);
		assert.equal(ref.locator.page, 1);
		assert.equal(ref.locator.find, "Figure Q2");
	});
	it("without a page, or with a document past the list, or another link", () => {
		assert.equal(parseSourceLink("#source=1&find=Tangential%20velocity", 4)!.locator.page, undefined);
		assert.equal(parseSourceLink("#source=5", 4), null);
		assert.equal(parseSourceLink("#source=0", 4), null);
		assert.equal(parseSourceLink("https://example.com/#source=1", 4), null);
	});
});
