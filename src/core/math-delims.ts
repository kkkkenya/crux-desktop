/** Shared Markdown/TeX boundaries for legacy delimiter compatibility and
 * display-only tool-content recovery. Source arguments are never rewritten. */
import {
	canParseTex, knownTexCommand, mapMathContent, numericPercentEscape, outsideTexComments,
	readContentSpans, recoverDocumentLayout, texRanges,
} from "./content-reader.ts";

const escaped = (text: string, i: number) => {
	let n = 0; while (i > 0 && text[--i] === "\\") n++;
	return n % 2 === 1;
};

/** Preserve the legacy list-continuation policy: indented display math
 * degrades to inline rather than disrupting list structure. Literal code
 * indentation is already protected by the shared reader. */
function indented(text: string, i: number): boolean {
	const prefix = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
	return prefix.length > 0 && /^[ \t]+$/.test(prefix);
}
function blockPosition(text: string, i: number): boolean {
	return /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i));
}

/** micromark closes native single-dollar spans at escaped dollars too.
 * Replace an intended literal dollar with equivalent dollar-free TeX before
 * tokenization. Code, prose, unbalanced spans and display dollars stay raw. */
function replaceEscapedDollars(content: string): string {
	let out = "";
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\\" && content[i + 1] === "$" && !escaped(content, i)) {
			out += "\\text{\\textdollar}"; i++;
		} else out += content[i];
	}
	return out;
}

/** A multi-line display block opened on the same line as its first row
 * (`$$\begin{aligned}` then a newline) is read as prose and reaches KaTeX
 * without that first line, so every row after it fails. Put the fences on
 * their own lines; the TeX is unchanged (Crux, 2026-12-10). Only a `$$` at
 * the start of a line whose body runs over several lines is touched. */
export function fenceOwnLines(prose: string): string {
	return prose.replace(/(^|\n)([ \t]*)\$\$([^$\n][^$]*?\n[^$]*?)\$\$[ \t]*(?=\n|$)/g, (all, lead: string, pad: string, body: string) => {
		if (pad) return all;
		const tex = body.trim();
		return tex ? `${lead}$$\n${tex}\n$$` : all;
	});
}

/** Read old \(...\)/\[...\] syntax without touching literal content or
 * reparsing native math as Markdown. Dollar authoring remains native. */
export function transformMathDelimiters(markdown: string): string {
	let offset = 0;
	return readContentSpans(markdown).map(span => {
		const start = offset; offset += span.raw.length;
		if (span.kind === "prose" && span.raw.includes("$$")) return fenceOwnLines(span.raw);
		if (span.kind !== "math") return span.raw;
		if (span.open === "$") return "$" + replaceEscapedDollars(span.body) + span.close;
		if (span.open !== "\\(" && span.open !== "\\[") return span.raw;
		const body = span.body.trim();
		if (!body) return span.raw;
		if (span.open === "\\(") return `$$${body}$$`;
		if (indented(markdown, start)) return `$$${body.replace(/\s*\n\s*/g, " ")}$$`;
		const before = blockPosition(markdown, start) ? "" : "\n\n";
		const end = start + span.raw.length;
		const after = end === markdown.length || markdown[end] === "\n" ? "" : "\n\n";
		return `${before}$$\n${body}\n$$${after}`;
	}).join("");
}

const DEBRIS: Record<string, string> = {
	"\b": "\\b", "\t": "\\t", "\v": "\\v", "\f": "\\f", "\r": "\\r",
};

/** Recover JSON-swallowed command prefixes only in recognized math, never
 * in code or genuine TeX comments. Restore all debris in one pass. Physical
 * display newlines and CRLF remain source whitespace. Inline LF recovery is
 * limited to complete known n-command names. Under the approved typical-
 * model-authoring policy this includes newline+u→nu in inline math only;
 * already-correct commands are never decoded into whitespace. */
export function restoreMathEscapes(text: string): string {
	if (!/[\b\t\n\v\f\r]/.test(text)) return text;
	return mapMathContent(text, (body, display) => outsideTexComments(body, part => {
		const restored = part.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
			if (char === "\r" && part[offset + 1] === "\n") return char;
			const suffix = /^[A-Za-z]+/.exec(part.slice(offset + 1))?.[0];
			return suffix && knownTexCommand(DEBRIS[char]!.slice(1) + suffix) ? DEBRIS[char]! : char;
		});
		if (display) return restored;
		return restored.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
			knownTexCommand("n" + suffix) ? "\\n" + suffix : whole);
	}));
}

const commandSymbol = /[,;:!|{}%]/;

/** Decode prefixes and row separators according to ORIGINAL TeX context.
 * A native pair is literal; an encoded pair supplies a factor, so an encoded
 * four-backslash row becomes TWO, never a command prefix. Unknown commands
 * without that structural evidence are left alone. */
function recoverCommandRuns(inner: string, display: boolean): string {
	const ranges = texRanges(inner);
	const recovered = inner.replace(/\\+/g, (run: string, offset: number) => {
		const contexts = ranges.filter(r => offset >= r.start && offset < r.end);
		if (contexts.some(r => r.kind === "row" || r.kind === "comment") || run.length % 2 !== 0) return run;
		const next = inner[offset + run.length] ?? "";
		const encoded = contexts.filter(r => r.kind === "encoded").at(-1);
		const word = /^[A-Za-z]+/.exec(inner.slice(offset + run.length))?.[0];
		if (encoded) {
			const factor = encoded.factor!;
			const rows = run.length % (2 * factor) === 0;
			const command = word ? knownTexCommand(word) : commandSymbol.test(next);
			if (run.length % factor === 0 && (rows || command)) return "\\".repeat(run.length / factor);
			return run;
		}
		if (next === "%") return numericPercentEscape(inner, offset + run.length) ? "\\" : run;
		if (word) return word.length > 1 && knownTexCommand(word) ? "\\" : run;
		return next && commandSymbol.test(next) ? "\\" : run;
	});
	// Structural evidence is primary (parse success cannot prove row
	// preservation). As an additional guard, never turn parseable source into
	// a parse failure through partial command recovery.
	if (recovered !== inner && !canParseTex(recovered, display) && canParseTex(inner, display)) return inner;
	return recovered;
}

export function healOverescapedCommands(text: string): string {
	return text.includes("\\\\") ? mapMathContent(text, recoverCommandRuns) : text;
}

/** Presentation-only, language-independent recovery. Shape parsing, saved
 * identities, grading and model history must use the unprojected source. */
export function repairMathForDisplay(text: string): string {
	return healOverescapedCommands(restoreMathEscapes(recoverDocumentLayout(text)));
}

const TABLE_DELIM = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
/** GFM splits a table row at every "|", even inside $...$, so $|x|$ cuts its cell in two. Inside the math of a
 * table row, write each bare "|" as \vert{} (same symbol). Rows are the delimiter row, the line before it and the
 * lines after it up to a blank line; fenced code is left alone. Display-only, like repairMathForDisplay. */
export function escapeTableMathPipes(markdown: string): string {
	if (!markdown.includes("|") || !markdown.includes("$")) return markdown;
	const lines = markdown.split("\n");
	const row = new Array<boolean>(lines.length).fill(false);
	let fence = "";
	const fenced = lines.map((l) => {
		const m = /^\s*(```|~~~)/.exec(l);
		if (m) { fence = fence ? (m[1] === fence ? "" : fence) : m[1]!; return true; }
		return fence !== "";
	});
	for (let i = 1; i < lines.length; i++) {
		if (fenced[i] || !lines[i]!.includes("-") || !lines[i]!.includes("|") || !TABLE_DELIM.test(lines[i]!)) continue;
		if (!lines[i - 1]!.includes("|") || fenced[i - 1]) continue;
		row[i - 1] = row[i] = true;
		for (let j = i + 1; j < lines.length && lines[j]!.trim() !== "" && !fenced[j]; j++) row[j] = true;
	}
	return lines.map((l, i) => row[i] && l.includes("$")
		? l.replace(/(?<![\\$])\$(?!\$)([^$\n]+?)(?<!\\)\$(?!\$)/g, (whole, body: string) =>
			body.includes("|") ? "$" + body.replace(/(?<!\\)\|/g, "\\vert{}") + "$" : whole)
		: l).join("\n");
}

/** Tool text escaped twice keeps "\n" as two characters ("is\n$$\nOB=r\cos…"), which KaTeX reads as an unknown
 * command and prose shows as "\n". Make each one a real newline unless the letters after it spell a command
 * (\nu, \neq, \nabla, \not, \newline …). Code fences are left alone (Crux, 2026-12-10). */
export function restoreLiteralNewlines(text: string): string {
	if (!text.includes("\\n")) return text;
	return text.split(/(```[\s\S]*?```)/).map((part, i) => i % 2 ? part : part.replace(/(?<!\\)\\n(?![A-Za-z]*\{)([A-Za-z]*)/g, (whole, word: string) => {
		for (let k = word.length; k > 0; k--) if (knownTexCommand("n" + word.slice(0, k))) return whole;
		return "\n" + word;
	})).join("");
}

/** Put back LaTeX that a JSON reader or a doubling model mangled, inside maths only: \f \t \b \r \n control
 * characters swallowed from \frac, \dfrac, \times, \text, \theta, \tau, \tan, \beta, \bar, \boldsymbol, \rho, \right,
 * \rm, \nabla, \nu, \neq, \newline and the other known commands, and doubled backslashes before a command or a
 * thin-space. "\\" row breaks and prose outside $…$ are left alone. Idempotent. */
export function repairLatex(text: string): string {
	if (!/[\\\b\t\n\v\f\r]|dfrac|tfrac/.test(text)) return text;
	let restored = healOverescapedCommands(restoreMathEscapes(restoreLiteralNewlines(text)));
	if (restored.includes("\\\\ ")) {
		// two backslashes and a space is a row break only inside an environment; elsewhere it is a doubled "\ " space
		restored = mapMathContent(restored, (body) => /\\begin\{/.test(body) ? body : body.replace(/(?<!\\)\\\\(?= )/g, "\\"));
	}
	// \dfrac / \tfrac whose backslash was dropped ("dfrac126"): only when braces follow, inside maths
	restored = mapMathContent(restored, (body) => body.replace(/(?<![\\A-Za-z])([dt]frac)(?=\{)/g, "\\$1"));
	return wrapBareLatex(restored);
}

const BARE_LATEX = /(?<![\w$\\])(?:[\w{}^()+\-*/=.,]|\\ )*\\([A-Za-z]+)(?:[\w{}^()+\-*/=.,\\]| (?=[\\=+\-*/^_]|\d))*/g;
/** A text with TeX commands but no maths delimiters at all ("R_\text{tot}=4+2=6\ \Omega"): wrap each run that holds
 * a known command in $…$. Texts that already carry $, \( or \[ or code fences are left alone, and so is prose. */
export function wrapBareLatex(text: string): string {
	if (!text.includes("\\") || /[$`]|\\[(\[]/.test(text)) return text;
	return text.replace(BARE_LATEX, (run: string, name: string) => {
		if (!knownTexCommand(name)) return run;
		const trimmed = run.replace(/[\s.,;:]+$/, "");
		return "$" + trimmed + "$" + run.slice(trimmed.length);
	});
}
