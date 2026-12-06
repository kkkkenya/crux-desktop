/**
 * Which of the session's documents the tutor is talking about, and where in it
 * (the context sidebar, components/session-context.tsx, 2026-12-06).
 *
 * The tutor asks "In your CAT 2, crank DC is 30 mm long..." or cites
 * "(Dunn, Velocity and Acceleration Diagrams, p. 6, "Tangential velocity")".
 * These pure functions turn one tutor message into a reference: the document
 * it names (matched on the file name and the document's own title), and the
 * place in it (a page from a [p. N] marker, a quoted heading, a question or
 * figure label, or failing those the passage sharing the message's numbers
 * and labels). The sidebar opens that document there.
 *
 * Nothing here reads files or the DOM: the tests drive it with real records.
 */

export interface RefDoc {
	/** The file name the session was given ("EMM 301 CAT 2 (photo from the class group, typed).md"). */
	name: string;
	/** The document's own title: its first heading, or its opening words. */
	title?: string;
}

export interface Locator {
	page?: number;
	/** Words to find on the page (from the tutor's own link). */
	find?: string;
	/** Quoted words in the message ("Tangential velocity"). */
	quotes: string[];
	/** "question two", "q2", "figure q2": normalized, as they would read in the text. */
	labels: string[];
}

export interface DocRef {
	/** Index into the session's documents. */
	doc: number;
	locator: Locator;
	/** Words that tie a passage to the message: numbers with units, point labels like DC. */
	signature: string[];
}

export interface Block {
	kind: "heading" | "text" | "page";
	text: string;
	/** The page this block sits on, from the [p. N] markers before it; null before the first marker. */
	page: number | null;
}

export interface Place {
	block: number;
	/** What to highlight inside the block (lower-case, as found); empty = the whole block. */
	mark: string;
}

// ---------------------------------------------------------------- the tutor's visible words

/** Tool arguments the student sees. Answers and explanations stay out: a figure or worked answer is not a reference to follow yet. */
const SHOWN_KEYS = new Set(["question", "statement", "message", "label", "description", "details", "text", "prompt", "title", "reference"]);

function shownStrings(value: unknown, out: string[], depth = 0): void {
	if (depth > 4 || value == null) return;
	if (Array.isArray(value)) { for (const v of value) shownStrings(v, out, depth + 1); return; }
	if (typeof value !== "object") return;
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (typeof v === "string") { if (SHOWN_KEYS.has(k)) out.push(v); }
		else shownStrings(v, out, depth + 1);
	}
}

/**
 * The words one tutor message shows: its text, and the shown fields of its
 * question, problem and message cards. Takes the view shape (parts, tool-* parts
 * with input) and the stored shape (content, toolCall blocks with arguments).
 */
export function tutorText(message: unknown): string {
	const m = message as { role?: string; parts?: unknown[]; content?: unknown } | null;
	if (!m || m.role !== "assistant") return "";
	const out: string[] = [];
	const blocks = Array.isArray(m.parts) ? m.parts : Array.isArray(m.content) ? m.content : typeof m.content === "string" ? [{ type: "text", text: m.content }] : [];
	for (const b of blocks as { type?: string; text?: string; input?: unknown; arguments?: unknown }[]) {
		if (!b || typeof b !== "object") continue;
		if (b.type === "text" && typeof b.text === "string") out.push(b.text);
		else if (b.type === "toolCall") shownStrings(b.arguments, out);
		else if (typeof b.type === "string" && b.type.startsWith("tool-")) shownStrings(b.input, out);
	}
	return out.join("\n");
}

// ---------------------------------------------------------------- normalizing

/** LaTeX and markdown out, lower case, one space: "$30\ \text{mm}$" → "30 mm". */
export function plain(text: string): string {
	return String(text || "")
		.replace(/\\(?:text|mathrm|mathbf|textbf|operatorname)\s*\{([^}]*)\}/g, " $1 ")
		.replace(/\\frac\s*\{([^}]*)\}\s*\{([^}]*)\}/g, " $1 / $2 ")
		.replace(/\\[,;:! ]/g, " ")
		.replace(/\\[a-zA-Z]+/g, " ")
		.replace(/[$*_`#>{}~^|]/g, " ")
		.replace(/[“”«»]/g, "\"")
		.replace(/[‘’]/g, "'")
		.replace(/[–—]/g, "-")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

const NUMBER_WORDS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
const STOP = new Set(["the", "of", "a", "an", "and", "or", "in", "on", "for", "to", "from", "with", "by", "at", "is", "it", "as", "my", "your",
	"md", "txt", "pdf", "html", "docx", "typed", "photo", "scan", "scanned", "read", "class", "group", "copy", "final", "new", "i", "ii", "s", "r"]);
/** Kinds of document a tutor names ("your CAT 2", "the tutorial", "the practice paper"). */
const KINDS = ["cat", "tut", "tutorial", "notes", "paper", "exam", "assignment", "textbook", "book", "lab", "handout", "slides", "quiz", "test", "worksheet", "scheme"];

function words(text: string): string[] {
	return plain(text).replace(/[^a-z0-9.\/ ]+/g, " ").replace(/(?<![0-9])\.|\.(?![0-9])/g, " ").split(" ").filter(Boolean).map((w) => NUMBER_WORDS[w] ?? w);
}

/** "EAR_307_velocity-and-acceleration-diagrams.txt" → "EAR 307 velocity and acceleration diagrams"; brackets dropped. */
export function docLabel(name: string): string {
	return String(name || "")
		.replace(/\.[a-z0-9]{1,5}$/i, "")
		.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
		.replace(/[_-]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function grams(tokens: string[], n: number): string[] {
	const out: string[] = [];
	for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(" "));
	return out;
}

/** The label's meaningful words in order: stop words out. Course codes ("emm 301") stay, numbers stay. */
function keyWords(text: string): string[] {
	return words(text).filter((w) => !STOP.has(w));
}

/** "cat 2", "tutorial 3", "q2": a kind word and its number, as one key. */
function kindKeys(tokens: string[]): string[] {
	const out: string[] = [];
	tokens.forEach((w, i) => {
		const k = KINDS.includes(w) ? (w === "tut" ? "tutorial" : w === "book" ? "textbook" : w) : null;
		if (!k) return;
		const next = tokens[i + 1];
		out.push(next && /^\d+[a-z]?$/.test(next) ? `${k} ${next}` : k);
	});
	return out;
}

// ---------------------------------------------------------------- which document

/** How strongly a message names one document. */
export function docScore(message: string, doc: RefDoc, others: readonly RefDoc[] = []): number {
	const said = ` ${keyWords(message).join(" ")} `;
	const label = keyWords(docLabel(doc.name));
	const title = keyWords(doc.title ?? "").slice(0, 24);
	const otherWords = new Set(others.flatMap((o) => [...keyWords(docLabel(o.name)), ...keyWords(o.title ?? "").slice(0, 24)]));
	let score = 0;
	const seen = new Set<string>();
	const hit = (g: string, w: number) => { if (!seen.has(g) && said.includes(` ${g} `)) { seen.add(g); score += w; } };
	for (const source of [label, title]) {
		for (const g of grams(source, 3)) hit(g, 5);
		for (const g of grams(source, 2)) if (!/^[a-z]{2,5} \d{3}$/.test(g)) hit(g, 3); // a course code alone names every paper of the unit
		for (const w of source) if (w.length >= 5 && !/^\d/.test(w) && !otherWords.has(w)) hit(w, 2);
	}
	// kind and number: "your CAT 2" names the CAT 2; "CAT 1" names a different paper
	const mine = kindKeys([...label, ...title]);
	const theirs = kindKeys(keyWords(message));
	for (const k of theirs) {
		if (mine.includes(k)) score += k.includes(" ") ? 6 : 2;
		else if (k.includes(" ") && mine.some((m) => m.split(" ")[0] === k.split(" ")[0] && m.includes(" "))) score -= 8;
	}
	return score;
}

/** The document a message names, or -1 when none does clearly. */
export function pickDoc(message: string, docs: readonly RefDoc[]): number {
	const scores = docs.map((d, i) => docScore(message, d, docs.filter((_, k) => k !== i)));
	let best = -1;
	for (let i = 0; i < scores.length; i++) if (scores[i]! >= 3 && (best < 0 || scores[i]! > scores[best]!)) best = i;
	if (best < 0) return -1;
	return scores.filter((s) => s === scores[best]).length > 1 ? -1 : best;
}

// ---------------------------------------------------------------- where in it

export function locatorOf(message: string): Locator {
	const text = plain(message);
	const page = /\b(?:pp?\.|pages?)\s*(\d{1,4})\b/.exec(text) ?? /\[p\.\s*(\d{1,4})\]/.exec(text);
	const quotes = [...String(message || "").matchAll(/["“]([^"”\n]{3,80})["”]/g)].map((m) => plain(m[1]!)).filter((q) => q.split(" ").length <= 10);
	const labels: string[] = [];
	for (const m of text.matchAll(/\b(question|q|figure|fig\.?)\s*(q?\d+[a-z]?|one|two|three|four|five|six|seven|eight|nine|ten)\b/g)) {
		const kind = m[1]!.startsWith("q") ? "question" : "figure";
		const n = NUMBER_WORDS[m[2]!] ?? m[2]!;
		labels.push(`${kind} ${n}`);
	}
	return { ...(page ? { page: Number(page[1]) } : {}), quotes, labels };
}

/** Numbers with their units and point labels: what ties the message to one passage. */
export function signatureOf(message: string): string[] {
	const raw = String(message || "").replace(/\\(?:text|mathrm)\s*\{([^}]*)\}/g, "$1").replace(/\\[,;: ]/g, " ").replace(/[${}]/g, " ");
	const out = new Set<string>();
	for (const m of raw.matchAll(/(\d+(?:\.\d+)?)\s*(mm|cm|m\/s²|m\/s\^?2|m\/s|m|rad\/s²|rad\/s|rev\/min|rpm|kn|n|mpa|gpa|kg|°|deg)?(?![a-z])/gi)) {
		if (m[1] === "1" && !m[2]) continue;
		out.add(m[2] ? `${m[1]} ${m[2].toLowerCase()}` : m[1]!);
	}
	for (const m of raw.matchAll(/\b([A-Z]{2})\b/g)) if (!/^(?:OK|AM|PM|IN|ON|OR|IS|IT|AS|AT|BY|OF|TO|NO|SO|UP|EMM|CAT)$/.test(m[1]!)) out.add(m[1]!.toLowerCase());
	for (const w of keyWords(message)) if (w.length >= 7 && /^[a-z]+$/.test(w)) out.add(w);
	return [...out];
}

/** One tutor message → the document it names and where; null when it names none. A lone document needs only a page or a quote. */
export function findReference(message: string, docs: readonly RefDoc[]): DocRef | null {
	if (!message.trim() || docs.length === 0) return null;
	const locator = locatorOf(message);
	let doc = pickDoc(message, docs);
	if (doc < 0 && docs.length === 1 && (locator.page || locator.quotes.length || /\byour (?:notes|document|paper|material)\b/i.test(message))) doc = 0;
	if (doc < 0) return null;
	return { doc, locator, signature: signatureOf(message) };
}

// ---------------------------------------------------------------- the document as blocks

const MAX_BLOCK = 700;

/** A document's text as blocks to show and jump to: headings, page markers, paragraphs (long ones cut at sentences). */
export function splitBlocks(text: string): Block[] {
	const out: Block[] = [];
	let page: number | null = null;
	const push = (kind: Block["kind"], t: string) => { const s = t.trim(); if (s) out.push({ kind, text: s, page }); };
	const paragraph = (para: string) => {
		let rest = para.trim();
		while (rest.length > MAX_BLOCK) {
			const cut = Math.max(rest.lastIndexOf(". ", MAX_BLOCK - 2), rest.lastIndexOf("; ", MAX_BLOCK - 2), rest.lastIndexOf(" ", MAX_BLOCK - 2));
			const at = cut > MAX_BLOCK / 3 ? cut + 1 : MAX_BLOCK;
			push("text", rest.slice(0, at));
			rest = rest.slice(at);
		}
		push("text", rest);
	};
	const chunks = String(text || "").replace(/\r/g, "").split(/(\[p\.\s*\d{1,4}\])/);
	for (const chunk of chunks) {
		const marker = /^\[p\.\s*(\d{1,4})\]$/.exec(chunk);
		if (marker) { page = Number(marker[1]); push("page", `p. ${page}`); continue; }
		let buf: string[] = [];
		const flush = () => { if (buf.length) paragraph(buf.join("\n")); buf = []; };
		for (const line of chunk.split("\n")) {
			if (/^#{1,6}\s/.test(line)) { flush(); push("heading", line.replace(/^#+\s*/, "")); }
			else if (!line.trim()) flush();
			else buf.push(line);
		}
		flush();
	}
	return out;
}

/** The document's own title: its first heading, else its opening words. */
export function docTitle(text: string): string {
	const heading = /^#{1,3}\s+(.+)$/m.exec(String(text || ""));
	if (heading) return heading[1]!.trim().slice(0, 160);
	return String(text || "").replace(/\s+/g, " ").trim().slice(0, 240);
}

function overlap(block: string, signature: readonly string[]): string[] {
	const b = ` ${words(plain(block).replace(/\s*\/\s*/g, "/")).join(" ")} `;
	return signature.filter((s) => b.includes(` ${s} `) || (s.includes(" ") && b.includes(` ${s.replace(" ", "")} `)));
}

/** Where a reference points in a document's blocks; null when nothing in it fits. */
export function locate(blocks: readonly Block[], ref: Pick<DocRef, "locator" | "signature">): Place | null {
	const { page, quotes, labels } = ref.locator;
	const low = blocks.map((b) => plain(b.text));
	const onPage = (i: number) => page == null || blocks[i]!.page === page;
	// a quoted heading or phrase, on the cited page when there is one, else anywhere
	for (const q of quotes) {
		for (const strict of [true, false]) {
			const i = low.findIndex((t, k) => (!strict || onPage(k)) && t.includes(q));
			if (i >= 0) return { block: i, mark: q };
		}
	}
	// "Question two", "Figure Q2": a heading first, then any block that names it
	for (const l of labels) {
		const [kind, n] = l.split(" ") as [string, string];
		const forms = kind === "question"
			? [`question ${n}`, `question ${Object.keys(NUMBER_WORDS).find((w) => NUMBER_WORDS[w] === n) ?? n}`, `q${n.replace(/^q/, "")}`, `q ${n}`]
			: [`figure ${n}`, `fig. ${n}`, `fig ${n}`, `figure q${n.replace(/^q/, "")}`];
		const has = (t: string) => forms.some((f) => new RegExp(`(?:^|[^a-z0-9])${f.replace(/[.]/g, "\\.")}(?![a-z0-9])`).test(t));
		const heading = low.findIndex((t, k) => blocks[k]!.kind === "heading" && has(t));
		if (heading >= 0) return { block: heading, mark: "" };
	}
	// the passage sharing the most of the message's numbers and labels
	let best = -1, bestHits = 1;
	blocks.forEach((b, i) => {
		if (b.kind === "page" || !onPage(i)) return;
		const hits = overlap(b.text, ref.signature).length;
		if (hits > bestHits) { best = i; bestHits = hits; }
	});
	if (best >= 0) return { block: best, mark: "" };
	if (page != null) {
		const i = blocks.findIndex((b) => b.kind === "page" && b.page === page);
		if (i >= 0) return { block: i, mark: "" };
	}
	for (const l of labels) {
		const i = low.findIndex((t) => t.includes(l));
		if (i >= 0) return { block: i, mark: l };
	}
	return null;
}

// ---------------------------------------------------------------- the tutor's own links

/**
 * "#source=3&page=1&find=Figure%20Q2" → a reference to document 3 (1-based, as the prompt lists them) at page 1,
 * looking for "Figure Q2". The tutor writes these as markdown links (src/agent/source-documents.ts); anything else,
 * or a number past the session's documents, is not one.
 */
export function parseSourceLink(href: string, count: number): DocRef | null {
	const m = /^#source=(\d{1,3})(?:&(.*))?$/.exec(String(href || "").trim());
	if (!m) return null;
	const n = Number(m[1]);
	if (n < 1 || n > count) return null;
	const params = new URLSearchParams(m[2] ?? "");
	const page = Number(params.get("page"));
	const find = (params.get("find") ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
	const locator: Locator = { quotes: find ? [plain(find)] : [], labels: [], ...(page > 0 ? { page: Math.floor(page) } : {}), ...(find ? { find } : {}) };
	return { doc: n - 1, locator, signature: find ? signatureOf(find) : [] };
}
